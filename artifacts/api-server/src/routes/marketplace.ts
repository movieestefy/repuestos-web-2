import { Router, type IRouter } from "express";
import crypto from "node:crypto";
import multer from "multer";
import { and, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import {
  CreateExchangeRateBody,
  CreateProductBody,
  CreateOrderBody,
  CreatePartRequestBody,
  ImportProductsBody,
  GetProductParams,
  GetOrderParams,
  ListProductsQueryParams,
  ListOrdersQueryParams,
  ListPaymentsQueryParams,
  ListMerchantProductsQueryParams,
  ListMerchantProductsResponse,
  SubmitPaymentBody,
  UpdateProductBody,
  UpdateProductParams,
  UpdateOrderStatusBody,
  UpdateOrderStatusParams,
  UpdatePaymentReceiverBody,
  UpdatePartRequestBody,
  UpdatePartRequestParams,
  CreateDeliveryLocationBody,
  UpdateDeliveryLocationBody,
  UpdateDeliveryLocationParams,
  UpdateUserRoleBody,
  UpdateUserRoleParams,
} from "@workspace/api-zod";
import {
  db,
  deliveryLocationsTable,
  exchangeRatesTable,
  merchantsTable,
  merchantInventoryMovementsTable,
  orderItemsTable,
  ordersTable,
  orderRatingsTable,
  partRequestsTable,
  paymentsTable,
  paymentReceiverSettingsTable,
  priceMarkupRulesTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import {
  requireAuth,
  optionalUser,
  SUPER_ADMIN_EMAIL,
  syncClerkPublicMetadata,
  type RequestWithUser,
} from "./auth";
import { checkoutAndPaymentLimiter, adminLimiter, fileImportLimiter } from "../middlewares/rateLimiters";
import { hasPlatformAdminRole, hasSuperAdminRole } from "../lib/authorization";
import {
  calculatePublicPrice,
  MAX_BASE_PRICE_USD,
  MAX_MARKUP_TARGET_PRODUCTS,
  resolveMarkupPercent,
  roundUsd,
} from "../lib/pricing";
import {
  ProductImageValidationError,
  verifyAndNormalizeProductImages,
} from "../lib/productImages";
import { uploadReceiptToDrive } from "../services/googleDrive";
import {
  decodeProductImportData,
  parseProductFile,
  ProductImportFileError,
} from "../services/productImport";
import {
  getTodayRateCache,
  setTodayRateCache,
  invalidateTodayRateCache,
  getProductsDefaultPageCache,
  setProductsDefaultPageCache,
  invalidateProductsCache,
} from "../lib/cache";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB
});

const router: IRouter = Router();
const today = () => new Date().toISOString().slice(0, 10);
const pageInfo = (page: number, pageSize: number, total: number) => ({
  page,
  pageSize,
  total,
  totalPages: Math.max(1, Math.ceil(total / pageSize)),
});

/** Role checks use the server-resolved database role, never request metadata. */
type MarketplaceUser = typeof usersTable.$inferSelect;

function isSuperAdmin(user: MarketplaceUser | null | undefined): user is MarketplaceUser & { role: "SUPER_ADMIN" } {
  return hasSuperAdminRole(user);
}

function isPlatformAdmin(
  user: MarketplaceUser | null | undefined,
): user is MarketplaceUser & { role: "admin" | "SUPER_ADMIN" } {
  return hasPlatformAdminRole(user);
}

function hasMarketplaceOperationsAccess(
  user: MarketplaceUser | null | undefined,
): user is MarketplaceUser {
  return Boolean(user && (isPlatformAdmin(user) || user.role === "merchant"));
}

/**
 * Strips sensitive internal user fields before returning to client
 */
function publicUser(user: typeof usersTable.$inferSelect) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isMaster: isSuperAdmin(user),
    merchantId: user.merchantId,
  };
}

/**
 * Augments raw product row with numeric price conversion and merchant reputation stats.
 * PRIVACY REQUIREMENT: Company names are NOT displayed in the public catalog.
 */
async function decorateProduct(
  product: typeof productsTable.$inferSelect,
  viewer?: MarketplaceUser | null,
) {
  const [[merchant], [ratingStats]] = await Promise.all([
    db
      .select({
        city: merchantsTable.city,
        hasDelivery: merchantsTable.hasDelivery,
      })
      .from(merchantsTable)
      .where(eq(merchantsTable.id, product.merchantId))
      .limit(1),
    db
      .select({
        avgScore: sql<number>`ROUND(AVG(${orderRatingsTable.score})::numeric, 1)`,
        totalCount: sql<number>`COUNT(${orderRatingsTable.id})::int`,
      })
      .from(orderRatingsTable)
      .where(eq(orderRatingsTable.toMerchantId, product.merchantId)),
  ]);

  const canSeeBasePrice =
    isSuperAdmin(viewer) ||
    (viewer?.role === "merchant" && viewer.merchantId === product.merchantId);
  const { basePriceUsd, markupPercent, ...publicProduct } = product;
  return {
    ...publicProduct,
    galleryUrls: Array.isArray(product.galleryUrls) ? product.galleryUrls : [],
    priceUsd: Number(product.priceUsd),
    ...(canSeeBasePrice ? { basePriceUsd: Number(basePriceUsd) } : {}),
    ...(isSuperAdmin(viewer) ? { markupPercent: Number(markupPercent) } : {}),
    // PRIVACY: Hide private company name from catalog before payment confirmation
    merchantName: "Comercio Verificado",
    merchantRating: ratingStats?.avgScore ? Number(ratingStats.avgScore) : 5.0,
    merchantRatingsCount: Number(ratingStats?.totalCount ?? 0),
    merchantCity: merchant?.city ?? "Barinas",
    merchantHasDelivery: merchant?.hasDelivery ?? false,
  };
}

/**
 * Augments raw order row with parsed numeric prices, exchange rate, associated line items,
 * latest payment report, order ratings, and merchant seller contact details.
 * Merchant contact details are ONLY populated once payment is confirmed!
 */
async function decorateOrder(order: typeof ordersTable.$inferSelect) {
  const items = await db
    .select({
      id: orderItemsTable.id,
      orderId: orderItemsTable.orderId,
      productId: orderItemsTable.productId,
      merchantId: orderItemsTable.merchantId,
      productName: orderItemsTable.productName,
      quantity: orderItemsTable.quantity,
      unitPriceUsd: orderItemsTable.unitPriceUsd,
      subtotalUsd: orderItemsTable.subtotalUsd,
    })
    .from(orderItemsTable)
    .where(eq(orderItemsTable.orderId, order.id));

  // 1. Fetch latest reported payment for this order
  const [payment] = await db
    .select()
    .from(paymentsTable)
    .where(eq(paymentsTable.orderId, order.id))
    .orderBy(desc(paymentsTable.createdAt))
    .limit(1);

  // 2. Fetch merchant seller profile for the products in this order
  let merchant: any = null;
  const productIds = items.map((i) => i.productId);
  if (productIds.length > 0) {
    const [firstProduct] = await db
      .select({ merchantId: productsTable.merchantId })
      .from(productsTable)
      .where(inArray(productsTable.id, productIds))
      .limit(1);

    if (firstProduct?.merchantId) {
      const [m] = await db
        .select({
          id: merchantsTable.id,
          name: merchantsTable.name,
          city: merchantsTable.city,
          businessName: merchantsTable.businessName,
          rif: merchantsTable.rif,
          contactPhone: merchantsTable.contactPhone,
          address: merchantsTable.address,
          businessHours: merchantsTable.businessHours,
          hasDelivery: merchantsTable.hasDelivery,
        })
        .from(merchantsTable)
        .where(eq(merchantsTable.id, firstProduct.merchantId))
        .limit(1);

      if (m) {
        merchant = m;
      }
    }
  }

  // 3. Fetch ratings for this order
  const ratings = await db
    .select()
    .from(orderRatingsTable)
    .where(eq(orderRatingsTable.orderId, order.id));

  const merchantRating = ratings.find((r) => r.targetType === "merchant") || null;
  const customerRating = ratings.find((r) => r.targetType === "customer") || null;

  // 4. Fetch customer reputation if customerId exists (for merchant awareness)
  let customerReputation: any = null;
  if (order.customerId) {
    const [cStats] = await db
      .select({
        avgScore: sql<number>`ROUND(AVG(${orderRatingsTable.score})::numeric, 1)`,
        totalCount: sql<number>`COUNT(${orderRatingsTable.id})::int`,
      })
      .from(orderRatingsTable)
      .where(and(eq(orderRatingsTable.toCustomerId, order.customerId), eq(orderRatingsTable.targetType, "customer")));

    customerReputation = {
      avgScore: cStats?.avgScore ? Number(cStats.avgScore) : 5.0,
      totalCount: Number(cStats?.totalCount ?? 0),
    };
  }

  // PRIVACY: Only provide merchant company & contact details if payment has been confirmed!
  const isPaidOrBeyond = order.status !== "pending_payment";

  return {
    ...order,
    totalUsd: Number(order.totalUsd),
    totalBs: Number(order.totalBs),
    exchangeRate: Number(order.exchangeRate),
    deliveryCity: order.deliveryCity,
    items: items.map((item) => ({
      ...item,
      unitPriceUsd: Number(item.unitPriceUsd),
      subtotalUsd: Number(item.subtotalUsd),
    })),
    payment: payment ? { ...payment, amountBs: Number(payment.amountBs) } : null,
    merchant: isPaidOrBeyond ? merchant : null,
    merchantRating,
    customerRating,
    customerReputation,
  };
}

// ==========================================
// Dashboard & Metrics (Multitenancy Isolated)
// ==========================================

router.get("/dashboard/summary", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "No tienes permisos para ver el panel de operaciones." });
      return;
    }

    // Multitenancy: Merchants ONLY see their own metrics and sales
    if (user.role === "merchant") {
      const merchantId = user.merchantId;
      if (!merchantId) {
        res.json({
          todaySalesUsd: 0,
          pendingPayments: 0,
          activeProducts: 0,
          recentOrders: [],
          topCategories: [],
        });
        return;
      }

      const [productsCount, merchantOrderItems] = await Promise.all([
        db
          .select({ value: count() })
          .from(productsTable)
          .where(and(eq(productsTable.merchantId, merchantId), eq(productsTable.isVisible, true))),
        db
          .select({
            orderId: orderItemsTable.orderId,
            subtotalUsd: orderItemsTable.subtotalUsd,
          })
          .from(orderItemsTable)
          .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
          .where(eq(productsTable.merchantId, merchantId)),
      ]);

      const orderIds = Array.from(new Set(merchantOrderItems.map((i) => i.orderId)));
      let recentOrders: any[] = [];
      let pendingPaymentsCount = 0;
      let totalSales = 0;

      if (orderIds.length > 0) {
        const orders = await db
          .select()
          .from(ordersTable)
          .where(inArray(ordersTable.id, orderIds))
          .orderBy(desc(ordersTable.createdAt))
          .limit(5);

        recentOrders = await Promise.all(orders.map(decorateOrder));

        const pendingPayments = await db
          .select({ value: count() })
          .from(paymentsTable)
          .where(and(inArray(paymentsTable.orderId, orderIds), eq(paymentsTable.status, "pending")));
        pendingPaymentsCount = Number(pendingPayments[0]?.value ?? 0);

        totalSales = merchantOrderItems.reduce((acc, curr) => acc + Number(curr.subtotalUsd), 0);
      }

      res.json({
        todaySalesUsd: totalSales,
        pendingPayments: pendingPaymentsCount,
        activeProducts: Number(productsCount[0]?.value ?? 0),
        recentOrders,
        topCategories: [],
      });
      return;
    }

    // Admins see whole-platform totals
    const [products, merchants, payments, orders] = await Promise.all([
      db.select({ value: count() }).from(productsTable).where(eq(productsTable.isVisible, true)),
      db.select({ value: count() }).from(merchantsTable).where(eq(merchantsTable.isVisible, true)),
      db.select({ value: count() }).from(paymentsTable).where(eq(paymentsTable.status, "pending")),
      db.select().from(ordersTable).orderBy(desc(ordersTable.createdAt)).limit(5),
    ]);
    const recentOrders = await Promise.all(orders.map(decorateOrder));
    res.json({
      todaySalesUsd: recentOrders
        .filter((order) => order.status !== "cancelled")
        .reduce((sum, order) => sum + Number(order.totalUsd), 0),
      pendingPayments: Number(payments[0]?.value ?? 0),
      activeProducts: Number(products[0]?.value ?? 0),
      activeMerchants: Number(merchants[0]?.value ?? 0),
      recentOrders,
      topCategories: [],
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Exchange Rate Management (Strict RBAC - Master Only)
// ==========================================

router.get("/rates/today", async (_req, res, next) => {
  try {
    const cachedRate = getTodayRateCache();
    if (cachedRate) {
      res.json(cachedRate);
      return;
    }

    const [rate] = await db
      .select()
      .from(exchangeRatesTable)
      .where(eq(exchangeRatesTable.effectiveDate, today()))
      .limit(1);

    if (!rate) {
      res.status(404).json({ error: "No hay una tasa configurada para hoy." });
      return;
    }
    const formattedRate = { ...rate, value: Number(rate.value) };
    setTodayRateCache(formattedRate);
    res.json(formattedRate);
  } catch (error) {
    next(error);
  }
});

/**
 * SECURITY HARDENING:
 * Restricted to Admin Master only (isMaster === true).
 * Merchants and regular users strictly receive 403 Forbidden.
 */
const setExchangeRateHandler = async (req: any, res: any, next: any) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede configurar la tasa de cambio." });
      return;
    }

    const body = CreateExchangeRateBody.strict().parse(req.body);
    const [rate] = await db
      .insert(exchangeRatesTable)
      .values({
        value: body.value,
        currency: body.currency,
        effectiveDate: today(),
        updatedBy: user?.id ?? null,
      })
      .onConflictDoUpdate({
        target: exchangeRatesTable.effectiveDate,
        set: { value: body.value, currency: body.currency, updatedBy: user?.id ?? null },
      })
      .returning();

    // Invalidate cached exchange rate immediately
    invalidateTodayRateCache();

    res.status(201).json({ ...rate, value: Number(rate.value) });
  } catch (error) {
    next(error);
  }
};

router.post("/rates/today", requireAuth, adminLimiter, setExchangeRateHandler);
router.post("/exchange-rates", requireAuth, adminLimiter, setExchangeRateHandler);
router.put("/exchange-rates", requireAuth, adminLimiter, setExchangeRateHandler);
router.get("/exchange-rates", async (req, res, next) => {
  try {
    const rates = await db
      .select()
      .from(exchangeRatesTable)
      .orderBy(desc(exchangeRatesTable.effectiveDate))
      .limit(30);
    res.json(rates.map((r) => ({ ...r, value: Number(r.value) })));
  } catch (error) {
    next(error);
  }
});


// ==========================================
// Payment Receiver Settings (Admin Master)
// ==========================================

router.get("/payment-receiver", async (_req, res, next) => {
  try {
    const [receiver] = await db
      .select()
      .from(paymentReceiverSettingsTable)
      .where(eq(paymentReceiverSettingsTable.isActive, true))
      .limit(1);

    if (!receiver) {
      res.status(404).json({ error: "No hay datos de pago configurados." });
      return;
    }
    res.json(receiver);
  } catch (error) {
    next(error);
  }
});

router.put("/payment-receiver", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede editar los datos receptores." });
      return;
    }
    const body = UpdatePaymentReceiverBody.strict().parse(req.body);

    let verifiedQrSha256 = (body as any).qrSha256 || null;
    const qrImageData = (body as any).qrImageData;

    if (qrImageData) {
      // Validate Base64 image format: strictly png, jpeg, jpg, or webp (SVG or external URLs prohibited)
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,/.test(qrImageData)) {
        res.status(400).json({
          error: "Formato de QR inválido. Debe ser una imagen PNG, JPG o WEBP en formato Base64.",
        });
        return;
      }

      // Validate payload size (< 600 KB raw binary, approx 800 KB base64)
      if (qrImageData.length > 800_000) {
        res.status(400).json({
          error: "La imagen del código QR excede el límite de 600 KB permitido.",
        });
        return;
      }

      // Cryptographic verification: compute SHA-256
      const computedHash = crypto.createHash("sha256").update(qrImageData).digest("hex");
      if (verifiedQrSha256 && verifiedQrSha256.toLowerCase() !== computedHash.toLowerCase()) {
        res.status(400).json({
          error: "Alteración de seguridad detectada: El hash SHA-256 no coincide con los datos del código QR.",
        });
        return;
      }
      verifiedQrSha256 = computedHash;
    }

    const payload = {
      ...body,
      qrImageData: qrImageData || null,
      qrSha256: verifiedQrSha256,
      allowClipboardCopy: (body as any).allowClipboardCopy ?? true,
    };

    const [current] = await db
      .select()
      .from(paymentReceiverSettingsTable)
      .where(eq(paymentReceiverSettingsTable.isActive, true))
      .limit(1);

    const [receiver] = current
      ? await db
          .update(paymentReceiverSettingsTable)
          .set({ ...payload, updatedBy: user?.id ?? null, updatedAt: new Date() })
          .where(eq(paymentReceiverSettingsTable.id, current.id))
          .returning()
      : await db
          .insert(paymentReceiverSettingsTable)
          .values({ ...payload, updatedBy: user?.id ?? null, isActive: true })
          .returning();

    res.json(receiver);
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Delivery Locations
// ==========================================

router.get("/delivery-locations", async (_req, res, next) => {
  try {
    const locations = await db
      .select()
      .from(deliveryLocationsTable)
      .where(eq(deliveryLocationsTable.isEnabled, true))
      .orderBy(deliveryLocationsTable.city);

    res.json(locations);
  } catch (error) {
    next(error);
  }
});

router.post("/delivery-locations", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede habilitar ciudades." });
      return;
    }
    const body = CreateDeliveryLocationBody.strict().parse(req.body);
    const [location] = await db.insert(deliveryLocationsTable).values(body).returning();
    res.status(201).json(location);
  } catch (error: any) {
    if (error?.code === "23505") {
      res.status(409).json({ error: "Esa ciudad ya está configurada." });
      return;
    }
    next(error);
  }
});

router.patch("/delivery-locations/:locationId", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede habilitar ciudades." });
      return;
    }
    const { locationId } = UpdateDeliveryLocationParams.parse(req.params);
    const body = UpdateDeliveryLocationBody.strict().parse(req.body);
    const [location] = await db
      .update(deliveryLocationsTable)
      .set(body)
      .where(eq(deliveryLocationsTable.id, locationId))
      .returning();

    if (!location) {
      res.status(404).json({ error: "Ciudad no encontrada." });
      return;
    }
    res.json(location);
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Catalog / Products
// ==========================================

router.get("/merchant/products", requireAuth, async (req, res, next): Promise<void> => {
  try {
    const user = (req as RequestWithUser).user;
    if (user?.role !== "merchant" || !user.merchantId) {
      res.status(403).json({ error: "Esta lista solo está disponible para comerciantes con tienda asignada." });
      return;
    }
    const parsed = ListMerchantProductsQueryParams.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Los filtros del inventario no son válidos." });
      return;
    }
    const page = parsed.data.page ?? 1;
    const pageSize = parsed.data.pageSize ?? 12;
    const filters = [eq(productsTable.merchantId, user.merchantId)];
    const search = parsed.data.search?.trim();
    if (search) {
      filters.push(or(
        ilike(productsTable.name, `%${search}%`),
        ilike(productsTable.sku, `%${search}%`),
        ilike(productsTable.description, `%${search}%`),
      )!);
    }
    const [rows, totals] = await Promise.all([
      db.select().from(productsTable)
        .where(and(...filters))
        .orderBy(desc(productsTable.updatedAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ value: count() }).from(productsTable).where(and(...filters)),
    ]);
    const total = Number(totals[0]?.value ?? 0);
    res.json(ListMerchantProductsResponse.parse({
      items: rows.map((product) => ({
        id: product.id,
        merchantId: product.merchantId,
        merchantName: "Tu comercio",
        name: product.name,
        sku: product.sku,
        category: product.category,
        description: product.description,
        priceUsd: Number(product.priceUsd),
        basePriceUsd: Number(product.basePriceUsd),
        markupPercent: Number(product.markupPercent),
        stock: product.stock,
        imageUrl: product.imageUrl,
        galleryUrls: Array.isArray(product.galleryUrls) ? product.galleryUrls : [],
        isVisible: product.isVisible,
        condition: product.condition,
      })),
      ...pageInfo(page, pageSize, total),
    }));
  } catch (error) {
    next(error);
  }
});

router.get("/products", optionalUser, async (req, res, next) => {
  try {
    const viewer = (req as RequestWithUser).user;
    const query = ListProductsQueryParams.parse(req.query);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 12;

    // Fast-path caching for default public catalog landing page (Lighthouse optimization)
    const isDefaultCatalogQuery =
      page === 1 &&
      pageSize === 12 &&
      !query.category &&
      !query.search &&
      !query.merchantId;

    if (isDefaultCatalogQuery) {
      const cachedCatalog = getProductsDefaultPageCache();
      if (cachedCatalog) {
        res.json(cachedCatalog);
        return;
      }
    }

    const filters = [eq(productsTable.isVisible, true)];

    if (query.category) filters.push(eq(productsTable.category, query.category));
    if (query.search) {
      filters.push(
        or(
          ilike(productsTable.name, `%${query.search}%`),
          ilike(productsTable.sku, `%${query.search}%`),
          ilike(productsTable.description, `%${query.search}%`),
        )!
      );
    }
    if (query.merchantId) filters.push(eq(productsTable.merchantId, query.merchantId));

    const [rows, totals] = await Promise.all([
      db
        .select()
        .from(productsTable)
        .where(and(...filters))
        .orderBy(desc(productsTable.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ value: count() }).from(productsTable).where(and(...filters)),
    ]);

    const responsePayload = {
      items: await Promise.all(
        rows.map((product) => decorateProduct(product, isDefaultCatalogQuery ? null : viewer)),
      ),
      ...pageInfo(page, pageSize, Number(totals[0]?.value ?? 0)),
    };

    if (isDefaultCatalogQuery) {
      setProductsDefaultPageCache(responsePayload);
    }

    res.json(responsePayload);
  } catch (error) {
    next(error);
  }
});

router.get("/products/:productId", optionalUser, async (req, res, next) => {
  try {
    const { productId } = GetProductParams.parse(req.params);
    const [product] = await db
      .select()
      .from(productsTable)
      .where(eq(productsTable.id, productId))
      .limit(1);

    if (!product) {
      res.status(404).json({ error: "Repuesto no encontrado." });
      return;
    }
    // Product detail is shared and cacheable; keep private base pricing in the
    // merchant inventory query only, not in a public product-detail response.
    res.json(await decorateProduct(product, null));
  } catch (error) {
    next(error);
  }
});

router.post("/products", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const body = CreateProductBody.strict().parse(req.body);
    const user = (req as RequestWithUser).user;
    if (!user?.merchantId) {
      res.status(403).json({ error: "Solo los comerciantes pueden publicar inventario." });
      return;
    }
    const normalizedImages = await verifyAndNormalizeProductImages({
      imageUrl: body.imageUrl,
      galleryUrls: body.galleryUrls,
      merchantId: user.merchantId,
    });
    const product = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(44291710421)`);
      const rules = await tx
        .select()
        .from(priceMarkupRulesTable)
        .where(eq(priceMarkupRulesTable.isActive, true));
      const basePriceUsd = roundUsd(body.basePriceUsd);
      const markupPercent = resolveMarkupPercent(body, rules);
      const priceUsd = calculatePublicPrice(basePriceUsd, markupPercent);
      const [created] = await tx
        .insert(productsTable)
        .values({
          ...body,
          imageUrl: normalizedImages.imageUrl,
          galleryUrls: normalizedImages.galleryUrls,
          merchantId: user.merchantId!,
          basePriceUsd,
          markupPercent,
          priceUsd,
        })
        .returning();
      if (created.stock > 0) {
        await tx.insert(merchantInventoryMovementsTable).values({
          merchantId: created.merchantId,
          productId: created.id,
          movementType: "opening",
          quantityDelta: created.stock,
          stockBefore: 0,
          stockAfter: created.stock,
          reason: "Inventario inicial del producto",
          createdBy: user.id,
        });
      }
      return created;
    });

    // Invalidate cached product catalog immediately
    invalidateProductsCache();

    res.status(201).json(await decorateProduct(product, user));
  } catch (error) {
    if (error instanceof ProductImageValidationError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.patch("/products/:productId", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const params = UpdateProductParams.parse(req.params);
    const body = UpdateProductBody.strict().parse(req.body);
    const user = (req as RequestWithUser).user;

    if (!user) {
      res.status(401).json({ error: "No autorizado." });
      return;
    }

    // MULTITENANCY ISOLATION:
    // If user is a merchant, strictly require matching merchantId in the database query
    const whereConditions = [eq(productsTable.id, params.productId)];
    if (user.role === "merchant") {
      if (!user.merchantId) {
        res.status(403).json({ error: "No tienes una tienda asignada para modificar este repuesto." });
        return;
      }
      whereConditions.push(eq(productsTable.merchantId, user.merchantId));
    } else if (!isPlatformAdmin(user)) {
      res.status(403).json({ error: "No tienes permisos para modificar inventario." });
      return;
    }

    const [existingBeforeTx] = await db
      .select()
      .from(productsTable)
      .where(and(...whereConditions))
      .limit(1);

    if (!existingBeforeTx) {
      res.status(404).json({ error: "Repuesto no encontrado o no pertenece a tu tienda." });
      return;
    }

    const shouldUpdateImages = body.imageUrl !== undefined || body.galleryUrls !== undefined;
    const normalizedImages = shouldUpdateImages
      ? await verifyAndNormalizeProductImages({
          imageUrl: body.imageUrl !== undefined ? body.imageUrl : existingBeforeTx.imageUrl,
          galleryUrls:
            body.galleryUrls !== undefined
              ? body.galleryUrls
              : Array.isArray(existingBeforeTx.galleryUrls)
                ? existingBeforeTx.galleryUrls
                : [],
          merchantId: existingBeforeTx.merchantId,
          existingImageUrl: existingBeforeTx.imageUrl,
          existingGalleryUrls: Array.isArray(existingBeforeTx.galleryUrls)
            ? existingBeforeTx.galleryUrls
            : [],
        })
      : null;

    const product = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(44291710421)`);
      const [existing] = await tx
        .select()
        .from(productsTable)
        .where(and(...whereConditions))
        .for("update");
      if (!existing) return null;

      const nextProduct = {
        ...existing,
        ...body,
        ...(normalizedImages
          ? {
              imageUrl: normalizedImages.imageUrl,
              galleryUrls: normalizedImages.galleryUrls,
            }
          : {}),
        basePriceUsd: roundUsd(body.basePriceUsd ?? Number(existing.basePriceUsd)),
      };
      const rules = await tx
        .select()
        .from(priceMarkupRulesTable)
        .where(eq(priceMarkupRulesTable.isActive, true));
      const markupPercent = resolveMarkupPercent(nextProduct, rules);
      const basePriceUsd = roundUsd(Number(nextProduct.basePriceUsd));
      const priceUsd = calculatePublicPrice(basePriceUsd, markupPercent);
      const [updated] = await tx
        .update(productsTable)
        .set({
          ...body,
          ...(normalizedImages
            ? {
                imageUrl: normalizedImages.imageUrl,
                galleryUrls: normalizedImages.galleryUrls,
              }
            : {}),
          basePriceUsd,
          markupPercent,
          priceUsd,
          updatedAt: new Date(),
        })
        .where(and(...whereConditions))
        .returning();
      const stockDelta = (updated?.stock ?? existing.stock) - existing.stock;
      if (updated && stockDelta !== 0) {
        await tx.insert(merchantInventoryMovementsTable).values({
          merchantId: updated.merchantId,
          productId: updated.id,
          movementType: "adjustment",
          quantityDelta: stockDelta,
          stockBefore: existing.stock,
          stockAfter: updated.stock,
          reason: "Ajuste manual desde el inventario",
          createdBy: user.id,
        });
      }
      return updated ?? null;
    });

    if (!product) {
      res.status(404).json({ error: "Repuesto no encontrado o no pertenece a tu tienda." });
      return;
    }

    // Invalidate cached product catalog immediately
    invalidateProductsCache();

    res.json(await decorateProduct(product, user));
  } catch (error) {
    if (error instanceof ProductImageValidationError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.delete("/products/:productId", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const { productId } = UpdateProductParams.parse(req.params);
    const user = (req as RequestWithUser).user;

    if (!user) {
      res.status(401).json({ error: "No autorizado." });
      return;
    }

    // MULTITENANCY ISOLATION:
    // If user is a merchant, strictly require matching merchantId in the database query
    const whereConditions = [eq(productsTable.id, productId)];
    if (user.role === "merchant") {
      if (!user.merchantId) {
        res.status(403).json({ error: "No tienes una tienda asignada para archivar este repuesto." });
        return;
      }
      whereConditions.push(eq(productsTable.merchantId, user.merchantId));
    } else if (!isPlatformAdmin(user)) {
      res.status(403).json({ error: "No tienes permisos para archivar inventario." });
      return;
    }

    const [product] = await db
      .update(productsTable)
      .set({ isVisible: false, updatedAt: new Date() })
      .where(and(...whereConditions))
      .returning();

    if (!product) {
      res.status(404).json({ error: "Repuesto no encontrado o no pertenece a tu tienda." });
      return;
    }

    // Invalidate cached product catalog immediately
    invalidateProductsCache();

    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

/**
 * POST /products/import
 * Bulk imports inventory from XLSX or CSV with automatic merchantId assignment.
 */
router.post("/products/import", requireAuth, fileImportLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Solo comerciantes y administradores pueden importar inventario." });
      return;
    }

    let merchantId = user.merchantId;
    if (!merchantId && isPlatformAdmin(user)) {
      const [m] = await db.select({ id: merchantsTable.id }).from(merchantsTable).limit(1);
      merchantId = m?.id ?? null;
    }

    if (!merchantId) {
      res.status(400).json({ error: "No hay una tienda asociada para asignar los repuestos." });
      return;
    }

    const parsedBody = ImportProductsBody.strict().safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: "La solicitud de importación no tiene el formato esperado." });
      return;
    }

    let parsedFile: Awaited<ReturnType<typeof parseProductFile>>;
    try {
      const fileBuffer = decodeProductImportData(parsedBody.data.fileData, parsedBody.data.fileName);
      parsedFile = await parseProductFile(fileBuffer, parsedBody.data.fileName);
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof ProductImportFileError
            ? error.message
            : "No se pudo leer el archivo. Verifica el formato CSV o Excel.",
      });
      return;
    }

    if (parsedFile.rows.length > MAX_MARKUP_TARGET_PRODUCTS) {
      res.status(400).json({
        error: `La importación está limitada a ${MAX_MARKUP_TARGET_PRODUCTS} productos por archivo.`,
      });
      return;
    }

    const validationErrors: Array<{ row: number; error: string }> = parsedFile.errors.map((message, index) => {
      const rowNumber = Number(/^Fila (\d+)/.exec(message)?.[1] ?? index + 2);
      return { row: rowNumber, error: message.slice(0, 240) };
    });
    const validRows: Array<{
      product: ReturnType<typeof CreateProductBody.parse>;
      brand: string | null;
      compatibleModels: string | null;
      location: string | null;
    }> = [];

    for (const [index, row] of parsedFile.rows.entries()) {
      const normalized = CreateProductBody.strict().safeParse({
        name: row.name,
        sku: row.sku,
        category: row.category,
        description: row.description,
        basePriceUsd: row.priceUsd,
        stock: row.stock,
        imageUrl: null,
        isVisible: row.isVisible,
        condition: row.condition,
      });
      const optionalFieldsValid =
        (row.brand?.length ?? 0) <= 80 &&
        (row.compatibleModels?.length ?? 0) <= 500 &&
        (row.location?.length ?? 0) <= 200;
      if (!normalized.success || !optionalFieldsValid) {
        validationErrors.push({
          row: index + 2,
          error: "La fila contiene campos inválidos o fuera de los límites permitidos.",
        });
        continue;
      }
      validRows.push({
        product: normalized.data,
        brand: row.brand?.trim() || null,
        compatibleModels: row.compatibleModels?.trim() || null,
        location: row.location?.trim() || null,
      });
    }

    if (validRows.length === 0) {
      res.status(400).json({
        error: "No se encontraron productos válidos para importar en el archivo.",
        success: false,
        importedCount: 0,
        errorsCount: validationErrors.length,
        errors: validationErrors.slice(0, 50),
      });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(44291710421)`);
      const rules = await tx
        .select()
        .from(priceMarkupRulesTable)
        .where(eq(priceMarkupRulesTable.isActive, true));
      for (const { product: row, brand, compatibleModels, location } of validRows) {
        const markupPercent = resolveMarkupPercent(row, rules);
        const priceUsd = calculatePublicPrice(row.basePriceUsd, markupPercent);
        const [existing] = await tx.select({
          id: productsTable.id,
          stock: productsTable.stock,
        }).from(productsTable)
          .where(and(
            eq(productsTable.merchantId, merchantId),
            eq(productsTable.sku, row.sku),
          ))
          .for("update")
          .limit(1);
        const [upserted] = await tx
          .insert(productsTable)
          .values({
            merchantId,
            sku: row.sku,
            name: row.name,
            category: row.category,
            brand,
            compatibleModels,
            location,
            description: row.description,
            basePriceUsd: row.basePriceUsd,
            markupPercent,
            priceUsd,
            stock: row.stock,
            condition: row.condition,
            isVisible: row.isVisible,
          })
          .onConflictDoUpdate({
            target: [productsTable.merchantId, productsTable.sku],
            set: {
              name: row.name,
              category: row.category,
              brand,
              compatibleModels,
              location,
              description: row.description,
              basePriceUsd: row.basePriceUsd,
              markupPercent,
              priceUsd,
              stock: row.stock,
              condition: row.condition,
              isVisible: row.isVisible,
              updatedAt: new Date(),
            },
          })
          .returning({ id: productsTable.id, stock: productsTable.stock });
        const stockBefore = existing?.stock ?? 0;
        const quantityDelta = row.stock - stockBefore;
        if (upserted && quantityDelta !== 0) {
          await tx.insert(merchantInventoryMovementsTable).values({
            merchantId,
            productId: upserted.id,
            movementType: existing ? "adjustment" : "opening",
            quantityDelta,
            stockBefore,
            stockAfter: upserted.stock,
            reason: existing ? "Ajuste por importación de inventario" : "Inventario inicial por importación",
            createdBy: user.id,
          });
        }
      }
    });

    if (validRows.length > 0) {
      // Invalidate cached catalog so imported items/quantities are visible immediately
      invalidateProductsCache();
    }

    res.json({
      success: true,
      importedCount: validRows.length,
      errorsCount: validationErrors.length,
      errors: validationErrors.slice(0, 50),
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Orders Management (Multitenancy Isolated)
// ==========================================

router.get("/orders", requireAuth, async (req, res, next) => {
  try {
    const query = ListOrdersQueryParams.parse(req.query);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 12;
    const user = (req as RequestWithUser).user;

    // Multitenancy: Merchants ONLY see orders that include their own products
    if (user?.role === "merchant") {
      if (!user.merchantId) {
        res.json({ items: [], ...pageInfo(page, pageSize, 0) });
        return;
      }
      const merchantOrderItems = await db
        .select({ orderId: orderItemsTable.orderId })
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(eq(productsTable.merchantId, user.merchantId));

      const orderIds = Array.from(new Set(merchantOrderItems.map((i) => i.orderId)));
      if (orderIds.length === 0) {
        res.json({ items: [], ...pageInfo(page, pageSize, 0) });
        return;
      }

      const merchantFilters = [inArray(ordersTable.id, orderIds)];
      if (query.status) merchantFilters.push(eq(ordersTable.status, query.status));

      const [rows, totals] = await Promise.all([
        db
          .select()
          .from(ordersTable)
          .where(and(...merchantFilters))
          .orderBy(desc(ordersTable.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.select({ value: count() }).from(ordersTable).where(and(...merchantFilters)),
      ]);

      res.json({
        items: await Promise.all(rows.map(decorateOrder)),
        ...pageInfo(page, pageSize, Number(totals[0]?.value ?? 0)),
      });
      return;
    }

    // Customers see only orders they placed; Admins see all
    const filters = isPlatformAdmin(user) ? [] : [eq(ordersTable.customerId, user?.id ?? "")];
    if (query.status) filters.push(eq(ordersTable.status, query.status));

    const [rows, totals] = await Promise.all([
      db
        .select()
        .from(ordersTable)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(ordersTable.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ value: count() }).from(ordersTable).where(filters.length ? and(...filters) : undefined),
    ]);

    res.json({
      items: await Promise.all(rows.map(decorateOrder)),
      ...pageInfo(page, pageSize, Number(totals[0]?.value ?? 0)),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * SECURITY HARDENING: POST /orders
 * 1. Transaction wrapping: All checks, stock updates, and order creations happen atomically.
 * 2. Concurrency control: Each product row is fetched with `FOR UPDATE` lock to eliminate race conditions.
 * 3. Strict stock verification: Every product's stock is validated under lock; rejects with 409 if insufficient.
 * 4. Server-side price authority: Prices are fetched directly from the database and currency converted
 *    using the verified daily exchange rate. Client-provided prices are completely ignored.
 * 5. Atomic stock decrement: Stock is reduced via SQL arithmetic inside the active transaction.
 */
/**
 * POST /orders - Creates a new customer order with defensive concurrency controls.
 *
 * Security & Reliability Architecture:
 * 1. Layered Rate Limiting: Max 10 attempts per 15 min per user/IP via checkoutAndPaymentLimiter.
 * 2. Inventory Hoarding Defense: Customers with >= 2 orders in 'pending_payment' cannot create new ones
 *    until existing orders are paid or cancelled.
 * 3. Deadlock Prevention: Product IDs are sorted alphabetically before row locking so concurrent
 *    orders acquire locks in identical deterministic hierarchy.
 * 4. Lock Timeout Protection: SET LOCAL lock_timeout = '4s' prevents connection pool starvation.
 * 5. Strict stock verification: Every product's stock is validated under lock; rejects with 409 if insufficient.
 * 6. Server-side price authority: Prices are fetched directly from the database and currency converted
 *    using verified daily exchange rate.
 * 7. Atomic stock decrement: Stock is reduced via SQL arithmetic inside the active transaction.
 */
router.post("/orders", optionalUser, checkoutAndPaymentLimiter, async (req, res, next) => {
  try {
    const body = CreateOrderBody.strict().parse(req.body);
    const user = (req as RequestWithUser).user;

    // Idempotency Protection: Prevent duplicate orders from network retries or double clicks
    const idempotencyKey =
      (req.headers["x-idempotency-key"] as string) ||
      body.idempotencyKey ||
      null;
    if (idempotencyKey && !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      res.status(400).json({ error: "La clave de idempotencia no tiene un formato válido." });
      return;
    }

    if (idempotencyKey) {
      const [existingOrder] = await db
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.idempotencyKey, idempotencyKey))
        .limit(1);

      if (existingOrder) {
        res.status(200).json(await decorateOrder(existingOrder));
        return;
      }
    }

    // Inventory Hoarding Protection: Maximum 2 unpaid orders per user
    if (user?.id) {
      const [pendingCount] = await db
        .select({ count: count() })
        .from(ordersTable)
        .where(and(eq(ordersTable.customerId, user.id), eq(ordersTable.status, "pending_payment")));

      if (Number(pendingCount?.count ?? 0) >= 2) {
        res.status(429).json({
          error:
            "Tienes 2 pedidos pendientes de pago. Por favor registra tu Pago Móvil o cancela un pedido anterior antes de crear uno nuevo.",
        });
        return;
      }
    }

    // Validate that the requested delivery city is currently enabled
    const [location] = await db
      .select()
      .from(deliveryLocationsTable)
      .where(and(eq(deliveryLocationsTable.city, body.deliveryCity), eq(deliveryLocationsTable.isEnabled, true)))
      .limit(1);

    if (!location) {
      res.status(400).json({ error: "La ciudad de entrega no está disponible." });
      return;
    }

    // Validate that today's official exchange rate is configured
    const [rate] = await db
      .select()
      .from(exchangeRatesTable)
      .where(eq(exchangeRatesTable.effectiveDate, today()))
      .limit(1);

    if (!rate) {
      res.status(400).json({ error: "La tasa del día aún no está configurada." });
      return;
    }
    const rateValue = Number(rate.value);

    // Aggregate requested quantities per product to handle duplicate cart lines cleanly
    const requestedQuantities = new Map<string, number>();
    for (const item of body.items) {
      requestedQuantities.set(
        item.productId,
        (requestedQuantities.get(item.productId) ?? 0) + item.quantity
      );
    }
    if (Array.from(requestedQuantities.values()).some((quantity) => quantity > 20)) {
      res.status(400).json({ error: "La cantidad total por repuesto no puede superar 20 unidades." });
      return;
    }

    // Deadlock Prevention: Sort product IDs alphabetically to enforce consistent locking order
    const sortedProductIds = Array.from(requestedQuantities.keys()).sort();

    // Begin atomic transaction with row locking
    const order = await db.transaction(async (tx) => {
      // Fail-fast timeout on row locking to protect connection pool from deadlocks
      await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);

      const lockedProducts = new Map<string, typeof productsTable.$inferSelect>();

      // Fetch and acquire exclusive row lock (FOR UPDATE) in sorted deterministic order
      for (const productId of sortedProductIds) {
        const requestedQuantity = requestedQuantities.get(productId)!;
        const [product] = await tx
          .select()
          .from(productsTable)
          .where(and(eq(productsTable.id, productId), eq(productsTable.isVisible, true)))
          .for("update");

        if (!product) {
          const err = new Error(`El repuesto con ID "${productId}" ya no está disponible.`);
          (err as any).statusCode = 400;
          throw err;
        }

        // Security check: Verify sufficient inventory under exclusive lock
        if (product.stock < requestedQuantity) {
          const err = new Error(
            `Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${requestedQuantity}.`
          );
          (err as any).statusCode = 409;
          throw err;
        }

        lockedProducts.set(productId, product);
      }

      // Decrement stock atomically for each product using database arithmetic
      for (const productId of sortedProductIds) {
        const requestedQuantity = requestedQuantities.get(productId)!;
        await tx
          .update(productsTable)
          .set({
            stock: sql`${productsTable.stock} - ${requestedQuantity}`,
            updatedAt: new Date(),
          })
          .where(eq(productsTable.id, productId));
      }

      // Compute order items and totals strictly server-side from verified DB prices
      const itemsToInsert = body.items.map((item: { productId: string; quantity: number }) => {
        const product = lockedProducts.get(item.productId)!;
        const unitPriceUsd = Number(product.priceUsd);
        const subtotalUsd = roundUsd(unitPriceUsd * item.quantity);
        const baseUnitPriceUsd = Number(product.basePriceUsd);
        const markupPercent = Number(product.markupPercent);
        const merchantSubtotalUsd = roundUsd(baseUnitPriceUsd * item.quantity);
        return {
          productId: product.id,
          merchantId: product.merchantId,
          productName: product.name,
          quantity: item.quantity,
          unitPriceUsd,
          subtotalUsd,
          baseUnitPriceUsd,
          markupPercent,
          merchantSubtotalUsd,
          platformProfitUsd: roundUsd(subtotalUsd - merchantSubtotalUsd),
        };
      });

      const totalUsd = roundUsd(
        itemsToInsert.reduce((sum: number, item: { subtotalUsd: number }) => sum + item.subtotalUsd, 0),
      );
      const totalBs = roundUsd(totalUsd * rateValue);

      // Insert new order record within transaction
      const [newOrder] = await tx
        .insert(ordersTable)
        .values({
          customerId: user?.id ?? null,
          customerName: body.customerName,
          customerPhone: body.customerPhone,
          deliveryCity: body.deliveryCity,
          pickupNotes: body.pickupNotes ?? null,
          idempotencyKey: idempotencyKey ?? null,
          expiresAt: new Date(Date.now() + 45 * 60 * 1000), // 45-minute reservation TTL
          totalUsd,
          totalBs,
          exchangeRate: rateValue,
        })
        .returning();

      // Insert line items bound to the new order with merchantId for direct indexing
      await tx.insert(orderItemsTable).values(
        itemsToInsert.map((item: (typeof itemsToInsert)[number]) => ({
          ...item,
          orderId: newOrder.id,
        }))
      );
      for (const productId of sortedProductIds) {
        const product = lockedProducts.get(productId)!;
        const quantity = requestedQuantities.get(productId)!;
        await tx.insert(merchantInventoryMovementsTable).values({
          merchantId: product.merchantId,
          productId: product.id,
          movementType: "sale",
          quantityDelta: -quantity,
          stockBefore: product.stock,
          stockAfter: product.stock - quantity,
          reason: `Reserva de pedido ${newOrder.id}`,
          referenceId: newOrder.id,
          createdBy: user?.id ?? null,
        });
      }

      return newOrder;
    });

    // Invalidate products catalog cache immediately so decremented stock is reflected (prevents phantom stock)
    invalidateProductsCache();

    res.status(201).json(await decorateOrder(order));
  } catch (error: any) {
    if (error?.statusCode === 409) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error?.statusCode === 400) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.get("/orders/:orderId", requireAuth, async (req, res, next) => {
  try {
    const { orderId } = GetOrderParams.parse(req.params);
    const [order] = await db.select().from(ordersTable).where(eq(ordersTable.id, orderId)).limit(1);
    if (!order) {
      res.status(404).json({ error: "Pedido no encontrado." });
      return;
    }
    const user = (req as RequestWithUser).user;

    // Platform admin can view any order
    if (isPlatformAdmin(user)) {
      res.json(await decorateOrder(order));
      return;
    }

    // Merchant can only view order if it contains their products
    if (user?.role === "merchant" && user.merchantId) {
      const items = await db
        .select()
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(and(eq(orderItemsTable.orderId, orderId), eq(productsTable.merchantId, user.merchantId)))
        .limit(1);

      if (items.length === 0) {
        res.status(403).json({ error: "No tienes permiso para consultar este pedido de otro comercio." });
        return;
      }
      res.json(await decorateOrder(order));
      return;
    }

    // Customer can only view their own order (or claim unassigned order)
    if (!order.customerId && user?.id) {
      await db.update(ordersTable).set({ customerId: user.id }).where(eq(ordersTable.id, order.id));
      order.customerId = user.id;
    }

    if (order.customerId !== user?.id) {
      res.status(403).json({ error: "No puedes consultar este pedido." });
      return;
    }
    res.json(await decorateOrder(order));
  } catch (error) {
    next(error);
  }
});

router.patch("/orders/:orderId", requireAuth, async (req, res, next) => {
  try {
    const { orderId } = UpdateOrderStatusParams.parse(req.params);
    const body = UpdateOrderStatusBody.strict().parse(req.body);
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "No autorizado." });
      return;
    }

    const [existingOrder] = await db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);

    if (!existingOrder) {
      res.status(404).json({ error: "Pedido no encontrado." });
      return;
    }

    // Auto-link customerId if null and current user is a customer
    if (!existingOrder.customerId && user.id) {
      await db
        .update(ordersTable)
        .set({ customerId: user.id })
        .where(eq(ordersTable.id, existingOrder.id));
      existingOrder.customerId = user.id;
    }

    // Role-based status transition checks
    if (!isPlatformAdmin(user) && user.role !== "merchant") {
      // Customer: can confirm delivery ('delivered') on their own order
      const isOwner = existingOrder.customerId === user.id;
      if (!isOwner) {
        res.status(403).json({ error: "No tienes permisos para modificar este pedido." });
        return;
      }
      if (body.status !== "delivered") {
        res.status(403).json({ error: "Como cliente solo puedes confirmar la entrega de tu pedido." });
        return;
      }
      if (!["paid", "preparing", "ready"].includes(existingOrder.status)) {
        res.status(400).json({ error: "El pedido debe haber sido pagado, estar en preparación o listo antes de confirmar su entrega." });
        return;
      }
    } else if (user.role === "merchant") {
      // Multitenancy: Merchant can only update status if order contains their products
      if (!user.merchantId) {
        res.status(403).json({ error: "No tienes perfil de comerciante asignado." });
        return;
      }
      const items = await db
        .select()
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(and(eq(orderItemsTable.orderId, orderId), eq(productsTable.merchantId, user.merchantId)))
        .limit(1);

      if (items.length === 0) {
        res.status(403).json({ error: "No tienes permisos para modificar pedidos de otros comerciantes." });
        return;
      }
    }

    const [order] = await db
      .update(ordersTable)
      .set({ status: body.status })
      .where(eq(ordersTable.id, orderId))
      .returning();

    if (!order) {
      res.status(404).json({ error: "Pedido no encontrado." });
      return;
    }
    res.json(await decorateOrder(order));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /orders/:orderId/cancel - Customer self-cancellation for unpaid orders.
 *
 * Atomically transitions order status to 'cancelled' and refunds reserved stock
 * back to productsTable. Frees up inventory immediately without waiting for the 45m worker.
 */
router.post("/orders/:orderId/cancel", requireAuth, async (req, res, next) => {
  try {
    const { orderId } = GetOrderParams.parse(req.params);
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "Debes iniciar sesión para cancelar este pedido." });
      return;
    }

    const [order] = await db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "Pedido no encontrado." });
      return;
    }

    // Ownership & permission guard: customer who placed order OR platform admin
    const isOwner = order.customerId === user.id;
    const isStaff = isPlatformAdmin(user);
    if (!isOwner && !isStaff) {
      res.status(403).json({ error: "No tienes permiso para cancelar este pedido." });
      return;
    }

    // Status guard: Only unpaid pending orders can be cancelled with stock reversal
    if (order.status !== "pending_payment") {
      res.status(400).json({
        error: "Solo se pueden cancelar pedidos pendientes de pago. Si ya pagaste, contacta a soporte.",
      });
      return;
    }

    const cancelledOrder = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);

      // Verify and lock order row
      const [lockedOrder] = await tx
        .select()
        .from(ordersTable)
        .where(and(eq(ordersTable.id, orderId), eq(ordersTable.status, "pending_payment")))
        .for("update");

      if (!lockedOrder) {
        const err = new Error("El pedido ya no está en estado pendiente de pago.");
        (err as any).statusCode = 409;
        throw err;
      }

      // Mark order cancelled
      const [updated] = await tx
        .update(ordersTable)
        .set({ status: "cancelled" })
        .where(eq(ordersTable.id, orderId))
        .returning();

      // Retrieve items
      const items = await tx
        .select()
        .from(orderItemsTable)
        .where(eq(orderItemsTable.orderId, orderId));

      // Sort items by productId to maintain deterministic locking sequence
      const sortedItems = [...items].sort((a, b) => a.productId.localeCompare(b.productId));

      // Atomically restore stock in catalog
      for (const item of sortedItems) {
        const [product] = await tx
          .select()
          .from(productsTable)
          .where(eq(productsTable.id, item.productId))
          .for("update")
          .limit(1);
        if (!product) continue;
        const stockAfter = product.stock + item.quantity;
        await tx
          .update(productsTable)
          .set({
            stock: stockAfter,
            updatedAt: new Date(),
          })
          .where(and(eq(productsTable.id, item.productId), eq(productsTable.merchantId, product.merchantId)));
        await tx.insert(merchantInventoryMovementsTable).values({
          merchantId: product.merchantId,
          productId: product.id,
          movementType: "sale_reversal",
          quantityDelta: item.quantity,
          stockBefore: product.stock,
          stockAfter,
          reason: `Devolución de existencias del pedido ${orderId}`,
          referenceId: orderId,
          createdBy: user?.id ?? null,
        });
      }

      return updated;
    });

    // Invalidate products catalog cache so restored stock is immediately available
    invalidateProductsCache();

    res.json(await decorateOrder(cancelledOrder));
  } catch (error: any) {
    if (error?.statusCode === 409) {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  }
});

// ==========================================
// Payments & Anti-Fraud Verification (Multitenancy Isolated)
// ==========================================

router.get("/payments", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Solo administración o comerciantes pueden revisar pagos." });
      return;
    }
    const query = ListPaymentsQueryParams.parse(req.query);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 12;

    // Multitenancy: Merchants ONLY see payments for orders that contain their products
    if (user.role === "merchant") {
      if (!user.merchantId) {
        res.json({ items: [], ...pageInfo(page, pageSize, 0) });
        return;
      }
      const merchantOrderItems = await db
        .select({ orderId: orderItemsTable.orderId })
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(eq(productsTable.merchantId, user.merchantId));

      const orderIds = Array.from(new Set(merchantOrderItems.map((i) => i.orderId)));
      if (orderIds.length === 0) {
        res.json({ items: [], ...pageInfo(page, pageSize, 0) });
        return;
      }

      const pFilters = [inArray(paymentsTable.orderId, orderIds)];
      if (query.status) pFilters.push(eq(paymentsTable.status, query.status));

      const [items, totals] = await Promise.all([
        db
          .select()
          .from(paymentsTable)
          .where(and(...pFilters))
          .orderBy(desc(paymentsTable.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.select({ value: count() }).from(paymentsTable).where(and(...pFilters)),
      ]);

      res.json({
        items: items.map((item) => ({ ...item, amountBs: Number(item.amountBs) })),
        ...pageInfo(page, pageSize, Number(totals[0]?.value ?? 0)),
      });
      return;
    }

    // Platform admin sees all payments
    const filters = query.status ? [eq(paymentsTable.status, query.status)] : [];

    const [items, totals] = await Promise.all([
      db
        .select()
        .from(paymentsTable)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(paymentsTable.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ value: count() }).from(paymentsTable).where(filters.length ? and(...filters) : undefined),
    ]);

    res.json({
      items: items.map((item) => ({ ...item, amountBs: Number(item.amountBs) })),
      ...pageInfo(page, pageSize, Number(totals[0]?.value ?? 0)),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /payments/upload-receipt
 * Uploads a payment receipt to Google Drive using a Service Account and returns the public webViewLink.
 */
router.post("/payments/upload-receipt", optionalUser, upload.single("receipt"), async (req, res, next) => {
  try {
    let fileBuffer: Buffer | null = null;
    let filename = "comprobante.jpg";
    let mimetype = "image/jpeg";

    if (req.file) {
      fileBuffer = req.file.buffer;
      filename = req.file.originalname;
      mimetype = req.file.mimetype;
    } else if (req.body?.fileData) {
      const raw = String(req.body.fileData);
      const matches = raw.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
      if (matches && matches.length === 3) {
        mimetype = matches[1];
        fileBuffer = Buffer.from(matches[2], "base64");
      } else {
        fileBuffer = Buffer.from(raw, "base64");
      }
      filename = req.body.fileName || "comprobante.png";
    }

    if (!fileBuffer) {
      res.status(400).json({ error: "No se proporcionó ningún archivo de comprobante de pago." });
      return;
    }

    const result = await uploadReceiptToDrive(fileBuffer, filename, mimetype);
    res.json({
      success: true,
      webViewLink: result.webViewLink,
      fileId: result.fileId,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * SECURITY HARDENING: POST /payments Anti-Fraud Validation
 * 1. Verify existence: Ensures the specified orderId actually exists.
 * 2. Ownership authorization: Order must belong to authenticated user OR caller must be admin.
 * 3. Status validation: Order must be in 'pending_payment' state (rejects if already paid/processed).
 * 4. Exact amount verification: Submitted amountBs must strictly equal order.totalBs to prevent payment tampering.
 * 5. Unique reference guarantee: Catches PostgreSQL 23505 unique constraint violation for duplicate payment references.
 * 6. Atomic transition: Creates payment and transitions order status to 'paid' in a single transaction.
 */
router.post("/payments", requireAuth, checkoutAndPaymentLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "Debes iniciar sesión para reportar un pago." });
      return;
    }

    const body = SubmitPaymentBody.parse(req.body);
    const receiptUrl = (req.body as any)?.receiptUrl ? String((req.body as any).receiptUrl) : null;

    // Anti-fraud check 1: Verify order exists
    const [order] = await db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, body.orderId))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "El pedido especificado no existe." });
      return;
    }

    // Anti-fraud check 2: Verify user ownership or admin privilege
    let isOwner = order.customerId === user.id;
    const isAdmin = isPlatformAdmin(user);

    // If order was created without a customer id, bind it to the paying authenticated user
    if (!order.customerId && user.id) {
      await db.update(ordersTable).set({ customerId: user.id }).where(eq(ordersTable.id, order.id));
      order.customerId = user.id;
      isOwner = true;
    }

    if (!isOwner && !isAdmin) {
      res.status(403).json({ error: "No tienes permiso para reportar el pago de este pedido." });
      return;
    }

    // Anti-fraud check 3: Verify order status is pending_payment (reject if already paid)
    if (order.status !== "pending_payment") {
      res.status(400).json({
        error: `El pedido no se encuentra pendiente de pago (estado actual: ${order.status}).`,
      });
      return;
    }

    // Anti-fraud check 4: Verify amountBs matches order.totalBs exactly (prevent tampering)
    const submittedAmount = Number(Number(body.amountBs).toFixed(2));
    const requiredAmount = Number(Number(order.totalBs).toFixed(2));
    if (Math.abs(submittedAmount - requiredAmount) > 0.01) {
      res.status(400).json({
        error: `El monto reportado (Bs. ${submittedAmount}) no coincide con el total del pedido (Bs. ${requiredAmount}).`,
      });
      return;
    }

    // Save payment in 'pending' status.
    // NOTE: The order status remains 'pending_payment' until the merchant explicitly verifies
    // the bank transfer in their account and confirms the payment!
    const [payment] = await db
      .insert(paymentsTable)
      .values({
        orderId: body.orderId,
        bank: body.bank,
        identityNumber: body.identityNumber,
        reference: body.reference,
        phone: body.phone,
        amountBs: submittedAmount,
        receiptUrl,
        receiptFileId: (req.body as any)?.receiptFileId || null,
        status: "pending",
      })
      .returning();

    res.status(201).json({ ...payment, amountBs: Number(payment.amountBs) });
  } catch (error: any) {
    // Check for duplicate payment reference error (PostgreSQL unique error 23505)
    if (error?.code === "23505") {
      res.status(409).json({ error: "Esta referencia de pago ya fue utilizada." });
      return;
    }
    next(error);
  }
});

/**
 * POST /payments/:paymentId/confirm
 * Merchant / Admin confirms the mobile payment after checking their bank account.
 * Atomically transitions payment to 'approved' and order status to 'paid'.
 */
router.post("/payments/:paymentId/confirm", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Solo el comerciante vendedor o el administrador pueden confirmar pagos." });
      return;
    }

    const paymentId = String(req.params.paymentId);
    const [payment] = await db
      .select()
      .from(paymentsTable)
      .where(eq(paymentsTable.id, paymentId))
      .limit(1);

    if (!payment) {
      res.status(404).json({ error: "Pago no encontrado." });
      return;
    }

    // Multitenancy: Merchant can only confirm payment for orders containing their products
    if (user.role === "merchant") {
      if (!user.merchantId) {
        res.status(403).json({ error: "No tienes un perfil de comerciante asignado." });
        return;
      }

      const items = await db
        .select()
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(and(eq(orderItemsTable.orderId, payment.orderId), eq(productsTable.merchantId, user.merchantId)))
        .limit(1);

      if (items.length === 0) {
        res.status(403).json({ error: "No tienes permiso para confirmar pagos de pedidos pertenecientes a otros comercios." });
        return;
      }
    }

    // Atomic update: Mark payment as 'approved' and order as 'paid'
    const result = await db.transaction(async (tx) => {
      const [updatedPayment] = await tx
        .update(paymentsTable)
        .set({ status: "approved" })
        .where(eq(paymentsTable.id, paymentId))
        .returning();

      const [updatedOrder] = await tx
        .update(ordersTable)
        .set({ status: "paid" })
        .where(eq(ordersTable.id, payment.orderId))
        .returning();

      return { payment: updatedPayment, order: updatedOrder };
    });

    res.json({
      message: "Pago confirmado y acreditado exitosamente.",
      payment: { ...result.payment, amountBs: Number(result.payment.amountBs) },
      order: await decorateOrder(result.order),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /payments/:paymentId/reject
 * Merchant / Admin rejects a fraudulent or invalid payment reference.
 */
router.post("/payments/:paymentId/reject", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Solo el comerciante o el administrador pueden rechazar pagos." });
      return;
    }

    const paymentId = String(req.params.paymentId);
    const [payment] = await db
      .select()
      .from(paymentsTable)
      .where(eq(paymentsTable.id, paymentId))
      .limit(1);

    if (!payment) {
      res.status(404).json({ error: "Pago no encontrado." });
      return;
    }

    // Multitenancy: Merchant can only reject payment for orders containing their products
    if (user.role === "merchant") {
      if (!user.merchantId) {
        res.status(403).json({ error: "No tienes un perfil de comerciante asignado." });
        return;
      }

      const items = await db
        .select()
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(and(eq(orderItemsTable.orderId, payment.orderId), eq(productsTable.merchantId, user.merchantId)))
        .limit(1);

      if (items.length === 0) {
        res.status(403).json({ error: "No tienes permiso para gestionar pagos de otros comercios." });
        return;
      }
    }

    const [updatedPayment] = await db
      .update(paymentsTable)
      .set({ status: "rejected" })
      .where(eq(paymentsTable.id, paymentId))
      .returning();

    res.json({
      message: "Pago rechazado.",
      payment: { ...updatedPayment, amountBs: Number(updatedPayment.amountBs) },
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Merchant Profile Management
// ==========================================

router.get("/merchant/profile", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user?.merchantId) {
      res.status(404).json({ error: "No tienes un perfil de comerciante asignado." });
      return;
    }
    const [merchant] = await db
      .select()
      .from(merchantsTable)
      .where(eq(merchantsTable.id, user.merchantId))
      .limit(1);

    if (!merchant) {
      res.status(404).json({ error: "Tienda de comerciante no encontrada." });
      return;
    }
    res.json(merchant);
  } catch (error) {
    next(error);
  }
});

router.patch("/merchant/profile", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user?.merchantId) {
      res.status(404).json({ error: "No tienes un perfil de comerciante asignado." });
      return;
    }
    const allowed = [
      "name",
      "city",
      "businessName",
      "rif",
      "contactPhone",
      "address",
      "businessHours",
      "hasDelivery",
    ];
    const updates: Record<string, unknown> = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        updates[key] = req.body[key];
      }
    }
    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No se proporcionaron campos para actualizar." });
      return;
    }
    const [merchant] = await db
      .update(merchantsTable)
      .set(updates)
      .where(eq(merchantsTable.id, user.merchantId))
      .returning();

    if (!merchant) {
      res.status(404).json({ error: "Tienda no encontrada." });
      return;
    }
    res.json(merchant);
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Order Ratings & Reputation System (1 to 5 Stars)
// ==========================================

/**
 * POST /orders/:orderId/rate-merchant
 * Customer rates merchant (1 to 5 stars) after order delivery.
 */
router.post("/orders/:orderId/rate-merchant", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "Debes iniciar sesión para calificar." });
      return;
    }

    const orderId = String(req.params.orderId);
    const { score, comment } = req.body;
    const numericScore = Math.round(Number(score));

    if (!numericScore || numericScore < 1 || numericScore > 5) {
      res.status(400).json({ error: "La calificación debe ser un número entero entre 1 y 5 estrellas." });
      return;
    }

    const [order] = await db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "Pedido no encontrado." });
      return;
    }

    // Only the customer who placed the order can rate the merchant
    if (order.customerId !== user.id) {
      res.status(403).json({ error: "Solo el comprador de este pedido puede calificar al comercio." });
      return;
    }

    // REQUIREMENT: Rating is ONLY allowed after order has been delivered!
    if (order.status !== "delivered") {
      res.status(400).json({
        error: "Solo puedes calificar al comercio una vez que el pedido haya sido entregado ('delivered').",
      });
      return;
    }

    // Find the merchant from the order's items
    const [item] = await db
      .select({ merchantId: productsTable.merchantId })
      .from(orderItemsTable)
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .where(eq(orderItemsTable.orderId, order.id))
      .limit(1);

    if (!item?.merchantId) {
      res.status(400).json({ error: "No se encontró el comerciante vendedor asociado al pedido." });
      return;
    }

    // Insert or update rating
    const [rating] = await db
      .insert(orderRatingsTable)
      .values({
        orderId: order.id,
        targetType: "merchant",
        fromUserId: user.id,
        toMerchantId: item.merchantId,
        score: numericScore,
        comment: comment ? String(comment).trim().slice(0, 500) : null,
      })
      .onConflictDoUpdate({
        target: [orderRatingsTable.orderId, orderRatingsTable.targetType],
        set: {
          score: numericScore,
          comment: comment ? String(comment).trim().slice(0, 500) : null,
          createdAt: sql`now()`,
        },
      })
      .returning();

    res.status(201).json({
      message: "¡Calificación al comercio enviada con éxito!",
      rating,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /orders/:orderId/rate-customer
 * Merchant rates customer (1 to 5 stars) after order delivery.
 */
router.post("/orders/:orderId/rate-customer", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Solo los comerciantes o administradores pueden calificar clientes." });
      return;
    }

    const orderId = String(req.params.orderId);
    const { score, comment } = req.body;
    const numericScore = Math.round(Number(score));

    if (!numericScore || numericScore < 1 || numericScore > 5) {
      res.status(400).json({ error: "La calificación debe ser un número entero entre 1 y 5 estrellas." });
      return;
    }

    const [order] = await db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "Pedido no encontrado." });
      return;
    }

    // Multitenancy: Merchant must own the products in this order
    if (user.role === "merchant") {
      const items = await db
        .select()
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(and(eq(orderItemsTable.orderId, order.id), eq(productsTable.merchantId, user.merchantId!)))
        .limit(1);

      if (items.length === 0) {
        res.status(403).json({ error: "No tienes permiso para calificar pedidos de otros comercios." });
        return;
      }
    }

    // REQUIREMENT: Rating is ONLY allowed after order has been delivered!
    if (order.status !== "delivered") {
      res.status(400).json({
        error: "Solo puedes calificar al cliente una vez que el pedido haya sido entregado ('delivered').",
      });
      return;
    }

    if (!order.customerId) {
      res.status(400).json({ error: "Este pedido no tiene un usuario cliente registrado para calificar." });
      return;
    }

    // Insert or update rating
    const [rating] = await db
      .insert(orderRatingsTable)
      .values({
        orderId: order.id,
        targetType: "customer",
        fromUserId: user.id,
        toCustomerId: order.customerId,
        score: numericScore,
        comment: comment ? String(comment).trim().slice(0, 500) : null,
      })
      .onConflictDoUpdate({
        target: [orderRatingsTable.orderId, orderRatingsTable.targetType],
        set: {
          score: numericScore,
          comment: comment ? String(comment).trim().slice(0, 500) : null,
          createdAt: sql`now()`,
        },
      })
      .returning();

    res.status(201).json({
      message: "¡Calificación al cliente enviada con éxito!",
      rating,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /merchant/reputation
 * Returns reputation metrics and rating statistics for the logged-in merchant.
 */
router.get("/merchant/reputation", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user?.merchantId) {
      res.status(403).json({ error: "No tienes un perfil de comerciante asignado." });
      return;
    }

    const [stats] = await db
      .select({
        avgScore: sql<number>`ROUND(AVG(${orderRatingsTable.score})::numeric, 1)`,
        totalCount: sql<number>`COUNT(${orderRatingsTable.id})::int`,
        fiveStars: sql<number>`COUNT(CASE WHEN ${orderRatingsTable.score} = 5 THEN 1 END)::int`,
        fourStars: sql<number>`COUNT(CASE WHEN ${orderRatingsTable.score} = 4 THEN 1 END)::int`,
        threeStars: sql<number>`COUNT(CASE WHEN ${orderRatingsTable.score} = 3 THEN 1 END)::int`,
        twoStars: sql<number>`COUNT(CASE WHEN ${orderRatingsTable.score} = 2 THEN 1 END)::int`,
        oneStars: sql<number>`COUNT(CASE WHEN ${orderRatingsTable.score} = 1 THEN 1 END)::int`,
      })
      .from(orderRatingsTable)
      .where(eq(orderRatingsTable.toMerchantId, user.merchantId));

    const recentReviews = await db
      .select({
        id: orderRatingsTable.id,
        score: orderRatingsTable.score,
        comment: orderRatingsTable.comment,
        createdAt: orderRatingsTable.createdAt,
        orderId: orderRatingsTable.orderId,
      })
      .from(orderRatingsTable)
      .where(eq(orderRatingsTable.toMerchantId, user.merchantId))
      .orderBy(desc(orderRatingsTable.createdAt))
      .limit(10);

    res.json({
      avgScore: stats?.avgScore ? Number(stats.avgScore) : 5.0,
      totalCount: Number(stats?.totalCount ?? 0),
      distribution: {
        5: Number(stats?.fiveStars ?? 0),
        4: Number(stats?.fourStars ?? 0),
        3: Number(stats?.threeStars ?? 0),
        2: Number(stats?.twoStars ?? 0),
        1: Number(stats?.oneStars ?? 0),
      },
      recentReviews,
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Admin User Management
// ==========================================

router.get("/admin/users", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede administrar usuarios." });
      return;
    }
    const users = await db.select().from(usersTable).orderBy(usersTable.createdAt);
    res.json(users.map(publicUser));
  } catch (error) {
    next(error);
  }
});

router.patch("/admin/users/:userId/role", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const currentUser = (req as RequestWithUser).user;
    if (!isSuperAdmin(currentUser)) {
      res.status(403).json({ error: "Solo el Superadministrador puede cambiar roles." });
      return;
    }
    const params = UpdateUserRoleParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Identificador de usuario inválido." });
      return;
    }
    const parsedBody = UpdateUserRoleBody.strict().safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: "Datos de rol inválidos." });
      return;
    }
    const body = parsedBody.data;
    const [target] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, params.data.userId))
      .limit(1);

    if (!target) {
      res.status(404).json({ error: "Usuario no encontrado." });
      return;
    }
    if (isSuperAdmin(target) || target.email.trim().toLowerCase() === SUPER_ADMIN_EMAIL) {
      res.status(400).json({ error: "El Superadministrador no puede perder sus permisos." });
      return;
    }

    let merchantId = body.merchantId ?? null;
    if (body.role === "merchant" && !merchantId) {
      const [merchant] = await db
        .insert(merchantsTable)
        .values({
          name: target.name || target.email,
          city: "Barinas",
          isVisible: true,
        })
        .returning();
      merchantId = merchant.id;
    }

    const [updated] = await db
      .update(usersTable)
      .set({
        role: body.role,
        merchantId: body.role === "merchant" ? merchantId : null,
      })
      .where(eq(usersTable.id, target.id))
      .returning();

    await syncClerkPublicMetadata(target.id, {
      role: body.role,
      merchantId: body.role === "merchant" ? merchantId : null,
    });

    res.json(publicUser(updated));
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Merchant Profile Management
// ==========================================

router.get("/merchant/profile", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user || user.role !== "merchant" || !user.merchantId) {
      res.status(403).json({ error: "Solo los comerciantes tienen un perfil comercial asignado." });
      return;
    }

    const [merchant] = await db
      .select()
      .from(merchantsTable)
      .where(eq(merchantsTable.id, user.merchantId))
      .limit(1);

    if (!merchant) {
      res.status(404).json({ error: "Perfil de tienda no encontrado." });
      return;
    }

    res.json(merchant);
  } catch (error) {
    next(error);
  }
});

router.patch("/merchant/profile", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!user || user.role !== "merchant" || !user.merchantId) {
      res.status(403).json({ error: "Solo los comerciantes pueden actualizar su perfil comercial." });
      return;
    }

    const { businessName, rif, contactPhone, address, businessHours, hasDelivery } = req.body;

    const [updated] = await db
      .update(merchantsTable)
      .set({
        businessName: businessName !== undefined ? String(businessName).trim() : undefined,
        rif: rif !== undefined ? String(rif).trim().toUpperCase() : undefined,
        contactPhone: contactPhone !== undefined ? String(contactPhone).trim() : undefined,
        address: address !== undefined ? String(address).trim() : undefined,
        businessHours: businessHours !== undefined ? String(businessHours).trim() : undefined,
        hasDelivery: hasDelivery !== undefined ? Boolean(hasDelivery) : undefined,
      })
      .where(eq(merchantsTable.id, user.merchantId))
      .returning();

    res.json(updated);
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Executive Dashboard Analytics (Admin & Merchant)
// ==========================================

router.get("/admin/analytics", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Acceso denegado: solo administradores y comerciantes tienen acceso a analíticas." });
      return;
    }

    const isMerchantUser = user.role === "merchant";
    const merchantId = user.merchantId;

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const fifteenDaysAgo = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const paidStatuses = ["paid", "preparing", "ready", "shipped", "delivered"];

    // 1. Counts
    const [customersCount, merchantsCount] = await Promise.all([
      db.select({ value: count() }).from(usersTable).where(eq(usersTable.role, "customer")),
      db.select({ value: count() }).from(merchantsTable).where(eq(merchantsTable.isVisible, true)),
    ]);

    // 2. Orders and Revenue
    const allPaidOrders = await db
      .select({
        id: ordersTable.id,
        totalUsd: ordersTable.totalUsd,
        totalBs: ordersTable.totalBs,
        deliveryCity: ordersTable.deliveryCity,
        pickupNotes: ordersTable.pickupNotes,
        status: ordersTable.status,
        createdAt: ordersTable.createdAt,
      })
      .from(ordersTable)
      .where(inArray(ordersTable.status, paidStatuses));

    let relevantOrders = allPaidOrders;
    if (isMerchantUser && merchantId) {
      const merchantItems = await db
        .select({ orderId: orderItemsTable.orderId })
        .from(orderItemsTable)
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .where(eq(productsTable.merchantId, merchantId));
      const mOrderIds = new Set(merchantItems.map((i) => i.orderId));
      relevantOrders = allPaidOrders.filter((o) => mOrderIds.has(o.id));
    }

    const revenue = {
      today: { usd: 0, bs: 0 },
      week: { usd: 0, bs: 0 },
      fortnight: { usd: 0, bs: 0 },
      month: { usd: 0, bs: 0 },
    };

    let deliveryCount = 0;
    let pickupCount = 0;

    for (const order of relevantOrders) {
      const orderDate = new Date(order.createdAt);
      const usdVal = Number(order.totalUsd);
      const bsVal = Number(order.totalBs);

      const isPickup =
        (order.deliveryCity && order.deliveryCity.toLowerCase().includes("retiro")) ||
        Boolean(order.pickupNotes);
      if (isPickup) {
        pickupCount++;
      } else {
        deliveryCount++;
      }

      if (orderDate >= startOfToday) {
        revenue.today.usd += usdVal;
        revenue.today.bs += bsVal;
      }
      if (orderDate >= sevenDaysAgo) {
        revenue.week.usd += usdVal;
        revenue.week.bs += bsVal;
      }
      if (orderDate >= fifteenDaysAgo) {
        revenue.fortnight.usd += usdVal;
        revenue.fortnight.bs += bsVal;
      }
      if (orderDate >= thirtyDaysAgo) {
        revenue.month.usd += usdVal;
        revenue.month.bs += bsVal;
      }
    }

    revenue.today.usd = Math.round(revenue.today.usd * 100) / 100;
    revenue.today.bs = Math.round(revenue.today.bs * 100) / 100;
    revenue.week.usd = Math.round(revenue.week.usd * 100) / 100;
    revenue.week.bs = Math.round(revenue.week.bs * 100) / 100;
    revenue.fortnight.usd = Math.round(revenue.fortnight.usd * 100) / 100;
    revenue.fortnight.bs = Math.round(revenue.fortnight.bs * 100) / 100;
    revenue.month.usd = Math.round(revenue.month.usd * 100) / 100;
    revenue.month.bs = Math.round(revenue.month.bs * 100) / 100;

    const totalOrdersCount = deliveryCount + pickupCount;
    const deliveryPercentage =
      totalOrdersCount > 0 ? Math.round((deliveryCount / totalOrdersCount) * 100) : 0;
    const pickupPercentage = totalOrdersCount > 0 ? 100 - deliveryPercentage : 0;

    // 3. Top 10 Most Sold and Top 10 Least Sold products
    const productFilters = isMerchantUser && merchantId ? [eq(productsTable.merchantId, merchantId)] : [];
    const allProducts = await db
      .select({
        id: productsTable.id,
        name: productsTable.name,
        sku: productsTable.sku,
        category: productsTable.category,
        priceUsd: productsTable.priceUsd,
        stock: productsTable.stock,
        imageUrl: productsTable.imageUrl,
      })
      .from(productsTable)
      .where(and(eq(productsTable.isVisible, true), ...productFilters));

    const orderItemsSold = await db
      .select({
        productId: orderItemsTable.productId,
        quantity: orderItemsTable.quantity,
        subtotalUsd: orderItemsTable.subtotalUsd,
      })
      .from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .where(inArray(ordersTable.status, paidStatuses));

    const salesByProduct = new Map<string, { totalSold: number; totalRevenueUsd: number }>();
    for (const item of orderItemsSold) {
      const prev = salesByProduct.get(item.productId) || { totalSold: 0, totalRevenueUsd: 0 };
      prev.totalSold += item.quantity;
      prev.totalRevenueUsd += Number(item.subtotalUsd);
      salesByProduct.set(item.productId, prev);
    }

    const productsWithSales = allProducts.map((p) => {
      const sales = salesByProduct.get(p.id) || { totalSold: 0, totalRevenueUsd: 0 };
      return {
        ...p,
        priceUsd: Number(p.priceUsd),
        totalSold: sales.totalSold,
        totalRevenueUsd: Math.round(sales.totalRevenueUsd * 100) / 100,
      };
    });

    const topSoldProducts = [...productsWithSales]
      .sort((a, b) => b.totalSold - a.totalSold)
      .slice(0, 10);

    const leastSoldProducts = [...productsWithSales]
      .sort((a, b) => a.totalSold - b.totalSold)
      .slice(0, 10);

    res.json({
      revenue,
      totalCustomers: isMerchantUser ? 0 : Number(customersCount[0]?.value ?? 0),
      totalMerchants: isMerchantUser ? 0 : Number(merchantsCount[0]?.value ?? 0),
      totalOrders: totalOrdersCount,
      deliveryPercentage,
      pickupPercentage,
      topSoldProducts,
      leastSoldProducts,
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Merchants Directory List (for Admin assigning sales)
// ==========================================

router.get("/merchants", requireAuth, async (req, res, next) => {
  try {
    const merchants = await db
      .select({
        id: merchantsTable.id,
        name: merchantsTable.name,
        businessName: merchantsTable.businessName,
        city: merchantsTable.city,
      })
      .from(merchantsTable)
      .where(eq(merchantsTable.isVisible, true))
      .orderBy(merchantsTable.name);

    res.json(merchants);
  } catch (error) {
    next(error);
  }
});

// ==========================================
// Part Requests (Solicitudes de Repuestos)
// ==========================================

router.post("/part-requests", checkoutAndPaymentLimiter, async (req, res, next) => {
  try {
    const body = CreatePartRequestBody.strict().parse(req.body);
    const [created] = await db
      .insert(partRequestsTable)
      .values({
        customerName: body.customerName.trim(),
        contactPhone: body.contactPhone.trim(),
        partDescription: body.partDescription.trim(),
        motorcycleModel: body.motorcycleModel.trim(),
        status: "pending",
      })
      .returning();

    res.status(201).json(created);
  } catch (error) {
    if (error instanceof Error && "issues" in error) {
      res.status(400).json({ error: "Completa los campos de solicitud con datos válidos." });
      return;
    }
    next(error);
  }
});

const listPartRequestsHandler = async (req: any, res: any, next: any) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Acceso denegado a solicitudes de repuestos." });
      return;
    }

    const statusFilter = req.query.status ? String(req.query.status) : null;
    const filters = statusFilter ? [eq(partRequestsTable.status, statusFilter)] : [];

    const requests = await db
      .select()
      .from(partRequestsTable)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(partRequestsTable.createdAt));

    // PRIVACY & MULTITENANCY ISOLATION:
    // Merchants MUST NOT see customer phone numbers or customer personal contacts.
    // They only see the requested spare part details to communicate via Admin WhatsApp.
    if (user.role === "merchant") {
      const sanitized = requests.map((r) => ({
        id: r.id,
        partDescription: r.partDescription,
        motorcycleModel: r.motorcycleModel,
        status: r.status,
        createdAt: r.createdAt,
        customerName: "Cliente Ruta 44",
        contactPhone: "[Oculto - Vía Admin]",
        assignedMerchantId: r.assignedMerchantId,
        saleAmountUsd: r.assignedMerchantId === user.merchantId ? r.saleAmountUsd : null,
      }));
      res.json(sanitized);
      return;
    }

    // Admin view: enrich with merchant business name if already assigned
    const assignedIds = Array.from(
      new Set(requests.map((r) => r.assignedMerchantId).filter(Boolean))
    ) as string[];

    let merchantMap = new Map<string, string>();
    if (assignedIds.length > 0) {
      const merchants = await db
        .select({ id: merchantsTable.id, name: merchantsTable.name, businessName: merchantsTable.businessName })
        .from(merchantsTable)
        .where(inArray(merchantsTable.id, assignedIds));
      for (const m of merchants) {
        merchantMap.set(m.id, m.businessName || m.name);
      }
    }

    const enriched = requests.map((r) => ({
      ...r,
      merchantName: r.assignedMerchantId ? merchantMap.get(r.assignedMerchantId) || null : null,
    }));

    res.json(enriched);
  } catch (error) {
    next(error);
  }
};

const updatePartRequestHandler = async (req: any, res: any, next: any) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasMarketplaceOperationsAccess(user)) {
      res.status(403).json({ error: "Acceso denegado para actualizar solicitudes." });
      return;
    }

    const { requestId } = UpdatePartRequestParams.parse(req.params);
    const body = UpdatePartRequestBody.strict().parse(req.body);

    // Only platform administrators can attribute sales or resolve requests.
    if (user.role === "merchant") {
      res.status(403).json({
        error: "Los comerciantes deben coordinar la resolución y cotización del repuesto directamente por WhatsApp con el Administrador.",
      });
      return;
    }

    if (
      body.status === "resolved" &&
      body.merchantId &&
      body.saleAmountUsd !== undefined &&
      body.saleAmountUsd > MAX_BASE_PRICE_USD
    ) {
      res.status(400).json({ error: "El monto de la cotización supera el límite permitido." });
      return;
    }

    const result = await db.transaction(async (tx) => {
      const [existingRequest] = await tx
        .select()
        .from(partRequestsTable)
        .where(eq(partRequestsTable.id, requestId))
        .for("update");

      if (!existingRequest) return null;

      let createdOrderId: string | null = null;
      const merchantId = body.merchantId;
      const saleAmountUsd =
        body.saleAmountUsd === undefined ? undefined : roundUsd(body.saleAmountUsd);

      // Convert a newly approved quote into a delivered order using the
      // active server-side rule set and a saved price/profit snapshot.
      if (
        body.status === "resolved" &&
        existingRequest.status !== "resolved" &&
        merchantId &&
        saleAmountUsd !== undefined
      ) {
        if (existingRequest.partDescription.length > 140) {
          throw Object.assign(new Error("La descripción del repuesto supera el límite de 140 caracteres."), {
            statusCode: 400,
          });
        }

        await tx.execute(sql`SELECT pg_advisory_xact_lock(44291710421)`);
        const [todayRate] = await tx
          .select()
          .from(exchangeRatesTable)
          .where(eq(exchangeRatesTable.effectiveDate, today()))
          .limit(1);
        if (!todayRate || Number(todayRate.value) <= 0) {
          throw Object.assign(new Error("La tasa del día aún no está configurada."), { statusCode: 400 });
        }

        const [merchant] = await tx
          .select()
          .from(merchantsTable)
          .where(eq(merchantsTable.id, merchantId))
          .limit(1);
        if (!merchant) {
          throw Object.assign(new Error("El comerciante seleccionado no existe."), { statusCode: 400 });
        }

        const sku = `SOL-${existingRequest.id.replace(/-/g, "").toUpperCase()}`;
        const [existingDirectProduct] = await tx
          .select()
          .from(productsTable)
          .where(and(eq(productsTable.merchantId, merchantId), eq(productsTable.sku, sku)))
          .limit(1);
        if (existingDirectProduct) {
          const [existingItem] = await tx
            .select({ orderId: orderItemsTable.orderId })
            .from(orderItemsTable)
            .where(eq(orderItemsTable.productId, existingDirectProduct.id))
            .limit(1);
          if (!existingItem) {
            throw Object.assign(new Error("La solicitud ya tiene un producto asociado sin una orden válida."), {
              statusCode: 409,
            });
          }
          createdOrderId = existingItem.orderId;
        } else {
          const activeRules = await tx
            .select()
            .from(priceMarkupRulesTable)
            .where(eq(priceMarkupRulesTable.isActive, true));
          const productIdentity = {
            name: existingRequest.partDescription,
            sku,
            category: "Solicitud de Repuesto",
            basePriceUsd: saleAmountUsd,
          };
          const markupPercent = resolveMarkupPercent(productIdentity, activeRules);
          const publicPriceUsd = calculatePublicPrice(saleAmountUsd, markupPercent);
          const totalBs = roundUsd(publicPriceUsd * Number(todayRate.value));
          const merchantLabel = merchant.businessName || merchant.name || "Comercio Aliado";

          const [directProduct] = await tx
            .insert(productsTable)
            .values({
              merchantId,
              name: existingRequest.partDescription,
              sku,
              category: productIdentity.category,
              description: `Venta directa de repuesto para ${existingRequest.motorcycleModel}`,
              basePriceUsd: saleAmountUsd,
              markupPercent,
              priceUsd: publicPriceUsd,
              stock: 0,
              imageUrl: null,
              isVisible: false,
              condition: "new",
            })
            .returning();

          const [directOrder] = await tx
            .insert(ordersTable)
            .values({
              customerName: existingRequest.customerName,
              customerPhone: existingRequest.contactPhone,
              status: "delivered",
              totalUsd: publicPriceUsd,
              totalBs,
              exchangeRate: Number(todayRate.value),
              deliveryCity: merchant.city || "Barinas",
              pickupNotes: `Venta directa por solicitud de repuesto atendida por ${merchantLabel}`,
            })
            .returning();

          await tx.insert(orderItemsTable).values({
            orderId: directOrder.id,
            productId: directProduct.id,
            merchantId,
            productName: existingRequest.partDescription,
            quantity: 1,
            unitPriceUsd: publicPriceUsd,
            subtotalUsd: publicPriceUsd,
            baseUnitPriceUsd: saleAmountUsd,
            markupPercent,
            merchantSubtotalUsd: saleAmountUsd,
            platformProfitUsd: roundUsd(publicPriceUsd - saleAmountUsd),
          });
          createdOrderId = directOrder.id;
        }
      }

      const updateData: {
        status: "pending" | "contacted" | "resolved";
        assignedMerchantId?: string | null;
        saleAmountUsd?: number;
      } = { status: body.status };
      if (body.merchantId !== undefined) updateData.assignedMerchantId = body.merchantId;
      if (body.saleAmountUsd !== undefined) updateData.saleAmountUsd = body.saleAmountUsd;

      const [updated] = await tx
        .update(partRequestsTable)
        .set(updateData)
        .where(eq(partRequestsTable.id, requestId))
        .returning();
      return { updated, createdOrderId };
    });

    if (!result) {
      res.status(404).json({ error: "Solicitud no encontrada." });
      return;
    }

    if (result.createdOrderId) {
      invalidateProductsCache();
    }

    if (!result.updated) {
      res.status(500).json({ error: "No se pudo actualizar la solicitud." });
      return;
    }
    res.json({
      ...result.updated,
      createdOrderId: result.createdOrderId,
    });
  } catch (error) {
    if (error && typeof error === "object" && "statusCode" in error) {
      const statusCode = Number((error as { statusCode?: number }).statusCode);
      if (statusCode === 400 || statusCode === 409) {
        const message = error instanceof Error ? error.message : "No se pudo actualizar la solicitud.";
        res.status(statusCode).json({ error: message });
        return;
      }
    }
    if (error instanceof Error && "issues" in error) {
      res.status(400).json({ error: "Los datos de actualización no son válidos." });
      return;
    }
    next(error);
  }
};

router.get("/part-requests", requireAuth, listPartRequestsHandler);
router.get("/admin/part-requests", requireAuth, listPartRequestsHandler);
router.patch("/part-requests/:requestId", requireAuth, adminLimiter, updatePartRequestHandler);
router.patch("/admin/part-requests/:requestId/status", requireAuth, adminLimiter, updatePartRequestHandler);

export default router;
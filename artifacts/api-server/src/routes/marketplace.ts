import { Router, type IRouter } from "express";
import crypto from "node:crypto";
import multer from "multer";
import { and, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import {
  CreateExchangeRateBody,
  CreateProductVariantParams,
  DeleteProductVariantParams,
  ListProductVariantsParams,
  UpdateProductVariantParams,
  GetProductParams,
  GetOrderParams,
  ListProductsQueryParams,
  ListOrdersQueryParams,
  ListPaymentsQueryParams,
  SubmitPaymentBody,
  UpdateProductParams,
  UpdateOrderStatusBody,
  UpdateOrderStatusParams,
  UpdatePaymentReceiverBody,
  CreateDeliveryLocationBody,
  UpdateDeliveryLocationBody,
  UpdateDeliveryLocationParams,
  UpdateUserRoleBody,
  UpdateUserRoleParams,
  UpdateAdminUserPlatformSettingsAccessBody,
  UpdateAdminUserPlatformSettingsAccessParams,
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
  productVariantsTable,
  pricingRulesTable,
  pricingRuleEventsTable,
} from "@workspace/db";
import {
  requireAuth,
  optionalUser,
  SUPER_ADMIN_EMAIL,
  syncClerkPublicMetadata,
  type RequestWithUser,
} from "./auth";
import { checkoutAndPaymentLimiter, adminLimiter } from "../middlewares/rateLimiters";
import {
  canMerchantChangeOrderStatus,
  canMerchantTransitionOrder,
  hasPlatformSettingsAccess,
  hasPlatformAdminRole,
  hasSuperAdminRole,
} from "../lib/authorization";
import {
  strictCreateOrderInput,
  strictCreateProductInput,
  strictPricingRuleInput,
  strictProductVariantInput,
  strictProductVariantUpdate,
  strictUpdateProductInput,
} from "@workspace/api-zod";
import { uploadReceiptToDrive } from "../services/googleDrive";
import { parseProductFile } from "../services/productImport";
import { verifyAndNormalizeProductImages } from "../lib/productImages";
import { aggregateCheckoutSelections, effectiveMarkup, matchesRuleTarget, matchesVariantRule, publicPrice, saleFinancialSnapshot } from "../services/pricing";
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

function canViewMerchantPricing(user: MarketplaceUser | null | undefined, merchantId: string): boolean {
  return isSuperAdmin(user) || (user?.role === "merchant" && user.merchantId === merchantId);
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
    canManagePlatformSettings: hasPlatformSettingsAccess(user),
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
  const canViewBasePrice = canViewMerchantPricing(viewer, product.merchantId);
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

  return {
    ...product,
    priceUsd: Number(product.priceUsd),
    basePriceUsd: canViewBasePrice ? Number(product.basePriceUsd) : null,
    markupPercent: canViewBasePrice ? Number(product.markupPercent) : null,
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
async function decorateOrder(order: typeof ordersTable.$inferSelect, viewer?: MarketplaceUser | null) {
  const items = await db
    .select()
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
    items: items.map((item) => {
      const canViewMerchantSnapshot = Boolean(item.merchantId && canViewMerchantPricing(viewer, item.merchantId));
      return {
        ...item,
        unitPriceUsd: Number(item.unitPriceUsd),
        subtotalUsd: Number(item.subtotalUsd),
        basePriceUsd: canViewMerchantSnapshot ? Number(item.basePriceUsd) : null,
        markupPercent: canViewMerchantSnapshot ? Number(item.markupPercent) : null,
        surchargeUsd: canViewMerchantSnapshot ? Number(item.surchargeUsd) : null,
        route44ProfitUsd: isSuperAdmin(viewer) ? Number(item.route44ProfitUsd) : null,
        merchantAmountUsd: canViewMerchantSnapshot ? Number(item.merchantAmountUsd) : null,
      };
    }),
    payment: payment ? { ...payment, amountBs: Number(payment.amountBs) } : null,
    merchant: isPaidOrBeyond ? merchant : null,
    merchantRating,
    customerRating,
    customerReputation,
  };
}

// ------------------------------------------
// Dashboard & Metrics (Multitenancy Isolated)
// ------------------------------------------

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

        recentOrders = await Promise.all(orders.map((order) => decorateOrder(order, user)));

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
    const recentOrders = await Promise.all(orders.map((order) => decorateOrder(order, user)));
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

// ------------------------------------------
// Exchange Rate Management (Strict RBAC - Master Only)
// ------------------------------------------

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
 * Restricted to Super Admin and explicitly delegated admin users.
 * Merchants and non-delegated admins strictly receive 403 Forbidden.
 */
const setExchangeRateHandler = async (req: any, res: any, next: any) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasPlatformSettingsAccess(user)) {
      res.status(403).json({ error: "No tienes permiso para configurar la tasa de cambio." });
      return;
    }

    const body = CreateExchangeRateBody.parse(req.body);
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

router.post("/rates/today", requireAuth, setExchangeRateHandler);
router.post("/exchange-rates", requireAuth, setExchangeRateHandler);
router.put("/exchange-rates", requireAuth, setExchangeRateHandler);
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


// ------------------------------------------
// Payment Receiver Settings (Admin Master)
// ------------------------------------------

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
    if (!hasPlatformSettingsAccess(user)) {
      res.status(403).json({ error: "No tienes permiso para editar los datos receptores." });
      return;
    }
    const body = UpdatePaymentReceiverBody.parse(req.body);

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

// ------------------------------------------
// Delivery Locations
// ------------------------------------------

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

router.post("/delivery-locations", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede habilitar ciudades." });
      return;
    }
    const body = CreateDeliveryLocationBody.parse(req.body);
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

router.patch("/delivery-locations/:locationId", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede habilitar ciudades." });
      return;
    }
    const { locationId } = UpdateDeliveryLocationParams.parse(req.params);
    const body = UpdateDeliveryLocationBody.parse(req.body);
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

// ------------------------------------------
// Catalog / Products
// ------------------------------------------

function sameRuleTarget(
  left: Pick<typeof pricingRulesTable.$inferSelect, "scope" | "category" | "matchText" | "productId">,
  right: Pick<typeof pricingRulesTable.$inferSelect, "scope" | "category" | "matchText" | "productId">,
) {
  return left.scope === right.scope &&
    left.category?.trim().toLocaleLowerCase() === right.category?.trim().toLocaleLowerCase() &&
    left.matchText?.trim().toLocaleLowerCase() === right.matchText?.trim().toLocaleLowerCase() &&
    left.productId === right.productId;
}

async function activePricingRules(executor: any) {
  const [rules, markupRules] = await Promise.all([
    executor.select().from(pricingRulesTable).where(eq(pricingRulesTable.isActive, true)),
    executor.select().from(priceMarkupRulesTable).where(eq(priceMarkupRulesTable.isActive, true)),
  ]);
  return [
    ...rules,
    ...markupRules.map((rule: typeof markupRules[number]) => ({
      id: rule.id,
      scope: rule.scope,
      category: rule.scope === "category" ? rule.matcher : null,
      matchText: rule.scope === "match" ? rule.matcher : null,
      productId: null,
      percentage: Number(rule.markupPercent),
      isActive: rule.isActive,
      createdAt: rule.createdAt,
    })),
  ];
}

router.post("/admin/pricing-rules/preview", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede administrar recargos." });
      return;
    }
    const body = strictPricingRuleInput.parse(req.body);
    const preview = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(440044)`);
      if (body.scope === "product") {
        const [target] = await tx.select({ id: productsTable.id }).from(productsTable)
          .where(eq(productsTable.id, body.productId!)).limit(1);
        if (!target) {
          const error = new Error("El producto indicado no existe.");
          (error as any).statusCode = 404;
          throw error;
        }
      }
      const [products, variants, activeRules] = await Promise.all([
        tx.select().from(productsTable).orderBy(productsTable.createdAt),
        tx.select().from(productVariantsTable).where(eq(productVariantsTable.isVisible, true)),
        activePricingRules(tx),
      ]);
      const candidate = {
        id: "preview",
        ...body,
        category: body.category ?? null,
        matchText: body.matchText ?? null,
        productId: body.productId ?? null,
        isActive: true,
        createdBy: user.id,
        createdAt: new Date(),
      };
      const eligible = products.filter((product) => matchesRuleTarget(candidate, product));
      const productById = new Map(products.map((product) => [product.id, product]));
      const eligibleVariants = variants.filter((variant) => {
        const product = productById.get(variant.productId);
        return Boolean(product && matchesVariantRule(candidate, product, variant));
      });
      const productItems = eligible.map((product) => {
        const before = effectiveMarkup(product, activeRules);
        const after = effectiveMarkup(product, [...activeRules, candidate]);
        return {
          productId: product.id,
          entityType: "product" as const,
          variantId: null,
          name: product.name,
          sku: product.sku,
          basePriceUsd: Number(product.basePriceUsd),
          currentMarkupPercent: before.percentage,
          currentPriceUsd: Number(product.priceUsd),
          nextMarkupPercent: after.percentage,
          nextPriceUsd: publicPrice(Number(product.basePriceUsd), after.percentage),
          winningScope: after.scope,
        };
      });
      const variantItems = eligibleVariants.map((variant) => {
        const product = productById.get(variant.productId)!;
        const before = effectiveMarkup(product, activeRules, variant);
        const after = effectiveMarkup(product, [...activeRules, candidate], variant);
        return {
          productId: product.id,
          entityType: "variant" as const,
          variantId: variant.id,
          name: `${product.name} — ${variant.name}`,
          sku: variant.sku,
          basePriceUsd: Number(variant.basePriceUsd),
          currentMarkupPercent: before.percentage,
          currentPriceUsd: Number(variant.priceUsd),
          nextMarkupPercent: after.percentage,
          nextPriceUsd: publicPrice(Number(variant.basePriceUsd), after.percentage),
          winningScope: after.scope,
        };
      });
      const allItems = [...productItems, ...variantItems];
      return { matchedCount: allItems.length, items: allItems.slice(0, 500) };
    });
    res.json(preview);
  } catch (error) {
    next(error);
  }
});

router.post("/admin/pricing-rules/apply", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede administrar recargos." });
      return;
    }
    const body = strictPricingRuleInput.parse(req.body);
    if (body.scope === "product") {
      const [target] = await db.select({ id: productsTable.id }).from(productsTable)
        .where(eq(productsTable.id, body.productId!)).limit(1);
      if (!target) {
        res.status(404).json({ error: "El producto indicado no existe." });
        return;
      }
    }
    const audit = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
      const activeRules = await activePricingRules(tx);
      const previousRuleIds = activeRules
        .filter((rule) => sameRuleTarget(rule, {
          scope: body.scope,
          category: body.category ?? null,
          matchText: body.matchText ?? null,
          productId: body.productId ?? null,
        }))
        .map((rule) => rule.id);
      if (previousRuleIds.length) {
        await tx.update(pricingRulesTable)
          .set({ isActive: false })
          .where(inArray(pricingRulesTable.id, previousRuleIds));
      }

      const [rule] = await tx.insert(pricingRulesTable).values({
        scope: body.scope,
        category: body.category ?? null,
        matchText: body.matchText ?? null,
        productId: body.productId ?? null,
        percentage: body.percentage,
        createdBy: user.id,
        isActive: true,
      }).returning();

      const products = await tx.select().from(productsTable).orderBy(productsTable.id).for("update");
      // The legacy rule table cannot represent a specific product safely; keep
      // product-scoped rules exclusively in the task's exact-target table.
      if (body.scope !== "product") {
        const canonicalScope = body.scope;
        const canonicalMatcher =
          body.scope === "category" ? body.category!.trim().toLocaleLowerCase() :
          body.scope === "match" ? body.matchText!.trim().toLocaleLowerCase() : "";
        await tx.update(priceMarkupRulesTable)
          .set({ isActive: false })
          .where(and(
            eq(priceMarkupRulesTable.scope, canonicalScope),
            eq(priceMarkupRulesTable.matcher, canonicalMatcher),
            eq(priceMarkupRulesTable.isActive, true),
          ));
        await tx.insert(priceMarkupRulesTable).values({
          scope: canonicalScope,
          matcher: canonicalMatcher,
          markupPercent: body.percentage,
          isActive: true,
          createdBy: user.id,
        });
      }
      const activeAfter = await activePricingRules(tx);
      const snapshots: Array<{
        productId: string;
        entityType: "product" | "variant";
        variantId: string | null;
        before: { basePriceUsd: number; markupPercent: number; priceUsd: number };
        after: { basePriceUsd: number; markupPercent: number; priceUsd: number };
      }> = [];

      for (const product of products) {
        const basePriceUsd = Number(product.basePriceUsd);
        const effective = effectiveMarkup(product, activeAfter);
        const nextPriceUsd = publicPrice(basePriceUsd, effective.percentage);
        if (Number(product.markupPercent) !== effective.percentage || Number(product.priceUsd) !== nextPriceUsd) {
          snapshots.push({
            productId: product.id,
            entityType: "product",
            variantId: null,
            before: {
              basePriceUsd,
              markupPercent: Number(product.markupPercent),
              priceUsd: Number(product.priceUsd),
            },
            after: {
              basePriceUsd,
              markupPercent: effective.percentage,
              priceUsd: nextPriceUsd,
            },
          });
          await tx.update(productsTable).set({
            markupPercent: effective.percentage,
            priceUsd: nextPriceUsd,
            updatedAt: new Date(),
          }).where(eq(productsTable.id, product.id));
        }
      }

      const variants = products.length
        ? await tx.select().from(productVariantsTable)
          .where(inArray(productVariantsTable.productId, products.map((product) => product.id)))
          .orderBy(productVariantsTable.id)
          .for("update")
        : [];
      const productById = new Map(products.map((product) => [product.id, product]));
      for (const variant of variants) {
        const parent = productById.get(variant.productId);
        if (!parent) continue;
        const basePriceUsd = Number(variant.basePriceUsd);
        const effective = effectiveMarkup(parent, activeAfter, variant);
        const nextPriceUsd = publicPrice(basePriceUsd, effective.percentage);
        if (Number(variant.markupPercent) !== effective.percentage || Number(variant.priceUsd) !== nextPriceUsd) {
          snapshots.push({
            productId: parent.id,
            entityType: "variant",
            variantId: variant.id,
            before: {
              basePriceUsd,
              markupPercent: Number(variant.markupPercent),
              priceUsd: Number(variant.priceUsd),
            },
            after: {
              basePriceUsd,
              markupPercent: effective.percentage,
              priceUsd: nextPriceUsd,
            },
          });
          await tx.update(productVariantsTable).set({
            markupPercent: effective.percentage,
            priceUsd: nextPriceUsd,
            updatedAt: new Date(),
          }).where(eq(productVariantsTable.id, variant.id));
        }
      }

      const [event] = await tx.insert(pricingRuleEventsTable).values({
        ruleId: rule.id,
        actorId: user.id,
        matchedCount: snapshots.length,
        snapshots,
      }).returning();
      return { rule, event };
    });
    invalidateProductsCache();
    res.status(201).json({
      id: audit.event.id,
      ruleId: audit.rule.id,
      actorId: audit.event.actorId,
      scope: audit.rule.scope,
      category: audit.rule.category,
      matchText: audit.rule.matchText,
      productId: audit.rule.productId,
      percentage: Number(audit.rule.percentage),
      matchedCount: audit.event.matchedCount,
      snapshots: audit.event.snapshots,
      createdAt: audit.event.createdAt,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/admin/pricing-rules/history", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isSuperAdmin(user)) {
      res.status(403).json({ error: "Solo el Superadministrador puede consultar el historial de recargos." });
      return;
    }
    const events = await db.select({
      id: pricingRuleEventsTable.id,
      ruleId: pricingRuleEventsTable.ruleId,
      actorId: pricingRuleEventsTable.actorId,
      matchedCount: pricingRuleEventsTable.matchedCount,
      snapshots: pricingRuleEventsTable.snapshots,
      createdAt: pricingRuleEventsTable.createdAt,
      scope: pricingRulesTable.scope,
      category: pricingRulesTable.category,
      matchText: pricingRulesTable.matchText,
      productId: pricingRulesTable.productId,
      percentage: pricingRulesTable.percentage,
    }).from(pricingRuleEventsTable)
      .innerJoin(pricingRulesTable, eq(pricingRuleEventsTable.ruleId, pricingRulesTable.id))
      .orderBy(desc(pricingRuleEventsTable.createdAt))
      .limit(50);
    res.json(events.map((event) => ({
      ...event,
      percentage: Number(event.percentage),
    })));
  } catch (error) {
    next(error);
  }
});

router.get("/products", optionalUser, async (req, res, next) => {
  try {
    const query = ListProductsQueryParams.parse(req.query);
    const viewer = (req as RequestWithUser).user;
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
      items: await Promise.all(rows.map((product) =>
        decorateProduct(product, isDefaultCatalogQuery ? null : viewer),
      )),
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
    res.json(await decorateProduct(product, (req as RequestWithUser).user));
  } catch (error) {
    next(error);
  }
});

router.post("/products", requireAuth, async (req, res, next) => {
  try {
    const body = strictCreateProductInput.parse(req.body);
    const user = (req as RequestWithUser).user;
    if (!user?.merchantId) {
      res.status(403).json({ error: "Solo los comerciantes pueden publicar inventario." });
      return;
    }
    const imageFields = await verifyAndNormalizeProductImages({
      merchantId: user.merchantId,
      imageUrl: body.imageUrl ?? null,
      galleryUrls: body.galleryUrls ?? [],
    });
    const product = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
      const rules = await activePricingRules(tx);
      const inputProduct = {
        id: "new-product",
        merchantId: user.merchantId!,
        name: body.name,
        sku: body.sku,
        category: body.category,
      } as typeof productsTable.$inferSelect;
      const markupPercent = effectiveMarkup(inputProduct, rules).percentage;
      const basePriceUsd = body.basePriceUsd;
      const [created] = await tx
        .insert(productsTable)
        .values({
          ...body,
          ...imageFields,
          priceUsd: publicPrice(basePriceUsd, markupPercent),
          basePriceUsd,
          markupPercent,
          merchantId: user.merchantId!,
        })
        .returning();
      return created;
    });

    // Invalidate cached product catalog immediately
    invalidateProductsCache();

    res.status(201).json(await decorateProduct(product, user));
  } catch (error) {
    next(error);
  }
});

router.patch("/products/:productId", requireAuth, async (req, res, next) => {
  try {
    const params = UpdateProductParams.parse(req.params);
    const body = strictUpdateProductInput.parse(req.body);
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

    const product = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
      const [current] = await tx
        .select()
        .from(productsTable)
        .where(and(...whereConditions))
        .for("update");
      if (!current) return null;
      let imageFields: { imageUrl: string | null; galleryUrls: string[] } | undefined;
      if (body.imageUrl !== undefined || body.galleryUrls !== undefined) {
        imageFields = await verifyAndNormalizeProductImages({
          merchantId: current.merchantId,
          productId: current.id,
          imageUrl: body.imageUrl !== undefined ? body.imageUrl : current.imageUrl,
          galleryUrls: body.galleryUrls ?? current.galleryUrls ?? [],
          existingImageUrl: current.imageUrl,
          existingGalleryUrls: current.galleryUrls ?? [],
        });
      }
      const rules = await activePricingRules(tx);
      const nextProduct = { ...current, ...body } as typeof productsTable.$inferSelect;
      const markupPercent = effectiveMarkup(nextProduct, rules).percentage;
      const basePriceUsd = body.basePriceUsd ?? Number(current.basePriceUsd);
      const [updated] = await tx
        .update(productsTable)
        .set({
          ...body,
          ...imageFields,
          priceUsd: publicPrice(basePriceUsd, markupPercent),
          basePriceUsd,
          markupPercent,
          updatedAt: new Date(),
        })
        .where(and(...whereConditions))
        .returning();
      if (updated) {
        const variants = await tx.select().from(productVariantsTable)
          .where(eq(productVariantsTable.productId, updated.id))
          .orderBy(productVariantsTable.id)
          .for("update");
        for (const variant of variants) {
          const variantMarkup = effectiveMarkup(updated, rules, variant).percentage;
          const variantBasePrice = Number(variant.basePriceUsd);
          await tx.update(productVariantsTable).set({
            markupPercent: variantMarkup,
            priceUsd: publicPrice(variantBasePrice, variantMarkup),
            updatedAt: new Date(),
          }).where(eq(productVariantsTable.id, variant.id));
        }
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
    next(error);
  }
});

router.delete("/products/:productId", requireAuth, async (req, res, next) => {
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

function variantResponse(
  variant: typeof productVariantsTable.$inferSelect,
  canViewBasePrice: boolean,
) {
  return {
    ...variant,
    priceUsd: Number(variant.priceUsd),
    basePriceUsd: canViewBasePrice ? Number(variant.basePriceUsd) : null,
    markupPercent: canViewBasePrice ? Number(variant.markupPercent) : null,
  };
}

async function canManageProduct(productId: string, user: MarketplaceUser) {
  const [product] = await db
    .select({ merchantId: productsTable.merchantId })
    .from(productsTable)
    .where(eq(productsTable.id, productId))
    .limit(1);
  if (!product) return { product: null, allowed: false };
  return {
    product,
    allowed:
      (user.role === "merchant" && Boolean(user.merchantId) && user.merchantId === product.merchantId) ||
      isPlatformAdmin(user),
  };
}

router.get("/products/:productId/variants", optionalUser, async (req, res, next) => {
  try {
    const { productId } = ListProductVariantsParams.parse(req.params);
    const user = (req as RequestWithUser).user;
    const manageable = user ? await canManageProduct(productId, user) : null;
    if (manageable && !manageable.product) {
      res.status(404).json({ error: "Repuesto no encontrado." });
      return;
    }
    const variants = await db
      .select()
      .from(productVariantsTable)
      .where(and(eq(productVariantsTable.productId, productId), eq(productVariantsTable.isVisible, true)))
      .orderBy(productVariantsTable.createdAt);
    res.json(variants.map((variant) => variantResponse(
      variant,
      Boolean(manageable?.product && canViewMerchantPricing(user, manageable.product.merchantId)),
    )));
  } catch (error) {
    next(error);
  }
});

router.post("/products/:productId/variants", requireAuth, async (req, res, next) => {
  try {
    const { productId } = CreateProductVariantParams.parse(req.params);
    const input = strictProductVariantInput.parse(req.body);
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "No autorizado." });
      return;
    }
    const ownership = await canManageProduct(productId, user);
    if (!ownership.product) {
      res.status(404).json({ error: "Repuesto no encontrado." });
      return;
    }
    if (!ownership.allowed) {
      res.status(403).json({ error: "No puedes administrar variaciones de otro comercio." });
      return;
    }

    const imageFields = await verifyAndNormalizeProductImages({
      merchantId: ownership.product.merchantId,
      productId,
      imageUrl: input.imageUrl ?? null,
      galleryUrls: input.galleryUrls ?? [],
    });
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
      const [product] = await tx.select().from(productsTable).where(eq(productsTable.id, productId)).for("update");
      if (!product) return null;
      const rules = await activePricingRules(tx);
      const markupPercent = effectiveMarkup(product, rules, input).percentage;
      const [variant] = await tx.insert(productVariantsTable).values({
        ...input,
        ...imageFields,
        productId,
        basePriceUsd: input.priceUsd,
        priceUsd: publicPrice(input.priceUsd, markupPercent),
        markupPercent,
      }).returning();
      return variant;
    });
    if (!created) {
      res.status(404).json({ error: "Repuesto no encontrado." });
      return;
    }
    invalidateProductsCache();
    res.status(201).json(variantResponse(created, canViewMerchantPricing(user, ownership.product.merchantId)));
  } catch (error) {
    next(error);
  }
});

router.patch("/products/:productId/variants/:variantId", requireAuth, async (req, res, next) => {
  try {
    const { productId, variantId } = UpdateProductVariantParams.parse(req.params);
    const input = strictProductVariantUpdate.parse(req.body);
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "No autorizado." });
      return;
    }
    const ownership = await canManageProduct(productId, user);
    if (!ownership.product) {
      res.status(404).json({ error: "Repuesto no encontrado." });
      return;
    }
    if (!ownership.allowed) {
      res.status(403).json({ error: "No puedes administrar variaciones de otro comercio." });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
      const [product] = await tx.select().from(productsTable).where(eq(productsTable.id, productId)).for("update");
      const [variant] = await tx.select().from(productVariantsTable)
        .where(and(eq(productVariantsTable.id, variantId), eq(productVariantsTable.productId, productId)))
        .for("update");
      if (!product || !variant) return null;
      let imageFields: { imageUrl: string | null; galleryUrls: string[] } | undefined;
      if (input.imageUrl !== undefined || input.galleryUrls !== undefined) {
        imageFields = await verifyAndNormalizeProductImages({
          merchantId: product.merchantId,
          productId,
          variantId,
          imageUrl: input.imageUrl !== undefined ? input.imageUrl : variant.imageUrl,
          galleryUrls: input.galleryUrls ?? variant.galleryUrls ?? [],
          existingImageUrl: variant.imageUrl,
          existingGalleryUrls: variant.galleryUrls ?? [],
        });
      }
      const rules = await activePricingRules(tx);
      const merged = { ...variant, ...input };
      const markupPercent = effectiveMarkup(product, rules, merged).percentage;
      const basePriceUsd = input.priceUsd ?? Number(variant.basePriceUsd);
      const [saved] = await tx.update(productVariantsTable).set({
        ...input,
        ...imageFields,
        basePriceUsd,
        markupPercent,
        priceUsd: publicPrice(basePriceUsd, markupPercent),
        updatedAt: new Date(),
      }).where(and(eq(productVariantsTable.id, variantId), eq(productVariantsTable.productId, productId))).returning();
      return saved ?? null;
    });
    if (!updated) {
      res.status(404).json({ error: "Variación no encontrada." });
      return;
    }
    invalidateProductsCache();
    res.json(variantResponse(updated, canViewMerchantPricing(user, ownership.product.merchantId)));
  } catch (error) {
    next(error);
  }
});

router.delete("/products/:productId/variants/:variantId", requireAuth, async (req, res, next) => {
  try {
    const { productId, variantId } = DeleteProductVariantParams.parse(req.params);
    const user = (req as RequestWithUser).user;
    if (!user) {
      res.status(401).json({ error: "No autorizado." });
      return;
    }
    const ownership = await canManageProduct(productId, user);
    if (!ownership.product) {
      res.status(404).json({ error: "Repuesto no encontrado." });
      return;
    }
    if (!ownership.allowed) {
      res.status(403).json({ error: "No puedes administrar variaciones de otro comercio." });
      return;
    }
    const [variant] = await db.update(productVariantsTable)
      .set({ isVisible: false, updatedAt: new Date() })
      .where(and(eq(productVariantsTable.id, variantId), eq(productVariantsTable.productId, productId)))
      .returning({ id: productVariantsTable.id });
    if (!variant) {
      res.status(404).json({ error: "Variación no encontrada." });
      return;
    }
    invalidateProductsCache();
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

/**
 * POST /products/import
 * Bulk imports inventory from Excel (.xlsx/.xls) or CSV with automatic merchantId assignment.
 */
router.post("/products/import", requireAuth, upload.single("file"), async (req, res, next) => {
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

    let fileBuffer: Buffer | null = null;
    if (req.file) {
      fileBuffer = req.file.buffer;
    } else if (req.body.fileData) {
      const raw = String(req.body.fileData);
      const base64Part = raw.includes(";base64,") ? raw.split(";base64,")[1] : raw;
      fileBuffer = Buffer.from(base64Part, "base64");
    }

    if (!fileBuffer) {
      res.status(400).json({ error: "No se proporcionó ningún archivo Excel o CSV para importar." });
      return;
    }

    const fileName = req.file?.originalname ?? String(req.body.fileName ?? "");
    const { rows, errors } = await parseProductFile(fileBuffer, fileName);
    if (rows.length === 0) {
      res.status(400).json({
        error: "No se encontraron productos válidos para importar en el archivo.",
        details: errors,
      });
      return;
    }

    const importedCount = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
      const rules = await activePricingRules(tx);
      for (const r of rows) {
        const productShape = {
          id: "imported-product",
          merchantId,
          name: r.name,
          sku: r.sku,
          category: r.category,
        } as typeof productsTable.$inferSelect;
        const markupPercent = effectiveMarkup(productShape, rules).percentage;
        const [savedProduct] = await tx.insert(productsTable).values({
          merchantId,
          sku: r.sku,
          name: r.name,
          category: r.category,
          brand: r.brand || null,
          compatibleModels: r.compatibleModels || null,
          location: r.location || null,
          description: r.description,
          basePriceUsd: r.priceUsd,
          markupPercent,
          priceUsd: publicPrice(r.priceUsd, markupPercent),
          stock: r.stock,
          condition: r.condition,
          isVisible: r.isVisible,
        }).onConflictDoUpdate({
          target: [productsTable.merchantId, productsTable.sku],
          set: {
            name: r.name,
            category: r.category,
            brand: r.brand || null,
            compatibleModels: r.compatibleModels || null,
            location: r.location || null,
            description: r.description,
            basePriceUsd: r.priceUsd,
            markupPercent,
            priceUsd: publicPrice(r.priceUsd, markupPercent),
            stock: r.stock,
            condition: r.condition,
            isVisible: r.isVisible,
            updatedAt: new Date(),
          },
        }).returning();
        if (savedProduct) {
          const variants = await tx.select().from(productVariantsTable)
            .where(eq(productVariantsTable.productId, savedProduct.id))
            .orderBy(productVariantsTable.id)
            .for("update");
          for (const variant of variants) {
            const variantMarkup = effectiveMarkup(savedProduct, rules, variant).percentage;
            const variantBasePrice = Number(variant.basePriceUsd);
            await tx.update(productVariantsTable).set({
              markupPercent: variantMarkup,
              priceUsd: publicPrice(variantBasePrice, variantMarkup),
              updatedAt: new Date(),
            }).where(eq(productVariantsTable.id, variant.id));
          }
        }
      }
      return rows.length;
    });

    if (importedCount > 0) {
      // Invalidate cached catalog so imported items/quantities are visible immediately
      invalidateProductsCache();
    }

    res.json({
      success: true,
      importedCount,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message || "Error al procesar la importación del archivo." });
  }
});

// ------------------------------------------
// Orders Management (Multitenancy Isolated)
// ------------------------------------------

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
        items: await Promise.all(rows.map((order) => decorateOrder(order, user))),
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
      items: await Promise.all(rows.map((order) => decorateOrder(order, user))),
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
    const body = strictCreateOrderInput.parse(req.body);
    const user = (req as RequestWithUser).user;

    // Idempotency Protection: Prevent duplicate orders from network retries or double clicks
    const idempotencyKey =
      (req.headers["x-idempotency-key"] as string) ||
      null;

    if (idempotencyKey) {
      const [existingOrder] = await db
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.idempotencyKey, idempotencyKey))
        .limit(1);

      if (existingOrder) {
        res.status(200).json(await decorateOrder(existingOrder, user));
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

    // Aggregate repeated lines before locking stock so split cart lines cannot bypass limits.
    let selections: ReturnType<typeof aggregateCheckoutSelections>;
    try {
      selections = aggregateCheckoutSelections(body.items);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Las cantidades del pedido no son válidas.",
      });
      return;
    }

    const sortedProductIds = Array.from(new Set(Array.from(selections.values(), (item) => item.productId))).sort();

    // Begin atomic transaction with row locking
    const order = await db.transaction(async (tx) => {
      // Fail-fast timeout on row locking to protect connection pool from deadlocks
      await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);

      const lockedProducts = new Map<string, typeof productsTable.$inferSelect>();
      const lockedVariants = new Map<string, typeof productVariantsTable.$inferSelect>();
      const baseQuantities = new Map<string, number>();
      const variantQuantities = new Map<string, { productId: string; quantity: number }>();
      for (const selection of selections.values()) {
        if (selection.variantId) {
          const existing = variantQuantities.get(selection.variantId);
          if (existing && existing.productId !== selection.productId) {
            const err = new Error("La variación no corresponde al repuesto indicado.");
            (err as any).statusCode = 400;
            throw err;
          }
          variantQuantities.set(selection.variantId, {
            productId: selection.productId,
            quantity: (existing?.quantity ?? 0) + selection.quantity,
          });
        } else {
          baseQuantities.set(selection.productId, (baseQuantities.get(selection.productId) ?? 0) + selection.quantity);
        }
      }

      // Fetch and acquire exclusive row lock (FOR UPDATE) in sorted deterministic order
      for (const productId of sortedProductIds) {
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
        const requestedQuantity = baseQuantities.get(productId) ?? 0;
        if (product.stock < requestedQuantity) {
          const err = new Error(
            `Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${requestedQuantity}.`
          );
          (err as any).statusCode = 409;
          throw err;
        }

        lockedProducts.set(productId, product);
      }

      const sortedVariantIds = Array.from(variantQuantities.keys()).sort();
      for (const variantId of sortedVariantIds) {
        const [variant] = await tx.select().from(productVariantsTable)
          .where(and(eq(productVariantsTable.id, variantId), eq(productVariantsTable.isVisible, true)))
          .for("update");
        const requested = variantQuantities.get(variantId)!;
        const parent = lockedProducts.get(requested.productId);
        if (!variant || !parent || variant.productId !== requested.productId) {
          const err = new Error("La variación solicitada ya no está disponible.");
          (err as any).statusCode = 400;
          throw err;
        }
        const requestedQuantity = requested.quantity;
        if (variant.stock < requestedQuantity) {
          const err = new Error(`Stock insuficiente para "${variant.name}". Disponible: ${variant.stock}, solicitado: ${requestedQuantity}.`);
          (err as any).statusCode = 409;
          throw err;
        }
        lockedVariants.set(variantId, variant);
      }

      // Decrement both base-product and variation stock in the same transaction.
      for (const [productId, requestedQuantity] of baseQuantities) {
        await tx
          .update(productsTable)
          .set({
            stock: sql`${productsTable.stock} - ${requestedQuantity}`,
            updatedAt: new Date(),
          })
          .where(eq(productsTable.id, productId));
      }
      for (const [variantId, requested] of variantQuantities) {
        await tx.update(productVariantsTable).set({
          stock: sql`${productVariantsTable.stock} - ${requested.quantity}`,
          updatedAt: new Date(),
        }).where(eq(productVariantsTable.id, variantId));
      }

      // Compute order items and totals strictly server-side from verified DB prices
      const itemsToInsert = Array.from(selections.values()).map((item) => {
        const product = lockedProducts.get(item.productId)!;
        const variant = item.variantId ? lockedVariants.get(item.variantId)! : null;
        const basePriceUsd = Number(variant?.basePriceUsd ?? product.basePriceUsd);
        const markupPercent = Number(variant?.markupPercent ?? product.markupPercent);
        const snapshot = saleFinancialSnapshot(basePriceUsd, markupPercent, item.quantity);
        const storedPriceUsd = Number(variant?.priceUsd ?? product.priceUsd);
        if (snapshot.unitPriceUsd !== storedPriceUsd) {
          const error = new Error("El precio público cambió. Actualiza el catálogo e inténtalo de nuevo.");
          (error as any).statusCode = 409;
          throw error;
        }
        return {
          productId: product.id,
          variantId: variant?.id ?? null,
          productName: variant ? `${product.name} — ${variant.name}` : product.name,
          quantity: item.quantity,
          ...snapshot,
          merchantId: product.merchantId,
        };
      });

      const totalUsd = Number(
        itemsToInsert.reduce((sum, item) => sum + item.subtotalUsd, 0).toFixed(2)
      );
      const totalBs = Number((totalUsd * rateValue).toFixed(2));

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
        itemsToInsert.map((item) => ({
          ...item,
          orderId: newOrder.id,
        }))
      );
      for (const [productId, quantity] of baseQuantities) {
        const product = lockedProducts.get(productId)!;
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

    res.status(201).json(await decorateOrder(order, user));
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
      res.json(await decorateOrder(order, user));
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
      res.json(await decorateOrder(order, user));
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
    res.json(await decorateOrder(order, user));
  } catch (error) {
    next(error);
  }
});

router.patch("/orders/:orderId", requireAuth, async (req, res, next) => {
  try {
    const { orderId } = UpdateOrderStatusParams.parse(req.params);
    const body = UpdateOrderStatusBody.parse(req.body);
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
      if (!canMerchantChangeOrderStatus(body.status)) {
        res.status(403).json({ error: "El comerciante no puede cambiar el pago ni cancelar el pedido." });
        return;
      }
      if (!canMerchantTransitionOrder(existingOrder.status, body.status)) {
        res.status(409).json({
          error: body.status === "preparing"
            ? "Ruta 44 debe verificar el pago antes de que el comerciante confirme el pedido."
            : "Completa el paso anterior antes de avanzar el pedido.",
        });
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
    res.json(await decorateOrder(order, user));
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

      // Sort by product then variation to maintain deterministic lock order.
      const sortedItems = [...items].sort((a, b) =>
        a.productId.localeCompare(b.productId) || (a.variantId ?? "").localeCompare(b.variantId ?? ""),
      );

      // Atomically restore stock in catalog
      for (const item of sortedItems) {
        if (item.variantId) {
          await tx.update(productVariantsTable)
            .set({ stock: sql`${productVariantsTable.stock} + ${item.quantity}`, updatedAt: new Date() })
            .where(eq(productVariantsTable.id, item.variantId));
        } else {
          await tx.update(productsTable)
            .set({ stock: sql`${productsTable.stock} + ${item.quantity}`, updatedAt: new Date() })
            .where(eq(productsTable.id, item.productId));
        }
      }

      return updated;
    });

    // Invalidate products catalog cache so restored stock is immediately available
    invalidateProductsCache();

    res.json(await decorateOrder(cancelledOrder, user));
  } catch (error: any) {
    if (error?.statusCode === 409) {
      res.status(409).json({ error: error.message });
      return;
    }
    next(error);
  }
});

// ------------------------------------------
// Payments & Anti-Fraud Verification (Multitenancy Isolated)
// ------------------------------------------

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
 * 6. Saves a pending report; the order becomes 'paid' only after a platform admin verifies receipt.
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
    // The order remains 'pending_payment' until a platform admin verifies the
    // transfer reached Ruta 44's global account.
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
 * Route 44 admins verify that the payment reached the platform account.
 * Merchant accounts cannot approve or reject the customer's payment report.
 */
router.post("/payments/:paymentId/confirm", requireAuth, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!isPlatformAdmin(user)) {
      res.status(403).json({ error: "Solo el equipo de Ruta 44 puede verificar pagos recibidos en la cuenta de la plataforma." });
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

    // Lock and verify both rows so an order cannot be approved twice or
    // marked paid after another action has already changed its state.
    const result = await db.transaction(async (tx) => {
      const [lockedPayment] = await tx
        .select()
        .from(paymentsTable)
        .where(eq(paymentsTable.id, paymentId))
        .for("update");
      if (!lockedPayment) return { ok: false as const, status: 404 as const, error: "Pago no encontrado." };
      if (lockedPayment.status !== "pending") {
        return { ok: false as const, status: 409 as const, error: "Este pago ya fue revisado." };
      }

      const [lockedOrder] = await tx
        .select()
        .from(ordersTable)
        .where(eq(ordersTable.id, lockedPayment.orderId))
        .for("update");
      if (!lockedOrder) return { ok: false as const, status: 404 as const, error: "Pedido no encontrado." };
      if (lockedOrder.status !== "pending_payment") {
        return { ok: false as const, status: 409 as const, error: "El pedido ya no está pendiente de verificación." };
      }

      const [updatedPayment] = await tx
        .update(paymentsTable)
        .set({ status: "approved" })
        .where(and(eq(paymentsTable.id, paymentId), eq(paymentsTable.status, "pending")))
        .returning();

      const [updatedOrder] = await tx
        .update(ordersTable)
        .set({ status: "paid" })
        .where(and(eq(ordersTable.id, lockedOrder.id), eq(ordersTable.status, "pending_payment")))
        .returning();

      if (!updatedPayment || !updatedOrder) {
        const conflict = new Error("El pago o el pedido cambió mientras se verificaba.");
        (conflict as Error & { statusCode?: number }).statusCode = 409;
        throw conflict;
      }
      return { ok: true as const, payment: updatedPayment, order: updatedOrder };
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({
      message: "Pago recibido por Ruta 44 y pedido habilitado para el comerciante.",
      payment: { ...result.payment, amountBs: Number(result.payment.amountBs) },
      order: await decorateOrder(result.order, user),
    });
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode === 409) {
      res.status(409).json({ error: (error as Error).message });
      return;
    }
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
    if (!isPlatformAdmin(user)) {
      res.status(403).json({ error: "Solo el equipo de Ruta 44 puede rechazar pagos recibidos en la cuenta de la plataforma." });
      return;
    }

    const paymentId = String(req.params.paymentId);
    const result = await db.transaction(async (tx) => {
      const [lockedPayment] = await tx
        .select()
        .from(paymentsTable)
        .where(eq(paymentsTable.id, paymentId))
        .for("update");
      if (!lockedPayment) return { ok: false as const, status: 404 as const, error: "Pago no encontrado." };
      if (lockedPayment.status !== "pending") {
        return { ok: false as const, status: 409 as const, error: "Este pago ya fue revisado." };
      }

      const [updatedPayment] = await tx
        .update(paymentsTable)
        .set({ status: "rejected" })
        .where(and(eq(paymentsTable.id, paymentId), eq(paymentsTable.status, "pending")))
        .returning();
      if (!updatedPayment) return { ok: false as const, status: 409 as const, error: "Este pago ya fue revisado." };
      return { ok: true as const, payment: updatedPayment };
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({
      message: "Pago rechazado.",
      payment: { ...result.payment, amountBs: Number(result.payment.amountBs) },
    });
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------
// Merchant Profile Management
// ------------------------------------------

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

// ------------------------------------------
// Order Ratings & Reputation System (1 to 5 Stars)
// ------------------------------------------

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

// ------------------------------------------
// Admin User Management
// ------------------------------------------

router.get("/admin/users", requireAuth, adminLimiter, async (req, res, next) => {
  try {
    const user = (req as RequestWithUser).user;
    if (!hasPlatformSettingsAccess(user)) {
      res.status(403).json({ error: "No tienes permiso para administrar usuarios." });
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
    if (!hasPlatformSettingsAccess(currentUser)) {
      res.status(403).json({ error: "No tienes permiso para cambiar roles." });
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
        canManagePlatformSettings:
          body.role === "admin" && target.role === "admin"
            ? target.canManagePlatformSettings
            : false,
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

router.patch(
  "/admin/users/:userId/platform-settings-access",
  requireAuth,
  adminLimiter,
  async (req, res, next) => {
    try {
      const currentUser = (req as RequestWithUser).user;
      if (!isSuperAdmin(currentUser)) {
        res.status(403).json({ error: "Solo el Super Admin puede delegar este acceso." });
        return;
      }

      const params = UpdateAdminUserPlatformSettingsAccessParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: "Identificador de usuario inválido." });
        return;
      }
      const parsedBody = UpdateAdminUserPlatformSettingsAccessBody.strict().safeParse(req.body);
      if (!parsedBody.success) {
        res.status(400).json({ error: "Estado de acceso inválido." });
        return;
      }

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
        res.status(400).json({ error: "El acceso del Super Admin no se puede cambiar." });
        return;
      }
      if (parsedBody.data.enabled && target.role !== "admin") {
        res.status(400).json({ error: "Solo se puede habilitar este acceso para usuarios con rol Admin." });
        return;
      }

      const [updated] = await db
        .update(usersTable)
        .set({ canManagePlatformSettings: parsedBody.data.enabled })
        .where(eq(usersTable.id, target.id))
        .returning();
      res.json(publicUser(updated));
    } catch (error) {
      next(error);
    }
  },
);

// ------------------------------------------
// Merchant Profile Management
// ------------------------------------------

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

// ------------------------------------------
// Executive Dashboard Analytics (Admin & Merchant)
// ------------------------------------------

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

// ------------------------------------------
// Merchants Directory List (for Admin assigning sales)
// ------------------------------------------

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

// ------------------------------------------
// Part Requests (Solicitudes de Repuestos)
// ------------------------------------------

router.post("/part-requests", async (req, res, next) => {
  try {
    const { customerName, contactPhone, partDescription, motorcycleModel } = req.body;
    if (!customerName || !contactPhone || !partDescription || !motorcycleModel) {
      res.status(400).json({
        error: "Todos los campos son obligatorios: Nombre, Teléfono/WhatsApp, Modelo de moto y Repuesto solicitado.",
      });
      return;
    }

    const [created] = await db
      .insert(partRequestsTable)
      .values({
        customerName: String(customerName).trim(),
        contactPhone: String(contactPhone).trim(),
        partDescription: String(partDescription).trim(),
        motorcycleModel: String(motorcycleModel).trim(),
        status: "pending",
      })
      .returning();

    res.status(201).json(created);
  } catch (error) {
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

    const { requestId } = req.params;
    const { status, merchantId, saleAmountUsd } = req.body;
    if (!["pending", "contacted", "resolved"].includes(status)) {
      res.status(400).json({ error: "Estado inválido. Opciones válidas: pending, contacted, resolved." });
      return;
    }

    // Only Admin Master can attribute sales or resolve directly
    if (user.role === "merchant") {
      res.status(403).json({
        error: "Los comerciantes deben coordinar la resolución y cotización del repuesto directamente por WhatsApp con el Administrador.",
      });
      return;
    }

    const [existingRequest] = await db
      .select()
      .from(partRequestsTable)
      .where(eq(partRequestsTable.id, String(requestId)))
      .limit(1);

    if (!existingRequest) {
      res.status(404).json({ error: "Solicitud no encontrada." });
      return;
    }

    // When Admin marks request as resolved and attributes it to a merchant:
    // Automatically creates an ad-hoc product and a delivered order for that merchant,
    // so it counts towards the merchant's sales metrics as a direct web sale.
    let createdOrderId: string | null = null;
    if (status === "resolved" && merchantId && Number(saleAmountUsd) > 0) {
      const parsedUsd = Math.round(Number(saleAmountUsd) * 100) / 100;

      const [todayRate] = await db
        .select()
        .from(exchangeRatesTable)
        .where(eq(exchangeRatesTable.effectiveDate, today()))
        .limit(1);
      const rateVal = todayRate ? Number(todayRate.value) : 50;

      const [merchant] = await db
        .select()
        .from(merchantsTable)
        .where(eq(merchantsTable.id, String(merchantId)))
        .limit(1);

      const merchantLabel = merchant?.businessName || merchant?.name || "Comercio Aliado";

      const directOrder = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(440044)`);
        const rules = await activePricingRules(tx);
        const productShape = {
          id: "direct-request-product",
          merchantId: String(merchantId),
          name: existingRequest.partDescription,
          sku: `SOL-${existingRequest.id.slice(0, 6).toUpperCase()}`,
          category: "Solicitud de Repuesto",
        } as typeof productsTable.$inferSelect;
        const markupPercent = effectiveMarkup(productShape, rules).percentage;
        const publicAmountUsd = publicPrice(parsedUsd, markupPercent);
        const surchargeUsd = Number((publicAmountUsd - parsedUsd).toFixed(2));
        const [directProduct] = await tx.insert(productsTable).values({
          merchantId: String(merchantId),
          name: existingRequest.partDescription,
          sku: productShape.sku,
          category: productShape.category,
          description: `Venta directa de repuesto para ${existingRequest.motorcycleModel}`,
          basePriceUsd: parsedUsd,
          markupPercent,
          priceUsd: publicAmountUsd,
          stock: 0,
          imageUrl: null,
          isVisible: false,
          condition: "new",
        }).returning();

        const [createdOrder] = await tx.insert(ordersTable).values({
          customerName: existingRequest.customerName,
          customerPhone: existingRequest.contactPhone,
          status: "delivered",
          totalUsd: publicAmountUsd,
          totalBs: Number((publicAmountUsd * rateVal).toFixed(2)),
          exchangeRate: rateVal,
          deliveryCity: merchant?.city || "Barinas",
          pickupNotes: `Venta directa por solicitud de repuesto atendida por ${merchantLabel}`,
        }).returning();

        await tx.insert(orderItemsTable).values({
          orderId: createdOrder.id,
          productId: directProduct.id,
          merchantId: String(merchantId),
          productName: existingRequest.partDescription,
          quantity: 1,
          unitPriceUsd: publicAmountUsd,
          subtotalUsd: publicAmountUsd,
          baseUnitPriceUsd: parsedUsd,
          basePriceUsd: parsedUsd,
          markupPercent,
          surchargeUsd,
          merchantSubtotalUsd: parsedUsd,
          route44ProfitUsd: surchargeUsd,
          merchantAmountUsd: parsedUsd,
          platformProfitUsd: surchargeUsd,
        });
        return createdOrder;
      });
      createdOrderId = directOrder.id;
    }

    const updateData: any = { status };
    if (merchantId) updateData.assignedMerchantId = String(merchantId);
    if (saleAmountUsd !== undefined && Number(saleAmountUsd) > 0) {
      updateData.saleAmountUsd = Number(saleAmountUsd);
    }

    const [updated] = await db
      .update(partRequestsTable)
      .set(updateData)
      .where(eq(partRequestsTable.id, String(requestId)))
      .returning();

    res.json({
      ...updated,
      createdOrderId,
    });
  } catch (error) {
    next(error);
  }
};

router.get("/part-requests", requireAuth, listPartRequestsHandler);
router.get("/admin/part-requests", requireAuth, listPartRequestsHandler);
router.patch("/part-requests/:requestId", requireAuth, updatePartRequestHandler);
router.patch("/admin/part-requests/:requestId/status", requireAuth, updatePartRequestHandler);

export default router;
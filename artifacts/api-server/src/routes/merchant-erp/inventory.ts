import { Router, type IRouter } from "express";
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import {
  AdjustMerchantInventoryBody,
  AdjustMerchantInventoryResponse,
  CreateMerchantProductVariantBody,
  CreateMerchantProductVariantParams,
  CreateMerchantProductVariantResponse,
  GetMerchantInventorySettingsResponse,
  ListMerchantInventoryAlertsResponse,
  ListMerchantInventoryMovementsQueryParams,
  ListMerchantInventoryMovementsResponse,
  ListMerchantProductVariantsParams,
  ListMerchantProductVariantsResponse,
  UpdateMerchantInventorySettingsBody,
  UpdateMerchantInventorySettingsResponse,
  UpdateMerchantInventoryVariantBody,
  UpdateMerchantInventoryVariantParams,
  UpdateMerchantInventoryVariantResponse,
} from "@workspace/api-zod";
import {
  db,
  merchantInventoryMovementsTable,
  merchantInventoryVariantsTable,
  merchantsTable,
  priceMarkupRulesTable,
  productsTable,
} from "@workspace/db";
import { adminLimiter } from "../../middlewares/rateLimiters";
import { calculatePublicPrice, resolveMarkupPercent, roundUsd } from "../../lib/pricing";
import { requireAuth } from "../auth";
import { getMerchantScope } from "./shared";

const router: IRouter = Router();
const movementTypes = new Set(["adjustment", "purchase", "damage"]);

async function variantResponses(rows: Array<typeof merchantInventoryVariantsTable.$inferSelect>, merchantId: string) {
  if (!rows.length) return [];
  const productIds = [...new Set(rows.map((row) => row.productId))];
  const [products, rules] = await Promise.all([
    db.select({
      id: productsTable.id,
      name: productsTable.name,
      category: productsTable.category,
    }).from(productsTable)
      .where(and(
        eq(productsTable.merchantId, merchantId),
        inArray(productsTable.id, productIds),
      )),
    db.select().from(priceMarkupRulesTable).where(eq(priceMarkupRulesTable.isActive, true)),
  ]);
  const productById = new Map(products.map((product) => [product.id, product]));
  return rows.map((row) => {
    const product = productById.get(row.productId);
    const markupPercent = product
      ? resolveMarkupPercent({ sku: row.sku, name: product.name, category: product.category }, rules)
      : Number(row.markupPercent);
    const basePriceUsd = Number(row.basePriceUsd);
    return {
      ...row,
      basePriceUsd,
      markupPercent,
      priceUsd: calculatePublicPrice(basePriceUsd, markupPercent),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

router.get("/merchant/products/:productId/variants", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = ListMerchantProductVariantsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "El identificador del producto no es válido." });
    return;
  }
  try {
    const [product] = await db.select({ id: productsTable.id }).from(productsTable)
      .where(and(
        eq(productsTable.id, params.data.productId),
        eq(productsTable.merchantId, scope.merchantId),
      ))
      .limit(1);
    if (!product) {
      res.status(404).json({ error: "Producto no encontrado." });
      return;
    }
    const variants = await db.select().from(merchantInventoryVariantsTable)
      .where(and(
        eq(merchantInventoryVariantsTable.productId, product.id),
        eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
      ))
      .orderBy(desc(merchantInventoryVariantsTable.createdAt));
    res.json(ListMerchantProductVariantsResponse.parse(await variantResponses(variants, scope.merchantId)));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/products/:productId/variants", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = CreateMerchantProductVariantParams.safeParse(req.params);
  const parsed = CreateMerchantProductVariantBody.strict().safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({ error: "Revisa los datos de la variante." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [product] = await tx.select().from(productsTable)
        .where(and(
          eq(productsTable.id, params.data.productId),
          eq(productsTable.merchantId, scope.merchantId),
        ))
        .for("update")
        .limit(1);
      if (!product) return { error: "Producto no encontrado.", status: 404 as const };
      const [matchingSku] = await tx.select({ id: productsTable.id }).from(productsTable)
        .where(and(eq(productsTable.merchantId, scope.merchantId), eq(productsTable.sku, parsed.data.sku)))
        .limit(1);
      if (matchingSku) return { error: "Ese SKU ya está asignado a un producto de este comercio.", status: 409 as const };

      const basePriceUsd = roundUsd(parsed.data.basePriceUsd);
      const rules = await tx.select().from(priceMarkupRulesTable).where(eq(priceMarkupRulesTable.isActive, true));
      const markupPercent = resolveMarkupPercent({
        sku: parsed.data.sku,
        name: product.name,
        category: product.category,
      }, rules);
      const stock = parsed.data.stock;
      const [created] = await tx.insert(merchantInventoryVariantsTable).values({
        merchantId: scope.merchantId,
        productId: product.id,
        sku: parsed.data.sku.trim(),
        brand: parsed.data.brand?.trim() ?? "",
        measure: parsed.data.measure?.trim() ?? "",
        side: parsed.data.side?.trim() ?? "",
        size: parsed.data.size?.trim() ?? "",
        color: parsed.data.color?.trim() ?? "",
        condition: parsed.data.condition ?? "new",
        basePriceUsd,
        markupPercent,
        priceUsd: calculatePublicPrice(basePriceUsd, markupPercent),
        stock,
      }).returning();
      if (stock > 0) {
        await tx.insert(merchantInventoryMovementsTable).values({
          merchantId: scope.merchantId,
          productId: product.id,
          variantId: created.id,
          movementType: "opening",
          quantityDelta: stock,
          stockBefore: 0,
          stockAfter: stock,
          reason: "Inventario inicial de la variante",
          createdBy: scope.userId,
        });
      }
      return { row: created };
    });
    if (!("row" in result)) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (!result.row) {
      res.status(500).json({ error: "No se pudo guardar la variante." });
      return;
    }
    const [response] = await variantResponses([result.row], scope.merchantId);
    res.status(201).json(CreateMerchantProductVariantResponse.parse(response));
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Ese SKU ya está en uso en este comercio." });
      return;
    }
    next(error);
  }
});

router.patch("/merchant/inventory/variants/:variantId", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = UpdateMerchantInventoryVariantParams.safeParse(req.params);
  const parsed = UpdateMerchantInventoryVariantBody.strict().safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({ error: "Revisa los datos de la variante." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(merchantInventoryVariantsTable)
        .where(and(
          eq(merchantInventoryVariantsTable.id, params.data.variantId),
          eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
        ))
        .for("update")
        .limit(1);
      if (!existing) return { error: "Variante no encontrada.", status: 404 as const };
      const [product] = await tx.select().from(productsTable)
        .where(and(eq(productsTable.id, existing.productId), eq(productsTable.merchantId, scope.merchantId)))
        .limit(1);
      if (!product) return { error: "Producto no encontrado.", status: 404 as const };

      const nextSku = parsed.data.sku?.trim() ?? existing.sku;
      if (nextSku !== existing.sku) {
        const [productSku] = await tx.select({ id: productsTable.id }).from(productsTable)
          .where(and(eq(productsTable.merchantId, scope.merchantId), eq(productsTable.sku, nextSku)))
          .limit(1);
        if (productSku) return { error: "Ese SKU ya está asignado a un producto de este comercio.", status: 409 as const };
      }
      const basePriceUsd = roundUsd(parsed.data.basePriceUsd ?? Number(existing.basePriceUsd));
      const rules = await tx.select().from(priceMarkupRulesTable).where(eq(priceMarkupRulesTable.isActive, true));
      const markupPercent = resolveMarkupPercent({
        sku: nextSku,
        name: product.name,
        category: product.category,
      }, rules);
      const [updated] = await tx.update(merchantInventoryVariantsTable)
        .set({
          ...parsed.data,
          ...(parsed.data.sku === undefined ? {} : { sku: nextSku }),
          basePriceUsd,
          markupPercent,
          priceUsd: calculatePublicPrice(basePriceUsd, markupPercent),
          updatedAt: new Date(),
        })
        .where(and(
          eq(merchantInventoryVariantsTable.id, existing.id),
          eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
        ))
        .returning();
      return { row: updated };
    });
    if (!("row" in result)) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (!result.row) {
      res.status(500).json({ error: "No se pudo actualizar la variante." });
      return;
    }
    const [response] = await variantResponses([result.row], scope.merchantId);
    res.json(UpdateMerchantInventoryVariantResponse.parse(response));
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Ese SKU ya está en uso en este comercio." });
      return;
    }
    next(error);
  }
});

router.post("/merchant/inventory/adjustments", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = AdjustMerchantInventoryBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa los datos del ajuste de inventario." });
    return;
  }
  const movementType = parsed.data.movementType ?? "adjustment";
  if (
    parsed.data.quantityDelta === 0 ||
    !movementTypes.has(movementType) ||
    (movementType === "purchase" && parsed.data.quantityDelta <= 0) ||
    (movementType === "damage" && parsed.data.quantityDelta >= 0)
  ) {
    res.status(400).json({ error: "El tipo de movimiento no coincide con el cambio de existencias." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [product] = await tx.select().from(productsTable)
        .where(and(
          eq(productsTable.id, parsed.data.productId),
          eq(productsTable.merchantId, scope.merchantId),
        ))
        .limit(1);
      if (!product) return { error: "Producto no encontrado.", status: 404 as const };

      let before: number;
      let variantId: string | null = null;
      if (parsed.data.variantId) {
        const [variant] = await tx.select().from(merchantInventoryVariantsTable)
          .where(and(
            eq(merchantInventoryVariantsTable.id, parsed.data.variantId),
            eq(merchantInventoryVariantsTable.productId, product.id),
            eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
          ))
          .for("update")
          .limit(1);
        if (!variant) return { error: "La variante no pertenece a este producto o comercio.", status: 404 as const };
        before = variant.stock;
        variantId = variant.id;
      } else {
        const [lockedProduct] = await tx.select().from(productsTable)
          .where(and(
            eq(productsTable.id, product.id),
            eq(productsTable.merchantId, scope.merchantId),
          ))
          .for("update")
          .limit(1);
        if (!lockedProduct) return { error: "Producto no encontrado.", status: 404 as const };
        before = lockedProduct.stock;
      }

      const after = before + parsed.data.quantityDelta;
      if (after < 0) return { error: "El ajuste dejaría existencias negativas.", status: 409 as const };
      if (after > 1_000_000) return { error: "El ajuste supera el límite de existencias.", status: 400 as const };
      if (variantId) {
        await tx.update(merchantInventoryVariantsTable)
          .set({ stock: after, updatedAt: new Date() })
          .where(and(
            eq(merchantInventoryVariantsTable.id, variantId),
            eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
          ));
      } else {
        await tx.update(productsTable)
          .set({ stock: after, updatedAt: new Date() })
          .where(and(eq(productsTable.id, product.id), eq(productsTable.merchantId, scope.merchantId)));
      }

      const [movement] = await tx.insert(merchantInventoryMovementsTable).values({
        merchantId: scope.merchantId,
        productId: product.id,
        variantId,
        movementType,
        quantityDelta: parsed.data.quantityDelta,
        stockBefore: before,
        stockAfter: after,
        reason: parsed.data.reason.trim(),
        createdBy: scope.userId,
      }).returning();
      return {
        movement,
        productName: product.name,
        variantSku: variantId
          ? (await tx.select({ sku: merchantInventoryVariantsTable.sku }).from(merchantInventoryVariantsTable)
              .where(eq(merchantInventoryVariantsTable.id, variantId)).limit(1))[0]?.sku ?? null
          : null,
      };
    });
    if (!("movement" in result)) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (!result.movement) {
      res.status(500).json({ error: "No se pudo guardar el movimiento." });
      return;
    }
    res.status(201).json(AdjustMerchantInventoryResponse.parse({
      ...result.movement,
      productName: result.productName,
      variantSku: result.variantSku,
      createdAt: result.movement.createdAt.toISOString(),
    }));
  } catch (error) {
    next(error);
  }
});

router.get("/merchant/inventory/movements", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = ListMerchantInventoryMovementsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Los filtros del historial no son válidos." });
    return;
  }
  try {
    const filters = [eq(merchantInventoryMovementsTable.merchantId, scope.merchantId)];
    if (parsed.data.productId) filters.push(eq(merchantInventoryMovementsTable.productId, parsed.data.productId));
    const rows = await db.select({
      movement: merchantInventoryMovementsTable,
      productName: productsTable.name,
      variantSku: merchantInventoryVariantsTable.sku,
    })
      .from(merchantInventoryMovementsTable)
      .innerJoin(productsTable, and(
        eq(productsTable.id, merchantInventoryMovementsTable.productId),
        eq(productsTable.merchantId, scope.merchantId),
      ))
      .leftJoin(merchantInventoryVariantsTable, and(
        eq(merchantInventoryVariantsTable.id, merchantInventoryMovementsTable.variantId),
        eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
      ))
      .where(and(...filters))
      .orderBy(desc(merchantInventoryMovementsTable.createdAt))
      .limit(parsed.data.limit ?? 50);
    res.json(ListMerchantInventoryMovementsResponse.parse(rows.map(({ movement, productName, variantSku }) => ({
      ...movement,
      productName,
      variantSku: variantSku ?? null,
      createdAt: movement.createdAt.toISOString(),
    }))));
  } catch (error) {
    next(error);
  }
});

router.get("/merchant/inventory/alerts", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  try {
    const [merchant] = await db.select({ lowStockThreshold: merchantsTable.lowStockThreshold })
      .from(merchantsTable)
      .where(eq(merchantsTable.id, scope.merchantId))
      .limit(1);
    if (!merchant) {
      res.status(404).json({ error: "Comercio no encontrado." });
      return;
    }
    const [products, variants] = await Promise.all([
      db.select().from(productsTable)
        .where(and(
          eq(productsTable.merchantId, scope.merchantId),
          lte(productsTable.stock, merchant.lowStockThreshold),
        )),
      db.select({
        variant: merchantInventoryVariantsTable,
        productName: productsTable.name,
      })
        .from(merchantInventoryVariantsTable)
        .innerJoin(productsTable, and(
          eq(productsTable.id, merchantInventoryVariantsTable.productId),
          eq(productsTable.merchantId, scope.merchantId),
        ))
        .where(and(
          eq(merchantInventoryVariantsTable.merchantId, scope.merchantId),
          eq(merchantInventoryVariantsTable.isActive, true),
          lte(merchantInventoryVariantsTable.stock, merchant.lowStockThreshold),
        )),
    ]);
    res.json(ListMerchantInventoryAlertsResponse.parse([
      ...products.map((product) => ({
        itemType: "product",
        productId: product.id,
        variantId: null,
        productName: product.name,
        sku: product.sku,
        stock: product.stock,
        threshold: merchant.lowStockThreshold,
      })),
      ...variants.map(({ variant, productName }) => ({
        itemType: "variant",
        productId: variant.productId,
        variantId: variant.id,
        productName,
        sku: variant.sku,
        stock: variant.stock,
        threshold: merchant.lowStockThreshold,
      })),
    ]));
  } catch (error) {
    next(error);
  }
});

router.get("/merchant/inventory/settings", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  try {
    const [merchant] = await db.select({ lowStockThreshold: merchantsTable.lowStockThreshold })
      .from(merchantsTable)
      .where(eq(merchantsTable.id, scope.merchantId))
      .limit(1);
    if (!merchant) {
      res.status(404).json({ error: "Comercio no encontrado." });
      return;
    }
    res.json(GetMerchantInventorySettingsResponse.parse(merchant));
  } catch (error) {
    next(error);
  }
});

router.patch("/merchant/inventory/settings", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = UpdateMerchantInventorySettingsBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "El umbral de existencias debe estar entre 0 y 1.000.000." });
    return;
  }
  try {
    const [merchant] = await db.update(merchantsTable)
      .set({ lowStockThreshold: parsed.data.lowStockThreshold })
      .where(eq(merchantsTable.id, scope.merchantId))
      .returning({ lowStockThreshold: merchantsTable.lowStockThreshold });
    if (!merchant) {
      res.status(404).json({ error: "Comercio no encontrado." });
      return;
    }
    res.json(UpdateMerchantInventorySettingsResponse.parse(merchant));
  } catch (error) {
    next(error);
  }
});

export default router;

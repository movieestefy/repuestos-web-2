import { Router, type IRouter } from "express";
import { createHash } from "node:crypto";
import { and, count, desc, eq, sql } from "drizzle-orm";
import {
  ApplyPriceMarkupBody,
  ApplyPriceMarkupResponse,
  ListPriceMarkupRulesResponse,
  PreviewPriceMarkupBody,
  PreviewPriceMarkupResponse,
} from "@workspace/api-zod";
import type { PriceMarkupScope } from "@workspace/api-zod";
import {
  db,
  priceMarkupAuditTable,
  priceMarkupRulesTable,
  productsTable,
} from "@workspace/db";
import { adminLimiter } from "../middlewares/rateLimiters";
import { invalidateProductsCache } from "../lib/cache";
import { calculatePublicPrice, MAX_MARKUP_TARGET_PRODUCTS, resolveMarkupPercent, roundUsd } from "../lib/pricing";
import { requireAuth, type RequestWithUser } from "./auth";
import type { PriceMarkupRule } from "@workspace/db";

const router: IRouter = Router();

type MarkupInput = {
  scope: PriceMarkupScope;
  matcher?: string;
  markupPercent: number;
};

type PreviewProduct = {
  id: string;
  name: string;
  sku: string;
  category: string;
  basePriceUsd: number;
  priceUsd: number;
  markupPercent: number;
};

class PricingHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function isSuperAdminRequest(req: Parameters<typeof requireAuth>[0]): boolean {
  return (req as RequestWithUser).user?.role === "SUPER_ADMIN";
}

function normalizeMarkupInput(input: MarkupInput): { scope: PriceMarkupScope; matcher: string; markupPercent: number } {
  const matcher = (input.matcher ?? "").trim().toLowerCase();
  if (input.scope === "global") {
    if (matcher) throw new PricingHttpError(400, "La regla global no acepta un texto de coincidencia.");
    return { scope: input.scope, matcher: "", markupPercent: input.markupPercent };
  }
  if (!matcher || matcher.length > 120) {
    throw new PricingHttpError(400, "Indica una categoría o texto de coincidencia válido.");
  }
  return { scope: input.scope, matcher, markupPercent: input.markupPercent };
}

function targetFilter(scope: PriceMarkupScope, matcher: string) {
  if (scope === "global") return undefined;
  if (scope === "category") {
    return sql`lower(${productsTable.category}) = ${matcher}`;
  }
  return sql`position(${matcher} in lower(${productsTable.sku})) > 0
    OR position(${matcher} in lower(${productsTable.name})) > 0`;
}

function filterConditions(scope: PriceMarkupScope, matcher: string) {
  const filter = targetFilter(scope, matcher);
  return filter ? [filter] : [];
}

function rulesForSimulation(
  currentRules: readonly PriceMarkupRule[],
  input: { scope: PriceMarkupScope; matcher: string; markupPercent: number },
): PriceMarkupRule[] {
  const remaining = currentRules.filter(
    (rule) => !(rule.scope === input.scope && rule.matcher === input.matcher),
  );
  return [
    ...remaining,
    {
      id: "preview",
      scope: input.scope,
      matcher: input.matcher,
      markupPercent: roundUsd(input.markupPercent),
      isActive: true,
      createdBy: "preview",
      createdAt: new Date(),
    },
  ];
}

function calculatePreview(
  products: readonly PreviewProduct[],
  currentRules: readonly PriceMarkupRule[],
  input: { scope: PriceMarkupScope; matcher: string; markupPercent: number },
) {
  const simulatedRules = rulesForSimulation(currentRules, input);
  const changedRows: Array<{
    productId: string;
    name: string;
    sku: string;
    basePriceUsd: number;
    currentPriceUsd: number;
    newPriceUsd: number;
    currentMarkupPercent: number;
    newMarkupPercent: number;
  }> = [];
  const snapshot = products
    .map((product) => {
      const basePriceUsd = Number(product.basePriceUsd);
      const currentPriceUsd = Number(product.priceUsd);
      const currentMarkupPercent = Number(product.markupPercent);
      const newMarkupPercent = resolveMarkupPercent(product, simulatedRules);
      const newPriceUsd = calculatePublicPrice(basePriceUsd, newMarkupPercent);
      const changed = newPriceUsd !== currentPriceUsd || newMarkupPercent !== currentMarkupPercent;
      if (changed) {
        changedRows.push({
          productId: product.id,
          name: product.name,
          sku: product.sku,
          basePriceUsd,
          currentPriceUsd,
          newPriceUsd,
          currentMarkupPercent,
          newMarkupPercent,
        });
      }
      return {
        id: product.id,
        basePriceUsd,
        currentPriceUsd,
        currentMarkupPercent,
        newPriceUsd,
        newMarkupPercent,
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
  const previewToken = createHash("sha256")
    .update(JSON.stringify({ input, snapshot }))
    .digest("hex");

  return {
    matchedProductCount: products.length,
    changedProductCount: changedRows.length,
    previewToken,
    sample: changedRows.slice(0, 10),
  };
}

router.get("/admin/pricing/rules", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  try {
    if (!isSuperAdminRequest(req)) {
      res.status(403).json({ error: "Solo el superadministrador puede consultar estas reglas." });
      return;
    }
    const rules = await db
      .select()
      .from(priceMarkupRulesTable)
      .orderBy(desc(priceMarkupRulesTable.createdAt));
    res.json(ListPriceMarkupRulesResponse.parse(rules));
  } catch (error) {
    next(error);
  }
});

router.post("/admin/pricing/preview", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  try {
    if (!isSuperAdminRequest(req)) {
      res.status(403).json({ error: "Solo el superadministrador puede previsualizar recargos." });
      return;
    }
    const parsed = PreviewPriceMarkupBody.strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Los datos de la regla no son válidos." });
      return;
    }
    const input = normalizeMarkupInput(parsed.data);
    const conditions = filterConditions(input.scope, input.matcher);
    const [{ value: matchedProductCount }] = await db
      .select({ value: count() })
      .from(productsTable)
      .where(conditions.length ? and(...conditions) : undefined);
    const matchedCount = Number(matchedProductCount ?? 0);
    if (matchedCount > MAX_MARKUP_TARGET_PRODUCTS) {
      res.status(413).json({
        error: `La regla alcanza ${matchedCount} productos; limita cada aplicación a ${MAX_MARKUP_TARGET_PRODUCTS}.`,
      });
      return;
    }

    const [products, rules] = await Promise.all([
      db
        .select({
          id: productsTable.id,
          name: productsTable.name,
          sku: productsTable.sku,
          category: productsTable.category,
          basePriceUsd: productsTable.basePriceUsd,
          priceUsd: productsTable.priceUsd,
          markupPercent: productsTable.markupPercent,
        })
        .from(productsTable)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(productsTable.name),
      db.select().from(priceMarkupRulesTable).where(eq(priceMarkupRulesTable.isActive, true)),
    ]);
    const preview = calculatePreview(products, rules, input);
    res.json(PreviewPriceMarkupResponse.parse({ ...preview, matchedProductCount: matchedCount }));
  } catch (error) {
    if (error instanceof PricingHttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.post("/admin/pricing/apply", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  try {
    const user = (req as RequestWithUser).user;
    if (user?.role !== "SUPER_ADMIN") {
      res.status(403).json({ error: "Solo el superadministrador puede aplicar recargos." });
      return;
    }
    const parsed = ApplyPriceMarkupBody.strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Los datos de la regla no son válidos." });
      return;
    }
    const input = normalizeMarkupInput(parsed.data);
    if (parsed.data.expectedProductCount > MAX_MARKUP_TARGET_PRODUCTS) {
      res.status(400).json({ error: "La vista previa excede el límite de productos por aplicación." });
      return;
    }
    const conditions = filterConditions(input.scope, input.matcher);

    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(44291710421)`);
      const products = await tx
        .select({
          id: productsTable.id,
          name: productsTable.name,
          sku: productsTable.sku,
          category: productsTable.category,
          basePriceUsd: productsTable.basePriceUsd,
          priceUsd: productsTable.priceUsd,
          markupPercent: productsTable.markupPercent,
        })
        .from(productsTable)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(productsTable.id)
        .limit(MAX_MARKUP_TARGET_PRODUCTS + 1)
        .for("update");

      if (products.length !== parsed.data.expectedProductCount) {
        throw new PricingHttpError(409, "El catálogo cambió desde la vista previa. Genera una vista previa nueva.");
      }
      if (products.length > MAX_MARKUP_TARGET_PRODUCTS) {
        throw new PricingHttpError(413, "La aplicación supera el límite de productos permitido.");
      }

      const currentRules = await tx
        .select()
        .from(priceMarkupRulesTable)
        .where(eq(priceMarkupRulesTable.isActive, true))
        .for("update");
      const preview = calculatePreview(products, currentRules, input);
      if (preview.previewToken !== parsed.data.previewToken) {
        throw new PricingHttpError(409, "Los precios cambiaron desde la vista previa. Genera una vista previa nueva.");
      }

      await tx
        .update(priceMarkupRulesTable)
        .set({ isActive: false })
        .where(
          and(
            eq(priceMarkupRulesTable.scope, input.scope),
            eq(priceMarkupRulesTable.matcher, input.matcher),
            eq(priceMarkupRulesTable.isActive, true),
          ),
        );
      const [rule] = await tx
        .insert(priceMarkupRulesTable)
        .values({
          scope: input.scope,
          matcher: input.matcher,
          markupPercent: input.markupPercent,
          isActive: true,
          createdBy: user.id,
        })
        .returning();
      const activeRules = await tx
        .select()
        .from(priceMarkupRulesTable)
        .where(eq(priceMarkupRulesTable.isActive, true));

      let changedProducts = 0;
      for (const product of products) {
        const markupPercent = resolveMarkupPercent(product, activeRules);
        const priceUsd = calculatePublicPrice(Number(product.basePriceUsd), markupPercent);
        if (priceUsd !== Number(product.priceUsd) || markupPercent !== Number(product.markupPercent)) {
          await tx
            .update(productsTable)
            .set({ priceUsd, markupPercent, updatedAt: new Date() })
            .where(eq(productsTable.id, product.id));
          changedProducts++;
        }
      }

      const [audit] = await tx
        .insert(priceMarkupAuditTable)
        .values({
          ruleId: rule.id,
          scope: input.scope,
          matcher: input.matcher,
          markupPercent: input.markupPercent,
          affectedProducts: products.length,
          createdBy: user.id,
        })
        .returning({ id: priceMarkupAuditTable.id });

      return { rule, affectedProducts: products.length, changedProducts, auditId: audit.id };
    });

    invalidateProductsCache();
    res.json(ApplyPriceMarkupResponse.parse(result));
  } catch (error) {
    if (error instanceof PricingHttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    next(error);
  }
});

export default router;

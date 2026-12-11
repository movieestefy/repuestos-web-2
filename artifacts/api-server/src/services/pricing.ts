import type { Product, ProductVariant, PricingRule } from "@workspace/db";

type RuleLike = Pick<PricingRule, "id" | "scope" | "category" | "matchText" | "productId" | "percentage" | "isActive" | "createdAt">;

const priority: Record<string, number> = {
  product: 4,
  match: 3,
  category: 2,
  global: 1,
};

export function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError("El monto debe ser finito y no negativo.");
  }
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function publicPrice(basePriceUsd: number, percentage: number): number {
  if (!Number.isFinite(basePriceUsd) || basePriceUsd < 0 || basePriceUsd > 999_999_999.99) {
    throw new RangeError("El precio base está fuera del rango permitido.");
  }
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new RangeError("El porcentaje de recargo está fuera del rango permitido.");
  }
  return roundUsd(basePriceUsd * (1 + percentage / 100));
}

export function saleFinancialSnapshot(basePriceUsd: number, percentage: number, quantity: number) {
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 20) {
    throw new RangeError("La cantidad de venta está fuera del rango permitido.");
  }
  const roundedBasePriceUsd = roundUsd(basePriceUsd);
  const markupPercent = roundUsd(percentage);
  const unitPriceUsd = publicPrice(roundedBasePriceUsd, markupPercent);
  const subtotalUsd = roundUsd(unitPriceUsd * quantity);
  const merchantAmountUsd = roundUsd(roundedBasePriceUsd * quantity);
  const surchargeUsd = roundUsd(subtotalUsd - merchantAmountUsd);
  return {
    unitPriceUsd,
    subtotalUsd,
    basePriceUsd: roundedBasePriceUsd,
    markupPercent,
    surchargeUsd,
    route44ProfitUsd: surchargeUsd,
    merchantAmountUsd,
    baseUnitPriceUsd: roundedBasePriceUsd,
    merchantSubtotalUsd: merchantAmountUsd,
    platformProfitUsd: surchargeUsd,
  };
}

export type CheckoutLine = {
  productId: string;
  variantId?: string | null;
  quantity: number;
};

export function aggregateCheckoutSelections(items: readonly CheckoutLine[]) {
  const selections = new Map<string, { productId: string; variantId: string | null; quantity: number }>();
  const variantOwners = new Map<string, string>();
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 20) {
      throw new RangeError("La cantidad de venta está fuera del rango permitido.");
    }
    const variantId = item.variantId ?? null;
    if (variantId) {
      const existingOwner = variantOwners.get(variantId);
      if (existingOwner && existingOwner !== item.productId) {
        throw new RangeError("La variación no corresponde al repuesto indicado.");
      }
      variantOwners.set(variantId, item.productId);
    }
    const selectionKey = `${item.productId}:${variantId ?? "base"}`;
    const current = selections.get(selectionKey);
    const quantity = (current?.quantity ?? 0) + item.quantity;
    if (quantity > 20) {
      throw new RangeError("La cantidad agregada por producto no puede superar 20 unidades.");
    }
    selections.set(selectionKey, { productId: item.productId, variantId, quantity });
  }
  return selections;
}

export function matchesRuleTarget(
  rule: Pick<RuleLike, "scope" | "category" | "matchText" | "productId">,
  product: Product,
): boolean {
  if (rule.scope === "global") return true;
  if (rule.scope === "category") return product.category.toLocaleLowerCase() === rule.category?.toLocaleLowerCase();
  if (rule.scope === "product") return product.id === rule.productId;
  const term = rule.matchText?.toLocaleLowerCase() ?? "";
  return Boolean(term && (product.name.toLocaleLowerCase().includes(term) || product.sku.toLocaleLowerCase().includes(term)));
}

export function effectiveMarkup(
  product: Product,
  rules: RuleLike[],
  variant?: Pick<ProductVariant, "name" | "sku">,
): { percentage: number; scope: string } {
  const matches = rules.filter((rule) => {
    if (!rule.isActive) return false;
    if (rule.scope === "match" && variant) {
      const term = rule.matchText?.toLocaleLowerCase() ?? "";
      if (term && (variant.name.toLocaleLowerCase().includes(term) || variant.sku.toLocaleLowerCase().includes(term))) return true;
    }
    return matchesRuleTarget(rule, product);
  });

  matches.sort((a, b) =>
    priority[b.scope] - priority[a.scope] || b.createdAt.getTime() - a.createdAt.getTime(),
  );

  return matches[0]
    ? { percentage: Number(matches[0].percentage), scope: matches[0].scope }
    : { percentage: 0, scope: "none" };
}

export function matchesVariantRule(
  rule: Pick<RuleLike, "scope" | "category" | "matchText" | "productId">,
  product: Product,
  variant: Pick<ProductVariant, "name" | "sku">,
): boolean {
  if (rule.scope === "match") {
    const term = rule.matchText?.toLocaleLowerCase() ?? "";
    return Boolean(term && (
      product.name.toLocaleLowerCase().includes(term) ||
      product.sku.toLocaleLowerCase().includes(term) ||
      variant.name.toLocaleLowerCase().includes(term) ||
      variant.sku.toLocaleLowerCase().includes(term)
    ));
  }
  return matchesRuleTarget(rule, product);
}

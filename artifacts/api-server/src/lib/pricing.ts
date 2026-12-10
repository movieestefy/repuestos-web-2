export const MAX_MARKUP_PERCENT = 500;
export const MAX_BASE_PRICE_USD = 999_999_999.99;
export const MAX_MARKUP_TARGET_PRODUCTS = 1000;

export type ProductPricingInput = {
  sku: string;
  name: string;
  category: string;
};

export type MarkupRuleInput = {
  scope: string;
  matcher: string;
  markupPercent: number | string;
  isActive?: boolean;
  createdAt?: Date | string;
};

function compareCreatedAtDesc(left: MarkupRuleInput, right: MarkupRuleInput): number {
  const leftTime = left.createdAt ? new Date(left.createdAt).getTime() : 0;
  const rightTime = right.createdAt ? new Date(right.createdAt).getTime() : 0;
  return rightTime - leftTime;
}

export function resolveMarkupPercent(
  product: ProductPricingInput,
  rules: readonly MarkupRuleInput[],
): number {
  const normalizedSku = product.sku.trim().toLowerCase();
  const normalizedName = product.name.trim().toLowerCase();
  const normalizedCategory = product.category.trim().toLowerCase();
  const activeRules = rules.filter((rule) => rule.isActive !== false);

  const exactSkuRules = activeRules
    .filter((rule) => rule.scope === "match" && rule.matcher.trim().toLowerCase() === normalizedSku)
    .sort(compareCreatedAtDesc);
  if (exactSkuRules[0]) return Number(exactSkuRules[0].markupPercent);

  const textMatches = activeRules
    .filter((rule) => {
      if (rule.scope !== "match") return false;
      const matcher = rule.matcher.trim().toLowerCase();
      return matcher.length > 0 && (normalizedSku.includes(matcher) || normalizedName.includes(matcher));
    })
    .sort((left, right) => {
      const lengthDifference = right.matcher.trim().length - left.matcher.trim().length;
      return lengthDifference || compareCreatedAtDesc(left, right);
    });
  if (textMatches[0]) return Number(textMatches[0].markupPercent);

  const categoryRules = activeRules
    .filter(
      (rule) =>
        rule.scope === "category" &&
        rule.matcher.trim().toLowerCase() === normalizedCategory,
    )
    .sort(compareCreatedAtDesc);
  if (categoryRules[0]) return Number(categoryRules[0].markupPercent);

  const globalRule = activeRules
    .filter((rule) => rule.scope === "global")
    .sort(compareCreatedAtDesc)[0];
  return Number(globalRule?.markupPercent ?? 0);
}

export function calculatePublicPrice(basePriceUsd: number, markupPercent: number): number {
  if (!Number.isFinite(basePriceUsd) || basePriceUsd < 0 || basePriceUsd > MAX_BASE_PRICE_USD) {
    throw new RangeError("El precio base está fuera del rango permitido.");
  }
  if (
    !Number.isFinite(markupPercent) ||
    markupPercent < 0 ||
    markupPercent > MAX_MARKUP_PERCENT
  ) {
    throw new RangeError("El porcentaje de recargo está fuera del rango permitido.");
  }

  const normalizedBasePrice = roundUsd(basePriceUsd);
  const normalizedMarkupPercent = roundUsd(markupPercent);
  const price =
    Math.round(
      (normalizedBasePrice * (1 + normalizedMarkupPercent / 100) + Number.EPSILON) * 100,
    ) / 100;
  if (!Number.isFinite(price) || price > MAX_BASE_PRICE_USD * (1 + MAX_MARKUP_PERCENT / 100)) {
    throw new RangeError("El precio público calculado está fuera del rango permitido.");
  }
  return price;
}

export function roundUsd(amount: number): number {
  if (!Number.isFinite(amount) || amount < 0) {
    throw new RangeError("El monto debe ser un número finito no negativo.");
  }
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

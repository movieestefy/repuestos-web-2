import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { build } from "esbuild";

const tempDir = await import("node:fs/promises").then(({ mkdtemp }) =>
  mkdtemp(path.join(os.tmpdir(), "marketplace-pricing-tests-")),
);
let pricing;
let validation;
let authorization;

before(async () => {
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: {
      pricing: "src/services/pricing.ts",
      validation: "../../lib/api-zod/src/strict-pricing.ts",
      authorization: "src/lib/authorization.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outdir: tempDir,
  });
  [pricing, validation, authorization] = await Promise.all(
    ["pricing", "validation", "authorization"].map(async (name) =>
      import(pathToFileURL(path.join(tempDir, `${name}.js`)).href),
    ),
  );
});

after(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(tempDir, { recursive: true, force: true });
});

const makeProduct = () => ({
  id: "product-1",
  merchantId: "merchant-1",
  name: "Pastillas de freno",
  sku: "BRK-100",
  category: "Frenos",
});

const rule = (scope, percentage, extra = {}, createdAt = 1) => ({
  id: `${scope}-${percentage}`,
  scope,
  category: null,
  matchText: null,
  productId: null,
  percentage,
  isActive: true,
  createdAt: new Date(createdAt),
  ...extra,
});

test("precio final redondea y conserva una fotografía financiera por línea", () => {
  assert.equal(pricing.publicPrice(10, 0), 10);
  assert.equal(pricing.publicPrice(10, 100), 20);
  assert.deepEqual(pricing.saleFinancialSnapshot(10, 12.5, 3), {
    unitPriceUsd: 11.25,
    subtotalUsd: 33.75,
    basePriceUsd: 10,
    markupPercent: 12.5,
    surchargeUsd: 3.75,
    route44ProfitUsd: 3.75,
    merchantAmountUsd: 30,
    baseUnitPriceUsd: 10,
    merchantSubtotalUsd: 30,
    platformProfitUsd: 3.75,
  });
});

test("la precedencia de reglas respeta producto, coincidencia, categoría y global", () => {
  const product = makeProduct();
  const rules = [
    rule("global", 10),
    rule("category", 20, { category: "Frenos" }),
    rule("match", 30, { matchText: "BRK" }),
    rule("product", 40, { productId: product.id }),
  ];
  assert.deepEqual(pricing.effectiveMarkup(product, rules), { percentage: 40, scope: "product" });
  assert.deepEqual(pricing.effectiveMarkup(product, rules.slice(0, 3)), { percentage: 30, scope: "match" });
  assert.deepEqual(pricing.effectiveMarkup(product, rules.slice(0, 2)), { percentage: 20, scope: "category" });
  assert.deepEqual(pricing.effectiveMarkup(product, rules.slice(0, 1)), { percentage: 10, scope: "global" });
});

test("una coincidencia de regla también encuentra SKU de variación", () => {
  const product = makeProduct();
  const match = rule("match", 17, { matchText: "XL" });
  assert.equal(pricing.matchesVariantRule(match, product, { name: "Tamaño XL", sku: "BRK-XL" }), true);
  assert.deepEqual(
    pricing.effectiveMarkup(product, [match], { name: "Tamaño XL", sku: "BRK-XL" }),
    { percentage: 17, scope: "match" },
  );
});

test("reglas rechazan porcentajes fuera de rango, filtros extra y rol falsificado", () => {
  const { strictPricingRuleInput } = validation;
  assert.equal(strictPricingRuleInput.safeParse({ scope: "global", percentage: 0 }).success, true);
  assert.equal(strictPricingRuleInput.safeParse({ scope: "global", percentage: 100 }).success, true);
  assert.equal(strictPricingRuleInput.safeParse({ scope: "global", percentage: 100.01 }).success, false);
  assert.equal(strictPricingRuleInput.safeParse({ scope: "global", percentage: -1 }).success, false);
  assert.equal(strictPricingRuleInput.safeParse({ scope: "global", percentage: 5, category: "Frenos" }).success, false);
  assert.equal(strictPricingRuleInput.safeParse({ scope: "global", percentage: 5, role: "SUPER_ADMIN" }).success, false);
});

test("pedidos rechazan cantidades no positivas y montos enviados por el cliente", () => {
  const { strictCreateOrderInput } = validation;
  const validOrder = {
    items: [{ productId: "d7b7c8cc-88d4-4cab-aaf0-b4d7b6ce6f2b", quantity: 1 }],
    customerName: "Cliente de prueba",
    customerPhone: "04121234567",
    deliveryCity: "Barinas",
  };
  assert.equal(strictCreateOrderInput.safeParse(validOrder).success, true);
  assert.equal(
    strictCreateOrderInput.safeParse({ ...validOrder, items: [{ ...validOrder.items[0], quantity: 0 }] }).success,
    false,
  );
  assert.equal(
    strictCreateOrderInput.safeParse({ ...validOrder, items: [{ ...validOrder.items[0], priceUsd: 0.01 }] }).success,
    false,
  );
});

test("las líneas repetidas se agregan antes de reservar stock", () => {
  assert.equal(pricing.aggregateCheckoutSelections([
    { productId: "product-1", quantity: 8 },
    { productId: "product-1", quantity: 12 },
  ]).get("product-1:base").quantity, 20);
  assert.throws(() => pricing.aggregateCheckoutSelections([
    { productId: "product-1", quantity: 8 },
    { productId: "product-1", quantity: 13 },
  ]), /no puede superar 20/);
  assert.throws(() => pricing.aggregateCheckoutSelections([
    { productId: "product-1", variantId: "variant-1", quantity: 1 },
    { productId: "product-2", variantId: "variant-1", quantity: 1 },
  ]), /no corresponde/);
});

test("cotizaciones de solicitud rechazan importes negativos y campos no permitidos", () => {
  const { strictPartRequestUpdateInput } = validation;
  const valid = { status: "resolved", merchantId: "d7b7c8cc-88d4-4cab-aaf0-b4d7b6ce6f2b", saleAmountUsd: 0 };
  assert.equal(strictPartRequestUpdateInput.safeParse(valid).success, true);
  assert.equal(strictPartRequestUpdateInput.safeParse({ ...valid, saleAmountUsd: -0.01 }).success, false);
  assert.equal(strictPartRequestUpdateInput.safeParse({ ...valid, markupPercent: 0 }).success, false);
});

test("RBAC ignora metadatos de rol y bloquea recursos de otro comercio", () => {
  const { hasSuperAdminRole, canManageMerchantResource, canViewMerchantFinancials } = authorization;
  const merchant = { role: "merchant", merchantId: "merchant-1", publicMetadata: { role: "SUPER_ADMIN" } };
  assert.equal(hasSuperAdminRole(merchant), false);
  assert.equal(canManageMerchantResource(merchant, "merchant-1"), true);
  assert.equal(canManageMerchantResource(merchant, "merchant-2"), false);
  assert.equal(canViewMerchantFinancials(merchant, "merchant-2"), false);
  assert.equal(canViewMerchantFinancials({ role: "admin" }, "merchant-1"), false);
  assert.equal(canViewMerchantFinancials({ role: "SUPER_ADMIN" }, "merchant-2"), true);
});

test("las mutaciones de precio comparten un bloqueo PostgreSQL y el checkout bloquea inventario", async () => {
  const source = await readFile(path.join(process.cwd(), "src/routes/marketplace.ts"), "utf8");
  assert.match(source, /pg_advisory_xact_lock\(440044\)/);
  assert.match(source, /pg_advisory_xact_lock_shared\(440044\)/);
  assert.match(source, /\.for\("update"\)/);
  assert.match(source, /const order = await db\.transaction\(async \(tx\)/);
});

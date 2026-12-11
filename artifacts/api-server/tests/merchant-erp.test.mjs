import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { build } from "esbuild";

const tempDir = await import("node:fs/promises").then(({ mkdtemp }) =>
  mkdtemp(path.join(os.tmpdir(), "merchant-erp-tests-")),
);
let scope;
let schemas;
let validation;
let ledgerMath;

before(async () => {
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: {
      scope: "src/lib/merchantScope.ts",
      schemas: "../../lib/api-zod/src/generated/api.ts",
      validation: "../../lib/api-zod/src/strict-merchant-erp.ts",
      ledgerMath: "src/lib/ledgerMath.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outdir: tempDir,
  });
  [scope, schemas, validation, ledgerMath] = await Promise.all(
    ["scope", "schemas", "validation", "ledgerMath"].map(async (name) =>
      import(pathToFileURL(path.join(tempDir, `${name}.js`)).href),
    ),
  );
});

after(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(tempDir, { recursive: true, force: true });
});

test("tenant scope comes from the authenticated merchant, not client input", () => {
  assert.deepEqual(
    scope.resolveMerchantScope({ id: "user-a", role: "merchant", merchantId: "merchant-a" }),
    { userId: "user-a", merchantId: "merchant-a" },
  );
  assert.equal(scope.resolveMerchantScope({ id: "user-b", role: "merchant", merchantId: "merchant-b" }).merchantId, "merchant-b");
  assert.equal(scope.resolveMerchantScope({ id: "user-a", role: "customer", merchantId: "merchant-a" }), null);
  assert.equal(scope.resolveMerchantScope({ id: "user-a", role: "merchant", merchantId: null }), null);
});

test("ERP input schemas reject forged ownership and server-calculated fields", () => {
  const customer = { name: "Cliente de prueba" };
  assert.equal(schemas.CreateMerchantCustomerBody.strict().safeParse(customer).success, true);
  assert.equal(schemas.CreateMerchantCustomerBody.strict().safeParse({ ...customer, merchantId: "merchant-b" }).success, false);

  const variant = { sku: "VAR-01", basePriceUsd: 10, stock: 2 };
  assert.equal(schemas.CreateMerchantProductVariantBody.strict().safeParse(variant).success, true);
  assert.equal(schemas.CreateMerchantProductVariantBody.strict().safeParse({ ...variant, merchantId: "merchant-b" }).success, false);
  assert.equal(schemas.UpdateMerchantInventoryVariantBody.strict().safeParse({ stock: 50 }).success, false);

  const account = { accountType: "receivable", customerId: "d7b7c8cc-88d4-4cab-aaf0-b4d7b6ce6f2b", description: "Factura pendiente", totalUsd: 25 };
  assert.equal(validation.strictMerchantLedgerAccountInput.safeParse(account).success, true);
  assert.equal(schemas.CreateMerchantLedgerAccountBody.strict().safeParse({ ...account, paidUsd: 25 }).success, false);
  assert.equal(schemas.CreateMerchantLedgerAccountBody.strict().safeParse({ ...account, merchantId: "merchant-b" }).success, false);
});

test("ERP schemas reject invalid quantities and nonpositive account payments", () => {
  const validAdjustment = {
    productId: "d7b7c8cc-88d4-4cab-aaf0-b4d7b6ce6f2b",
    quantityDelta: 2,
    reason: "Conteo físico",
  };
  assert.equal(schemas.AdjustMerchantInventoryBody.strict().safeParse(validAdjustment).success, true);
  assert.equal(validation.strictInventoryAdjustmentInput.safeParse({ ...validAdjustment, quantityDelta: 0 }).success, false);
  assert.equal(validation.strictInventoryAdjustmentInput.safeParse({ ...validAdjustment, quantityDelta: 1.5 }).success, false);
  assert.equal(validation.strictInventoryAdjustmentInput.safeParse({ ...validAdjustment, quantityDelta: -1, movementType: "purchase" }).success, false);
  assert.equal(validation.strictMerchantLedgerAccountInput.safeParse({
    accountType: "payable",
    supplierId: "d7b7c8cc-88d4-4cab-aaf0-b4d7b6ce6f2b",
    description: "Factura proveedor",
    totalUsd: 0,
  }).success, false);
  assert.equal(validation.strictMerchantLedgerPaymentInput.safeParse({ amount: 0, currency: "USD" }).success, false);
});

test("partial payments preserve exact balances and reject inconsistent totals", () => {
  assert.deepEqual(ledgerMath.applyPartialLedgerPayment(100, 40, 25), {
    paidUsd: 65,
    balanceUsd: 35,
    status: "open",
  });
  assert.deepEqual(ledgerMath.applyPartialLedgerPayment(100, 90, 10), {
    paidUsd: 100,
    balanceUsd: 0,
    status: "paid",
  });
  assert.equal(ledgerMath.applyPartialLedgerPayment(100, 90, 10.01), null);
  assert.equal(ledgerMath.applyPartialLedgerPayment(100, 101, 1), null);
  assert.equal(ledgerMath.applyPartialLedgerPayment(100, 40, -1), null);
});

test("resource reads and balance changes are scoped and locked in PostgreSQL", async () => {
  const [customers, suppliers, inventory, ledger] = await Promise.all([
    readFile(path.join(process.cwd(), "src/routes/merchant-erp/customers.ts"), "utf8"),
    readFile(path.join(process.cwd(), "src/routes/merchant-erp/suppliers.ts"), "utf8"),
    readFile(path.join(process.cwd(), "src/routes/merchant-erp/inventory.ts"), "utf8"),
    readFile(path.join(process.cwd(), "src/routes/merchant-erp/ledger.ts"), "utf8"),
  ]);
  assert.match(customers, /eq\(merchantCustomersTable\.merchantId, scope\.merchantId\)/);
  assert.match(customers, /eq\(merchantPosSalesTable\.merchantId, scope\.merchantId\)/);
  assert.match(suppliers, /eq\(merchantSuppliersTable\.merchantId, scope\.merchantId\)/);
  assert.match(inventory, /eq\(merchantInventoryVariantsTable\.merchantId, scope\.merchantId\)/);
  assert.match(inventory, /eq\(merchantInventoryMovementsTable\.merchantId, scope\.merchantId\)/);
  assert.match(inventory, /\.for\("update"\)/);
  assert.match(ledger, /eq\(merchantLedgerAccountsTable\.merchantId, scope\.merchantId\)/);
  assert.match(ledger, /\.for\("update"\)/);
  assert.match(ledger, /applyPartialLedgerPayment\(/);
});

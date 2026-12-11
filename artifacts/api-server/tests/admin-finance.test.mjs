import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { build } from "esbuild";

const tempDir = await import("node:fs/promises").then(({ mkdtemp }) =>
  mkdtemp(path.join(os.tmpdir(), "admin-finance-tests-")),
);
let shared;
let schemas;

before(async () => {
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: {
      shared: "src/routes/admin-finance/shared.ts",
      schemas: "../../lib/api-zod/src/generated/api.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outdir: tempDir,
  });
  [shared, schemas] = await Promise.all(
    ["shared", "schemas"].map(async (name) =>
      import(pathToFileURL(path.join(tempDir, `${name}.js`)).href),
    ),
  );
});

after(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(tempDir, { recursive: true, force: true });
});

function makeMockRes() {
  const state = { statusCode: 200, body: null };
  return {
    state,
    status(code) {
      state.statusCode = code;
      return this;
    },
    json(payload) {
      state.body = payload;
      return this;
    },
  };
}

test("requireSuperAdmin bloquea usuarios anónimos, clientes, comerciantes, admins y SUPER_ADMIN no verificado", () => {
  for (const user of [
    null,
    undefined,
    { id: "u-cust", role: "customer", isMaster: false },
    { id: "u-merch", role: "merchant", isMaster: false, merchantId: "m-1" },
    { id: "u-admin", role: "admin", isMaster: false },
    { id: "u-fake-super", role: "SUPER_ADMIN", isMaster: false },
  ]) {
    const res = makeMockRes();
    const result = shared.requireSuperAdmin({ user }, res);
    assert.equal(result, null);
    assert.equal(res.state.statusCode, 403);
  }

  const okRes = makeMockRes();
  const ok = shared.requireSuperAdmin(
    { user: { id: "u-super", role: "SUPER_ADMIN", isMaster: true } },
    okRes,
  );
  assert.deepEqual(ok, { userId: "u-super" });
  assert.equal(okRes.state.statusCode, 200);
});

test("resolveFinanceRange valida fechas exactas, rangos válidos y rechaza fechas inválidas o extremas", () => {
  // Single exact day
  const single = shared.resolveFinanceRange("2026-06-15", "2026-06-15");
  assert.ok(single);
  assert.equal(single.startDate, "2026-06-15");
  assert.equal(single.endDate, "2026-06-15");
  assert.equal(single.endExclusive.getTime() - single.startAt.getTime(), 86_400_000);

  // Max allowed 367 days inclusive
  const maxAllowed = shared.resolveFinanceRange("2026-01-01", "2027-01-02");
  assert.ok(maxAllowed);

  // Extreme range > 367 days rejected
  assert.equal(shared.resolveFinanceRange("2025-01-01", "2027-01-01"), null);
  assert.equal(shared.resolveFinanceRange("2026-01-01", "2027-01-03"), null);

  // Reversed range rejected
  assert.equal(shared.resolveFinanceRange("2026-06-20", "2026-06-10"), null);

  // Invalid calendar dates rejected
  assert.equal(shared.resolveFinanceRange("2026-02-30", "2026-03-01"), null);
  assert.equal(shared.resolveFinanceRange("2026-13-01", "2026-13-02"), null);
  assert.equal(shared.resolveFinanceRange("not-a-date", "2026-06-15"), null);

  // Default range works
  const def = shared.resolveFinanceRange();
  assert.ok(def);
  assert.ok(def.startDate <= def.endDate);
});

test("esquemas Zod rechazan filtros inválidos, paginación extrema y pagos manipulados", () => {
  const validMerchantId = "d7b7c8cc-88d4-4cab-aaf0-b4d7b6ce6f2b";

  // Summary query params
  assert.equal(
    schemas.GetGlobalFinanceSummaryQueryParams.safeParse({
      startDate: "2026-06-01",
      endDate: "2026-06-30",
      merchantId: validMerchantId,
      category: "Frenos",
    }).success,
    true,
  );
  assert.equal(
    schemas.GetGlobalFinanceSummaryQueryParams.safeParse({ startDate: "06/01/2026" }).success,
    false,
  );
  assert.equal(
    schemas.GetGlobalFinanceSummaryQueryParams.safeParse({ merchantId: "not-a-uuid" }).success,
    false,
  );
  assert.equal(
    schemas.GetGlobalFinanceSummaryQueryParams.safeParse({ category: "x".repeat(81) }).success,
    false,
  );

  // Movements pagination & movementType bounds
  assert.equal(
    schemas.ListGlobalFinanceMovementsQueryParams.safeParse({
      page: 1,
      pageSize: 25,
      movementType: "web_sale",
    }).success,
    true,
  );
  assert.equal(
    schemas.ListGlobalFinanceMovementsQueryParams.safeParse({ page: 201 }).success,
    false,
  );
  assert.equal(
    schemas.ListGlobalFinanceMovementsQueryParams.safeParse({ pageSize: 101 }).success,
    false,
  );
  assert.equal(
    schemas.ListGlobalFinanceMovementsQueryParams.safeParse({ movementType: "invalid_type" }).success,
    false,
  );

  // Export query params
  assert.equal(
    schemas.ExportGlobalFinanceCsvQueryParams.safeParse({
      startDate: "2026-06-01",
      endDate: "2026-06-01",
      merchantId: validMerchantId,
    }).success,
    true,
  );
  assert.equal(
    schemas.ExportGlobalFinanceCsvQueryParams.safeParse({ merchantId: "bad" }).success,
    false,
  );

  // Payout body validation
  const validPayout = {
    merchantId: validMerchantId,
    amount: 25.5,
    currency: "USD",
    method: "bank_transfer",
    reference: "REF-12345",
  };
  assert.equal(schemas.CreateGlobalMerchantPayoutBody.strict().safeParse(validPayout).success, true);
  assert.equal(
    schemas.CreateGlobalMerchantPayoutBody.strict().safeParse({ ...validPayout, amount: 0 }).success,
    false,
  );
  assert.equal(
    schemas.CreateGlobalMerchantPayoutBody.strict().safeParse({ ...validPayout, amount: -10 }).success,
    false,
  );
  assert.equal(
    schemas.CreateGlobalMerchantPayoutBody.strict().safeParse({ ...validPayout, currency: "EUR" }).success,
    false,
  );
  assert.equal(
    schemas.CreateGlobalMerchantPayoutBody.strict().safeParse({ ...validPayout, gmvUsd: 9999 }).success,
    false,
  );
});

test("csvCell neutraliza fórmulas peligrosas y escapa comillas", () => {
  assert.equal(shared.csvCell("=CMD|' /C calc'!A0"), `"'=CMD|' /C calc'!A0"`);
  assert.equal(shared.csvCell("+1+1"), `"' +1+1"`.replace("' ", "'"));
  assert.equal(shared.csvCell("-1+1"), `"'-1+1"`);
  assert.equal(shared.csvCell("@SUM(A1:A2)"), `"'@SUM(A1:A2)"`);
  assert.equal(shared.csvCell('  =HYPERLINK("x")'), `"'  =HYPERLINK(""x"")"`);
  assert.equal(shared.csvCell(123.45), `"123.45"`);
});

test("rutas financieras aplican requireAuth, requireSuperAdmin, rate limit y logs redactados", async () => {
  const [summarySrc, movementsSrc, payoutsSrc, loggerSrc] = await Promise.all([
    readFile("src/routes/admin-finance/summary.ts", "utf8"),
    readFile("src/routes/admin-finance/movements.ts", "utf8"),
    readFile("src/routes/admin-finance/payouts.ts", "utf8"),
    readFile("src/lib/logger.ts", "utf8"),
  ]);

  assert.match(summarySrc, /router\.get\("\/admin\/global-finance",\s*requireAuth,\s*adminLimiter/);
  assert.match(summarySrc, /router\.get\("\/admin\/global-finance\/export",\s*requireAuth,\s*financeExportLimiter/);
  assert.match(summarySrc, /Tasa vigente \(Bs \/ USD\)/);
  assert.match(summarySrc, /Ganancias comerciantes/);
  assert.match(movementsSrc, /router\.get\("\/admin\/global-finance\/movements",\s*requireAuth,\s*adminLimiter/);
  assert.match(payoutsSrc, /router\.post\("\/admin\/global-finance\/payouts",\s*requireAuth,\s*adminLimiter/);

  assert.match(loggerSrc, /\*\.amountUsd/);
  assert.match(loggerSrc, /\*\.platformProfitUsd/);
  assert.match(loggerSrc, /\*\.outstandingPayoutUsd/);
  assert.match(loggerSrc, /\*\.reference/);
});

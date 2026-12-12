import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { build } from "esbuild";

const tempDir = await import("node:fs/promises").then(({ mkdtemp }) =>
  mkdtemp(path.join(os.tmpdir(), "marketplace-payment-workflow-")),
);
let authorization;

before(async () => {
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: { authorization: "src/lib/authorization.ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outdir: tempDir,
  });
  authorization = await import(pathToFileURL(path.join(tempDir, "authorization.js")).href);
});

after(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(tempDir, { recursive: true, force: true });
});

test("solo admins de plataforma pueden revisar pagos de la cuenta global", () => {
  assert.equal(authorization.hasPlatformAdminRole({ role: "customer" }), false);
  assert.equal(authorization.hasPlatformAdminRole({ role: "merchant" }), false);
  assert.equal(authorization.hasPlatformAdminRole({ role: "admin" }), true);
  assert.equal(authorization.hasPlatformAdminRole({ role: "SUPER_ADMIN" }), true);
});

test("solo Super Admin y admins delegados pueden configurar la plataforma", () => {
  assert.equal(authorization.hasPlatformSettingsAccess({ role: "SUPER_ADMIN" }), true);
  assert.equal(authorization.hasPlatformSettingsAccess({ role: "admin" }), false);
  assert.equal(
    authorization.hasPlatformSettingsAccess({
      role: "admin",
      canManagePlatformSettings: true,
    }),
    true,
  );
  assert.equal(
    authorization.hasPlatformSettingsAccess({
      role: "merchant",
      canManagePlatformSettings: true,
    }),
    false,
  );
  assert.equal(
    authorization.hasPlatformSettingsAccess({
      role: "customer",
      canManagePlatformSettings: true,
    }),
    false,
  );
});

test("los comerciantes solo pueden iniciar preparación después del pago verificado", () => {
  assert.equal(authorization.canMerchantChangeOrderStatus("preparing"), true);
  assert.equal(authorization.canMerchantChangeOrderStatus("ready"), true);
  assert.equal(authorization.canMerchantChangeOrderStatus("delivered"), true);
  assert.equal(authorization.canMerchantChangeOrderStatus("paid"), false);
  assert.equal(authorization.canMerchantChangeOrderStatus("pending_payment"), false);
  assert.equal(authorization.canMerchantChangeOrderStatus("cancelled"), false);
  assert.equal(authorization.canMerchantTransitionOrder("paid", "preparing"), true);
  assert.equal(authorization.canMerchantTransitionOrder("pending_payment", "preparing"), false);
  assert.equal(authorization.canMerchantTransitionOrder("paid", "ready"), false);
  assert.equal(authorization.canMerchantTransitionOrder("preparing", "ready"), true);
  assert.equal(authorization.canMerchantTransitionOrder("ready", "delivered"), true);
});

import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { build } from "esbuild";

const tempDir = await import("node:fs/promises").then(({ mkdtemp }) =>
  mkdtemp(path.join(os.tmpdir(), "product-image-tests-")),
);
let imageValidation;
let authorization;

before(async () => {
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: {
      imageValidation: "src/lib/productImageValidation.ts",
      authorization: "src/lib/authorization.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outdir: tempDir,
  });
  [imageValidation, authorization] = await Promise.all(
    ["imageValidation", "authorization"].map(async (name) =>
      import(pathToFileURL(path.join(tempDir, `${name}.js`)).href),
    ),
  );
});

after(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(tempDir, { recursive: true, force: true });
});

test("detecta JPEG, PNG y WebP por bytes, no por extensión", () => {
  assert.equal(imageValidation.detectImageMimeFromMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0x00])), "image/jpeg");
  assert.equal(imageValidation.detectImageMimeFromMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(imageValidation.detectImageMimeFromMagicBytes(Buffer.from("RIFFxxxxWEBP", "ascii")), "image/webp");
  assert.equal(imageValidation.detectImageMimeFromMagicBytes(Buffer.from("<svg/>")), null);
});

test("rechaza MIME falso, archivo vacío y archivos mayores de 5 MB", () => {
  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
  assert.throws(() => imageValidation.validateImageUploadMetadata({
    sizeBytes: 100,
    declaredContentType: "image/png",
    header: jpegHeader,
  }));
  assert.throws(() => imageValidation.validateImageUploadMetadata({
    sizeBytes: 0,
    declaredContentType: "image/jpeg",
    header: jpegHeader,
  }));
  assert.throws(() => imageValidation.validateImageUploadMetadata({
    sizeBytes: 5 * 1024 * 1024 + 1,
    declaredContentType: "image/jpeg",
    header: jpegHeader,
  }));
});

test("acepta solo rutas administradas y limita la galería a seis imágenes", () => {
  const id = "dc7252d4-c8d0-4b9a-9403-f50624f3d380";
  assert.equal(
    imageValidation.parseManagedImageServingUrl(`/api/storage/objects/uploads/${id}`),
    `/objects/uploads/${id}`,
  );
  assert.equal(imageValidation.parseManagedImageServingUrl("https://example.com/photo.jpg"), null);
  assert.equal(imageValidation.parseManagedImageServingUrl("/objects/uploads/not-a-uuid"), null);
  assert.equal(imageValidation.isManagedObjectPath(`/objects/uploads/${id}`), true);
  assert.throws(() => imageValidation.validateProductImageCount(7));
  assert.doesNotThrow(() => imageValidation.validateProductImageCount(6));
});

test("impide asociar cargas a un comercio distinto", () => {
  assert.equal(
    authorization.canManageMerchantResource({ role: "merchant", merchantId: "merchant-a" }, "merchant-a"),
    true,
  );
  assert.equal(
    authorization.canManageMerchantResource({ role: "merchant", merchantId: "merchant-a" }, "merchant-b"),
    false,
  );
  assert.equal(authorization.canManageMerchantResource(null, "merchant-a"), false);
});

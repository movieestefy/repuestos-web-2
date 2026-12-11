import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { Router, type IRouter, type Request, type Response } from "express";
import { RequestUploadUrlBody, RequestUploadUrlResponse } from "@workspace/api-zod";
import { db, mediaUploadsTable, productsTable, productVariantsTable } from "@workspace/db";
import { canManageMerchantResource, hasPlatformAdminRole } from "../lib/authorization";
import { ObjectNotFoundError, ObjectStorageService } from "../lib/objectStorage";
import {
  ALLOWED_PRODUCT_IMAGE_MIME_TYPES,
  isManagedObjectPath,
  MAX_PRODUCT_IMAGE_BYTES,
  validateImageUploadMetadata,
} from "../lib/productImageValidation";
import { fileImportLimiter } from "../middlewares/rateLimiters";
import { requireAuth, type RequestWithUser } from "./auth";

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function canUploadProductMedia(role: string | undefined): boolean {
  return role === "merchant" || role === "admin" || role === "SUPER_ADMIN";
}

/**
 * POST /storage/uploads/request-url
 * Protected with Clerk (`requireAuth`) and merchant ownership validation.
 */
router.post(
  "/storage/uploads/request-url",
  requireAuth,
  fileImportLimiter,
  async (req: Request, res: Response) => {
    const user = (req as RequestWithUser).user;
    if (!user || !canUploadProductMedia(user.role)) {
      res.status(403).json({ error: "Solo comerciantes y administradores pueden subir fotos." });
      return;
    }

    const parsed = RequestUploadUrlBody.strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Selecciona una imagen JPEG, PNG o WebP de hasta 5 MB.",
      });
      return;
    }

    const { name, size, contentType, productId } = parsed.data;
    if (size <= 0 || size > MAX_PRODUCT_IMAGE_BYTES || !ALLOWED_PRODUCT_IMAGE_MIME_TYPES.has(contentType)) {
      res.status(400).json({
        error: "Formato o tamaño no permitido. Usa JPEG, PNG o WebP de máximo 5 MB.",
      });
      return;
    }

    let merchantId = user.merchantId;

    if (parsed.data.variantId && !productId) {
      res.status(400).json({ error: "Indica el repuesto al que pertenece la variación." });
      return;
    }

    if (productId) {
      if (!UUID_REGEX.test(productId)) {
        res.status(400).json({ error: "El identificador del producto no es válido." });
        return;
      }
      const [product] = await db
        .select({ id: productsTable.id, merchantId: productsTable.merchantId })
        .from(productsTable)
        .where(eq(productsTable.id, productId))
        .limit(1);

      if (!product) {
        res.status(404).json({ error: "El repuesto especificado no existe." });
        return;
      }

      if (!canManageMerchantResource(user, product.merchantId)) {
        res.status(403).json({ error: "No tienes permiso para subir fotos a este repuesto." });
        return;
      }
      merchantId = product.merchantId;

      if (parsed.data.variantId) {
        const [variant] = await db
          .select({ id: productVariantsTable.id })
          .from(productVariantsTable)
          .where(and(
            eq(productVariantsTable.id, parsed.data.variantId),
            eq(productVariantsTable.productId, productId),
          ))
          .limit(1);
        if (!variant) {
          res.status(404).json({ error: "La variación no pertenece a este repuesto." });
          return;
        }
      }
    }

    if (!merchantId) {
      res.status(400).json({ error: "Tu cuenta no tiene un comercio asociado para cargar fotos." });
      return;
    }

    try {
      const uploadURL = await objectStorageService.getObjectEntityUploadURL();
      const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

      if (!isManagedObjectPath(objectPath)) {
        res.status(500).json({ error: "No se pudo generar una ruta válida de almacenamiento." });
        return;
      }

      await db.insert(mediaUploadsTable).values({
        objectPath,
        merchantId,
        productId: productId ?? null,
        variantId: parsed.data.variantId ?? null,
        uploadedBy: user.id,
        contentType,
        sizeBytes: size,
      });

      res.json(
        RequestUploadUrlResponse.parse({
          uploadURL,
          objectPath,
          servingUrl: `/api/storage${objectPath}`,
          metadata: { name, size, contentType, productId },
        }),
      );
    } catch (error) {
      req.log.error("Could not generate a product image upload URL");
      res.status(500).json({ error: "No se pudo iniciar la carga de la imagen." });
    }
  },
);

/**
 * GET /storage/public-objects/*
 * Serve unconditionally public assets from PUBLIC_OBJECT_SEARCH_PATHS.
 */
router.get("/storage/public-objects/*filePath", async (req: Request, res: Response) => {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;
    if (!filePath || filePath.includes("..")) {
      res.status(400).json({ error: "Ruta inválida." });
      return;
    }
    const file = await objectStorageService.searchPublicObject(filePath);
    if (!file) {
      res.status(404).json({ error: "Archivo no encontrado." });
      return;
    }

    const response = await objectStorageService.downloadObject(file, 86400);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (response.body) {
      const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (error) {
    req.log.error("Could not serve a public object");
    res.status(500).json({ error: "No se pudo cargar el archivo." });
  }
});

/**
 * GET /storage/objects/*
 * Serve uploaded product photographs stored in PRIVATE_OBJECT_DIR.
 * Validates managed path format and actual image magic bytes before streaming.
 */
router.get("/storage/objects/*path", async (req: Request, res: Response) => {
  try {
    const raw = req.params.path;
    const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;
    const objectPath = `/objects/${wildcardPath}`;

    if (!isManagedObjectPath(objectPath)) {
      res.status(404).json({ error: "Imagen no encontrada." });
      return;
    }

    const [uploadRecord] = await db
      .select()
      .from(mediaUploadsTable)
      .where(eq(mediaUploadsTable.objectPath, objectPath))
      .limit(1);

    if (!uploadRecord) {
      res.status(404).json({ error: "Imagen no encontrada." });
      return;
    }

    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);

    let safeContentType = uploadRecord.contentType;
    if (!uploadRecord.verifiedAt) {
      const [metadata] = await objectFile.getMetadata();
      const actualSize = Number(metadata.size ?? 0);
      if (!Number.isFinite(actualSize) || actualSize <= 0 || actualSize > MAX_PRODUCT_IMAGE_BYTES) {
        await objectFile.delete({ ignoreNotFound: true }).catch(() => {});
        res.status(404).json({ error: "Imagen inválida." });
        return;
      }
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        const stream = objectFile.createReadStream({ start: 0, end: Math.min(15, actualSize - 1) });
        stream.on("data", (chunk: Buffer | Uint8Array) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.on("end", () => resolve());
        stream.on("error", (err) => reject(err));
      });
      const header = Buffer.concat(chunks);
      let detectedMime: string;
      try {
        detectedMime = validateImageUploadMetadata({
          sizeBytes: actualSize,
          declaredContentType: uploadRecord.contentType,
          header,
        }).contentType;
      } catch {
        await objectFile.delete({ ignoreNotFound: true }).catch(() => {});
        res.status(404).json({ error: "Archivo no permitido." });
        return;
      }
      safeContentType = detectedMime;
      await db
        .update(mediaUploadsTable)
        .set({ contentType: detectedMime, sizeBytes: actualSize, verifiedAt: new Date() })
        .where(eq(mediaUploadsTable.id, uploadRecord.id));
    }

    if (!ALLOWED_PRODUCT_IMAGE_MIME_TYPES.has(safeContentType)) {
      res.status(404).json({ error: "Archivo no permitido." });
      return;
    }

    const response = await objectStorageService.downloadObject(objectFile, 86400);
    res.status(response.status);
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() !== "content-type") {
        res.setHeader(key, value);
      }
    });
    res.setHeader("Content-Type", safeContentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");

    if (response.body) {
      const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "Imagen no encontrada." });
      return;
    }
    req.log.error("Could not serve a product image");
    res.status(500).json({ error: "No se pudo cargar la imagen." });
  }
});

export default router;

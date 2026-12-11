import { eq } from "drizzle-orm";
import { db, mediaUploadsTable } from "@workspace/db";
import { ObjectNotFoundError, ObjectStorageService } from "./objectStorage";
import {
  MAX_PRODUCT_IMAGE_BYTES,
  parseManagedImageServingUrl,
  validateProductImageCount,
  validateImageUploadMetadata,
  ImageMetadataValidationError,
} from "./productImageValidation";

const objectStorageService = new ObjectStorageService();

export class ProductImageValidationError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
  }
}

async function readLeadingBytes(objectPath: string, length = 16): Promise<{
  header: Buffer;
  sizeBytes: number;
}> {
  const file = await objectStorageService.getObjectEntityFile(objectPath);
  const [metadata] = await file.getMetadata();
  const sizeBytes = Number(metadata.size ?? 0);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_PRODUCT_IMAGE_BYTES) {
    await file.delete({ ignoreNotFound: true }).catch(() => {});
    throw new ProductImageValidationError(
      "La imagen supera el límite de 5 MB o está vacía.",
      400,
    );
  }

  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const stream = file.createReadStream({ start: 0, end: Math.min(length - 1, sizeBytes - 1) });
    stream.on("data", (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    stream.on("end", () => resolve());
    stream.on("error", (err) => reject(err));
  });

  const header = Buffer.concat(chunks);
  return { header, sizeBytes };
}

async function verifySingleImageUrl(
  url: string,
  merchantId: string,
  alreadyAttachedUrls: Set<string>,
  target: { productId?: string; variantId?: string },
): Promise<string> {
  const normalized = url.trim();
  if (alreadyAttachedUrls.has(normalized)) {
    return normalized;
  }

  const objectPath = parseManagedImageServingUrl(normalized);
  if (!objectPath) {
    throw new ProductImageValidationError(
      "Solo se permiten imágenes cargadas desde el gestor oficial de Ruta 44.",
      400,
    );
  }

  const [uploadRecord] = await db
    .select()
    .from(mediaUploadsTable)
    .where(eq(mediaUploadsTable.objectPath, objectPath))
    .limit(1);

  if (!uploadRecord) {
    throw new ProductImageValidationError(
      "La imagen seleccionada no existe o expiró. Vuelve a cargarla.",
      400,
    );
  }

  if (uploadRecord.merchantId !== merchantId) {
    throw new ProductImageValidationError(
      "No tienes permiso para asociar una imagen perteneciente a otro comercio.",
      403,
    );
  }

  if (
    (uploadRecord.productId && uploadRecord.productId !== target.productId) ||
    (uploadRecord.variantId && uploadRecord.variantId !== target.variantId)
  ) {
    throw new ProductImageValidationError(
      "La imagen fue cargada para otro repuesto o variación.",
      403,
    );
  }

  if (!uploadRecord.verifiedAt) {
    try {
      const { header, sizeBytes } = await readLeadingBytes(objectPath);
      const { contentType: detectedMime } = validateImageUploadMetadata({
        sizeBytes,
        declaredContentType: uploadRecord.contentType,
        header,
      });

      await db
        .update(mediaUploadsTable)
        .set({
          contentType: detectedMime,
          sizeBytes,
          verifiedAt: new Date(),
        })
        .where(eq(mediaUploadsTable.id, uploadRecord.id));
    } catch (error) {
      if (error instanceof ProductImageValidationError) throw error;
      if (error instanceof ObjectNotFoundError) {
        throw new ProductImageValidationError(
          "No se encontró el archivo en almacenamiento. Vuelve a subir la imagen.",
          400,
        );
      }
      if (error instanceof ImageMetadataValidationError) {
        const invalidFile = await objectStorageService.getObjectEntityFile(objectPath).catch(() => null);
        if (invalidFile) await invalidFile.delete({ ignoreNotFound: true }).catch(() => {});
        throw new ProductImageValidationError(error.message, 400);
      }
      throw error;
    }
  }

  return `/api/storage${objectPath}`;
}

export async function verifyAndNormalizeProductImages(params: {
  imageUrl?: string | null;
  galleryUrls?: string[];
  merchantId: string;
  productId?: string;
  variantId?: string;
  existingImageUrl?: string | null;
  existingGalleryUrls?: string[];
}): Promise<{ imageUrl: string | null; galleryUrls: string[] }> {
  const alreadyAttached = new Set<string>();
  if (params.existingImageUrl) alreadyAttached.add(params.existingImageUrl);
  for (const existing of params.existingGalleryUrls ?? []) {
    if (existing) alreadyAttached.add(existing);
  }

  const rawGallery = (params.galleryUrls ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const rawMain = params.imageUrl?.trim() || null;

  const uniqueCandidates: string[] = [];
  if (rawMain) uniqueCandidates.push(rawMain);
  for (const item of rawGallery) {
    if (!uniqueCandidates.includes(item)) {
      uniqueCandidates.push(item);
    }
  }

  try {
    validateProductImageCount(uniqueCandidates.length);
  } catch (error) {
    throw new ProductImageValidationError(
      error instanceof Error ? error.message : "Cantidad de imágenes no permitida.",
      400,
    );
  }

  const verifiedUrls: string[] = [];
  for (const candidate of uniqueCandidates) {
    const verified = await verifySingleImageUrl(
      candidate,
      params.merchantId,
      alreadyAttached,
      { productId: params.productId, variantId: params.variantId },
    );
    verifiedUrls.push(verified);
  }

  const imageUrl = verifiedUrls[0] ?? null;
  const galleryUrls = verifiedUrls;
  return { imageUrl, galleryUrls };
}

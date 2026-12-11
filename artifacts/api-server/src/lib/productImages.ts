import { eq } from "drizzle-orm";
import { db, mediaUploadsTable } from "@workspace/db";
import { ObjectNotFoundError, ObjectStorageService } from "./objectStorage";

export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PRODUCT_GALLERY_IMAGES = 6;
export const ALLOWED_PRODUCT_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const MANAGED_SERVING_URL_REGEX =
  /^\/api\/storage\/objects\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const MANAGED_OBJECT_PATH_REGEX =
  /^\/objects\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const objectStorageService = new ObjectStorageService();

export class ProductImageValidationError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
  }
}

export function detectImageMimeFromMagicBytes(
  header: Buffer,
): "image/jpeg" | "image/png" | "image/webp" | null {
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function parseManagedImageServingUrl(url: string): string | null {
  const trimmed = url.trim();
  const match = MANAGED_SERVING_URL_REGEX.exec(trimmed);
  if (!match) return null;
  return `/objects/uploads/${match[1]}`;
}

export function isManagedObjectPath(objectPath: string): boolean {
  return MANAGED_OBJECT_PATH_REGEX.test(objectPath);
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
  const detectedMime = detectImageMimeFromMagicBytes(header);
  if (!detectedMime) {
    await file.delete({ ignoreNotFound: true }).catch(() => {});
    throw new ProductImageValidationError(
      "El archivo subido no es una imagen JPEG, PNG o WebP válida.",
      400,
    );
  }

  return { header, sizeBytes };
}

async function verifySingleImageUrl(
  url: string,
  merchantId: string,
  alreadyAttachedUrls: Set<string>,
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

  if (!uploadRecord.verifiedAt) {
    try {
      const { header, sizeBytes } = await readLeadingBytes(objectPath);
      const detectedMime = detectImageMimeFromMagicBytes(header);
      if (!detectedMime) {
        throw new ProductImageValidationError(
          "El archivo subido no corresponde a una imagen válida (JPEG, PNG o WebP).",
          400,
        );
      }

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
      throw error;
    }
  }

  return `/api/storage${objectPath}`;
}

export async function verifyAndNormalizeProductImages(params: {
  imageUrl?: string | null;
  galleryUrls?: string[];
  merchantId: string;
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

  if (uniqueCandidates.length > MAX_PRODUCT_GALLERY_IMAGES) {
    throw new ProductImageValidationError(
      `Puedes adjuntar hasta ${MAX_PRODUCT_GALLERY_IMAGES} fotos por repuesto.`,
      400,
    );
  }

  const verifiedUrls: string[] = [];
  for (const candidate of uniqueCandidates) {
    const verified = await verifySingleImageUrl(candidate, params.merchantId, alreadyAttached);
    verifiedUrls.push(verified);
  }

  const imageUrl = verifiedUrls[0] ?? null;
  const galleryUrls = verifiedUrls;
  return { imageUrl, galleryUrls };
}

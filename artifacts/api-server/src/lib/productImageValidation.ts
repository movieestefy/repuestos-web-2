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

export class ImageMetadataValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageMetadataValidationError";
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

export function validateImageUploadMetadata(params: {
  sizeBytes: number;
  declaredContentType: string;
  header: Buffer;
}): { contentType: "image/jpeg" | "image/png" | "image/webp" } {
  if (
    !Number.isInteger(params.sizeBytes) ||
    params.sizeBytes <= 0 ||
    params.sizeBytes > MAX_PRODUCT_IMAGE_BYTES
  ) {
    throw new ImageMetadataValidationError("El archivo supera el límite de 5 MB o está vacío.");
  }
  if (!ALLOWED_PRODUCT_IMAGE_MIME_TYPES.has(params.declaredContentType)) {
    throw new ImageMetadataValidationError("Formato no permitido. Usa JPEG, PNG o WebP.");
  }
  const actualContentType = detectImageMimeFromMagicBytes(params.header);
  if (!actualContentType || actualContentType !== params.declaredContentType) {
    throw new ImageMetadataValidationError("El contenido no coincide con una imagen JPEG, PNG o WebP válida.");
  }
  return { contentType: actualContentType };
}

export function validateProductImageCount(imageCount: number): void {
  if (!Number.isInteger(imageCount) || imageCount < 0 || imageCount > MAX_PRODUCT_GALLERY_IMAGES) {
    throw new ImageMetadataValidationError(`Puedes adjuntar hasta ${MAX_PRODUCT_GALLERY_IMAGES} fotos por repuesto.`);
  }
}

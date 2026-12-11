export const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_UPLOAD_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PRODUCT_IMAGES = 6;
export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export interface CompressedImageResult {
  blob: Blob;
  fileName: string;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  size: number;
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('No se pudo leer la imagen seleccionada.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export async function compressProductImage(file: File): Promise<CompressedImageResult> {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    throw new Error('Formato no compatible. Usa imágenes JPG, PNG o WebP.');
  }
  if (file.size <= 0 || file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error('La imagen supera el máximo permitido de 15 MB antes de comprimir.');
  }

  const image = await loadImageElement(file);
  const maxDimension = 1600;
  const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
  const width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
  const height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('No se pudo preparar la imagen para subirla.');
  }

  context.drawImage(image, 0, 0, width, height);

  let targetMime: 'image/webp' | 'image/jpeg' = 'image/webp';
  let blob = await canvasToBlob(canvas, 'image/webp', 0.82);
  if (!blob || blob.type !== 'image/webp') {
    targetMime = 'image/jpeg';
    blob = await canvasToBlob(canvas, 'image/jpeg', 0.84);
  }

  if (!blob || blob.size === 0) {
    throw new Error('No se pudo comprimir la imagen.');
  }

  if (blob.size > MAX_UPLOAD_IMAGE_BYTES) {
    blob = await canvasToBlob(canvas, targetMime, 0.65);
  }

  if (!blob || blob.size > MAX_UPLOAD_IMAGE_BYTES) {
    throw new Error('La imagen sigue superando 5 MB después de comprimirse.');
  }

  const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 120) || 'repuesto';
  const ext = targetMime === 'image/webp' ? 'webp' : 'jpg';

  return {
    blob,
    fileName: `${baseName}.${ext}`,
    contentType: targetMime,
    size: blob.size,
  };
}

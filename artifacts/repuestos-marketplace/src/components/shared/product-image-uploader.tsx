import { useRef, useState } from 'react';
import { ImagePlus, Loader2, Star, Trash2, UploadCloud } from 'lucide-react';
import { requestUploadUrl } from '@workspace/api-client-react';
import {
  compressProductImage,
  MAX_PRODUCT_IMAGES,
} from '@/lib/image-compression';

export interface ProductImageUploaderProps {
  productId?: string;
  variantId?: string;
  imageUrl: string | null;
  galleryUrls: string[];
  onChange: (next: { imageUrl: string | null; galleryUrls: string[] }) => void;
}

function uploadBlobWithProgress(
  uploadURL: string,
  blob: Blob,
  contentType: string,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadURL, true);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new Error('No se pudo subir la imagen al almacenamiento.'));
      }
    };
    xhr.onerror = () => reject(new Error('Error de red al subir la imagen.'));
    xhr.send(blob);
  });
}

export function ProductImageUploader({
  productId,
  variantId,
  imageUrl,
  galleryUrls,
  onChange,
}: ProductImageUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const normalizedPhotos = Array.from(
    new Set([imageUrl, ...galleryUrls].filter((url): url is string => Boolean(url))),
  );
  const remainingSlots = Math.max(0, MAX_PRODUCT_IMAGES - normalizedPhotos.length);

  const commitPhotos = (nextPhotos: string[]) => {
    const deduped = Array.from(new Set(nextPhotos.filter(Boolean))).slice(0, MAX_PRODUCT_IMAGES);
    onChange({
      imageUrl: deduped[0] ?? null,
      galleryUrls: deduped,
    });
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);

    const selected = Array.from(fileList);
    if (selected.length > remainingSlots) {
      setError(`Puedes subir hasta ${MAX_PRODUCT_IMAGES} fotos por repuesto.`);
    }

    const batch = selected.slice(0, remainingSlots);
    if (batch.length === 0) return;

    setIsUploading(true);
    setProgress(0);
    const uploaded: string[] = [];

    try {
      for (let index = 0; index < batch.length; index++) {
        const compressed = await compressProductImage(batch[index]);
        const presigned = await requestUploadUrl({
          name: compressed.fileName,
          size: compressed.size,
          contentType: compressed.contentType,
          ...(productId ? { productId } : {}),
          ...(variantId ? { variantId } : {}),
        });

        await uploadBlobWithProgress(
          presigned.uploadURL,
          compressed.blob,
          compressed.contentType,
          (filePct) => {
            const overall = Math.round(((index + filePct / 100) / batch.length) * 100);
            setProgress(overall);
          },
        );
        uploaded.push(presigned.servingUrl);
      }

      if (uploaded.length > 0) {
        commitPhotos([...normalizedPhotos, ...uploaded]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la foto.');
    } finally {
      setIsUploading(false);
      setProgress(0);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const setAsPrimary = (url: string) => {
    commitPhotos([url, ...normalizedPhotos.filter((item) => item !== url)]);
  };

  const removePhoto = (url: string) => {
    commitPhotos(normalizedPhotos.filter((item) => item !== url));
  };

  return (
    <div className="space-y-3 sm:col-span-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Fotos del repuesto</p>
          <p className="text-xs text-muted-foreground">
            Hasta {MAX_PRODUCT_IMAGES} imágenes JPG, PNG o WebP (se comprimen automáticamente).
          </p>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {normalizedPhotos.length}/{MAX_PRODUCT_IMAGES}
        </span>
      </div>

      <div className="rounded-xl border border-dashed border-input bg-muted/25 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
            <UploadCloud className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
            <span>Selecciona fotos desde tu teléfono o computadora</span>
          </div>
          <button
            type="button"
            disabled={isUploading || remainingSlots === 0}
            onClick={() => inputRef.current?.click()}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="button-select-product-images"
          >
            {isUploading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                <span>Subiendo {progress}%</span>
              </>
            ) : (
              <>
                <ImagePlus className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                <span>Agregar fotos</span>
              </>
            )}
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={(event) => void handleFiles(event.target.files)}
            data-testid="input-product-images"
          />
        </div>

        {isUploading && (
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-accent transition-[width] duration-150"
              style={{ width: `${progress}%` }}
            />
          </div>
        )}
      </div>

      {error && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}

      {normalizedPhotos.length > 0 && (
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
          {normalizedPhotos.map((url, index) => {
            const isMain = index === 0;
            return (
              <div
                key={url}
                className={`group relative overflow-hidden rounded-lg border bg-muted ${
                  isMain ? 'border-accent ring-1 ring-accent/40' : 'border-border'
                }`}
              >
                <img
                  src={url}
                  alt={isMain ? 'Foto principal del repuesto' : `Foto ${index + 1} del repuesto`}
                  loading="lazy"
                  decoding="async"
                  className="aspect-square w-full object-cover"
                />
                {isMain && (
                  <span className="absolute left-1.5 top-1.5 rounded-md bg-primary/90 px-1.5 py-0.5 text-[11px] font-medium text-primary-foreground">
                    Principal
                  </span>
                )}
                <div className="absolute inset-x-1 bottom-1 flex items-center justify-end gap-1 opacity-95 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100">
                  {!isMain && (
                    <button
                      type="button"
                      onClick={() => setAsPrimary(url)}
                      title="Marcar como principal"
                      aria-label="Marcar como foto principal"
                      className="grid h-6 w-6 place-items-center rounded bg-background/90 text-foreground shadow-xs hover:bg-background"
                    >
                      <Star className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removePhoto(url)}
                    title="Quitar foto"
                    aria-label="Quitar foto"
                    className="grid h-6 w-6 place-items-center rounded bg-destructive/90 text-destructive-foreground shadow-xs hover:bg-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

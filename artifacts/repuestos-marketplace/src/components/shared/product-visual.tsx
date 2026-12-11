/**
 * @file product-visual.tsx
 * Visual representation of an auto part product, displaying its photograph with lazy loading
 * and an automatic fallback card if the photo is missing or fails to load.
 */

import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import type { Product } from '@workspace/api-client-react';

export interface ProductVisualProps {
  product: Product;
  large?: boolean;
  imageUrlOverride?: string | null;
}

export function ProductVisual({ product, large = false, imageUrlOverride }: ProductVisualProps) {
  const src = imageUrlOverride !== undefined ? imageUrlOverride : product.imageUrl;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [src]);

  const showImage = Boolean(src) && failedSrc !== src;

  return showImage ? (
    <img
      src={src!}
      alt={product.name}
      loading="lazy"
      decoding="async"
      onError={() => setFailedSrc(src ?? null)}
      className={`w-full bg-muted object-cover ${large ? 'h-80 sm:h-96' : 'h-44'}`}
      data-testid={`img-product-${product.id}`}
    />
  ) : (
    <div
      className={`relative flex w-full flex-col justify-between overflow-hidden border-b border-border/60 bg-muted/75 p-5 ${
        large ? 'h-80 sm:h-96' : 'h-44'
      }`}
      data-testid={`img-product-${product.id}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="rounded-md bg-background/80 px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
          {product.sku}
        </span>
        <span className="text-[11px] text-muted-foreground/80">Sin fotografía</span>
      </div>
      <div className="flex flex-1 items-center justify-center">
        <div className="grid h-12 w-12 place-items-center rounded-lg border border-border/70 bg-background/60 text-muted-foreground/70">
          <Package className="h-5 w-5" strokeWidth={1.5} />
        </div>
      </div>
    </div>
  );
}

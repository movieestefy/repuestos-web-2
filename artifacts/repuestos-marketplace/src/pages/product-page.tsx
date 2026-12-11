/**
 * @file product-page.tsx
 * @description Product detail page with photo visual, technical specs, stock verification,
 * interactive keyboard-editable quantity picker, and cart addition.
 */

import { useState } from 'react';
import { Link, useLocation, useParams } from 'wouter';
import {
  ArrowLeft,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingCart,
  Star,
} from 'lucide-react';
import {
  getGetProductQueryKey,
  getListProductVariantsQueryKey,
  useGetProduct,
  useListProductVariants,
  type ProductVariant,
} from '@workspace/api-client-react';
import { usd } from '@/lib/formatters';
import { useCart } from '@/lib/cart-context';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/shared/error-state';
import { PageLoader } from '@/components/shared/page-loader';
import { ProductVisual } from '@/components/shared/product-visual';

export default function ProductPage() {
  const { id = '' } = useParams<{ id: string }>();
  const query = useGetProduct(id, {
    query: { enabled: Boolean(id), queryKey: getGetProductQueryKey(id) },
  });
  const variantsQuery = useListProductVariants(id, {
    query: {
      enabled: Boolean(id),
      queryKey: getListProductVariantsQueryKey(id),
    },
  });
  const cart = useCart();
  const [, navigate] = useLocation();
  const [quantity, setQuantity] = useState('1');
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState('');

  if (query.isLoading) {
    return <PageLoader />;
  }

  if (query.isError || !query.data) {
    return (
      <div className="mx-auto max-w-[1200px] px-4 py-16 sm:px-6 lg:px-8">
        <ErrorState retry={() => query.refetch()} />
      </div>
    );
  }

  const product = query.data;
  const variants = variantsQuery.data ?? [];
  const selectedVariant = variants.find((variant) => variant.id === selectedVariantId) ?? null;
  const selectedVariantPhotos = selectedVariant
    ? [selectedVariant.imageUrl, ...(selectedVariant.galleryUrls ?? [])].filter(
        (url): url is string => Boolean(url),
      )
    : [];
  const galleryPhotos = Array.from(
    new Set(
      selectedVariantPhotos.length
        ? selectedVariantPhotos
        : [product.imageUrl, ...(product.galleryUrls ?? [])].filter(
            (url): url is string => Boolean(url),
          ),
    ),
  );
  const activePhoto =
    selectedPhoto && galleryPhotos.includes(selectedPhoto)
      ? selectedPhoto
      : galleryPhotos[0] ?? null;
  const availableStock = selectedVariant?.stock ?? product.stock;
  const publicPriceUsd = selectedVariant?.priceUsd ?? product.priceUsd;
  const safeQuantity = Math.max(1, Math.min(availableStock || 1, Number(quantity) || 1));

  const handleDecrease = () => {
    setQuantity((value) => String(Math.max(1, (Number(value) || 1) - 1)));
  };

  const handleIncrease = () => {
    setQuantity((value) => String(Math.min(availableStock || 1, (Number(value) || 1) + 1)));
  };

  const handleAddToCart = () => {
    cart.add(product, safeQuantity, selectedVariant ?? undefined);
    navigate('/cart');
  };

  const conditionLabel =
    product.condition === 'new'
      ? 'Nuevo'
      : product.condition === 'used'
        ? 'Usado'
        : 'Reacondicionado';

  return (
    <div className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
      <Link
        href="/"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"
        data-testid="link-back-catalog"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
        <span>Volver al catálogo</span>
      </Link>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1.08fr_.92fr] lg:gap-12">
        {/* Product Visual Card */}
        <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-2xs">
          <ProductVisual product={product} large imageUrlOverride={activePhoto} />
          {galleryPhotos.length > 1 && (
            <div className="flex gap-2 overflow-x-auto border-t border-border bg-muted/40 px-4 py-3">
              {galleryPhotos.map((photoUrl, index) => {
                const isSelected = photoUrl === activePhoto;
                return (
                  <button
                    key={photoUrl}
                    type="button"
                    onClick={() => setSelectedPhoto(photoUrl)}
                    className={`h-14 w-14 shrink-0 overflow-hidden rounded-lg border transition-colors duration-150 ${
                      isSelected
                        ? 'border-primary ring-2 ring-ring/40'
                        : 'border-border opacity-75 hover:opacity-100'
                    }`}
                    aria-label={`Ver fotografía ${index + 1} de ${product.name}`}
                  >
                    <img
                      src={photoUrl}
                      alt={`${product.name} — vista ${index + 1}`}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex items-center justify-between border-t border-border px-5 py-3.5 text-xs text-muted-foreground">
            <span className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
              <span>Publicación verificada</span>
            </span>
            <span className="font-mono tabular-nums">{product.sku}</span>
          </div>
        </div>

        {/* Product Details & Actions */}
        <div className="flex flex-col justify-center">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
              {product.category}
            </span>
            <span
              className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                product.condition === 'new'
                  ? 'border-emerald-700/20 bg-emerald-700/10 text-emerald-800 dark:text-emerald-300'
                  : 'border-border bg-card text-muted-foreground'
              }`}
            >
              {conditionLabel}
            </span>
          </div>

          <h1
            className="mt-4 max-w-xl font-display text-3xl font-medium leading-[1.1] tracking-[-0.02em] text-foreground sm:text-5xl"
            data-testid="text-product-title"
          >
            {product.name}
          </h1>

          <p
            className="mt-4 max-w-xl text-base leading-7 text-muted-foreground"
            data-testid="text-product-description"
          >
            {product.description ||
              'Pieza seleccionada por comerciantes locales. Confirma compatibilidad antes de pagar.'}
          </p>

          <div className="mt-8 grid max-w-md grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border">
            <div className="bg-card p-4">
              <p className="font-mono text-[10px] uppercase tracking-[.15em] text-muted-foreground">Precio USD</p>
              <p className="mt-1 font-display text-3xl font-bold text-primary" data-testid="text-product-price">
                {usd(publicPriceUsd)}
              </p>
            </div>
            <div className="bg-card p-4">
              <p className="font-mono text-[10px] uppercase tracking-[.15em] text-muted-foreground">Disponibilidad</p>
              <div className="mt-1">
                {availableStock > 5 ? (
                  <span
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-800 dark:text-emerald-300"
                    data-testid="badge-product-detail-stock"
                  >
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    Disponible ({availableStock})
                  </span>
                ) : availableStock >= 1 ? (
                  <span
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-accent"
                    data-testid="badge-product-detail-stock"
                  >
                    <span className="h-2 w-2 rounded-full bg-amber-500" />
                    ¡Solo quedan {availableStock}!
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"
                    data-testid="badge-product-detail-stock"
                  >
                    <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />
                    <span>Agotado</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {variants.length > 0 && (
            <label className="mt-5 grid max-w-md gap-1.5 text-sm font-medium">
              Presentación
              <select
                value={selectedVariantId}
                onChange={(event) => {
                  setSelectedVariantId(event.target.value);
                  setQuantity('1');
                }}
                className="h-11 rounded-lg border border-input bg-card px-3 text-sm"
                data-testid="select-product-variant"
              >
                <option value="">Producto estándar · {usd(product.priceUsd)}</option>
                {variants.map((variant: ProductVariant) => (
                  <option key={variant.id} value={variant.id} disabled={variant.stock < 1}>
                    {variant.name} · {usd(variant.priceUsd)} · stock {variant.stock}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Quantity Controls & Add to Cart */}
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-lg border border-border bg-card">
              <button
                type="button"
                className="grid h-11 w-10 place-items-center text-muted-foreground transition-colors duration-150 hover:text-foreground"
                onClick={handleDecrease}
                aria-label="Disminuir cantidad"
                data-testid="button-decrease-quantity"
              >
                <Minus className="h-4 w-4" strokeWidth={1.5} />
              </button>
              <input
                type="number"
                min="1"
                max={availableStock}
                inputMode="numeric"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value.replace(/[^0-9]/g, ''))}
                onBlur={() => setQuantity(String(safeQuantity))}
                className="h-11 w-14 bg-transparent text-center font-mono text-sm tabular-nums text-foreground outline-none"
                aria-label="Cantidad"
                data-testid="input-product-quantity"
              />
              <button
                type="button"
                className="grid h-11 w-10 place-items-center text-muted-foreground transition-colors duration-150 hover:text-foreground"
                onClick={handleIncrease}
                aria-label="Aumentar cantidad"
                data-testid="button-increase-quantity"
              >
                <Plus className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <Button
              type="button"
              size="lg"
              className="flex-1 sm:flex-none"
              disabled={availableStock < 1}
              onClick={handleAddToCart}
              data-testid="button-add-to-cart"
            >
              <ShoppingCart className="h-4 w-4" strokeWidth={1.5} />
              <span>Agregar al carrito</span>
            </Button>
          </div>

          <div className="mt-8 flex items-start gap-3 border-t border-border pt-6 text-sm text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" strokeWidth={1.5} />
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-medium text-foreground">Comercio verificado Ruta 44</span>
                <div
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-xs text-foreground"
                  data-testid="badge-product-merchant-reputation"
                >
                  <Star className="h-3.5 w-3.5 fill-secondary text-secondary" strokeWidth={1.5} />
                  <span className="font-mono font-medium tabular-nums">
                    {Number(product.merchantRating ?? 5.0).toFixed(1)}
                  </span>
                  <span className="text-muted-foreground">
                    ({product.merchantRatingsCount ? `${product.merchantRatingsCount} reseñas` : 'Nuevo'})
                  </span>
                </div>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                Los datos de contacto y WhatsApp directo del comercio se habilitan tras la confirmación del pago para coordinar la entrega.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

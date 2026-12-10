/**
 * @file product-card.tsx
 * Catalog product card displaying image/visual, details, price, and quick add-to-cart action.
 */

import { Link, useLocation } from 'wouter';
import { Heart, Plus, Star } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { getGetProductQueryOptions, type Product } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { useCart } from '@/lib/cart-context';
import { usd } from '@/lib/formatters';
import { ProductVisual } from '@/components/shared/product-visual';

export interface ProductCardProps {
  product: Product;
}

export function ProductCard({ product }: ProductCardProps) {
  const cart = useCart();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();

  const prefetchProduct = () => {
    queryClient.prefetchQuery(getGetProductQueryOptions(product.id));
  };

  const isOutOfStock = product.stock <= 0;
  const conditionLabel =
    product.condition === 'new'
      ? 'Nuevo'
      : product.condition === 'used'
        ? 'Usado'
        : 'Reacondicionado';

  return (
    <article
      onMouseEnter={prefetchProduct}
      onTouchStart={prefetchProduct}
      className="group flex flex-col overflow-hidden rounded-xl border border-card-border bg-card shadow-2xs transition-[border-color,box-shadow] duration-150 hover:border-foreground/20 hover:shadow-sm"
      data-testid={`card-product-${product.id}`}
    >
      <Link
        href={`/product/${product.id}`}
        className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        data-testid={`link-product-${product.id}`}
      >
        <ProductVisual product={product} />
      </Link>

      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">{product.category}</span>
          <button
            type="button"
            className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Guardar ${product.name}`}
            data-testid={`button-favorite-${product.id}`}
          >
            <Heart className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <Link
          href={`/product/${product.id}`}
          className="mt-1.5 line-clamp-2 font-display text-base font-medium leading-snug text-foreground transition-colors duration-150 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={`link-product-name-${product.id}`}
        >
          {product.name}
        </Link>

        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <div
            className="flex items-center gap-1"
            title={`Reputación del comercio: ${product.merchantRating ?? 5.0} de 5`}
            data-testid={`badge-merchant-rating-${product.id}`}
          >
            <Star className="h-3.5 w-3.5 fill-secondary text-secondary" strokeWidth={1.5} />
            <span className="font-mono tabular-nums text-foreground">
              {Number(product.merchantRating ?? 5.0).toFixed(1)}
            </span>
            <span className="tabular-nums">
              ({product.merchantRatingsCount ? `${product.merchantRatingsCount}` : 'Nuevo'})
            </span>
          </div>
          <span>{conditionLabel}</span>
        </div>

        {/* Stock status */}
        <div className="mt-3">
          {product.stock > 5 ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid={`badge-stock-available-${product.id}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
              <span className="tabular-nums">En stock ({product.stock})</span>
            </span>
          ) : product.stock >= 1 ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700"
              data-testid={`badge-stock-urgency-${product.id}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-amber-600" />
              <span className="tabular-nums">Quedan {product.stock}</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid={`badge-stock-out-${product.id}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" />
              <span>Agotado</span>
            </span>
          )}
        </div>

        <div className="mt-auto flex items-end justify-between gap-3 pt-5">
          <div className="min-w-0">
            <p className="font-mono text-lg font-medium leading-none tabular-nums text-foreground">
              {usd(product.priceUsd)}
            </p>
            <p className="mt-1 truncate font-mono text-xs tabular-nums text-muted-foreground">
              {product.sku}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              if (isOutOfStock) return;
              cart.add(product);
              navigate('/cart');
            }}
            disabled={isOutOfStock}
            className={`h-9 rounded-lg px-3.5 text-xs font-medium active:scale-[0.98] ${
              isOutOfStock ? 'cursor-not-allowed opacity-50' : ''
            }`}
            data-testid={`button-add-product-${product.id}`}
          >
            <Plus className="h-4 w-4" strokeWidth={1.5} />
            <span>{isOutOfStock ? 'Agotado' : 'Agregar'}</span>
          </Button>
        </div>
      </div>
    </article>
  );
}

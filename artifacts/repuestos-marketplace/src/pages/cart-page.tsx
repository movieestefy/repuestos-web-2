/**
 * @file cart-page.tsx
 * @description Shopping cart overview with live item quantity modification,
 * total calculation in USD and VEF (Bs.) based on current exchange rate,
 * and navigation forward to checkout.
 */

import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import {
  ArrowRight,
  LockKeyhole,
  Minus,
  Plus,
  ShoppingCart,
  Star,
  Trash2,
} from 'lucide-react';
import { getGetTodayRateQueryKey, useGetTodayRate, type Product, type ProductVariant } from '@workspace/api-client-react';
import { bs, usd } from '@/lib/formatters';
import { useCart } from '@/lib/cart-context';
import { EmptyState } from '@/components/shared/empty-state';
import { ProductVisual } from '@/components/shared/product-visual';

interface CartRowProps {
  product: Product;
  variant?: ProductVariant;
  quantity: number;
}

/**
 * Individual cart item row supporting keyboard and button quantity modifications.
 */
function CartItemRow({ product, variant, quantity }: CartRowProps) {
  const cart = useCart();
  const [localQty, setLocalQty] = useState(String(quantity));
  const lineId = `${product.id}${variant ? `-${variant.id}` : ''}`;
  const maxStock = variant?.stock ?? product.stock;
  const unitPriceUsd = variant?.priceUsd ?? product.priceUsd;
  const itemName = variant ? `${product.name} · ${variant.name}` : product.name;

  useEffect(() => {
    setLocalQty(String(quantity));
  }, [quantity]);

  const handleDecrease = () => {
    cart.update(product.id, quantity - 1, variant?.id);
  };

  const handleIncrease = () => {
    cart.update(product.id, quantity + 1, variant?.id);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/[^0-9]/g, '');
    setLocalQty(val);
    const num = Number(val);
    if (num >= 1) {
      cart.update(product.id, Math.min(maxStock, num), variant?.id);
    }
  };

  const handleBlur = () => {
    const num = Math.min(maxStock, Math.max(1, Number(localQty) || 1));
    setLocalQty(String(num));
    cart.update(product.id, num, variant?.id);
  };

  return (
    <div
      className="flex gap-4 rounded-2xl border border-card-border bg-card p-4 shadow-xs sm:p-5"
      data-testid={`row-cart-${lineId}`}
    >
      <div className="w-24 shrink-0 overflow-hidden rounded-lg sm:w-32">
        <ProductVisual product={product} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-xs tabular-nums text-muted-foreground">
              {product.sku}
            </p>
            <Link
              href={`/product/${product.id}`}
              className="mt-1 block font-display text-base font-medium leading-snug text-foreground transition-colors duration-150 hover:text-accent sm:text-lg"
              data-testid={`link-cart-product-${product.id}`}
            >
              {itemName}
            </Link>
            <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              {variant && <span className="font-medium text-accent">{variant.sku} · {variant.name}</span>}
              {variant && <span>·</span>}
              <span>Comercio verificado</span>
              <span>·</span>
              <Star className="h-3.5 w-3.5 fill-secondary text-secondary" strokeWidth={1.5} />
              <span className="font-mono tabular-nums text-foreground">
                {Number(product.merchantRating ?? 5.0).toFixed(1)}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-destructive/10 hover:text-destructive"
            onClick={() => cart.remove(product.id, variant?.id)}
            aria-label={`Eliminar ${itemName}`}
            data-testid={`button-remove-cart-${lineId}`}
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="mt-4 flex items-center justify-between gap-4">
          <div className="flex items-center rounded-lg border border-border bg-background">
            <button
              type="button"
              className="grid h-9 w-9 place-items-center text-muted-foreground transition-colors duration-150 hover:text-foreground"
              onClick={handleDecrease}
              aria-label="Disminuir cantidad"
              data-testid={`button-decrease-cart-${lineId}`}
            >
              <Minus className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <input
              type="number"
              min="1"
              max={maxStock}
              inputMode="numeric"
              value={localQty}
              onChange={handleChange}
              onBlur={handleBlur}
              className="h-9 w-12 bg-transparent text-center font-mono text-sm tabular-nums text-foreground outline-none"
              aria-label={`Cantidad de ${product.name}`}
              data-testid={`input-cart-quantity-${lineId}`}
            />
            <button
              type="button"
              className="grid h-9 w-9 place-items-center text-muted-foreground transition-colors duration-150 hover:text-foreground"
              onClick={handleIncrease}
              aria-label="Aumentar cantidad"
              data-testid={`button-increase-cart-${lineId}`}
            >
              <Plus className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="text-right">
            <p className="font-mono font-bold">{usd(unitPriceUsd * quantity)}</p>
            <p className="text-xs text-muted-foreground">
              {quantity} × {usd(unitPriceUsd)}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function CartPage() {
  const cart = useCart();
  const { data: rate } = useGetTodayRate({
    query: { queryKey: getGetTodayRateQueryKey() },
  });
  const rateValue = rate?.value ?? 0;

  if (!cart.items.length) {
    return (
      <div className="mx-auto max-w-[900px] px-4 py-16 sm:px-6 lg:py-20">
        <EmptyState
          icon={ShoppingCart}
          title="Tu carrito está vacío"
          description="Agrega repuestos desde el catálogo para ver el total con su equivalente en bolívares a la tasa del día."
          action={
            <Link
              href="/"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
              data-testid="link-empty-cart-catalog"
            >
              <span>Explorar catálogo</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <p className="text-xs font-medium text-muted-foreground">Revisión de compra</p>
          <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground sm:text-4xl">
            Tu carrito
          </h1>
        </div>
        <button
          type="button"
          className="text-xs font-medium text-muted-foreground underline-offset-4 transition-colors duration-150 hover:text-destructive hover:underline"
          onClick={cart.clear}
          data-testid="button-clear-cart"
        >
          Vaciar carrito
        </button>
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-3">
          {cart.items.map(({ product, variant, quantity }) => (
            <CartItemRow key={`${product.id}:${variant?.id ?? 'base'}`} product={product} variant={variant} quantity={quantity} />
          ))}
        </div>

        <aside className="h-fit rounded-xl border border-card-border bg-card p-6 shadow-2xs">
          <p className="text-sm font-medium text-foreground">Resumen del pedido</p>
          <div className="mt-5 space-y-3 text-sm">
            <div className="flex justify-between text-muted-foreground">
              <span>Repuestos ({cart.totalItems})</span>
              <span className="font-mono tabular-nums text-foreground">{usd(cart.totalUsd)}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>Envío</span>
              <span className="text-xs">A coordinar</span>
            </div>
            <div className="border-t border-border pt-4">
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-medium text-foreground">Total</span>
                <span className="font-mono text-2xl font-medium tabular-nums text-foreground">
                  {usd(cart.totalUsd)}
                </span>
              </div>
              <p className="mt-1 text-right font-mono text-xs tabular-nums text-accent" data-testid="text-cart-total-bs">
                {rateValue
                  ? `${bs(cart.totalUsd * rateValue)} · tasa ${rateValue.toFixed(2)}`
                  : 'Tasa no disponible'}
              </p>
            </div>
          </div>

          <Link
            href="/checkout"
            className="mt-6 flex h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
            data-testid="link-checkout"
          >
            <span>Continuar al checkout</span>
            <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
          </Link>

          <div className="mt-4 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
            <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
            <span>Tus datos se usan únicamente para coordinar este pedido.</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

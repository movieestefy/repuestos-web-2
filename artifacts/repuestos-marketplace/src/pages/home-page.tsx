/**
 * @file home-page.tsx
 * @description Catalog browsing and landing page with studio hero, live search,
 * category filtering, product grid, pagination, and merchant callouts.
 */

import { useState, useMemo, useEffect, type FormEvent } from 'react';
import { Link } from 'wouter';
import {
  ArrowLeft,
  ArrowRight,
  CircleDollarSign,
  Phone,
  Search,
  ShieldCheck,
  Truck,
  Wrench,
  X,
} from 'lucide-react';
import { useListProducts } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/shared/error-state';
import { EmptyState } from '@/components/shared/empty-state';
import { ProductCard } from '@/components/shared/product-card';
import { PartRequestModal } from '@/components/shared/part-request-modal';
import { useDebounce } from '@/hooks/use-debounce';

const HERO_IMAGE_SRC = `${import.meta.env.BASE_URL}images/hero-parts.jpg`;

/**
 * Skeleton placeholder displayed while the product catalog is loading.
 */
export function CatalogSkeleton() {
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {Array.from({ length: 8 }).map((_, index) => (
        <div
          key={index}
          className="flex flex-col overflow-hidden rounded-xl border border-card-border bg-card"
          data-testid={`skeleton-product-${index + 1}`}
        >
          <div className="h-44 w-full shrink-0 bg-muted" />
          <div className="flex flex-1 flex-col justify-between p-5">
            <div className="space-y-3">
              <div className="h-3 w-16 rounded bg-muted" />
              <div className="h-5 w-4/5 rounded bg-muted" />
              <div className="h-3.5 w-1/2 rounded bg-muted" />
            </div>
            <div className="mt-6 flex items-end justify-between pt-2">
              <div className="space-y-1.5">
                <div className="h-5 w-16 rounded bg-muted" />
                <div className="h-3 w-20 rounded bg-muted" />
              </div>
              <div className="h-9 w-24 rounded-lg bg-muted" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Main customer landing page featuring studio hero search, category filters,
 * live product catalog, and informational callouts.
 */
export default function HomePage() {
  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') return { q: '', category: '', condition: '' };
    const query = new URLSearchParams(window.location.search);
    return {
      q: query.get('q') || '',
      category: query.get('category') || '',
      condition: query.get('condition') || '',
    };
  }, []);

  const [search, setSearch] = useState(initialParams.q);
  const [category, setCategory] = useState(initialParams.category);
  const [condition, setCondition] = useState(initialParams.condition);
  const [page, setPage] = useState(1);
  const [requestModalOpen, setRequestModalOpen] = useState(false);

  const debouncedSearch = useDebounce(search.trim(), 250);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const currentUrl = new URL(window.location.href);
    if (debouncedSearch) {
      currentUrl.searchParams.set('q', debouncedSearch);
    } else {
      currentUrl.searchParams.delete('q');
    }
    if (category) {
      currentUrl.searchParams.set('category', category);
    } else {
      currentUrl.searchParams.delete('category');
    }
    if (condition) {
      currentUrl.searchParams.set('condition', condition);
    } else {
      currentUrl.searchParams.delete('condition');
    }

    const newQueryString = currentUrl.searchParams.toString();
    const newRelativePathQuery = `${currentUrl.pathname}${newQueryString ? `?${newQueryString}` : ''}`;
    window.history.replaceState(null, '', newRelativePathQuery);
  }, [debouncedSearch, category, condition]);

  const params = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      category: category || undefined,
      page,
      pageSize: 12,
    }),
    [category, page, debouncedSearch],
  );

  const productsQuery = useListProducts(params);
  const products = productsQuery.data?.items ?? [];
  const totalProducts = productsQuery.data?.total;

  const categories = useMemo(
    () => Array.from(new Set(products.map((product) => product.category))).slice(0, 6),
    [products],
  );

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
  };

  return (
    <div>
      {/* Hero Section: dark matte workshop surface with studio parts photography */}
      <section className="relative overflow-hidden bg-sidebar text-sidebar-foreground">
        {/* Desktop studio photograph blended seamlessly into the dark slate background */}
        <div className="pointer-events-none absolute inset-0 hidden lg:block" aria-hidden="true">
          <img
            src={HERO_IMAGE_SRC}
            alt=""
            fetchPriority="high"
            className="ml-auto h-full w-[58%] object-cover object-center opacity-90"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(90deg, hsl(194 34% 12%) 0%, hsl(194 34% 12%) 42%, hsl(194 34% 12% / 0.72) 56%, hsl(194 34% 12% / 0.14) 78%, hsl(194 34% 12% / 0.25) 100%)',
            }}
          />
          <div
            className="absolute inset-x-0 bottom-0 h-20"
            style={{
              background: 'linear-gradient(180deg, transparent 0%, hsl(194 34% 12%) 100%)',
            }}
          />
        </div>

        <div className="relative mx-auto max-w-[1440px] px-4 py-14 sm:px-6 sm:py-20 lg:px-8 lg:py-24">
          <div className="max-w-xl">
            <h1 className="font-display text-4xl font-medium leading-[1.06] tracking-[-0.025em] text-sidebar-foreground sm:text-5xl lg:text-[56px]">
              Repuestos para tu moto y carro{' '}
              <span className="text-secondary">sin adivinar</span>
            </h1>

            <p className="mt-5 max-w-lg text-base leading-7 text-sidebar-foreground/75 sm:text-lg">
              Busca por nombre, código SKU o categoría. Compara precios en USD y bolívares a la tasa del día con comercios locales verificados.
            </p>

            <form
              className="mt-8 flex max-w-xl flex-col gap-2 rounded-xl bg-card p-1.5 shadow-workshop sm:flex-row"
              onSubmit={submitSearch}
              data-testid="form-search-catalog"
            >
              <div className="flex flex-1 items-center gap-2.5 px-3">
                <Search className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                <input
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
                  placeholder="Buscar por nombre, SKU o categoría"
                  className="h-11 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                  data-testid="input-search-products"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setPage(1);
                    }}
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                    aria-label="Borrar búsqueda"
                  >
                    <X className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                )}
              </div>
              <Button
                type="submit"
                className="h-11 rounded-lg px-6 text-sm font-medium active:scale-[0.98]"
                data-testid="button-search-products"
              >
                Buscar
              </Button>
            </form>

            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-xs text-sidebar-foreground/65">
              <span className="inline-flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-sidebar-foreground/55" strokeWidth={1.5} />
                Comerciantes verificados
              </span>
              <span className="inline-flex items-center gap-2">
                <CircleDollarSign className="h-4 w-4 text-sidebar-foreground/55" strokeWidth={1.5} />
                Tasa visible del día
              </span>
              <span className="inline-flex items-center gap-2">
                <Truck className="h-4 w-4 text-sidebar-foreground/55" strokeWidth={1.5} />
                Retiro y envío coordinado
              </span>
            </div>
          </div>

          {/* Mobile studio image */}
          <div className="relative mt-10 overflow-hidden rounded-xl border border-sidebar-border lg:hidden">
            <img
              src={HERO_IMAGE_SRC}
              alt="Disco de freno, pastillas cerámicas, filtro de aceite y bujía sobre superficie de taller"
              className="h-56 w-full object-cover object-right"
            />
          </div>
        </div>
      </section>

      {/* Main Catalog Section */}
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
        {/* Part Request Strip */}
        <section className="mb-12 flex flex-col items-start justify-between gap-4 rounded-xl border border-card-border bg-card p-5 shadow-2xs sm:flex-row sm:items-center sm:p-6">
          <div className="flex items-start gap-4 sm:items-center">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
              <Wrench className="h-4 w-4" strokeWidth={1.5} />
            </span>
            <div>
              <h2 className="font-display text-base font-medium text-foreground sm:text-lg">
                ¿No encuentras una pieza?
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Envía el modelo de tu moto o vehículo y la ubicamos en nuestra red de talleres aliados.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setRequestModalOpen(true)}
            className="h-10 shrink-0 gap-2 rounded-lg px-4 text-sm font-medium active:scale-[0.98]"
            data-testid="button-banner-part-request"
          >
            <Wrench className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
            <span>Solicitar repuesto</span>
          </Button>
        </section>

        {/* Catalog Header & Category Filters */}
        <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="flex flex-wrap items-baseline gap-3">
              <h2 className="font-display text-2xl font-medium tracking-[-0.015em] text-foreground sm:text-[32px]">
                {debouncedSearch ? `Resultados para “${debouncedSearch}”` : 'Catálogo disponible'}
              </h2>
              {typeof totalProducts === 'number' && (
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {totalProducts} {totalProducts === 1 ? 'repuesto' : 'repuestos'}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs text-muted-foreground">Categoría</span>
            <button
              type="button"
              onClick={() => {
                setCategory('');
                setPage(1);
              }}
              className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                !category
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground'
              }`}
              data-testid="button-filter-all"
            >
              Todo
            </button>
            {categories.map((item) => (
              <button
                type="button"
                key={item}
                onClick={() => {
                  setCategory(category === item ? '' : item);
                  setPage(1);
                }}
                className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  category === item
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground'
                }`}
                data-testid={`button-filter-${item}`}
              >
                {item}
              </button>
            ))}
            {(debouncedSearch || category || condition) && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setCategory('');
                  setCondition('');
                  setPage(1);
                }}
                className="ml-1 h-8 rounded-lg border border-destructive/30 bg-destructive/10 px-3 text-xs font-medium text-destructive transition-colors duration-150 hover:bg-destructive hover:text-destructive-foreground"
                data-testid="button-reset-all-filters"
              >
                Limpiar filtros
              </button>
            )}
          </div>
        </div>

        {/* Product Grid */}
        {productsQuery.isLoading ? (
          <CatalogSkeleton />
        ) : productsQuery.isError ? (
          <ErrorState retry={() => productsQuery.refetch()} />
        ) : products.length === 0 ? (
          <EmptyState
            icon={Search}
            title="No encontramos esa pieza"
            description="Prueba con otro código, una categoría distinta o solicita el repuesto directamente a nuestros aliados."
            action={
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setCategory('');
                    setCondition('');
                  }}
                  variant="outline"
                  className="h-9 rounded-lg text-sm font-medium"
                  data-testid="button-clear-filters"
                >
                  Limpiar filtros
                </Button>
                <Button
                  type="button"
                  onClick={() => setRequestModalOpen(true)}
                  className="h-9 gap-2 rounded-lg text-sm font-medium"
                  data-testid="button-empty-part-request"
                >
                  <Wrench className="h-4 w-4" strokeWidth={1.5} />
                  <span>Solicitar repuesto</span>
                </Button>
              </div>
            }
          />
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {products.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        )}

        {/* Pagination */}
        {productsQuery.data && productsQuery.data.totalPages > 1 && (
          <div className="mt-10 flex items-center justify-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 rounded-lg px-3.5 text-xs font-medium"
              disabled={page <= 1}
              onClick={() => setPage((current) => current - 1)}
              data-testid="button-previous-page"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
              <span>Anterior</span>
            </Button>
            <span className="font-mono text-xs tabular-nums text-muted-foreground" data-testid="text-pagination">
              Página {page} de {productsQuery.data.totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 rounded-lg px-3.5 text-xs font-medium"
              disabled={page >= productsQuery.data.totalPages}
              onClick={() => setPage((current) => current + 1)}
              data-testid="button-next-page"
            >
              <span>Siguiente</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
            </Button>
          </div>
        )}

        {/* Informational Callouts */}
        <section className="mt-16 grid gap-6 lg:grid-cols-[1.15fr_.85fr]">
          <div className="flex flex-col justify-between rounded-xl border border-card-border bg-card p-6 shadow-2xs sm:p-8">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Antes de comprar</p>
              <h3 className="mt-2 max-w-md font-display text-2xl font-medium leading-snug tracking-[-0.015em] text-foreground">
                Verifica el código antes de pagar
              </h3>
              <p className="mt-3 max-w-md text-sm leading-6 text-muted-foreground">
                Ten a mano marca, modelo y año del vehículo. Los comercios confirman compatibilidad antes de procesar tu pago.
              </p>
            </div>
            <div className="mt-6">
              <Link
                href="/sign-in"
                className="inline-flex items-center gap-2 text-sm font-medium text-foreground underline-offset-4 transition-colors duration-150 hover:text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="link-help-buying"
              >
                <span>Entrar a mi cuenta</span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
              </Link>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-card-border bg-card p-6 shadow-2xs sm:p-8">
            <div>
              <p className="text-xs font-medium text-muted-foreground">Comercios aliados</p>
              <h3 className="mt-2 max-w-md font-display text-2xl font-medium leading-snug tracking-[-0.015em] text-foreground">
                ¿Vendes repuestos?
              </h3>
              <p className="mt-3 max-w-md text-sm leading-6 text-muted-foreground">
                Suma tu inventario a Ruta 44 y recibe pedidos con pago móvil verificado y trazabilidad de entregas.
              </p>
            </div>
            <div className="mt-6">
              <a
                href="https://wa.me/qr/VALY6ZX5YZLKE1"
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                data-testid="link-merchant-whatsapp"
              >
                <Phone className="h-4 w-4 text-secondary" strokeWidth={1.5} />
                <span>Contactar por WhatsApp</span>
              </a>
            </div>
          </div>
        </section>
      </div>

      <PartRequestModal
        open={requestModalOpen}
        onClose={() => setRequestModalOpen(false)}
        defaultPartName={search}
      />
    </div>
  );
}

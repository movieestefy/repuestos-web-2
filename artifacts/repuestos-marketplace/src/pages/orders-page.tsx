/**
 * @file orders-page.tsx
 * @description Customer order history list displaying order status badges,
 * item counts, order totals in USD and Bs., and direct link to order tracking details.
 */

import { Link, useLocation } from 'wouter';
import {
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  LogIn,
  ShoppingCart,
} from 'lucide-react';
import {
  getGetCurrentUserQueryKey,
  getListOrdersQueryKey,
  useGetCurrentUser,
  useListOrders,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { OrderRow } from '@/components/shared/order-row';

export default function OrdersPage() {
  const [, setLocation] = useLocation();
  const { data: user, isLoading: isUserLoading } = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: false },
  });

  const query = useListOrders(
    { page: 1, pageSize: 30 },
    {
      query: {
        queryKey: getListOrdersQueryKey({ page: 1, pageSize: 30 }),
        enabled: Boolean(user),
      },
    },
  );
  const orders = query.data?.items ?? [];
  const paidMerchantOrders = user?.role === 'merchant'
    ? orders.filter((order) => order.status === 'paid').length
    : 0;

  if (!isUserLoading && !user) {
    return (
      <div className="mx-auto max-w-[540px] px-4 py-20 text-center sm:px-6">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-muted text-foreground">
          <ClipboardList className="h-5 w-5" strokeWidth={1.5} />
        </div>
        <h1 className="mt-5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground">
          Inicia sesión para ver tus pedidos
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          Tus compras y estados de entrega están vinculados a tu cuenta personal. Inicia sesión para ver el historial y hacer seguimiento a tus repuestos.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Button
            type="button"
            onClick={() => setLocation('/sign-in?redirect_url=/orders')}
            className="h-10 gap-2 rounded-lg px-5 text-sm font-medium active:scale-[0.98]"
          >
            <LogIn className="h-4 w-4" strokeWidth={1.5} />
            <span>Iniciar sesión</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation('/')}
            className="h-10 gap-2 rounded-lg px-5 text-sm font-medium"
          >
            <span>Volver al catálogo</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <p className="text-xs font-medium text-muted-foreground">Historial de compras</p>
          <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground sm:text-4xl">
            Mis pedidos
          </h1>
        </div>
        <Link
          href="/"
          className="hidden items-center gap-2 text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground sm:flex"
          data-testid="link-orders-shop"
        >
          <ShoppingCart className="h-4 w-4" strokeWidth={1.5} />
          <span>Seguir comprando</span>
        </Link>
      </div>

      <div className="mt-8">
        {paidMerchantOrders > 0 && (
          <section
            className="mb-5 flex items-start gap-3 rounded-xl border border-emerald-700/20 bg-emerald-700/5 p-4"
            role="status"
            data-testid="notice-paid-merchant-orders"
          >
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" strokeWidth={1.5} />
            <div>
              <h2 className="text-sm font-medium text-foreground">
                {paidMerchantOrders} {paidMerchantOrders === 1 ? 'pedido tiene' : 'pedidos tienen'} el pago confirmado por Ruta 44
              </h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Abre cada pedido y márcalo en preparación para confirmar que ya puedes procesarlo.
              </p>
            </div>
          </section>
        )}
        {query.isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((item) => (
              <div
                key={item}
                className="h-24 rounded-xl border border-card-border bg-card"
                data-testid={`skeleton-order-${item}`}
              />
            ))}
          </div>
        ) : query.isError ? (
          <ErrorState retry={() => query.refetch()} />
        ) : orders.length === 0 ? (
          <EmptyState
            icon={ClipboardList}
            title="Todavía no tienes pedidos"
            description="Cuando confirmes una compra, el seguimiento aparecerá en este espacio."
            action={
              <Link
                href="/"
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
                data-testid="link-orders-empty-shop"
              >
                <span>Ver catálogo</span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
              </Link>
            }
          />
        ) : (
          <div className="space-y-3">
            {orders.map((order) => (
              <OrderRow key={order.id} order={order} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

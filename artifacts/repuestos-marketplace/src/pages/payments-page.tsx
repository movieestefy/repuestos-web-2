/**
 * Payments administration page for tracking mobile payments and status review.
 */
import { useState } from 'react';
import {
  getGetCurrentUserQueryKey,
  useGetCurrentUser,
  useListPayments,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronRight,
  CreditCard,
  Loader2,
  X,
} from 'lucide-react';
import { Link } from 'wouter';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { ReceiptThumbnailButton } from '@/components/shared/receipt-modal';
import { bs, dateLabel, statusClass, statusLabel } from '@/lib/formatters';

export default function PaymentsPage() {
  const { data: user } = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: false },
  });
  const query = useListPayments({ page: 1, pageSize: 40 });
  const client = useQueryClient();
  const [processingId, setProcessingId] = useState<string | null>(null);
  const payments = query.data?.items ?? [];
  const pendingCount = payments.filter((payment) => payment.status === 'pending').length;
  const canReviewPayments = user?.role === 'admin' || user?.role === 'SUPER_ADMIN';

  const handleConfirmPayment = async (paymentId: string) => {
    if (!window.confirm('¿Confirmas que verificaste el abono en la cuenta de Ruta 44? El pedido aparecerá como pagado para el comerciante.')) {
      return;
    }
    setProcessingId(paymentId);
    try {
      const res = await fetch(`/api/payments/${paymentId}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al confirmar pago');
      query.refetch();
      client.invalidateQueries();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Error al confirmar pago');
    } finally {
      setProcessingId(null);
    }
  };

  const handleRejectPayment = async (paymentId: string) => {
    if (!window.confirm('¿Seguro que deseas rechazar este pago?')) return;
    setProcessingId(paymentId);
    try {
      const res = await fetch(`/api/payments/${paymentId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al rechazar pago');
      query.refetch();
      client.invalidateQueries();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Error al rechazar pago');
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1320px] px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <p className="text-xs font-medium text-muted-foreground">Administración</p>
          <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground sm:text-4xl">
            Pagos móviles
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            El equipo de Ruta 44 verifica los pagos recibidos en la cuenta global. Al aprobarlos, el comerciante verá el pedido como pagado.
          </p>
        </div>
        <div className="rounded-xl border border-card-border bg-card px-5 py-3 text-right shadow-2xs">
          <p className="text-xs text-muted-foreground">Por verificar</p>
          <p className="mt-1 font-mono text-2xl font-medium tabular-nums text-accent">
            {pendingCount}
          </p>
        </div>
      </div>

      <div className="mt-8 overflow-hidden rounded-xl border border-card-border bg-card shadow-2xs">
        {query.isLoading ? (
          <div className="space-y-3 p-6">
            <div className="h-12 rounded-lg bg-muted" />
            <div className="h-12 rounded-lg bg-muted" />
            <div className="h-12 rounded-lg bg-muted" />
          </div>
        ) : query.isError ? (
          <div className="p-6">
            <ErrorState retry={() => query.refetch()} />
          </div>
        ) : payments.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={CreditCard}
              title="Sin pagos por revisar"
              description="Los pagos móviles enviados por tus clientes aparecerán aquí."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left text-sm">
              <thead className="border-b border-border bg-muted/50 text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="px-5 py-3.5 font-medium">Pedido</th>
                  <th className="px-5 py-3.5 font-medium">Banco y referencia</th>
                  <th className="px-5 py-3.5 font-medium">Cliente</th>
                  <th className="px-5 py-3.5 text-right font-medium">Monto</th>
                  <th className="px-5 py-3.5 font-medium">Estado</th>
                  <th className="px-5 py-3.5 font-medium">Comprobante</th>
                  <th className="px-5 py-3.5 font-medium">Fecha</th>
                  <th className="px-5 py-3.5 font-medium">Acción</th>
                  <th className="px-5 py-3.5 text-right font-medium">Ver</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {payments.map((payment) => (
                  <tr
                    key={payment.id}
                    className="transition-colors duration-150 hover:bg-muted/35"
                    data-testid={`row-payment-${payment.id}`}
                  >
                    <td className="px-5 py-4 font-mono text-xs font-medium tabular-nums text-foreground">
                      #{payment.orderId.slice(0, 8).toUpperCase()}
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-medium text-foreground">{payment.bank}</p>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                        Ref. {payment.reference}
                      </p>
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-mono text-xs tabular-nums text-foreground">{payment.phone}</p>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {payment.identityNumber}
                      </p>
                    </td>
                    <td className="px-5 py-4 text-right font-mono text-sm font-medium tabular-nums text-foreground">
                      {bs(payment.amountBs)}
                    </td>
                    <td className="px-5 py-4">
                      <Badge
                        className={`rounded-md border px-2 py-0.5 text-xs font-medium ${statusClass(payment.status)}`}
                      >
                        {statusLabel(payment.status)}
                      </Badge>
                    </td>
                    <td className="px-5 py-4">
                      <ReceiptThumbnailButton
                        receiptUrl={payment.receiptUrl}
                        reference={payment.reference}
                        bank={payment.bank}
                      />
                    </td>
                    <td className="px-5 py-4 text-xs text-muted-foreground">
                      {dateLabel(payment.createdAt)}
                    </td>
                    <td className="px-5 py-4">
                      {payment.status === 'pending' && canReviewPayments ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={processingId === payment.id}
                            onClick={() => handleConfirmPayment(payment.id)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98] disabled:opacity-50"
                            title="Confirmar y aprobar pago"
                            data-testid={`btn-confirm-payment-${payment.id}`}
                          >
                            {processingId === payment.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                            ) : (
                              <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                            )}
                            <span>Confirmar</span>
                          </button>
                          <button
                            type="button"
                            disabled={processingId === payment.id}
                            onClick={() => handleRejectPayment(payment.id)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-destructive/30 text-destructive transition-colors duration-150 hover:bg-destructive/10 disabled:opacity-50"
                            title="Rechazar pago"
                            aria-label="Rechazar pago"
                            data-testid={`btn-reject-payment-${payment.id}`}
                          >
                            <X className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                        </div>
                      ) : payment.status === 'pending' ? (
                        <span className="text-xs text-muted-foreground">En revisión de Ruta 44</span>
                      ) : payment.status === 'approved' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                          <span>Confirmado</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-destructive">
                          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                          <span>Rechazado</span>
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <Link
                        href={`/orders/${payment.orderId}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                        aria-label="Ver pedido asociado"
                        data-testid={`link-payment-order-${payment.id}`}
                      >
                        <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

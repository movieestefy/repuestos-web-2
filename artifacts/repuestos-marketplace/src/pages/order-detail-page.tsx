/**
 * @file order-detail-page.tsx
 * @description Detailed order tracking view featuring a visual milestone timeline/stepper,
 * platform payment verification, merchant contact & WhatsApp coordination for buyers,
 * itemized breakdown with pricing, delivery details, and customer delivery confirmation.
 */

import { useState } from 'react';
import { Link, useParams } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  MapPin,
  MessageCircle,
  Package,
  PackageCheck,
  Phone,
  ShieldCheck,
  Star,
  Store,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import {
  getGetOrderQueryKey,
  getListOrdersQueryKey,
  getListPaymentsQueryKey,
  useGetCurrentUser,
  useGetOrder,
  useUpdateOrderStatus,
} from '@workspace/api-client-react';
import { bs, dateLabel, statusClass, statusLabel, usd } from '@/lib/formatters';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/shared/error-state';
import { NoticeBar, type Notice } from '@/components/shared/notice-bar';
import { PageLoader } from '@/components/shared/page-loader';
import { ReceiptViewer } from '@/components/shared/receipt-modal';

const TIMELINE_STEPS = ['pending_payment', 'paid', 'preparing', 'ready', 'delivered'];

/**
 * Detailed order status and item inspection page.
 */
export default function OrderDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const query = useGetOrder(id, {
    query: { queryKey: getGetOrderQueryKey(id), enabled: Boolean(id) },
  });
  const { data: currentUser } = useGetCurrentUser();
  const updateStatus = useUpdateOrderStatus();
  const client = useQueryClient();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [rejectingPayment, setRejectingPayment] = useState(false);
  const [ratingScore, setRatingScore] = useState<number>(5);
  const [ratingComment, setRatingComment] = useState<string>('');
  const [submittingRating, setSubmittingRating] = useState<boolean>(false);
  const [targetStatusUpdating, setTargetStatusUpdating] = useState<string | null>(null);

  const handleRateMerchant = async () => {
    if (!ratingScore) return;
    setSubmittingRating(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/rate-merchant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: ratingScore, comment: ratingComment }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo enviar la calificación');
      client.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) });
      setNotice({ tone: 'success', text: '¡Gracias! Tu calificación al comercio ha sido registrada.' });
    } catch (err: any) {
      setNotice({ tone: 'error', text: err?.message || 'Error al calificar' });
    } finally {
      setSubmittingRating(false);
    }
  };

  const handleRateCustomer = async () => {
    if (!ratingScore) return;
    setSubmittingRating(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/rate-customer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score: ratingScore, comment: ratingComment }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo enviar la calificación');
      client.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) });
      setNotice({ tone: 'success', text: '¡Calificación al cliente registrada exitosamente!' });
    } catch (err: any) {
      setNotice({ tone: 'error', text: err?.message || 'Error al calificar' });
    } finally {
      setSubmittingRating(false);
    }
  };

  if (query.isLoading) {
    return <PageLoader />;
  }

  if (query.isError || !query.data) {
    return (
      <div className="mx-auto max-w-[1000px] px-4 py-16 sm:px-6">
        <ErrorState retry={() => query.refetch()} />
      </div>
    );
  }

  const order = query.data;
  const isMerchant = currentUser?.role === 'merchant';
  const canReviewPayment =
    currentUser?.role === 'admin' || currentUser?.role === 'SUPER_ADMIN';
  const isMerchantOrAdmin =
    isMerchant || canReviewPayment;
  const canConfirm = order.status === 'ready' || (order.status === 'preparing' && !isMerchantOrAdmin);

  const handleUpdateStatus = (newStatus: 'preparing' | 'ready' | 'delivered') => {
    setTargetStatusUpdating(newStatus);
    updateStatus.mutate(
      { orderId: order.id, data: { status: newStatus } },
      {
        onSuccess: (updated) => {
          client.setQueryData(getGetOrderQueryKey(order.id), updated);
          client.invalidateQueries({ queryKey: getListOrdersQueryKey() });
          const messages: Record<string, string> = {
            preparing: 'Pedido en preparación (Paso 3). El cliente ya puede ver el avance.',
            ready: 'Pedido marcado como Listo para retirar / entregar (Paso 4).',
            delivered: '¡Pedido confirmado como entregado! (Paso 5).',
          };
          setNotice({
            tone: 'success',
            text: messages[newStatus] || `Estado cambiado a ${statusLabel(newStatus)}.`,
          });
        },
        onError: (err: any) => {
          setNotice({
            tone: 'error',
            text: err?.message || 'No se pudo actualizar el estado del pedido.',
          });
        },
        onSettled: () => {
          setTargetStatusUpdating(null);
        },
      },
    );
  };

  const confirmDelivery = () => {
    handleUpdateStatus('delivered');
  };

  const handleConfirmPayment = async (paymentId: string) => {
    if (!window.confirm('¿Confirmas que verificaste el abono en la cuenta de Ruta 44? Al aprobarlo, el comerciante verá el pedido para iniciar su preparación.')) {
      return;
    }
    setVerifyingPayment(true);
    try {
      const res = await fetch(`/api/payments/${paymentId}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo confirmar el pago.');
      client.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) });
      client.invalidateQueries({ queryKey: getListOrdersQueryKey() });
      client.invalidateQueries({ queryKey: getListPaymentsQueryKey() });
      setNotice({ tone: 'success', text: 'Pago verificado por Ruta 44. El comerciante ya puede confirmar el pedido.' });
    } catch (err: any) {
      setNotice({ tone: 'error', text: err?.message || 'Error al confirmar pago' });
    } finally {
      setVerifyingPayment(false);
    }
  };

  const handleRejectPayment = async (paymentId: string) => {
    if (!window.confirm('¿Seguro que deseas rechazar este pago?')) return;
    setRejectingPayment(true);
    try {
      const res = await fetch(`/api/payments/${paymentId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo rechazar el pago.');
      client.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) });
      client.invalidateQueries({ queryKey: getListOrdersQueryKey() });
      client.invalidateQueries({ queryKey: getListPaymentsQueryKey() });
      setNotice({ tone: 'error', text: 'Pago rechazado.' });
    } catch (err: any) {
      setNotice({ tone: 'error', text: err?.message || 'Error al rechazar pago' });
    } finally {
      setRejectingPayment(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!window.confirm('¿Seguro que deseas cancelar este pedido? El inventario será devuelto al catálogo inmediatamente.')) {
      return;
    }
    setCancelling(true);
    try {
      const res = await fetch(`/api/orders/${order.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'No se pudo cancelar el pedido');
      }
      client.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) });
      client.invalidateQueries({ queryKey: getListOrdersQueryKey() });
      setNotice({ tone: 'success', text: 'Pedido cancelado con éxito. El inventario fue restaurado.' });
    } catch (err: any) {
      setNotice({ tone: 'error', text: err?.message || 'Error al cancelar pedido' });
    } finally {
      setCancelling(false);
    }
  };

  // WhatsApp link preparation
  const merchantPhoneRaw = order.merchant?.contactPhone || '';
  const merchantPhoneClean = merchantPhoneRaw.replace(/\D/g, '');
  const waPhone = merchantPhoneClean.startsWith('0')
    ? `58${merchantPhoneClean.slice(1)}`
    : merchantPhoneClean.startsWith('58')
      ? merchantPhoneClean
      : `58${merchantPhoneClean}`;

  const merchantDisplayName = order.merchant?.businessName || order.merchant?.name || 'Comerciante Ruta 44';
  const waMessage = encodeURIComponent(
    canReviewPayment
      ? `Hola ${merchantDisplayName}, Ruta 44 confirmó el pago del pedido #${order.id.slice(0, 8).toUpperCase()}. Por favor, abre tu panel y confirma el pedido marcándolo en preparación.`
      : `Hola ${merchantDisplayName}, acabo de realizar la compra del pedido #${order.id.slice(0, 8).toUpperCase()} en Ruta 44 (Pago verificado). Te contacto para coordinar la entrega o retiro de mis repuestos.`
  );
  const waUrl = merchantPhoneClean.length >= 7 ? `https://wa.me/${waPhone}?text=${waMessage}` : null;

  const currentIndex = TIMELINE_STEPS.indexOf(order.status);
  const isPaymentApprovedOrPaid = order.status !== 'pending_payment' || order.payment?.status === 'approved';

  return (
    <div className="mx-auto max-w-[1050px] px-4 py-10 sm:px-6 lg:py-14">
      <Link
        href="/orders"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        data-testid="link-back-orders"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Volver a pedidos</span>
      </Link>

      <div className="mt-6 flex flex-col justify-between gap-4 border-b border-border pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-muted-foreground">Detalle de pedido</p>
          <h1 className="mt-1.5 font-mono text-3xl font-medium tabular-nums tracking-[-0.02em] text-foreground sm:text-4xl">
            #{order.id.slice(0, 8).toUpperCase()}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {dateLabel(order.createdAt)} · {order.customerName}
          </p>
        </div>
        <Badge
          className={`w-fit rounded-md border px-3 py-1 text-xs font-medium ${statusClass(order.status)}`}
          data-testid="status-order-detail"
        >
          {statusLabel(order.status)}
        </Badge>
      </div>

      <div className="fixed right-4 top-20 z-[70]">
        {notice && <NoticeBar notice={notice} onDismiss={() => setNotice(null)} />}
      </div>

      {/* Visual Timeline / Status Stepper */}
      <div className="mt-8 rounded-xl border border-card-border bg-card p-5 shadow-2xs sm:p-6">
        <div className="grid gap-6 md:grid-cols-5">
          {TIMELINE_STEPS.map((step, index) => (
            <div key={step} className="relative flex gap-3 md:block md:text-center">
              <div
                className={`relative z-10 mx-auto grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${
                  index <= currentIndex
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground'
                }`}
              >
                {index < currentIndex ? (
                  <Check className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <span className="font-mono text-xs tabular-nums">{index + 1}</span>
                )}
              </div>
              <p
                className={`mt-2 text-xs ${
                  index <= currentIndex ? 'font-medium text-foreground' : 'text-muted-foreground'
                }`}
              >
                {statusLabel(step)}
              </p>
              {index < TIMELINE_STEPS.length - 1 && (
                <span
                  className={`absolute left-9 top-4 h-px w-[calc(100%-2rem)] md:left-[calc(50%+1.25rem)] md:top-4 md:w-[calc(100%-2.5rem)] ${
                    index < currentIndex ? 'bg-primary' : 'bg-border'
                  }`}
                />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* SECTION 1: MERCHANT PAYMENT VERIFICATION ACTION BOX (When payment reported & pending) */}
      {order.payment && order.payment.status === 'pending' && canReviewPayment && (
        <div className="mt-6 rounded-xl border border-accent/35 bg-secondary/10 p-6 shadow-2xs">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <span className="text-xs font-medium text-accent">
                Verificación de Ruta 44
              </span>
              <h3 className="mt-1 font-display text-xl font-medium text-foreground">Pago móvil reportado por el cliente</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Verifica que el monto llegó a la cuenta global de Ruta 44. Al aprobarlo, el pedido aparecerá como pagado para el comerciante.
              </p>
            </div>
            <Badge className="w-fit rounded-md border border-accent/30 bg-secondary/20 px-2.5 py-1 text-xs font-medium text-accent">
              Pendiente de confirmación
            </Badge>
          </div>

          <div className="mt-5 grid gap-4 rounded-xl border border-border bg-card p-4 text-xs sm:grid-cols-4">
            <div>
              <p className="text-muted-foreground">Banco</p>
              <p className="mt-1 font-medium text-foreground">{order.payment.bank}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Referencia</p>
              <p className="mt-1 font-mono font-medium tabular-nums text-foreground">{order.payment.reference}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Titular y teléfono</p>
              <p className="mt-1 font-mono font-medium tabular-nums text-foreground">{order.payment.identityNumber} · {order.payment.phone}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Monto reportado</p>
              <p className="mt-1 font-mono text-sm font-medium tabular-nums text-accent">{bs(order.payment.amountBs)}</p>
            </div>
          </div>

          {/* Captura de pantalla / comprobante visual interactivo */}
          <div className="mt-5">
            <ReceiptViewer
              receiptUrl={order.payment.receiptUrl}
              bank={order.payment.bank}
              reference={order.payment.reference}
              amountBs={order.payment.amountBs}
            />
          </div>

          <div className="mt-5 flex items-center justify-end gap-2 border-t border-border pt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={verifyingPayment || rejectingPayment}
              onClick={() => handleRejectPayment(order.payment!.id)}
              className="h-9 rounded-lg border-destructive/30 text-xs font-medium text-destructive hover:bg-destructive/10"
            >
              {rejectingPayment ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> : <XCircle className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} />}
              <span>Rechazar pago</span>
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={verifyingPayment || rejectingPayment}
              onClick={() => handleConfirmPayment(order.payment!.id)}
              className="h-9 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
            >
              {verifyingPayment ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" strokeWidth={1.5} /> : <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} />}
              <span>Confirmar pago recibido</span>
            </Button>
          </div>
        </div>
      )}

      {order.payment && order.payment.status === 'pending' && isMerchant && (
        <div
          className="mt-6 rounded-xl border border-accent/30 bg-secondary/10 p-5 shadow-2xs"
          role="status"
          data-testid="status-payment-awaiting-route44"
        >
          <div className="flex items-start gap-3">
            <Clock className="mt-0.5 h-5 w-5 shrink-0 text-accent" strokeWidth={1.5} />
            <div>
              <h3 className="text-sm font-medium text-foreground">Pago reportado; espera la verificación de Ruta 44</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                El cliente reportó la referencia {order.payment.reference}. Ruta 44 confirmará el abono en su cuenta; después podrás confirmar el pedido y comenzar la preparación.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 2: BUYER PENDING VERIFICATION BANNER */}
      {order.payment && order.payment.status === 'pending' && !isMerchantOrAdmin && (
        <div className="mt-6 rounded-xl border border-border bg-card p-5 shadow-2xs">
          <div className="flex items-start gap-3">
            <Clock className="mt-0.5 h-5 w-5 shrink-0 text-accent" strokeWidth={1.5} />
            <div>
              <h3 className="text-sm font-medium text-foreground">Pago móvil reportado (Ref. {order.payment.reference})</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Ruta 44 está verificando el abono en su cuenta ({order.payment.bank} por {bs(order.payment.amountBs)}). Al confirmar la acreditación, el comerciante podrá preparar el pedido y aquí aparecerán sus datos de contacto.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: MERCHANT BUSINESS DETAILS & DIRECT WHATSAPP LINK (Active once confirmed/paid) */}
      {isPaymentApprovedOrPaid && (
        <div className="mt-6 rounded-xl border border-emerald-700/20 bg-emerald-700/5 p-6 shadow-2xs">
          <div className="flex flex-col justify-between gap-3 border-b border-emerald-700/15 pb-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-lg bg-emerald-700/15 text-emerald-800 dark:text-emerald-300">
                <ShieldCheck className="h-5 w-5" strokeWidth={1.5} />
              </div>
              <div>
                <span className="text-xs font-medium text-emerald-800 dark:text-emerald-300">
                  Pago recibido por Ruta 44
                </span>
                <h3 className="font-display text-xl font-medium text-foreground">Datos del comerciante vendedor</h3>
              </div>
            </div>
            <Badge className="w-fit rounded-md border border-emerald-700/20 bg-emerald-700/10 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:text-emerald-300">
              Pago acreditado
            </Badge>
          </div>

          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            Ruta 44 verificó el pago. El comerciante puede confirmar el pedido y coordinar el retiro en tienda o el despacho por delivery.
          </p>

          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-card-border bg-card p-4">
              <p className="text-xs text-muted-foreground">Comercio</p>
              <p className="mt-1 font-display text-base font-medium text-foreground">
                {order.merchant?.businessName || order.merchant?.name || 'Comercio Ruta 44'}
              </p>
              {order.merchant?.rif && (
                <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">RIF {order.merchant.rif}</p>
              )}
            </div>

            <div className="rounded-xl border border-card-border bg-card p-4">
              <p className="text-xs text-muted-foreground">Dirección de retiro</p>
              <p className="mt-1 text-sm font-medium text-foreground">
                {order.merchant?.address || 'Dirección a coordinar con el comercio'}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">Ciudad: {order.merchant?.city || order.deliveryCity}</p>
            </div>

            <div className="rounded-xl border border-card-border bg-card p-4">
              <p className="text-xs text-muted-foreground">Horario y entrega</p>
              <p className="mt-1 text-sm font-medium text-foreground">
                {order.merchant?.businessHours || 'Lunes a viernes (8:00 AM - 5:00 PM)'}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {order.merchant?.hasDelivery ? 'Ofrece servicio de delivery' : 'Solo retiro en tienda'}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            {waUrl && !isMerchant && (
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
                data-testid="button-open-merchant-whatsapp"
              >
                <MessageCircle className="h-4 w-4" strokeWidth={1.5} />
                <span>{canReviewPayment ? 'Notificar al comerciante por WhatsApp' : 'Abrir WhatsApp del comerciante'}</span>
                <ExternalLink className="h-3.5 w-3.5 opacity-80" strokeWidth={1.5} />
              </a>
            )}

            {order.merchant?.contactPhone && (
              <a
                href={`tel:${order.merchant.contactPhone}`}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted"
                data-testid="button-call-merchant"
              >
                <Phone className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                <span className="font-mono tabular-nums">{order.merchant.contactPhone}</span>
              </a>
            )}
          </div>
        </div>
      )}

      {isMerchant && order.status === 'paid' && (
        <div
          className="mt-6 rounded-xl border border-emerald-700/20 bg-emerald-700/5 p-5"
          role="status"
          data-testid="status-merchant-order-ready"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" strokeWidth={1.5} />
            <div>
              <h3 className="text-sm font-medium text-foreground">Ruta 44 confirmó el pago</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Confirma el pedido marcándolo en preparación. El cliente verá el avance en su seguimiento.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3.5: MERCHANT ORDER LIFECYCLE MANAGEMENT (Steps 3, 4 & 5) */}
      {isMerchantOrAdmin && order.status !== 'pending_payment' && order.status !== 'cancelled' && (
        <div className="mt-6 rounded-xl border border-card-border bg-card p-6 shadow-2xs">
          <div className="flex flex-col justify-between gap-3 border-b border-border pb-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-lg bg-muted text-foreground">
                <PackageCheck className="h-5 w-5" strokeWidth={1.5} />
              </div>
              <div>
                <span className="text-xs font-medium text-muted-foreground">
                  Panel de despacho del comercio
                </span>
                <h3 className="font-display text-xl font-medium text-foreground">Control de pasos del pedido</h3>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Estado actual</span>
              <Badge className={`rounded-md border px-2.5 py-1 text-xs font-medium ${statusClass(order.status)}`}>
                {statusLabel(order.status)}
              </Badge>
            </div>
          </div>

          <p className="mt-3 text-xs text-muted-foreground">
            Avanza los pasos para notificar al cliente en tiempo real sobre la preparación y entrega de sus repuestos.
          </p>

          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            {/* PASO 3: PREPARANDO */}
            <div
              className={`flex flex-col justify-between rounded-xl border p-4 transition-colors duration-150 ${
                order.status === 'preparing'
                  ? 'border-accent bg-secondary/10'
                  : currentIndex > 2
                    ? 'border-emerald-700/20 bg-emerald-700/5'
                    : 'border-border bg-card'
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-muted-foreground">Paso 3</span>
                  {currentIndex > 2 ? (
                    <Badge variant="outline" className="gap-1 rounded-md border-emerald-700/25 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                      <Check className="h-3 w-3" strokeWidth={1.5} /> Listo
                    </Badge>
                  ) : order.status === 'preparing' ? (
                    <Badge className="rounded-md bg-secondary/25 text-xs font-medium text-accent">En progreso</Badge>
                  ) : null}
                </div>
                <h4 className="mt-2 font-display text-base font-medium text-foreground">Preparando</h4>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Alistando y embalando repuestos en el almacén o mostrador.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant={order.status === 'preparing' ? 'secondary' : order.status === 'paid' ? 'default' : 'outline'}
                className="mt-4 h-9 w-full rounded-lg text-xs font-medium"
                disabled={
                  targetStatusUpdating !== null ||
                  !['paid', 'preparing'].includes(order.status)
                }
                onClick={() => handleUpdateStatus('preparing')}
                data-testid="button-step-preparing"
              >
                {targetStatusUpdating === 'preparing' ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                ) : (
                  <Clock className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span>
                  {order.status === 'preparing'
                    ? 'En preparación'
                    : order.status === 'paid'
                      ? 'Confirmar pedido'
                      : 'Marcar preparando'}
                </span>
              </Button>
            </div>

            {/* PASO 4: LISTO PARA RETIRAR / ENTREGAR */}
            <div
              className={`flex flex-col justify-between rounded-xl border p-4 transition-colors duration-150 ${
                order.status === 'ready'
                  ? 'border-accent bg-secondary/10'
                  : currentIndex > 3
                    ? 'border-emerald-700/20 bg-emerald-700/5'
                    : 'border-border bg-card'
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-muted-foreground">Paso 4</span>
                  {currentIndex > 3 ? (
                    <Badge variant="outline" className="gap-1 rounded-md border-emerald-700/25 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                      <Check className="h-3 w-3" strokeWidth={1.5} /> Listo
                    </Badge>
                  ) : order.status === 'ready' ? (
                    <Badge className="rounded-md bg-secondary/25 text-xs font-medium text-accent">Listo para entrega</Badge>
                  ) : null}
                </div>
                <h4 className="mt-2 font-display text-base font-medium text-foreground">Listo para retirar</h4>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Repuesto listo en tienda para retiro o disponible para el delivery.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant={order.status === 'ready' ? 'secondary' : order.status === 'preparing' ? 'default' : 'outline'}
                className="mt-4 h-9 w-full rounded-lg text-xs font-medium"
                disabled={targetStatusUpdating !== null || !['preparing', 'ready'].includes(order.status)}
                onClick={() => handleUpdateStatus('ready')}
                data-testid="button-step-ready"
              >
                {targetStatusUpdating === 'ready' ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                ) : (
                  <Store className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span>{order.status === 'ready' ? 'Listo en local' : 'Marcar listo para retiro'}</span>
              </Button>
            </div>

            {/* PASO 5: ENTREGADO */}
            <div
              className={`flex flex-col justify-between rounded-xl border p-4 transition-colors duration-150 ${
                order.status === 'delivered'
                  ? 'border-emerald-700/30 bg-emerald-700/5'
                  : 'border-border bg-card'
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-muted-foreground">Paso 5</span>
                  {order.status === 'delivered' && (
                    <Badge className="rounded-md border border-emerald-700/20 bg-emerald-700/10 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                      Entregado
                    </Badge>
                  )}
                </div>
                <h4 className="mt-2 font-display text-base font-medium text-foreground">Entregado</h4>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Piezas entregadas al cliente satisfactoriamente.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant={order.status === 'delivered' ? 'secondary' : 'default'}
                className="mt-4 h-9 w-full rounded-lg text-xs font-medium"
                disabled={targetStatusUpdating !== null || !['ready', 'delivered'].includes(order.status)}
                onClick={() => handleUpdateStatus('delivered')}
                data-testid="button-step-delivered"
              >
                {targetStatusUpdating === 'delivered' ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                ) : (
                  <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span>{order.status === 'delivered' ? 'Entregado' : 'Marcar como entregado'}</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3.6: CUSTOMER STATUS TRACKING & CONFIRM DELIVERY ACTION */}
      {!isMerchantOrAdmin && order.status !== 'pending_payment' && order.status !== 'cancelled' && (
        <div className="mt-6">
          {order.status === 'preparing' && (
            <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                  <Package className="h-5 w-5" strokeWidth={1.5} />
                </div>
                <div>
                  <span className="text-xs font-medium text-muted-foreground">Paso 3 · En proceso</span>
                  <h3 className="mt-0.5 font-display text-lg font-medium text-foreground">El comercio está preparando tus repuestos</h3>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    Tus piezas están siendo verificadas y embaladas en la tienda. Tan pronto estén listas para retirar o despachar, verás habilitado el botón para confirmar la recepción.
                  </p>
                </div>
              </div>
            </div>
          )}

          {order.status === 'ready' && (
            <div className="rounded-xl border border-emerald-700/25 bg-emerald-700/5 p-6 shadow-2xs">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-emerald-700/15 text-emerald-800 dark:text-emerald-300">
                    <Store className="h-5 w-5" strokeWidth={1.5} />
                  </div>
                  <div>
                    <span className="text-xs font-medium text-emerald-800 dark:text-emerald-300">Paso 4 · Listo para entrega</span>
                    <h3 className="mt-0.5 font-display text-lg font-medium text-foreground">Tus repuestos están listos para retirar o recibir</h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      Pasa por el local del comercio o recíbelos si coordinaste delivery. Cuando tengas las piezas en mano, confirma aquí la entrega.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  className="h-10 shrink-0 rounded-lg bg-primary px-5 text-xs font-medium text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
                  disabled={targetStatusUpdating !== null}
                  onClick={() => handleUpdateStatus('delivered')}
                  data-testid="button-customer-confirm-delivered"
                >
                  {targetStatusUpdating === 'delivered' ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <CheckCircle2 className="mr-1.5 h-4 w-4" strokeWidth={1.5} />
                  )}
                  <span>Confirmar que ya recibí mi pedido</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 4: UNPAID ORDER REMINDER (If no payment reported) */}
      {!order.payment && order.status === 'pending_payment' && (
        <div className="mt-7 rounded-2xl border border-border bg-card p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="font-semibold text-sm">Este pedido está pendiente de pago</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Realiza la transferencia móvil por {bs(order.totalBs)} ({usd(order.totalUsd)}) para que el comerciante verifique y despache tus repuestos.
              </p>
            </div>
            <Link
              href="/checkout"
              className="inline-flex h-9 items-center justify-center rounded-lg bg-accent px-4 text-xs font-semibold text-white hover:bg-accent/90"
            >
              <span>Registrar Pago Móvil</span>
            </Link>
          </div>
        </div>
      )}

      {/* SECTION 5: MUTUAL 1-5 STAR RATING SYSTEM (Only after order is delivered) */}
      {order.status === 'delivered' && (
        <div className="mt-6">
          {/* CUSTOMER RATING FORM / BADGE FOR MERCHANT */}
          {!isMerchantOrAdmin && (
            order.merchantRating ? (
              <div className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
                <div className="flex items-center gap-2">
                  <Star className="h-4 w-4 fill-secondary text-secondary" strokeWidth={1.5} />
                  <h4 className="text-sm font-medium text-foreground">Tu calificación a este comercio</h4>
                </div>
                <div className="mt-2.5 flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      className={`h-4 w-4 ${
                        star <= order.merchantRating!.score
                          ? 'fill-secondary text-secondary'
                          : 'text-muted-foreground/30'
                      }`}
                      strokeWidth={1.5}
                    />
                  ))}
                  <span className="ml-2 font-mono text-xs font-medium tabular-nums text-foreground">
                    {order.merchantRating.score} / 5
                  </span>
                </div>
                {order.merchantRating.comment && (
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">
                    “{order.merchantRating.comment}”
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
                <div className="flex items-center gap-3">
                  <div className="grid h-9 w-9 place-items-center rounded-lg bg-secondary/20 text-accent">
                    <Star className="h-4 w-4 fill-secondary text-secondary" strokeWidth={1.5} />
                  </div>
                  <div>
                    <span className="text-xs font-medium text-muted-foreground">
                      Pedido entregado
                    </span>
                    <h3 className="font-display text-xl font-medium text-foreground">Califica al comercio</h3>
                  </div>
                </div>

                <p className="mt-2 text-xs text-muted-foreground">
                  ¿Cómo fue la atención, tiempo de entrega y calidad del repuesto suministrado por la tienda?
                </p>

                <div className="mt-4 flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setRatingScore(star)}
                      className="rounded-md p-1 transition-colors duration-150 hover:bg-muted"
                      aria-label={`${star} estrellas`}
                      data-testid={`btn-rate-star-${star}`}
                    >
                      <Star
                        className={`h-6 w-6 transition-colors duration-150 ${
                          star <= ratingScore
                            ? 'fill-secondary text-secondary'
                            : 'text-muted-foreground/30 hover:text-secondary'
                        }`}
                        strokeWidth={1.5}
                      />
                    </button>
                  ))}
                  <span className="ml-2 font-mono text-sm font-medium tabular-nums text-foreground">
                    {ratingScore} de 5
                  </span>
                </div>

                <div className="mt-4">
                  <input
                    type="text"
                    value={ratingComment}
                    onChange={(e) => setRatingComment(e.target.value)}
                    placeholder="Escribe tu reseña o comentario (opcional)"
                    maxLength={300}
                    className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
                    data-testid="input-rate-comment"
                  />
                </div>

                <Button
                  type="button"
                  onClick={handleRateMerchant}
                  disabled={submittingRating}
                  className="mt-4 h-9 rounded-lg px-4 text-xs font-medium active:scale-[0.98]"
                  data-testid="button-submit-rate-merchant"
                >
                  {submittingRating ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Star className="mr-1.5 h-4 w-4" strokeWidth={1.5} />}
                  <span>Enviar calificación</span>
                </Button>
              </div>
            )
          )}

          {/* MERCHANT RATING FORM / BADGE FOR CUSTOMER */}
          {isMerchantOrAdmin && (
            order.customerRating ? (
              <div className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
                <div className="flex items-center gap-2">
                  <Star className="h-4 w-4 fill-secondary text-secondary" strokeWidth={1.5} />
                  <h4 className="text-sm font-medium text-foreground">Tu calificación a este cliente ({order.customerName})</h4>
                </div>
                <div className="mt-2.5 flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      className={`h-4 w-4 ${
                        star <= order.customerRating!.score
                          ? 'fill-secondary text-secondary'
                          : 'text-muted-foreground/30'
                      }`}
                      strokeWidth={1.5}
                    />
                  ))}
                  <span className="ml-2 font-mono text-xs font-medium tabular-nums text-foreground">
                    {order.customerRating.score} / 5
                  </span>
                </div>
                {order.customerRating.comment && (
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">
                    “{order.customerRating.comment}”
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
                <div className="flex items-center gap-3">
                  <div className="grid h-9 w-9 place-items-center rounded-lg bg-muted text-foreground">
                    <Star className="h-4 w-4" strokeWidth={1.5} />
                  </div>
                  <div>
                    <span className="text-xs font-medium text-muted-foreground">
                      Control de reputación
                    </span>
                    <h3 className="font-display text-xl font-medium text-foreground">Califica al cliente ({order.customerName})</h3>
                  </div>
                </div>

                <p className="mt-2 text-xs text-muted-foreground">
                  Evalúa la puntualidad, comunicación y trato del comprador para mantener el registro de clientes de confianza.
                </p>

                <div className="mt-4 flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setRatingScore(star)}
                      className="rounded-md p-1 transition-colors duration-150 hover:bg-muted"
                      aria-label={`${star} estrellas`}
                      data-testid={`btn-rate-customer-star-${star}`}
                    >
                      <Star
                        className={`h-6 w-6 transition-colors duration-150 ${
                          star <= ratingScore
                            ? 'fill-secondary text-secondary'
                            : 'text-muted-foreground/30 hover:text-secondary'
                        }`}
                        strokeWidth={1.5}
                      />
                    </button>
                  ))}
                  <span className="ml-2 font-mono text-sm font-medium tabular-nums text-foreground">
                    {ratingScore} de 5
                  </span>
                </div>

                <div className="mt-4">
                  <input
                    type="text"
                    value={ratingComment}
                    onChange={(e) => setRatingComment(e.target.value)}
                    placeholder="Nota sobre el comprador (opcional)"
                    maxLength={300}
                    className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
                    data-testid="input-rate-customer-comment"
                  />
                </div>

                <Button
                  type="button"
                  onClick={handleRateCustomer}
                  disabled={submittingRating}
                  className="mt-4 h-9 rounded-lg px-4 text-xs font-medium active:scale-[0.98]"
                  data-testid="button-submit-rate-customer"
                >
                  {submittingRating ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Star className="mr-1.5 h-4 w-4" strokeWidth={1.5} />}
                  <span>Guardar calificación</span>
                </Button>
              </div>
            )
          )}
        </div>
      )}

      {/* Order Itemization & Confirmation Summary */}
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs sm:p-6">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-medium text-foreground">Piezas del pedido</h2>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">{order.items.length} líneas</span>
          </div>

          <div className="mt-5 divide-y divide-border">
            {order.items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0"
                data-testid={`row-order-item-${item.id}`}
              >
                <div>
                  <p className="text-sm font-medium text-foreground">{item.productName}</p>
                  <p className="mt-1 font-mono text-xs tabular-nums text-muted-foreground">
                    {item.quantity} × {usd(item.unitPriceUsd)}
                  </p>
                  {item.basePriceUsd !== null && item.basePriceUsd !== undefined && (
                    <p className="mt-1 text-xs text-muted-foreground" data-testid={`text-order-item-payout-${item.id}`}>
                      Base {usd(item.basePriceUsd)} · comerciante {usd(item.merchantAmountUsd ?? item.basePriceUsd * item.quantity)}
                    </p>
                  )}
                  {currentUser?.role === 'SUPER_ADMIN' && item.route44ProfitUsd !== null && item.route44ProfitUsd !== undefined && (
                    <p className="mt-1 text-xs font-medium text-accent" data-testid={`text-order-item-route44-profit-${item.id}`}>
                      Ganancia RUTA 44: {usd(item.route44ProfitUsd)}
                    </p>
                  )}
                </div>
                <p className="font-mono text-sm font-medium tabular-nums text-foreground">{usd(item.subtotalUsd)}</p>
              </div>
            ))}
          </div>
        </div>

        <aside className="h-fit rounded-xl border border-card-border bg-card p-6 shadow-2xs">
          <p className="text-xs font-medium text-muted-foreground">Total del pedido</p>
          <p className="mt-2 font-mono text-3xl font-medium tabular-nums text-foreground">{usd(order.totalUsd)}</p>
          <p className="mt-1 font-mono text-xs tabular-nums text-accent">
            {bs(order.totalBs)} · tasa {order.exchangeRate.toFixed(2)}
          </p>

          <div className="mt-6 border-t border-border pt-5 text-sm">
            <p className="flex items-center gap-2 text-muted-foreground">
              <Phone className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
              <span className="font-mono text-xs tabular-nums text-foreground">{order.customerPhone}</span>
            </p>
            {order.customerReputation && order.customerReputation.totalCount > 0 && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Star className="h-3.5 w-3.5 fill-secondary text-secondary" strokeWidth={1.5} />
                <span className="font-mono font-medium tabular-nums text-foreground">{order.customerReputation.avgScore} / 5</span>
                <span>({order.customerReputation.totalCount} compras)</span>
              </p>
            )}
            {order.pickupNotes && (
              <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                <span>{order.pickupNotes}</span>
              </p>
            )}

            {order.payment?.receiptUrl && (
              <div className="mt-5 border-t border-border pt-4">
                <p className="mb-2 text-xs font-medium text-muted-foreground">
                  Captura del pago móvil
                </p>
                <ReceiptViewer
                  receiptUrl={order.payment.receiptUrl}
                  bank={order.payment.bank}
                  reference={order.payment.reference}
                  amountBs={order.payment.amountBs}
                />
              </div>
            )}
          </div>

          {!isMerchantOrAdmin && (order.status === 'ready' || order.status === 'preparing') && (
            <Button
              type="button"
              className="mt-6 h-10 w-full rounded-lg bg-primary text-xs font-medium text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
              disabled={targetStatusUpdating !== null}
              onClick={() => handleUpdateStatus('delivered')}
              data-testid="button-confirm-delivery"
            >
              {targetStatusUpdating === 'delivered' ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" strokeWidth={1.5} />
              ) : (
                <CheckCircle2 className="mr-1.5 h-4 w-4" strokeWidth={1.5} />
              )}
              <span>Confirmar que recibí mi pedido</span>
            </Button>
          )}

          {isMerchantOrAdmin && order.status === 'ready' && (
            <Button
              type="button"
              className="mt-6 h-10 w-full rounded-lg bg-primary text-xs font-medium text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
              disabled={targetStatusUpdating !== null}
              onClick={() => handleUpdateStatus('delivered')}
              data-testid="button-merchant-confirm-delivery"
            >
              {targetStatusUpdating === 'delivered' ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" strokeWidth={1.5} />
              ) : (
                <CheckCircle2 className="mr-1.5 h-4 w-4" strokeWidth={1.5} />
              )}
              <span>Marcar como entregado</span>
            </Button>
          )}

          {order.status === 'pending_payment' && !order.payment && (
            <Button
              type="button"
              variant="outline"
              className="mt-4 h-10 w-full rounded-lg border-destructive/30 text-xs font-medium text-destructive hover:bg-destructive/10"
              disabled={cancelling}
              onClick={handleCancelOrder}
              data-testid="button-cancel-pending-order"
            >
              {cancelling && <Loader2 className="mr-2 h-4 w-4 animate-spin" strokeWidth={1.5} />}
              <span>Cancelar pedido y liberar stock</span>
            </Button>
          )}
        </aside>
      </div>
    </div>
  );
}

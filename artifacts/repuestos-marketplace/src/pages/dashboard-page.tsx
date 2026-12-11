/**
 * Dashboard page displaying operational metrics, multi-currency executive analytics,
 * top/bottom performing inventory, and customer part requests inbox.
 */
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getGetCurrentUserQueryKey,
  getGetDashboardSummaryQueryKey,
  useGetCurrentUser,
  useGetDashboardSummary,
} from '@workspace/api-client-react';
import {
  Banknote,
  Boxes,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  Flame,
  LayoutDashboard,
  Loader2,
  MessageCircle,
  MessageSquare,
  PackageX,
  Phone,
  RefreshCw,
  Search,
  Send,
  Star,
  Store,
  TrendingDown,
  TrendingUp,
  Truck,
  Users,
  WalletCards,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ErrorState } from '@/components/shared/error-state';
import { PageLoader } from '@/components/shared/page-loader';
import { OrderRow } from '@/components/shared/order-row';
import { usd, bs } from '@/lib/formatters';

interface MetricCardProps {
  label: string;
  value: string;
  hint: string;
  icon: LucideIcon;
  accent: string;
  href?: string;
  subValue?: string;
}

function MetricCard({ label, value, hint, icon: Icon, accent, href, subValue }: MetricCardProps) {
  const content = (
    <div
      className={`rounded-xl border border-card-border bg-card p-5 shadow-2xs transition-[border-color,box-shadow] duration-150 ${
        href ? 'hover:border-foreground/20 hover:shadow-sm' : ''
      }`}
      data-testid={`metric-${label.toLowerCase().replaceAll(' ', '-')}`}
    >
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Icon className="h-4 w-4" strokeWidth={1.5} />
          {href && <ChevronRight className="h-4 w-4" strokeWidth={1.5} />}
        </div>
      </div>
      <p
        className="mt-3 font-mono text-2xl font-medium tabular-nums tracking-[-0.02em] text-foreground sm:text-3xl"
        data-testid={`value-${label.toLowerCase().replaceAll(' ', '-')}`}
      >
        {value}
      </p>
      {subValue && (
        <p className="mt-1 font-mono text-xs tabular-nums text-accent">{subValue}</p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">{hint}</p>
    </div>
  );

  return href ? (
    <Link href={href} data-testid={`link-metric-${accent}`}>
      {content}
    </Link>
  ) : (
    content
  );
}

interface AnalyticsData {
  revenue: {
    today: { usd: number; bs: number };
    week: { usd: number; bs: number };
    fortnight: { usd: number; bs: number };
    month: { usd: number; bs: number };
  };
  totalCustomers: number;
  totalMerchants: number;
  totalOrders: number;
  deliveryPercentage: number;
  pickupPercentage: number;
  topSoldProducts: Array<{
    id: string;
    name: string;
    sku: string;
    category: string;
    priceUsd: number;
    stock: number;
    imageUrl: string | null;
    totalSold: number;
    totalRevenueUsd: number;
  }>;
  leastSoldProducts: Array<{
    id: string;
    name: string;
    sku: string;
    category: string;
    priceUsd: number;
    stock: number;
    imageUrl: string | null;
    totalSold: number;
    totalRevenueUsd: number;
  }>;
}

interface PartRequest {
  id: string;
  customerName: string;
  contactPhone: string;
  partDescription: string;
  motorcycleModel: string;
  status: 'pending' | 'contacted' | 'resolved';
  assignedMerchantId?: string | null;
  saleAmountUsd?: number | null;
  merchantName?: string | null;
  createdAt: string;
}

interface MerchantOption {
  id: string;
  name: string;
  businessName?: string | null;
  city?: string | null;
}

export default function DashboardPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'analytics' | 'requests' | 'orders'>('analytics');
  const [requestStatusFilter, setRequestStatusFilter] = useState<'all' | 'pending' | 'contacted' | 'resolved'>('all');

  // Modal state for Admin assigning sale to a merchant
  const [resolvingRequest, setResolvingRequest] = useState<PartRequest | null>(null);
  const [selectedMerchantId, setSelectedMerchantId] = useState<string>('');
  const [salePriceUsd, setSalePriceUsd] = useState<string>('');
  const [resolvingLoading, setResolvingLoading] = useState<boolean>(false);

  const { data: user } = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: false },
  });
  const isAdmin = user?.role === 'admin' || user?.role === 'SUPER_ADMIN';

  const summaryQuery = useGetDashboardSummary({
    query: { queryKey: getGetDashboardSummaryQueryKey() },
  });

  const { data: reputation } = useQuery<{ avgScore: number; totalCount: number }>({
    queryKey: ['/api/merchant/reputation'],
    queryFn: async () => {
      const res = await fetch('/api/merchant/reputation');
      if (!res.ok) return { avgScore: 5.0, totalCount: 0 };
      return res.json();
    },
    enabled: !isAdmin && Boolean(user?.merchantId),
  });

  const { data: analytics, isLoading: analyticsLoading, refetch: refetchAnalytics } = useQuery<AnalyticsData>({
    queryKey: ['/api/admin/analytics'],
    queryFn: async () => {
      const res = await fetch('/api/admin/analytics');
      if (!res.ok) throw new Error('No se pudieron cargar las analíticas.');
      return res.json();
    },
  });

  const { data: partRequests = [], isLoading: requestsLoading, refetch: refetchRequests } = useQuery<PartRequest[]>({
    queryKey: ['/api/part-requests'],
    queryFn: async () => {
      const res = await fetch('/api/part-requests');
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: merchantsList = [] } = useQuery<MerchantOption[]>({
    queryKey: ['/api/merchants'],
    queryFn: async () => {
      const res = await fetch('/api/merchants');
      if (!res.ok) return [];
      return res.json();
    },
    enabled: Boolean(isAdmin),
  });

  const { data: paymentReceiver } = useQuery<{ phone?: string }>({
    queryKey: ['/api/payment-receiver'],
    queryFn: async () => {
      const res = await fetch('/api/payment-receiver');
      if (!res.ok) return {};
      return res.json();
    },
  });

  const updateRequestStatus = useMutation({
    mutationFn: async ({
      id,
      status,
      merchantId,
      saleAmountUsd,
    }: {
      id: string;
      status: 'pending' | 'contacted' | 'resolved';
      merchantId?: string;
      saleAmountUsd?: number;
    }) => {
      const res = await fetch(`/api/part-requests/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, merchantId, saleAmountUsd }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Error al actualizar estado.');
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/part-requests'] });
      queryClient.invalidateQueries({ queryKey: ['/api/admin/analytics'] });
      queryClient.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() });
    },
  });

  const handleAdminContactCustomer = (req: PartRequest) => {
    const cleanPhone = req.contactPhone.replace(/\D/g, '');
    const waText = encodeURIComponent(
      `Hola ${req.customerName}, te escribimos de Ruta 44 respecto a tu solicitud del repuesto "${req.partDescription}" para tu moto ${req.motorcycleModel}. ¿Aún lo requieres? Te compartimos precio y disponibilidad.`
    );
    const waLink = `https://wa.me/${cleanPhone.startsWith('58') ? cleanPhone : `58${cleanPhone.replace(/^0/, '')}`}?text=${waText}`;
    window.open(waLink, '_blank');
  };

  const handleMerchantContactAdmin = (req: PartRequest) => {
    const merchantName = user?.name || 'Comercio Aliado';
    const msg = `Hola Ruta 44, soy la tienda ${merchantName} y tengo disponibilidad del repuesto solicitado: "${req.partDescription}" para la moto ${req.motorcycleModel} (Solicitud #${req.id.slice(0, 8).toUpperCase()}). Por favor coordinar con el cliente.`;

    const receiverPhone = paymentReceiver?.phone?.replace(/\D/g, '') || '';
    const adminUrl = receiverPhone.length >= 7
      ? `https://wa.me/${receiverPhone.startsWith('58') ? receiverPhone : `58${receiverPhone.replace(/^0/, '')}`}?text=${encodeURIComponent(msg)}`
      : 'https://wa.me/qr/VALY6ZX5YZLKE1';

    if (navigator.clipboard) {
      navigator.clipboard.writeText(msg).catch(() => {});
    }

    window.open(adminUrl, '_blank');
  };

  const handleConfirmResolveWithSale = async () => {
    if (!resolvingRequest || !selectedMerchantId || !salePriceUsd) return;
    setResolvingLoading(true);
    try {
      await updateRequestStatus.mutateAsync({
        id: resolvingRequest.id,
        status: 'resolved',
        merchantId: selectedMerchantId,
        saleAmountUsd: Number(salePriceUsd),
      });
      setResolvingRequest(null);
      setSelectedMerchantId('');
      setSalePriceUsd('');
    } catch (err: any) {
      alert(err?.message || 'Error al asignar la venta a la tienda.');
    } finally {
      setResolvingLoading(false);
    }
  };

  if (summaryQuery.isLoading) return <PageLoader />;
  if (summaryQuery.isError || !summaryQuery.data) {
    return (
      <div className="mx-auto max-w-[1250px] px-4 py-16 sm:px-6 lg:px-10">
        <ErrorState retry={() => summaryQuery.refetch()} />
      </div>
    );
  }

  const summary = summaryQuery.data;

  // Filter requests
  const filteredRequests = partRequests.filter((r) => {
    if (requestStatusFilter === 'all') return true;
    return r.status === requestStatusFilter;
  });

  const pendingRequestsCount = partRequests.filter((r) => r.status === 'pending').length;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
      {/* Header and Title */}
      <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-muted-foreground">
            {isAdmin ? 'Administración de la plataforma' : 'Gestión de la tienda'}
          </p>
          <h1 className="mt-1.5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground sm:text-4xl">
            {isAdmin ? 'Panel ejecutivo' : 'Panel de la tienda'}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {isAdmin
              ? 'Métricas multimoneda, control operativo, rendimiento de inventario y solicitudes de clientes.'
              : 'Resumen financiero, reputación, rendimiento de piezas y solicitudes en tiempo real.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {user?.role === 'merchant' && user.merchantId && (
            <Link
              href="/merchant/pos"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted"
              data-testid="link-dashboard-pos"
            >
              <Banknote className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
              <span>Punto de venta</span>
            </Link>
          )}
          <Link
            href="/inventory"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted"
            data-testid="link-dashboard-inventory"
          >
            <Boxes className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
            <span>Inventario</span>
          </Link>
          <Link
            href="/payments"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted"
            data-testid="link-dashboard-payments"
          >
            <WalletCards className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
            <span className="tabular-nums">Pagos ({summary.pendingPayments})</span>
          </Link>
        </div>
      </div>

      {/* Tabs bar */}
      <div className="mt-8 flex flex-wrap items-center gap-2 border-b border-border pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('analytics')}
          className={`inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors duration-150 ${
            activeTab === 'analytics'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
          data-testid="tab-analytics"
        >
          <TrendingUp className="h-4 w-4" strokeWidth={1.5} />
          <span>Ingresos y analíticas</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('requests')}
          className={`inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors duration-150 ${
            activeTab === 'requests'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
          data-testid="tab-requests"
        >
          <Wrench className="h-4 w-4" strokeWidth={1.5} />
          <span>Solicitudes de repuestos</span>
          {pendingRequestsCount > 0 && (
            <span className="grid h-5 min-w-5 place-items-center rounded-md bg-secondary px-1.5 font-mono text-xs font-medium tabular-nums text-secondary-foreground">
              {pendingRequestsCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('orders')}
          className={`inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors duration-150 ${
            activeTab === 'orders'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
          data-testid="tab-orders"
        >
          <LayoutDashboard className="h-4 w-4" strokeWidth={1.5} />
          <span>Pedidos recientes</span>
        </button>
      </div>

      {/* TAB 1: REVENUE & EXECUTIVE ANALYTICS */}
      {activeTab === 'analytics' && (
        <div className="mt-8 space-y-10">
          {/* Revenue Cards: Multicurrency USD & Bs */}
          <section>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground">Ingresos consolidados</p>
                <h2 className="mt-1 font-display text-2xl font-medium tracking-[-0.015em] text-foreground">Ventas multimoneda</h2>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => refetchAnalytics()}
                className="h-9 gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>Actualizar</span>
              </Button>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard
                label="Hoy"
                value={usd(analytics?.revenue.today.usd ?? summary.todaySalesUsd)}
                subValue={bs(analytics?.revenue.today.bs ?? 0)}
                hint="Facturado hoy con pago verificado"
                icon={Banknote}
                accent="amber"
              />
              <MetricCard
                label="Últimos 7 días"
                value={usd(analytics?.revenue.week.usd ?? 0)}
                subValue={bs(analytics?.revenue.week.bs ?? 0)}
                hint="Rendimiento semanal acumulado"
                icon={TrendingUp}
                accent="teal"
              />
              <MetricCard
                label="Últimos 15 días"
                value={usd(analytics?.revenue.fortnight.usd ?? 0)}
                subValue={bs(analytics?.revenue.fortnight.bs ?? 0)}
                hint="Cierre y balance quincenal"
                icon={WalletCards}
                accent="indigo"
              />
              <MetricCard
                label="Últimos 30 días"
                value={usd(analytics?.revenue.month.usd ?? 0)}
                subValue={bs(analytics?.revenue.month.bs ?? 0)}
                hint="Volumen mensual de ventas"
                icon={Store}
                accent="coral"
              />
            </div>
          </section>

          {/* Operational KPIs */}
          <section>
            <p className="text-xs font-medium text-muted-foreground">Métricas de rendimiento</p>
            <h2 className="mt-1 font-display text-2xl font-medium tracking-[-0.015em] text-foreground">
              {isAdmin ? 'Administración y logística' : 'Rendimiento de tu tienda'}
            </h2>

            <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {isAdmin ? (
                <>
                  <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium text-muted-foreground">Clientes registrados</p>
                      <Users className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                    </div>
                    <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-foreground">{analytics?.totalCustomers ?? '—'}</p>
                    <p className="mt-2 text-xs text-muted-foreground">Compradores activos</p>
                  </div>

                  <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium text-muted-foreground">Comercios aliados</p>
                      <Store className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                    </div>
                    <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-foreground">{analytics?.totalMerchants ?? summary.activeMerchants ?? 1}</p>
                    <p className="mt-2 text-xs text-muted-foreground">Tiendas y talleres en plataforma</p>
                  </div>
                </>
              ) : (
                <>
                  <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium text-muted-foreground">Pedidos de tu tienda</p>
                      <Boxes className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                    </div>
                    <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-foreground">{analytics?.totalOrders ?? summary.recentOrders.length}</p>
                    <p className="mt-2 text-xs text-muted-foreground">Pedidos procesados</p>
                  </div>

                  <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-medium text-muted-foreground">Reputación comercial</p>
                      <span className="font-mono text-xs tabular-nums text-muted-foreground">
                        {reputation?.totalCount ? `${reputation.totalCount} reseñas` : 'Nuevo'}
                      </span>
                    </div>
                    <p className="mt-3 flex items-center gap-2 font-mono text-3xl font-medium tabular-nums text-foreground">
                      <span>{reputation?.avgScore ? `${reputation.avgScore.toFixed(1)} / 5` : '5.0 / 5'}</span>
                      <Star className="h-5 w-5 fill-secondary text-secondary" strokeWidth={1.5} />
                    </p>
                    <p className="mt-2 text-xs text-muted-foreground">Calificación media de clientes</p>
                  </div>
                </>
              )}

              <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">Envíos con delivery</p>
                  <Truck className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                </div>
                <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-foreground">
                  {analytics?.deliveryPercentage ?? 0}%
                </p>
                <p className="mt-2 text-xs text-muted-foreground">Preferencia de entrega a domicilio</p>
              </div>

              <div className="rounded-xl border border-card-border bg-card p-5 shadow-2xs">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">Retiro en tienda</p>
                  <Store className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                </div>
                <p className="mt-3 font-mono text-3xl font-medium tabular-nums text-foreground">
                  {analytics?.pickupPercentage ?? 0}%
                </p>
                <p className="mt-2 text-xs text-muted-foreground">Recogidas directas en local</p>
              </div>
            </div>
          </section>

          {/* Performance: Top 10 Most Sold and Top 10 Least Sold */}
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
              <div className="flex items-center justify-between border-b border-border pb-4">
                <div>
                  <h3 className="font-display text-lg font-medium text-foreground">Top 10 más vendidos</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">Repuestos de mayor demanda y rotación</p>
                </div>
                <span className="rounded-md border border-emerald-700/20 bg-emerald-700/10 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                  Alta rotación
                </span>
              </div>

              <div className="mt-4 divide-y divide-border overflow-hidden">
                {analytics?.topSoldProducts?.length ? (
                  analytics.topSoldProducts.map((p, idx) => (
                    <div key={p.id} className="flex items-center justify-between gap-3 py-3 text-xs">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-muted font-mono text-xs tabular-nums text-muted-foreground">
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">{p.name}</p>
                          <p className="font-mono text-[11px] tabular-nums text-muted-foreground">{p.sku} · {p.category}</p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono font-medium tabular-nums text-foreground">{p.totalSold} unid.</p>
                        <p className="font-mono text-[11px] tabular-nums text-emerald-700 dark:text-emerald-400">{usd(p.totalRevenueUsd)}</p>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    Aún no hay suficientes ventas registradas para generar el ranking.
                  </p>
                )}
              </div>
            </section>

            <section className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
              <div className="flex items-center justify-between border-b border-border pb-4">
                <div>
                  <h3 className="font-display text-lg font-medium text-foreground">Top 10 menos vendidos</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">Piezas de baja o nula rotación en anaquel</p>
                </div>
                <span className="rounded-md border border-accent/25 bg-secondary/20 px-2.5 py-0.5 text-xs font-medium text-accent">
                  Oportunidad
                </span>
              </div>

              <div className="mt-4 divide-y divide-border overflow-hidden">
                {analytics?.leastSoldProducts?.length ? (
                  analytics.leastSoldProducts.map((p, idx) => (
                    <div key={p.id} className="flex items-center justify-between gap-3 py-3 text-xs">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-muted font-mono text-xs tabular-nums text-muted-foreground">
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">{p.name}</p>
                          <p className="font-mono text-[11px] tabular-nums text-muted-foreground">{p.sku} · Stock {p.stock}</p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono tabular-nums text-muted-foreground">{p.totalSold} unid.</p>
                        <p className="font-mono text-[11px] tabular-nums text-accent">{usd(p.priceUsd)}</p>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    No se han registrado repuestos con bajo movimiento.
                  </p>
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* TAB 2: PART REQUESTS INBOX (Bandeja de Solicitudes) */}
      {activeTab === 'requests' && (
        <div className="mt-7 space-y-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-widest text-accent">Bandeja de Entrada</p>
              <h2 className="mt-1 font-display text-2xl font-bold">Solicitudes de Repuestos de Clientes</h2>
              <p className="text-xs text-muted-foreground">
                Clientes que no consiguieron su repuesto en el catálogo y solicitan cotización por WhatsApp.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">Filtrar:</span>
              <button
                type="button"
                onClick={() => setRequestStatusFilter('all')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  requestStatusFilter === 'all' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                }`}
              >
                Todas ({partRequests.length})
              </button>
              <button
                type="button"
                onClick={() => setRequestStatusFilter('pending')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  requestStatusFilter === 'pending' ? 'bg-amber-500 text-white' : 'bg-muted text-muted-foreground'
                }`}
              >
                Pendientes ({partRequests.filter((r) => r.status === 'pending').length})
              </button>
              <button
                type="button"
                onClick={() => setRequestStatusFilter('contacted')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  requestStatusFilter === 'contacted' ? 'bg-blue-600 text-white' : 'bg-muted text-muted-foreground'
                }`}
              >
                Contactados ({partRequests.filter((r) => r.status === 'contacted').length})
              </button>
              <button
                type="button"
                onClick={() => setRequestStatusFilter('resolved')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  requestStatusFilter === 'resolved' ? 'bg-emerald-600 text-white' : 'bg-muted text-muted-foreground'
                }`}
              >
                Resueltos ({partRequests.filter((r) => r.status === 'resolved').length})
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-card-border bg-card shadow-2xs">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/50 text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="px-5 py-3.5 font-medium">Fecha</th>
                  {isAdmin && <th className="px-5 py-3.5 font-medium">Cliente</th>}
                  <th className="px-5 py-3.5 font-medium">Vehículo</th>
                  <th className="px-5 py-3.5 font-medium">Repuesto solicitado</th>
                  <th className="px-5 py-3.5 font-medium">Estado</th>
                  {isAdmin && <th className="px-5 py-3.5 font-medium">Venta atribuida</th>}
                  <th className="px-5 py-3.5 text-right font-medium">{isAdmin ? 'Acciones' : 'Acción con Ruta 44'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredRequests.length ? (
                  filteredRequests.map((req) => {
                    return (
                      <tr key={req.id} className="transition-colors duration-150 hover:bg-muted/35">
                        <td className="whitespace-nowrap px-5 py-4 font-mono text-xs tabular-nums text-muted-foreground">
                          {new Date(req.createdAt).toLocaleDateString('es-VE', {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        {isAdmin && (
                          <td className="px-5 py-4">
                            <p className="font-medium text-foreground">{req.customerName}</p>
                            <p className="font-mono text-[11px] tabular-nums text-muted-foreground">{req.contactPhone}</p>
                          </td>
                        )}
                        <td className="whitespace-nowrap px-5 py-4 font-medium text-foreground">
                          {req.motorcycleModel}
                        </td>
                        <td className="max-w-xs px-5 py-4">
                          <p className="line-clamp-2 font-medium text-foreground">{req.partDescription}</p>
                        </td>
                        <td className="whitespace-nowrap px-5 py-4">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${
                              req.status === 'pending'
                                ? 'border-accent/25 bg-secondary/20 text-accent'
                                : req.status === 'contacted'
                                  ? 'border-border bg-muted text-foreground'
                                  : 'border-emerald-700/20 bg-emerald-700/10 text-emerald-800 dark:text-emerald-300'
                            }`}
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-current" />
                            {req.status === 'pending'
                              ? 'Pendiente'
                              : req.status === 'contacted'
                                ? 'Contactado'
                                : 'Resuelto'}
                          </span>
                        </td>
                        {isAdmin && (
                          <td className="whitespace-nowrap px-5 py-4">
                            {req.assignedMerchantId ? (
                              <span className="inline-flex items-center rounded-md border border-emerald-700/20 bg-emerald-700/10 px-2.5 py-0.5 font-mono text-xs font-medium tabular-nums text-emerald-800 dark:text-emerald-300">
                                {req.merchantName || 'Tienda'} · {usd(Number(req.saleAmountUsd || 0))}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Sin asignar</span>
                            )}
                          </td>
                        )}
                        <td className="whitespace-nowrap px-5 py-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {isAdmin ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleAdminContactCustomer(req)}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
                                  title="Contactar al cliente por WhatsApp con mensaje automático"
                                  data-testid={`link-wa-request-${req.id}`}
                                >
                                  <Phone className="h-3.5 w-3.5" strokeWidth={1.5} />
                                  <span>WhatsApp</span>
                                </button>

                                {req.status === 'pending' && (
                                  <button
                                    type="button"
                                    onClick={() => updateRequestStatus.mutate({ id: req.id, status: 'contacted' })}
                                    disabled={updateRequestStatus.isPending}
                                    className="inline-flex h-8 items-center rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted"
                                  >
                                    Contactado
                                  </button>
                                )}

                                {req.status !== 'resolved' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setResolvingRequest(req);
                                      setSelectedMerchantId('');
                                      setSalePriceUsd('');
                                    }}
                                    className="inline-flex h-8 items-center rounded-lg border border-emerald-700/25 bg-emerald-700/10 px-2.5 text-xs font-medium text-emerald-800 transition-colors duration-150 hover:bg-emerald-700/15 dark:text-emerald-300"
                                  >
                                    Asignar venta
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                {req.status !== 'resolved' ? (
                                  <button
                                    type="button"
                                    onClick={() => handleMerchantContactAdmin(req)}
                                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
                                    title="Notificar al administrador de Ruta 44 que tienes este repuesto"
                                    data-testid={`btn-merchant-contact-admin-${req.id}`}
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                                    <span>Tengo este repuesto</span>
                                  </button>
                                ) : (
                                  <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Resuelto</span>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={isAdmin ? 7 : 5} className="py-12 text-center text-xs text-muted-foreground">
                      No hay solicitudes registradas con este filtro.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: ORDERS & RECENT MOVEMENT */}
      {activeTab === 'orders' && (
        <div className="mt-8 grid gap-6 xl:grid-cols-[1.25fr_.75fr]">
          <section className="rounded-xl border border-card-border bg-card p-6 shadow-2xs">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Movimiento reciente
                </p>
                <h2 className="mt-1 font-display text-2xl font-medium tracking-[-0.015em] text-foreground">Últimos pedidos</h2>
              </div>
              <Link
                href="/orders"
                className="text-xs font-medium text-accent hover:underline"
                data-testid="link-dashboard-orders"
              >
                Ver todos
              </Link>
            </div>
            <div className="mt-5 space-y-3">
              {summary.recentOrders.length ? (
                summary.recentOrders.slice(0, 8).map((order) => (
                  <OrderRow key={order.id} order={order} />
                ))
              ) : (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  Aún no hay movimiento para mostrar.
                </p>
              )}
            </div>
          </section>

          <section className="h-fit rounded-xl border border-card-border bg-card p-6 shadow-2xs">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-muted-foreground">
                  Demanda
                </p>
                <h2 className="mt-1 font-display text-2xl font-medium tracking-[-0.015em] text-foreground">Categorías fuertes</h2>
              </div>
              <TrendingUp className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
            </div>
            <div className="mt-6 space-y-5">
              {summary.topCategories.length ? (
                summary.topCategories.map((item, index) => {
                  const max = Math.max(
                    ...summary.topCategories.map((category) => category.count),
                    1,
                  );
                  return (
                    <div key={item.category} data-testid={`row-category-${item.category}`}>
                      <div className="flex items-center justify-between text-sm">
                        <span className="font-medium text-foreground">{item.category}</span>
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">
                          {item.count} ventas
                        </span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full rounded-full ${
                            index === 0 ? 'bg-accent' : 'bg-primary/50'
                          }`}
                          style={{ width: `${(item.count / max) * 100}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              ) : (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  Sin categorías todavía.
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* MODAL: ASIGNAR VENTA A TIENDA Y RESOLVER SOLICITUD (ADMIN) */}
      <Dialog open={Boolean(resolvingRequest)} onOpenChange={(open) => !open && setResolvingRequest(null)}>
        <DialogContent className="rounded-xl border-card-border bg-card sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle className="font-display text-xl font-medium">Asignar venta y resolver solicitud</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Selecciona qué comercio suministró el repuesto y el monto acordado. Se registrará la venta en las métricas de esa tienda.
            </DialogDescription>
          </DialogHeader>

          {resolvingRequest && (
            <div className="space-y-4 py-2">
              <div className="rounded-xl border border-border bg-muted/50 p-3.5 text-xs">
                <p className="font-medium text-foreground">{resolvingRequest.partDescription}</p>
                <p className="mt-1 text-muted-foreground">
                  Vehículo: <span className="font-medium text-foreground">{resolvingRequest.motorcycleModel}</span> · Cliente: <span className="font-medium text-foreground">{resolvingRequest.customerName}</span> ({resolvingRequest.contactPhone})
                </p>
              </div>

              <div>
                <label className="text-xs font-medium text-foreground">Comercio que vendió el repuesto</label>
                <select
                  value={selectedMerchantId}
                  onChange={(e) => setSelectedMerchantId(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">Seleccionar tienda o taller</option>
                  {merchantsList.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.businessName || m.name} ({m.city || 'Barinas'})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-medium text-foreground">Monto final acordado (USD)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="35.00"
                  value={salePriceUsd}
                  onChange={(e) => setSalePriceUsd(e.target.value)}
                  className="mt-1.5 h-10 w-full rounded-lg border border-input bg-background px-3 font-mono text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 rounded-lg px-4 text-xs font-medium"
              onClick={() => setResolvingRequest(null)}
              disabled={resolvingLoading}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-9 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90 active:scale-[0.98]"
              disabled={!selectedMerchantId || !salePriceUsd || resolvingLoading}
              onClick={handleConfirmResolveWithSale}
            >
              {resolvingLoading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" strokeWidth={1.5} />
              ) : (
                <CheckCircle2 className="mr-1.5 h-4 w-4" strokeWidth={1.5} />
              )}
              <span>Registrar venta</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

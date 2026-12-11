import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  exportGlobalFinanceCsv,
  getGetGlobalFinanceSummaryQueryKey,
  getListGlobalFinanceMovementsQueryKey,
  useCreateGlobalMerchantPayout,
  useGetGlobalFinanceSummary,
  useListGlobalFinanceMovements,
  type GlobalFinanceMovement,
  type GlobalMerchantPayoutInput,
  type ListGlobalFinanceMovementsMovementType,
} from '@workspace/api-client-react';
import { CSVLink } from 'react-csv';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  CircleDollarSign,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Printer,
  RefreshCw,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';

const CHART_COLORS = {
  blue: '#0079F2',
  purple: '#795EFF',
  green: '#009118',
  red: '#A60808',
  pink: '#ec4899',
};
const INTERVAL_OPTIONS = [
  { label: 'Cada 5 min', ms: 5 * 60 * 1000 },
  { label: 'Cada 15 min', ms: 15 * 60 * 1000 },
  { label: 'Cada hora', ms: 60 * 60 * 1000 },
  { label: 'Cada 24 horas', ms: 24 * 60 * 60 * 1000 },
];
const DATA_SOURCES = ['App DB'];
const METHODS: Array<{ value: GlobalMerchantPayoutInput['method']; label: string }> = [
  { value: 'bank_transfer', label: 'Transferencia bancaria' },
  { value: 'mobile_payment', label: 'Pago móvil' },
  { value: 'zelle', label: 'Zelle' },
  { value: 'binance_usdt', label: 'Binance / USDT' },
  { value: 'cash', label: 'Efectivo' },
  { value: 'other', label: 'Otro' },
];

const dateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const today = () => dateKey(new Date());
const daysAgo = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return dateKey(date);
};
const usd = (value: number, compact = false) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: compact ? 0 : 2,
    maximumFractionDigits: compact ? 1 : 2,
    notation: compact ? 'compact' : 'standard',
  }).format(value || 0);
const bs = (value: number) =>
  `Bs ${new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0)}`;
const parseLocalDate = (value: string) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
};
const formatDay = (value: string, options?: Intl.DateTimeFormatOptions) =>
  parseLocalDate(value).toLocaleDateString('es-VE', options ?? { day: '2-digit', month: 'short' });
const formatDateTime = (value: string) =>
  new Date(value).toLocaleString('es-VE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const methodLabels: Record<string, string> = {
  ...Object.fromEntries(METHODS.map((method) => [method.value, method.label])),
  cash_usd: 'Efectivo USD',
  cash_bs: 'Efectivo Bs',
  pos: 'Punto de venta',
  other: 'Otro',
};
const movementLabels: Record<string, string> = {
  web_sale: 'Venta en línea',
  counter_sale: 'Venta de mostrador',
  cashbook: 'Libro de caja',
  merchant_payout: 'Pago a comerciante',
};
const movementTypeOptions = [
  { value: 'web_sale', label: 'Ventas en línea' },
  { value: 'counter_sale', label: 'Ventas de mostrador' },
  { value: 'cashbook', label: 'Libro de caja' },
  { value: 'merchant_payout', label: 'Pagos a comerciantes' },
] as const;
const paymentSourceLabels: Record<string, string> = {
  web_payment: 'Marketplace',
  counter_payment: 'Mostrador',
  merchant_payout: 'Liquidaciones',
};
const errorText = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('platform_payouts') && message.includes('merchant_id')) {
    return 'La base de datos activa no tiene la columna merchant_id en platform_payouts. Actualiza el esquema y vuelve a intentar.';
  }
  return message || 'No se pudo completar la operación. Intenta nuevamente.';
};
const inputClass =
  'h-10 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/20';
const fieldLabel = 'mb-1.5 block text-xs font-medium text-muted-foreground';

function CustomTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name?: string; value?: number; color?: string }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2.5 text-xs shadow-lg">
      <p className="mb-1.5 font-semibold text-foreground">{label}</p>
      {payload.map((entry, index) => (
        <div key={`${entry.name}-${index}`} className="flex items-center gap-2 py-0.5">
          <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: entry.color }} />
          <span className="text-muted-foreground">{entry.name}</span>
          <span className="ml-3 font-mono font-medium tabular-nums text-foreground">{usd(entry.value ?? 0)}</span>
        </div>
      ))}
    </div>
  );
}

function SkeletonBlock({ className = '' }: { className?: string }) {
  return <div className={`rounded-lg bg-muted ${className}`} />;
}

function Metric({
  label,
  value,
  secondary,
  icon: Icon,
  tone = 'standard',
  loading,
}: {
  label: string;
  value: string;
  secondary: string;
  icon: typeof CircleDollarSign;
  tone?: 'standard' | 'attention' | 'positive';
  loading: boolean;
}) {
  const color = tone === 'attention' ? '#A60808' : tone === 'positive' ? '#009118' : '#0079F2';
  return (
    <div className="relative overflow-hidden rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          {loading ? <SkeletonBlock className="mt-3 h-7 w-32" /> : <p className="mt-2 font-mono text-[22px] font-medium tracking-[-.04em] tabular-nums" style={{ color }}>{value}</p>}
          {loading ? <SkeletonBlock className="mt-2 h-3 w-24" /> : <p className="mt-1 text-[11px] text-muted-foreground">{secondary}</p>}
        </div>
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted text-accent">
          <Icon className="h-4 w-4" />
        </span>
      </div>
    </div>
  );
}

function SectionHeading({ eyebrow, title, detail }: { eyebrow: string; title: string; detail?: string }) {
  return (
    <div className="mb-4">
      <p className="text-xs font-medium text-accent">{eyebrow}</p>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-xl font-medium tracking-[-0.015em] text-foreground">{title}</h2>
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </div>
    </div>
  );
}

function LoadingRows({ count = 4 }: { count?: number }) {
  return <div className="space-y-2">{Array.from({ length: count }, (_, index) => <SkeletonBlock key={index} className="h-12 w-full" />)}</div>;
}

export default function GlobalFinancePage() {
  const queryClient = useQueryClient();
  const [range, setRange] = useState({ startDate: daysAgo(29), endDate: today() });
  const [merchantId, setMerchantId] = useState('');
  const [category, setCategory] = useState('');
  const [movementType, setMovementType] = useState<ListGlobalFinanceMovementsMovementType | ''>('');
  const [page, setPage] = useState(1);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [selectedIntervalMs, setSelectedIntervalMs] = useState(5 * 60 * 1000);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [merchantOptions, setMerchantOptions] = useState<Array<{ merchantId: string; merchantName: string; city: string }>>([]);
  const [payout, setPayout] = useState({
    merchantId: '',
    amount: '',
    currency: 'USD' as GlobalMerchantPayoutInput['currency'],
    method: 'bank_transfer' as GlobalMerchantPayoutInput['method'],
    reference: '',
    note: '',
  });
  const dropdownRef = useRef<HTMLDivElement>(null);

  const summaryParams = useMemo(
    () => ({ startDate: range.startDate || undefined, endDate: range.endDate || undefined, merchantId: merchantId || undefined, category: category || undefined }),
    [range.startDate, range.endDate, merchantId, category],
  );
  const movementParams = useMemo(
    () => ({ ...summaryParams, movementType: movementType || undefined, page, pageSize: 12 }),
    [summaryParams, movementType, page],
  );
  const summaryQuery = useGetGlobalFinanceSummary(summaryParams, {
    query: { queryKey: getGetGlobalFinanceSummaryQueryKey(summaryParams), staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false },
  });
  const movementsQuery = useListGlobalFinanceMovements(movementParams, {
    query: { queryKey: getListGlobalFinanceMovementsQueryKey(movementParams), staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false },
  });
  const createPayout = useCreateGlobalMerchantPayout();
  const summary = summaryQuery.data;
  const totals = summary?.totals;
  const summaryLoading = summaryQuery.isLoading || summaryQuery.isFetching;
  const movementsLoading = movementsQuery.isLoading || movementsQuery.isFetching;
  const selectedMerchant = summary?.merchants.find((merchant) => merchant.merchantId === payout.merchantId);
  const pageCount = movementsQuery.data?.totalPages ?? 1;
  const lastUpdatedAt = Math.max(summaryQuery.dataUpdatedAt || 0, movementsQuery.dataUpdatedAt || 0);
  const lastRefreshed = lastUpdatedAt
    ? new Date(lastUpdatedAt).toLocaleString('es-VE', { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  useEffect(() => {
    const incoming = summary?.merchants ?? [];
    if (!incoming.length) return;
    setMerchantOptions((prev) => {
      if (!merchantId) {
        return incoming.map((m) => ({ merchantId: m.merchantId, merchantName: m.merchantName, city: m.city }));
      }
      const map = new Map(prev.map((m) => [m.merchantId, m]));
      for (const m of incoming) {
        map.set(m.merchantId, { merchantId: m.merchantId, merchantName: m.merchantName, city: m.city });
      }
      return [...map.values()];
    });
  }, [summary?.merchants, merchantId]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    return () => document.documentElement.classList.remove('dark');
  }, [isDark]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) setDropdownOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = Math.max(5 * 60 * 1000, selectedIntervalMs);
    const timer = window.setInterval(() => {
      queryClient.invalidateQueries({ queryKey: getGetGlobalFinanceSummaryQueryKey(summaryParams) });
      queryClient.invalidateQueries({ queryKey: getListGlobalFinanceMovementsQueryKey(movementParams) });
    }, interval);
    return () => window.clearInterval(timer);
  }, [autoRefresh, selectedIntervalMs, queryClient, summaryParams, movementParams]);

  const announce = (tone: 'success' | 'error', text: string) => setNotice({ tone, text });
  const handleRefresh = async () => {
    await Promise.all([summaryQuery.refetch(), movementsQuery.refetch()]);
  };
  const changeRange = (key: 'startDate' | 'endDate', value: string) => {
    setRange((current) => ({ ...current, [key]: value }));
    setPage(1);
  };
  const setPreset = (days: number) => {
    setRange({ startDate: daysAgo(days - 1), endDate: today() });
    setPage(1);
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const csv = await exportGlobalFinanceCsv({
        startDate: range.startDate || undefined,
        endDate: range.endDate || undefined,
        merchantId: merchantId || undefined,
        category: category || undefined,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ruta44-finanzas-${range.startDate}-${range.endDate}${category ? `-${category}` : ''}.csv`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      announce('error', errorText(error));
    } finally {
      setExporting(false);
    }
  };
  const exportXlsx = async () => {
    if (!summary) return;
    try {
      const { default: ExcelJS } = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Ruta 44';
      workbook.created = new Date();
      const overview = workbook.addWorksheet('Resumen');
      overview.columns = [{ width: 34 }, { width: 22 }, { width: 22 }];
      overview.addRows([
        ['Ruta 44 · Finanzas globales', 'USD', 'Bs'],
        ['Período', `${summary.startDate} — ${summary.endDate}`, ''],
        ['Categoría', summary.category ?? 'Todas', ''],
        ['Tasa vigente', summary.currentRate, summary.currentRateDate],
        ['GMV', totals?.gmvUsd ?? 0, totals?.gmvBs ?? 0],
        ['Ganancia Ruta 44', totals?.platformProfitUsd ?? 0, totals?.platformProfitBs ?? 0],
        ['Ganancias comerciantes', totals?.merchantEarningsUsd ?? 0, totals?.merchantEarningsBs ?? 0],
        ['Pagos realizados', totals?.payoutsUsd ?? 0, totals?.payoutsBs ?? 0],
        ['Saldo pendiente', totals?.outstandingPayoutUsd ?? 0, totals?.outstandingPayoutBs ?? 0],
        ['Ventas de mostrador', totals?.counterSalesUsd ?? 0, totals?.counterSalesBs ?? 0],
        ['Margen mostrador', totals?.counterGrossProfitUsd ?? 0, totals?.counterGrossProfitBs ?? 0],
        ['Entradas de caja', totals?.cashInUsd ?? 0, totals?.cashInBs ?? 0],
        ['Salidas de caja', totals?.cashOutUsd ?? 0, totals?.cashOutBs ?? 0],
        ['Neto de caja', totals?.cashNetUsd ?? 0, totals?.cashNetBs ?? 0],
        ['Costo inventario', totals?.inventoryCostUsd ?? 0, totals?.inventoryCostBs ?? 0],
        ['Precio de venta inventario', totals?.inventoryRetailUsd ?? 0, totals?.inventoryRetailBs ?? 0],
        ['Margen inventario', totals?.inventoryMarginUsd ?? 0, totals?.inventoryMarginBs ?? 0],
        ['Pedidos web', totals?.webOrdersCount ?? 0, ''],
        ['Ventas de mostrador', totals?.counterSaleCount ?? 0, ''],
      ]);
      overview.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      overview.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF18363A' } };
      const merchantsSheet = workbook.addWorksheet('Comerciantes');
      merchantsSheet.columns = [
        { header: 'Comerciante', key: 'merchantName', width: 28 },
        { header: 'Ciudad', key: 'city', width: 20 },
        { header: 'Ventas USD', key: 'gmvUsd', width: 18 },
        { header: 'Ventas Bs', key: 'gmvBs', width: 18 },
        { header: 'Ganancia Ruta 44 USD', key: 'platformProfitUsd', width: 23 },
        { header: 'Ganancia Ruta 44 Bs', key: 'platformProfitBs', width: 23 },
        { header: 'Ganancias USD', key: 'merchantEarningsUsd', width: 18 },
        { header: 'Ganancias Bs', key: 'merchantEarningsBs', width: 18 },
        { header: 'Pagos período USD', key: 'periodPayoutUsd', width: 21 },
        { header: 'Pagos período Bs', key: 'periodPayoutBs', width: 21 },
        { header: 'Saldo pendiente USD', key: 'outstandingPayoutUsd', width: 22 },
        { header: 'Saldo pendiente Bs', key: 'outstandingPayoutBs', width: 22 },
        { header: 'Costo inventario USD', key: 'inventoryCostUsd', width: 22 },
        { header: 'Costo inventario Bs', key: 'inventoryCostBs', width: 22 },
        { header: 'Precio inventario USD', key: 'inventoryRetailUsd', width: 23 },
        { header: 'Precio inventario Bs', key: 'inventoryRetailBs', width: 23 },
        { header: 'Margen inventario USD', key: 'inventoryMarginUsd', width: 24 },
        { header: 'Margen inventario Bs', key: 'inventoryMarginBs', width: 24 },
      ];
      merchantsSheet.addRows(summary.merchants);
      merchantsSheet.getRow(1).font = { bold: true };
      const dailySheet = workbook.addWorksheet('Tendencia diaria');
      dailySheet.columns = [
        { header: 'Fecha', key: 'date', width: 16 },
        { header: 'GMV USD', key: 'gmvUsd', width: 18 },
        { header: 'GMV Bs', key: 'gmvBs', width: 18 },
        { header: 'Ganancia Ruta 44 USD', key: 'platformProfitUsd', width: 24 },
        { header: 'Ganancia Ruta 44 Bs', key: 'platformProfitBs', width: 24 },
        { header: 'Ventas mostrador USD', key: 'counterSalesUsd', width: 23 },
        { header: 'Ventas mostrador Bs', key: 'counterSalesBs', width: 23 },
        { header: 'Neto caja USD', key: 'cashNetUsd', width: 18 },
        { header: 'Neto caja Bs', key: 'cashNetBs', width: 18 },
      ];
      dailySheet.addRows(summary.daily);
      dailySheet.getRow(1).font = { bold: true };
      const productsSheet = workbook.addWorksheet('Productos vendidos');
      productsSheet.columns = [
        { header: 'Producto', key: 'productName', width: 34 },
        { header: 'Comerciante', key: 'merchantName', width: 28 },
        { header: 'Categoría', key: 'category', width: 20 },
        { header: 'Unidades', key: 'quantity', width: 14 },
        { header: 'Unidades web', key: 'webQuantity', width: 16 },
        { header: 'Unidades mostrador', key: 'counterQuantity', width: 20 },
        { header: 'Ventas web USD', key: 'webRevenueUsd', width: 18 },
        { header: 'Ventas web Bs', key: 'webRevenueBs', width: 18 },
        { header: 'Ventas mostrador USD', key: 'counterRevenueUsd', width: 22 },
        { header: 'Ventas mostrador Bs', key: 'counterRevenueBs', width: 22 },
      ];
      productsSheet.addRows(summary.topProducts);
      productsSheet.getRow(1).font = { bold: true };
      const requestsSheet = workbook.addWorksheet('Solicitudes');
      requestsSheet.columns = [
        { header: 'Repuesto solicitado', key: 'item', width: 48 },
        { header: 'Solicitudes', key: 'requestCount', width: 16 },
        { header: 'Abiertas', key: 'openCount', width: 14 },
        { header: 'Resueltas', key: 'resolvedCount', width: 14 },
      ];
      requestsSheet.addRows(summary.topRequestedProducts);
      requestsSheet.getRow(1).font = { bold: true };
      const methodsSheet = workbook.addWorksheet('Métodos de pago');
      methodsSheet.columns = [
        { header: 'Origen', key: 'source', width: 20 },
        { header: 'Método', key: 'label', width: 32 },
        { header: 'Transacciones', key: 'transactionCount', width: 18 },
        { header: 'USD', key: 'amountUsd', width: 16 },
        { header: 'Bs', key: 'amountBs', width: 18 },
      ];
      methodsSheet.addRows(summary.paymentMethods.map((method) => ({
        ...method,
        source: paymentSourceLabels[method.source] ?? method.source,
      })));
      methodsSheet.getRow(1).font = { bold: true };
      const activitySheet = workbook.addWorksheet('Actividad clientes');
      activitySheet.addRows([
        ['Indicador', 'Cantidad'],
        ['Compradores activos', summary.customerActivity.activeCustomers],
        ['Nuevas cuentas', summary.customerActivity.newCustomers],
        ['Compradores recurrentes', summary.customerActivity.returningCustomers],
        ['Solicitudes de repuestos', summary.customerActivity.partRequests],
        ['Solicitudes abiertas', summary.customerActivity.openPartRequests],
        ['Solicitudes resueltas', summary.customerActivity.resolvedPartRequests],
      ]);
      activitySheet.getRow(1).font = { bold: true };
      const movementsSheet = workbook.addWorksheet(`Movimientos p${page}`);
      movementsSheet.addRow(['Página actual', `${page} de ${Math.max(1, movementsQuery.data?.totalPages ?? 1)}`, 'Solo registros visibles con los filtros activos']);
      movementsSheet.columns = [
        { header: 'Fecha y hora', key: 'dateTime', width: 23 },
        { header: 'Tipo', key: 'movementType', width: 22 },
        { header: 'Comerciante', key: 'merchantName', width: 28 },
        { header: 'Categoría', key: 'category', width: 20 },
        { header: 'Descripción', key: 'description', width: 42 },
        { header: 'USD', key: 'amountUsd', width: 16 },
        { header: 'Bs', key: 'amountBs', width: 20 },
        { header: 'Moneda', key: 'currency', width: 12 },
        { header: 'Dirección', key: 'direction', width: 14 },
        { header: 'Método', key: 'method', width: 20 },
        { header: 'Referencia', key: 'reference', width: 22 },
      ];
      movementsSheet.addRows(movementsQuery.data?.items ?? []);
      movementsSheet.getRow(2).font = { bold: true };
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ruta44-finanzas-${range.startDate}-${range.endDate}${category ? `-${category}` : ''}.xlsx`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      announce('error', errorText(error));
    }
  };
  const exportPdf = async () => {
    if (!summary || !totals) return;
    setExportingPdf(true);
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({ unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const margin = 40;
      const contentWidth = pageWidth - margin * 2;
      let y = 44;

      const ensureSpace = (needed: number) => {
        if (y + needed > pageHeight - 40) {
          doc.addPage();
          y = 44;
        }
      };

      const sectionTitle = (title: string) => {
        ensureSpace(28);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(24, 54, 58);
        doc.text(title, margin, y);
        y += 6;
        doc.setDrawColor(215, 212, 200);
        doc.line(margin, y, pageWidth - margin, y);
        y += 14;
      };

      const scopeMerchant = merchantId
        ? merchantOptions.find((m) => m.merchantId === merchantId)?.merchantName ?? summary.merchants[0]?.merchantName ?? 'Comercio filtrado'
        : 'Todos los comerciantes';

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.setTextColor(18, 36, 38);
      doc.text('RUTA 44 — Centro Financiero Global', margin, y);
      y += 18;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(95, 105, 100);
      doc.text(`Período: ${summary.startDate} al ${summary.endDate}  |  Comercio: ${scopeMerchant}  |  Categoría: ${summary.category ?? 'Todas'}`, margin, y);
      y += 13;
      doc.text(`Tasa vigente: Bs ${summary.currentRate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} / USD (${summary.currentRateDate})  |  Generado: ${new Date().toLocaleString('es-VE')}`, margin, y);
      y += 22;

      sectionTitle('Resumen consolidado (RUTA 44 vs. Comerciantes)');
      const summaryRows: Array<[string, string, string]> = [
        ['GMV web confirmado', usd(totals.gmvUsd), bs(totals.gmvBs)],
        ['Ganancia RUTA 44 (plataforma)', usd(totals.platformProfitUsd), bs(totals.platformProfitBs)],
        ['Ganancias comerciantes (período)', usd(totals.merchantEarningsUsd), bs(totals.merchantEarningsBs)],
        ['Pagos a comerciantes (período)', usd(totals.payoutsUsd), bs(totals.payoutsBs)],
        ['Saldo histórico pendiente a comerciantes', usd(totals.outstandingPayoutUsd), bs(totals.outstandingPayoutBs)],
        ['Ventas de mostrador (POS)', usd(totals.counterSalesUsd), bs(totals.counterSalesBs)],
        ['Margen bruto mostrador', usd(totals.counterGrossProfitUsd), bs(totals.counterGrossProfitBs)],
        ['Caja (entradas / salidas / neto)', `${usd(totals.cashInUsd)} / ${usd(totals.cashOutUsd)} / ${usd(totals.cashNetUsd)}`, bs(totals.cashNetBs)],
        ['Inventario (costo / venta)', `${usd(totals.inventoryCostUsd)} / ${usd(totals.inventoryRetailUsd)}`, bs(totals.inventoryRetailBs)],
        ['Margen proyectado de inventario', usd(totals.inventoryMarginUsd), bs(totals.inventoryMarginBs)],
      ];

      doc.setFontSize(9);
      for (const [label, usdVal, bsVal] of summaryRows) {
        ensureSpace(16);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(40, 50, 46);
        doc.text(label, margin, y);
        doc.setFont('helvetica', 'bold');
        doc.text(usdVal, margin + contentWidth * 0.56, y);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(95, 105, 100);
        doc.text(bsVal, pageWidth - margin, y, { align: 'right' });
        y += 15;
      }
      y += 8;

      if (summary.merchants.length > 0) {
        sectionTitle(`Desglose por comercio (${summary.merchants.length})`);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(95, 105, 100);
        doc.text('Comercio', margin, y);
        doc.text('GMV USD', margin + 210, y, { align: 'right' });
        doc.text('RUTA 44 USD', margin + 295, y, { align: 'right' });
        doc.text('Saldo pend. USD', margin + 395, y, { align: 'right' });
        doc.text('Margen inv. USD', pageWidth - margin, y, { align: 'right' });
        y += 13;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(35, 45, 42);
        for (const m of summary.merchants.slice(0, 25)) {
          ensureSpace(14);
          doc.text(`${m.merchantName.slice(0, 28)} (${m.city})`, margin, y);
          doc.text(usd(m.gmvUsd), margin + 210, y, { align: 'right' });
          doc.text(usd(m.platformProfitUsd), margin + 295, y, { align: 'right' });
          doc.text(usd(m.outstandingPayoutUsd), margin + 395, y, { align: 'right' });
          doc.text(usd(m.inventoryMarginUsd), pageWidth - margin, y, { align: 'right' });
          y += 13;
        }
        y += 8;
      }

      if (summary.topProducts.length > 0) {
        sectionTitle('Productos más vendidos');
        doc.setFontSize(8.5);
        doc.setTextColor(35, 45, 42);
        for (const p of summary.topProducts.slice(0, 10)) {
          ensureSpace(14);
          doc.text(`${p.productName.slice(0, 34)} (${p.category})`, margin, y);
          doc.text(`${p.quantity} uds`, margin + 310, y, { align: 'right' });
          doc.text(`Web ${usd(p.webRevenueUsd)} · POS ${usd(p.counterRevenueUsd)}`, pageWidth - margin, y, { align: 'right' });
          y += 13;
        }
        y += 8;
      }

      if (summary.paymentMethods.length > 0) {
        sectionTitle('Métodos de pago y actividad de clientes');
        doc.setFontSize(8.5);
        doc.setTextColor(35, 45, 42);
        ensureSpace(16);
        doc.text(
          `Compradores activos: ${summary.customerActivity.activeCustomers}  |  Nuevas cuentas: ${summary.customerActivity.newCustomers}  |  Recurrentes: ${summary.customerActivity.returningCustomers}  |  Solicitudes: ${summary.customerActivity.partRequests} (${summary.customerActivity.openPartRequests} abiertas)`,
          margin,
          y,
        );
        y += 16;
        for (const pm of summary.paymentMethods.slice(0, 12)) {
          ensureSpace(14);
          doc.text(`${pm.label} (${paymentSourceLabels[pm.source] ?? pm.source})`, margin, y);
          doc.text(`${pm.transactionCount} ops`, margin + 305, y, { align: 'right' });
          doc.text(`${usd(pm.amountUsd)} / ${bs(pm.amountBs)}`, pageWidth - margin, y, { align: 'right' });
          y += 13;
        }
        y += 8;
      }

      if (movementItems.length > 0) {
        sectionTitle(`Movimientos recientes (página ${page} de ${Math.max(1, pageCount)})`);
        doc.setFontSize(8);
        doc.setTextColor(35, 45, 42);
        for (const mov of movementItems.slice(0, 15)) {
          ensureSpace(14);
          doc.text(formatDateTime(mov.dateTime), margin, y);
          doc.text(`${movementLabels[mov.movementType] ?? mov.movementType} · ${mov.merchantName.slice(0, 20)}`, margin + 85, y);
          doc.text(`${usd(mov.amountUsd)} / ${bs(mov.amountBs)}`, pageWidth - margin, y, { align: 'right' });
          y += 12;
        }
      }

      doc.save(`ruta44-finanzas-${range.startDate}-${range.endDate}${category ? `-${category}` : ''}.pdf`);
      announce('success', 'Reporte PDF generado correctamente.');
    } catch (error) {
      announce('error', errorText(error));
    } finally {
      setExportingPdf(false);
    }
  };
  const submitPayout = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const amount = Number(payout.amount);
    if (!payout.merchantId) return announce('error', 'Selecciona un comerciante.');
    if (!Number.isFinite(amount) || amount <= 0) return announce('error', 'El monto debe ser mayor que cero.');
    if (payout.reference.trim().length < 3) return announce('error', 'La referencia debe tener al menos 3 caracteres.');
    if (payout.currency === 'USD' && selectedMerchant && amount > selectedMerchant.outstandingPayoutUsd + 0.005) {
      return announce('error', `El pago supera el saldo pendiente de ${usd(selectedMerchant.outstandingPayoutUsd)}.`);
    }
    const data: GlobalMerchantPayoutInput = {
      merchantId: payout.merchantId,
      amount,
      currency: payout.currency,
      method: payout.method,
      reference: payout.reference.trim(),
      ...(payout.note.trim() ? { note: payout.note.trim() } : {}),
    };
    createPayout.mutate({ data }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getGetGlobalFinanceSummaryQueryKey() });
        queryClient.invalidateQueries({ queryKey: getListGlobalFinanceMovementsQueryKey() });
        setPayoutOpen(false);
        setPayout({ merchantId: '', amount: '', currency: 'USD', method: 'bank_transfer', reference: '', note: '' });
        announce('success', 'Pago asentado. Resumen y movimientos actualizados.');
      },
      onError: (error) => announce('error', errorText(error)),
    });
  };
  const movementItems: GlobalFinanceMovement[] = movementsQuery.data?.items ?? [];
  const dailyCsv = (summary?.daily ?? []).map((day) => ({
    Fecha: day.date,
    'GMV USD': day.gmvUsd,
    'GMV Bs': day.gmvBs,
    'Ganancia Ruta 44 USD': day.platformProfitUsd,
    'Ganancia Ruta 44 Bs': day.platformProfitBs,
    'Ventas mostrador USD': day.counterSalesUsd,
    'Ventas mostrador Bs': day.counterSalesBs,
    'Neto caja USD': day.cashNetUsd,
    'Neto caja Bs': day.cashNetBs,
  }));
  const merchantCsv = (summary?.merchants ?? []).map((merchant) => ({
    Comerciante: merchant.merchantName,
    Ciudad: merchant.city,
    'Ventas USD': merchant.gmvUsd,
    'Ventas Bs': merchant.gmvBs,
    'Ganancia Ruta 44 USD': merchant.platformProfitUsd,
    'Ganancia Ruta 44 Bs': merchant.platformProfitBs,
    'Ganancias comerciante USD': merchant.merchantEarningsUsd,
    'Ganancias comerciante Bs': merchant.merchantEarningsBs,
    'Pago período USD': merchant.periodPayoutUsd,
    'Pago período Bs': merchant.periodPayoutBs,
    'Saldo pendiente USD': merchant.outstandingPayoutUsd,
    'Saldo pendiente Bs': merchant.outstandingPayoutBs,
    'Margen de inventario USD': merchant.inventoryMarginUsd,
    'Margen de inventario Bs': merchant.inventoryMarginBs,
  }));
  const productCsv = (summary?.topProducts ?? []).map((product) => ({
    Producto: product.productName,
    Comerciante: product.merchantName,
    Categoría: product.category,
    Unidades: product.quantity,
    'Unidades web': product.webQuantity,
    'Unidades mostrador': product.counterQuantity,
    'Ventas web USD': product.webRevenueUsd,
    'Ventas web Bs': product.webRevenueBs,
    'Ventas mostrador USD': product.counterRevenueUsd,
    'Ventas mostrador Bs': product.counterRevenueBs,
  }));
  const chartGrid = isDark ? 'rgba(255,255,255,0.08)' : '#e5e2d8';
  const chartTicks = isDark ? '#b8c2bd' : '#77817a';

  return (
    <main className="global-finance-page route-enter min-h-[100dvh] bg-background text-foreground" data-theme={isDark ? 'dark' : 'light'}>
      <div className="mx-auto max-w-[1560px] px-4 pb-12 pt-5 sm:px-6 lg:px-9 lg:pt-8">
        <header className="flex flex-col justify-between gap-5 border-b border-border pb-6 md:flex-row md:items-end">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-accent">
              <span className="grid h-5 w-5 place-items-center rounded bg-primary text-[9px] text-secondary">R</span>
              RUTA 44 <span className="text-muted-foreground">/ FINANZAS GLOBALES</span>
            </div>
            <h1 className="mt-3 font-display text-[34px] font-medium leading-none tracking-[-.055em] sm:text-[42px]">Control financiero</h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Una sola lectura para ventas, liquidaciones y valor de inventario del marketplace.</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {DATA_SOURCES.map((source) => <span key={source} className="rounded bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">{source}</span>)}
              {lastRefreshed && <span className="ml-1 text-[10px] text-muted-foreground">Actualizado {lastRefreshed}</span>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <div className="relative" ref={dropdownRef}>
              <div className="flex h-9 items-center overflow-hidden rounded-lg border border-border bg-card text-xs font-semibold text-foreground">
                <button onClick={handleRefresh} disabled={summaryLoading || movementsLoading} className="flex h-full items-center gap-2 px-3 transition hover:bg-background disabled:opacity-50" data-testid="button-finance-refresh">
                  <RefreshCw className={`h-3.5 w-3.5 ${summaryLoading || movementsLoading ? 'animate-spin' : ''}`} /> Actualizar
                </button>
                <span className="h-4 w-px bg-border" />
                <button onClick={() => setDropdownOpen((open) => !open)} aria-label="Opciones de actualización automática" aria-expanded={dropdownOpen} className="grid h-full w-9 place-items-center hover:bg-background" data-testid="button-finance-refresh-options">
                  <ChevronDown className="h-4 w-4" />
                </button>
              </div>
              {dropdownOpen && <div className="absolute right-0 z-30 mt-2 w-56 rounded-xl border border-border bg-card p-2 shadow-xl">
                <button onClick={() => setAutoRefresh((enabled) => !enabled)} className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-semibold hover:bg-muted/60" data-testid="button-toggle-auto-refresh">
                  <span>Actualización automática</span><span className={`h-5 w-9 rounded-full p-0.5 transition ${autoRefresh ? 'bg-emerald-700' : 'bg-muted-foreground/30'}`}><span className={`block h-4 w-4 rounded-full bg-white transition-transform ${autoRefresh ? 'translate-x-4' : ''}`} /></span>
                </button>
                <p className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground">Frecuencia · mínimo 5 min</p>
                {INTERVAL_OPTIONS.map((option) => <button key={option.ms} onClick={() => { setSelectedIntervalMs(option.ms); setDropdownOpen(false); }} className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted/60" data-testid={`button-refresh-interval-${option.ms}`}>
                  {option.label}{selectedIntervalMs === option.ms && <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />}
                </button>)}
              </div>}
            </div>
            <button onClick={exportCsv} disabled={exporting} className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground transition hover:bg-background disabled:opacity-50" data-testid="button-finance-export-csv">
              <Download className="h-3.5 w-3.5" /> {exporting ? 'Preparando…' : 'CSV'}
            </button>
            <button onClick={exportXlsx} disabled={!summary || summaryLoading} className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground transition hover:bg-background disabled:opacity-50" data-testid="button-finance-export-xlsx">
              <FileSpreadsheet className="h-3.5 w-3.5" /> XLSX
            </button>
            <button onClick={exportPdf} disabled={!summary || summaryLoading || exportingPdf} className="flex h-9 items-center gap-2 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50" data-testid="button-finance-export-pdf">
              <FileText className="h-3.5 w-3.5" /> {exportingPdf ? 'Generando…' : 'PDF'}
            </button>
            <button onClick={() => window.print()} disabled={summaryLoading} className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-foreground transition hover:bg-background disabled:opacity-50" data-testid="button-finance-print">
              <Printer className="h-3.5 w-3.5" /> Imprimir
            </button>
          </div>
        </header>

        {notice && <div role="status" className={`mt-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${notice.tone === 'success' ? 'border-emerald-700/25 bg-emerald-700/10 text-emerald-800 dark:text-emerald-300' : 'border-destructive/25 bg-destructive/10 text-destructive'}`} data-testid="status-finance-notice">
          <span>{notice.text}</span><button className="rounded p-1 hover:bg-black/5" onClick={() => setNotice(null)} aria-label="Cerrar mensaje" data-testid="button-dismiss-finance-notice"><X className="h-4 w-4" /></button>
        </div>}

        <section className="mt-5 rounded-xl border border-card-border bg-muted/40 p-4 sm:p-5 print:hidden" aria-label="Filtros financieros">
          <div className="mb-3 flex items-center gap-2 text-xs font-medium text-accent"><CalendarDays className="h-3.5 w-3.5" /> Período y alcance</div>
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-[160px_160px_minmax(220px,1fr)_minmax(180px,.8fr)_auto]">
            <label><span className={fieldLabel}>Desde</span><input type="date" value={range.startDate} max={range.endDate || undefined} onChange={(event) => changeRange('startDate', event.target.value)} className={inputClass} data-testid="input-finance-start-date" /></label>
            <label><span className={fieldLabel}>Hasta</span><input type="date" value={range.endDate} min={range.startDate || undefined} onChange={(event) => changeRange('endDate', event.target.value)} className={inputClass} data-testid="input-finance-end-date" /></label>
            <label><span className={fieldLabel}>Comerciante</span><select value={merchantId} onChange={(event) => { setMerchantId(event.target.value); setCategory(''); setPage(1); }} className={inputClass} data-testid="select-finance-merchant"><option value="">Todos los comerciantes</option>{(merchantOptions.length > 0 ? merchantOptions : (summary?.merchants ?? [])).map((merchant) => <option key={merchant.merchantId} value={merchant.merchantId}>{merchant.merchantName} · {merchant.city}</option>)}</select></label>
            <label><span className={fieldLabel}>Categoría de producto</span><select value={category} onChange={(event) => { setCategory(event.target.value); setPage(1); }} className={inputClass} data-testid="select-finance-category"><option value="">Todas las categorías</option>{(summary?.categories ?? []).map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
            <div className="flex gap-1.5">
              <button onClick={() => setPreset(1)} className={`h-10 rounded-lg border px-3 text-xs font-medium transition ${range.startDate === today() && range.endDate === today() ? 'border-accent bg-secondary/25 text-accent' : 'border-input bg-card text-muted-foreground hover:bg-background'}`} data-testid="button-finance-preset-1">Hoy</button>
              {[7, 30, 90].map((days) => <button key={days} onClick={() => setPreset(days)} className={`h-10 rounded-lg border px-3 text-xs font-medium transition ${range.startDate === daysAgo(days - 1) && range.endDate === today() ? 'border-accent bg-secondary/25 text-accent' : 'border-input bg-card text-muted-foreground hover:bg-background'}`} data-testid={`button-finance-preset-${days}`}>{days} días</button>)}
            </div>
          </div>
        </section>

        {summaryQuery.isError && <div className="mt-5 flex flex-col items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/10 p-5 sm:flex-row sm:items-center" role="alert" data-testid="error-finance-summary">
          <AlertCircle className="h-5 w-5 shrink-0 text-destructive" /><div className="flex-1"><p className="font-semibold text-destructive">No se pudo cargar el resumen</p><p className="mt-1 text-sm text-destructive">{errorText(summaryQuery.error)}</p></div><button onClick={() => summaryQuery.refetch()} className="rounded-lg border border-destructive/30 px-3 py-2 text-xs font-medium text-destructive hover:bg-white/50" data-testid="button-retry-finance-summary">Reintentar</button>
        </div>}

        <section className="mt-5" aria-label="Indicadores principales">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div><p className="text-xs font-medium text-accent">Corte consolidado</p><p className="mt-1 text-xs text-muted-foreground">{summary ? `${formatDay(summary.startDate, { day: 'numeric', month: 'short', year: 'numeric' })} — ${formatDay(summary.endDate, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Ventas y obligaciones del período'}</p></div>
            {summary && <div className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-right"><p className="text-xs font-medium text-muted-foreground">Tasa vigente</p><p className="font-mono text-sm font-medium tabular-nums text-foreground">Bs {summary.currentRate.toLocaleString('es-VE')} <span className="font-sans text-[10px] font-medium text-muted-foreground">/ USD</span></p><p className="text-[9px] text-muted-foreground">{formatDay(summary.currentRateDate, { day: 'numeric', month: 'short', year: 'numeric' })}</p></div>}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="GMV web confirmado" value={usd(totals?.gmvUsd ?? 0)} secondary={bs(totals?.gmvBs ?? 0)} icon={CircleDollarSign} loading={summaryLoading} />
            <Metric label="Ganancia Ruta 44" value={usd(totals?.platformProfitUsd ?? 0)} secondary={bs(totals?.platformProfitBs ?? 0)} icon={ArrowUpRight} tone="positive" loading={summaryLoading} />
            <Metric label="Ganancias comerciantes" value={usd(totals?.merchantEarningsUsd ?? 0)} secondary={bs(totals?.merchantEarningsBs ?? 0)} icon={Wallet} loading={summaryLoading} />
            <Metric label="Pendiente por liquidar · histórico" value={usd(totals?.outstandingPayoutUsd ?? 0)} secondary={bs(totals?.outstandingPayoutBs ?? 0)} icon={Landmark} tone="attention" loading={summaryLoading} />
          </div>
        </section>

        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          Ventas, mostrador, inventario y métodos de pago respetan la categoría. Caja, liquidaciones históricas y solicitudes de repuestos no tienen categoría asignada; el saldo por liquidar compara todas las ventas web confirmadas con los pagos registrados. Las ventas y pagos en Bs usan su tasa guardada; inventario y saldo abierto usan la tasa vigente.
        </p>
        <section className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Ventas de mostrador, caja e inventario">
          <Metric label="Pagos a comerciantes" value={usd(totals?.payoutsUsd ?? 0)} secondary={bs(totals?.payoutsBs ?? 0)} icon={ArrowDownRight} loading={summaryLoading} />
          <Metric label="Mostrador · venta / margen" value={usd(totals?.counterSalesUsd ?? 0)} secondary={`${bs(totals?.counterSalesBs ?? 0)} · margen ${usd(totals?.counterGrossProfitUsd ?? 0)} / ${bs(totals?.counterGrossProfitBs ?? 0)}`} icon={ArrowLeftRight} loading={summaryLoading} />
          <Metric label="Caja · entradas / salidas" value={`${usd(totals?.cashInUsd ?? 0)} · ${usd(totals?.cashOutUsd ?? 0)}`} secondary={`${bs(totals?.cashInBs ?? 0)} entradas · ${bs(totals?.cashOutBs ?? 0)} salidas · neto ${usd(totals?.cashNetUsd ?? 0)} / ${bs(totals?.cashNetBs ?? 0)}`} icon={ArrowDownLeft} loading={summaryLoading} />
          <Metric label="Inventario · costo / retail" value={`${usd(totals?.inventoryCostUsd ?? 0)} · ${usd(totals?.inventoryRetailUsd ?? 0)}`} secondary={`${bs(totals?.inventoryCostBs ?? 0)} costo · ${bs(totals?.inventoryRetailBs ?? 0)} retail · margen ${usd(totals?.inventoryMarginUsd ?? 0)} / ${bs(totals?.inventoryMarginBs ?? 0)}`} icon={ShieldCheck} loading={summaryLoading} />
        </section>

        <section className="mt-7 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(330px,.9fr)]">
          <article className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
              <div><p className="text-xs font-medium text-accent">Movimiento del período</p><h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Tendencia diaria</h2><p className="mt-1 text-[11px] text-muted-foreground">Ventas del marketplace, mostrador y neto de caja · USD</p></div>
              {!summaryLoading && (summary?.daily.length ?? 0) > 0 && <CSVLink data={dailyCsv} filename="tendencia-diaria-ruta44.csv" className="grid h-8 w-8 place-items-center rounded-lg bg-background text-muted-foreground transition hover:bg-muted/80 print:hidden" aria-label="Exportar tendencia diaria a CSV" data-testid="link-csv-daily-chart"><Download className="h-4 w-4" /></CSVLink>}
            </div>
            <div className="p-3 pt-4 sm:p-5">
              {summaryLoading ? <SkeletonBlock className="h-[280px] w-full" /> : summaryQuery.isError ? <div className="grid h-[280px] place-items-center text-center text-sm text-destructive">La tendencia no está disponible.</div> : (summary?.daily.length ?? 0) > 0 ? <ResponsiveContainer width="100%" height={280} debounce={0}>
                <LineChart data={summary?.daily ?? []} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chartGrid} vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(date: string) => formatDay(date)} tick={{ fontSize: 11, fill: chartTicks }} stroke={chartGrid} tickLine={false} axisLine={false} minTickGap={28} />
                  <YAxis tickFormatter={(value: number) => usd(value, true)} tick={{ fontSize: 11, fill: chartTicks }} stroke={chartGrid} tickLine={false} axisLine={false} width={58} />
                  <Tooltip content={<CustomTooltip />} isAnimationActive={false} cursor={{ fill: 'rgba(0,0,0,0.04)', stroke: 'none' }} />
                  <Line type="monotone" dataKey="gmvUsd" name="GMV" stroke={CHART_COLORS.blue} strokeWidth={2.4} dot={false} activeDot={{ r: 4, fill: CHART_COLORS.blue, stroke: '#fffef9', strokeWidth: 2 }} isAnimationActive={false} />
                  <Line type="monotone" dataKey="platformProfitUsd" name="Ganancia Ruta 44" stroke={CHART_COLORS.green} strokeWidth={2} dot={false} activeDot={{ r: 4, fill: CHART_COLORS.green, stroke: '#fffef9', strokeWidth: 2 }} isAnimationActive={false} />
                  <Line type="monotone" dataKey="counterSalesUsd" name="Mostrador" stroke={CHART_COLORS.purple} strokeWidth={1.8} dot={false} activeDot={{ r: 4, fill: CHART_COLORS.purple, stroke: '#fffef9', strokeWidth: 2 }} isAnimationActive={false} />
                  <Line type="monotone" dataKey="cashNetUsd" name="Neto caja" stroke={CHART_COLORS.red} strokeWidth={1.8} dot={false} activeDot={{ r: 4, fill: CHART_COLORS.red, stroke: '#fffef9', strokeWidth: 2 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer> : <div className="grid h-[280px] place-items-center rounded-lg bg-muted/40 text-center"><div><CalendarDays className="mx-auto h-7 w-7 text-[#a9ad9f]" /><p className="mt-3 text-sm font-semibold">Sin actividad en este período</p><p className="mt-1 text-xs text-muted-foreground">Prueba otro rango de fechas o comerciante.</p></div></div>}
              {!summaryLoading && (summary?.daily.length ?? 0) > 0 && <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-2 border-t border-[#eeece3] pt-3 text-[10px] font-medium text-muted-foreground">
                {[[CHART_COLORS.blue, 'GMV'], [CHART_COLORS.green, 'Ganancia Ruta 44'], [CHART_COLORS.purple, 'Mostrador'], [CHART_COLORS.red, 'Neto caja']].map(([color, name]) => <span key={name as string} className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ backgroundColor: color as string }} />{name}</span>)}
              </div>}
            </div>
          </article>

          <article className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
              <div><p className="text-xs font-medium text-accent">Pendiente de conciliar</p><h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Saldos por comercio</h2></div>
              {!summaryLoading && (summary?.merchants.length ?? 0) > 0 && <CSVLink data={merchantCsv} filename="saldos-comerciantes-ruta44.csv" className="grid h-8 w-8 place-items-center rounded-lg bg-background text-muted-foreground transition hover:bg-muted/80 print:hidden" aria-label="Exportar saldos por comercio a CSV" data-testid="link-csv-merchant-chart"><Download className="h-4 w-4" /></CSVLink>}
            </div>
            <div className="px-4 py-4 sm:px-5">
              <div className="mb-4 flex items-end justify-between border-b border-dashed border-card-border pb-3"><div><p className="text-xs font-medium text-muted-foreground">Saldo abierto histórico</p><p className="mt-1 font-mono text-2xl font-medium tabular-nums text-destructive">{summaryLoading ? '—' : usd(totals?.outstandingPayoutUsd ?? 0)}</p></div><button onClick={() => { setPayoutOpen(true); setPayout((current) => ({ ...current, merchantId: merchantId || current.merchantId })); }} disabled={!summary?.merchants.length} className="flex h-9 items-center gap-2 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50 print:hidden" data-testid="button-open-payout"><Wallet className="h-3.5 w-3.5" /> Registrar pago</button></div>
              {summaryLoading ? <LoadingRows count={5} /> : summaryQuery.isError ? <div className="rounded-lg bg-muted/40 p-5 text-center text-sm text-destructive">No se pudieron cargar los saldos.</div> : (summary?.merchants.length ?? 0) > 0 ? <div className="max-h-[260px] space-y-1 overflow-y-auto pr-1">
                {[...(summary?.merchants ?? [])].sort((a, b) => b.outstandingPayoutUsd - a.outstandingPayoutUsd).map((merchant) => <div key={merchant.merchantId} className="flex items-center gap-3 rounded-lg px-2 py-2.5 transition hover:bg-muted/40" data-testid={`row-finance-merchant-balance-${merchant.merchantId}`}>
                  <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted font-mono text-[10px] font-medium text-muted-foreground">{merchant.merchantName.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}</div>
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-foreground">{merchant.merchantName}</p><p className="mt-0.5 truncate text-[10px] text-muted-foreground">{merchant.city} · {merchant.isVisible ? 'Activo' : 'No visible'}</p></div>
                   <div className="text-right"><p className={`font-mono text-sm font-medium tabular-nums ${merchant.outstandingPayoutUsd > 0 ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400'}`}>{usd(merchant.outstandingPayoutUsd)}</p><p className="mt-0.5 text-[9px] text-muted-foreground">{bs(merchant.outstandingPayoutBs)} · saldo abierto</p></div>
                </div>)}
              </div> : <div className="rounded-lg bg-muted/40 px-4 py-10 text-center"><Wallet className="mx-auto h-7 w-7 text-muted-foreground" /><p className="mt-2 text-sm font-semibold">Sin comerciantes en este corte</p><p className="mt-1 text-xs text-muted-foreground">Ajusta los filtros para consultar otro período.</p></div>}
            </div>
          </article>
        </section>

        <section className="mt-7 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,.8fr)]">
          <article className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
              <div><p className="text-xs font-medium text-accent">Demanda confirmada</p><h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Productos más vendidos</h2><p className="mt-1 text-[11px] text-muted-foreground">Marketplace y mostrador · ordenados por unidades</p></div>
              {!summaryLoading && (summary?.topProducts.length ?? 0) > 0 && <CSVLink data={productCsv} filename="productos-mas-vendidos-ruta44.csv" className="grid h-8 w-8 place-items-center rounded-lg bg-background text-muted-foreground transition hover:bg-muted/80 print:hidden" aria-label="Exportar productos vendidos a CSV" data-testid="link-csv-top-products"><Download className="h-4 w-4" /></CSVLink>}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left">
                <thead><tr className="bg-muted/50 text-xs font-medium text-muted-foreground">
                  <th className="px-4 py-3">Producto / comercio</th><th className="px-4 py-3">Categoría</th><th className="px-4 py-3 text-right">Unidades</th><th className="px-4 py-3 text-right">Marketplace</th><th className="px-4 py-3 text-right">Mostrador</th>
                </tr></thead>
                <tbody className="divide-y divide-[#eeece3]">
                  {summaryLoading ? <tr><td colSpan={5} className="px-4 py-3"><LoadingRows count={4} /></td></tr> : (summary?.topProducts.length ?? 0) > 0 ? summary?.topProducts.map((product) => <tr key={`${product.productId}-${product.merchantName}`} data-testid={`row-finance-product-${product.productId}`}>
                    <td className="max-w-[260px] px-4 py-3"><p className="truncate text-sm font-semibold text-foreground">{product.productName}</p><p className="mt-0.5 truncate text-[10px] text-muted-foreground">{product.merchantName}</p></td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">{product.category}</td>
                    <td className="px-4 py-3 text-right font-mono text-sm font-medium tabular-nums text-foreground">{product.quantity.toLocaleString('es-VE')} <span className="text-[9px] font-sans font-medium text-muted-foreground">({product.webQuantity} web · {product.counterQuantity} mostrador)</span></td>
                    <td className="px-4 py-3 text-right text-xs text-muted-foreground">{usd(product.webRevenueUsd)}<span className="mt-0.5 block text-[10px] text-muted-foreground">{bs(product.webRevenueBs)}</span></td>
                    <td className="px-4 py-3 text-right text-xs text-muted-foreground">{usd(product.counterRevenueUsd)}<span className="mt-0.5 block text-[10px] text-muted-foreground">{bs(product.counterRevenueBs)}</span></td>
                  </tr>) : <tr><td colSpan={5} className="px-4 py-12 text-center text-sm text-muted-foreground">No hay productos vendidos con estos filtros.</td></tr>}
                </tbody>
              </table>
            </div>
          </article>

          <article className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
              <div><p className="text-xs font-medium text-accent">Demanda no cubierta</p><h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Repuestos solicitados</h2><p className="mt-1 text-[11px] text-muted-foreground">Solicitudes registradas · no tienen categoría de catálogo</p></div>
            </div>
            <div className="space-y-2 p-4">
              {summaryLoading ? <LoadingRows count={5} /> : (summary?.topRequestedProducts.length ?? 0) > 0 ? summary?.topRequestedProducts.map((item, index) => <div key={`${item.item}-${index}`} className="flex items-start gap-3 rounded-lg bg-muted/40 px-3 py-3" data-testid={`row-finance-request-${index}`}>
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-muted font-mono text-[10px] font-medium text-muted-foreground">{String(index + 1).padStart(2, '0')}</span>
                <div className="min-w-0 flex-1"><p className="line-clamp-2 text-sm font-semibold text-foreground">{item.item}</p><p className="mt-1 text-[10px] text-muted-foreground">{item.openCount} abiertas · {item.resolvedCount} resueltas</p></div>
                <span className="shrink-0 rounded-full bg-secondary/25 px-2 py-1 font-mono text-[10px] font-medium text-accent">{item.requestCount}</span>
              </div>) : <div className="rounded-lg bg-muted/40 px-4 py-10 text-center text-sm text-muted-foreground">No hay solicitudes de repuestos en este período.</div>}
            </div>
          </article>
        </section>

        <section className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <article className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
            <p className="text-xs font-medium text-accent">Actividad de clientes</p>
            <h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Compradores y solicitudes</h2>
            <p className="mt-1 text-[11px] text-muted-foreground">Compradores según operaciones filtradas; nuevas cuentas de cliente en el período.</p>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[
                ['Compradores activos', summary?.customerActivity.activeCustomers ?? 0],
                ['Nuevas cuentas', summary?.customerActivity.newCustomers ?? 0],
                ['Compradores recurrentes', summary?.customerActivity.returningCustomers ?? 0],
                ['Solicitudes', summary?.customerActivity.partRequests ?? 0],
                ['Abiertas', summary?.customerActivity.openPartRequests ?? 0],
                ['Resueltas', summary?.customerActivity.resolvedPartRequests ?? 0],
              ].map(([label, value]) => <div key={label as string} className="rounded-lg bg-muted/40 px-3 py-3" data-testid={`metric-customer-${String(label).toLowerCase().replaceAll(' ', '-')}`}>
                <p className="text-xs font-medium text-muted-foreground">{label}</p>
                <p className="mt-1 font-mono text-xl font-medium tabular-nums text-foreground">{summaryLoading ? '—' : Number(value).toLocaleString('es-VE')}</p>
              </div>)}
            </div>
          </article>

          <article className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className="border-b border-border px-4 py-4 sm:px-5">
              <p className="text-xs font-medium text-accent">Cobros y liquidaciones</p><h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Métodos de pago</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left">
                <thead><tr className="bg-muted/50 text-xs font-medium text-muted-foreground"><th className="px-4 py-3">Origen / método</th><th className="px-4 py-3 text-right">Operaciones</th><th className="px-4 py-3 text-right">USD</th><th className="px-4 py-3 text-right">Bs</th></tr></thead>
                <tbody className="divide-y divide-[#eeece3]">
                  {summaryLoading ? <tr><td colSpan={4} className="px-4 py-3"><LoadingRows count={4} /></td></tr> : (summary?.paymentMethods.length ?? 0) > 0 ? summary?.paymentMethods.map((method, index) => <tr key={`${method.source}-${method.method}-${method.label}`} data-testid={`row-finance-payment-method-${index}`}>
                    <td className="px-4 py-3"><p className="text-sm font-semibold text-foreground">{method.label}</p><p className="mt-0.5 text-[10px] text-muted-foreground">{paymentSourceLabels[method.source] ?? method.source}</p></td>
                    <td className="px-4 py-3 text-right font-mono text-sm font-medium tabular-nums text-foreground">{method.transactionCount.toLocaleString('es-VE')}</td>
                    <td className="px-4 py-3 text-right text-xs text-muted-foreground">{usd(method.amountUsd)}</td>
                    <td className="px-4 py-3 text-right text-xs text-muted-foreground">{bs(method.amountBs)}</td>
                  </tr>) : <tr><td colSpan={4} className="px-4 py-12 text-center text-sm text-muted-foreground">No hay pagos con estos filtros.</td></tr>}
                </tbody>
              </table>
            </div>
          </article>
        </section>

        <section className="mt-7 overflow-hidden rounded-xl border border-card-border bg-card">
          <div className="flex flex-col justify-between gap-3 border-b border-border px-4 py-4 sm:flex-row sm:items-center sm:px-5">
            <div><p className="text-xs font-medium text-accent">Trazabilidad del marketplace</p><h2 className="mt-1 font-display text-xl font-medium tracking-[-0.015em]">Movimientos financieros</h2><p className="mt-1 text-[11px] text-muted-foreground">{movementsQuery.data ? `${movementsQuery.data.total.toLocaleString('es-VE')} registros · página ${movementsQuery.data.page} de ${Math.max(1, movementsQuery.data.totalPages)}` : 'Entradas, salidas y conciliaciones del corte'}</p></div>
            <select value={movementType} onChange={(event) => { setMovementType(event.target.value as ListGlobalFinanceMovementsMovementType | ''); setPage(1); }} className={`${inputClass} w-full sm:max-w-[240px]`} aria-label="Filtrar tipo de movimiento" data-testid="select-finance-movement-type">
              <option value="">Todos los movimientos</option>
              {movementTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
          {movementsQuery.isError && <div className="flex flex-col gap-2 border-b border-destructive/25 bg-destructive/10 px-4 py-3 text-sm text-destructive sm:flex-row sm:items-center sm:gap-3 sm:px-5" role="alert" data-testid="error-finance-movements">
            <div className="flex items-start gap-3"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><div><p>No se pudieron cargar los movimientos.</p><p className="mt-1 text-xs">{errorText(movementsQuery.error)}</p></div></div>
            <button onClick={() => movementsQuery.refetch()} className="self-start font-medium underline sm:ml-auto" data-testid="button-retry-finance-movements">Reintentar</button>
          </div>}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-left">
              <thead><tr className="bg-muted/50 text-xs font-medium text-muted-foreground">
                <th className="px-4 py-3 font-medium sm:px-5">Fecha</th><th className="px-4 py-3 font-medium">Movimiento</th><th className="px-4 py-3 font-medium">Comerciante / detalle</th><th className="px-4 py-3 font-medium">Categoría</th><th className="px-4 py-3 text-right font-medium">Monto</th><th className="px-4 py-3 font-medium">Método</th><th className="px-4 py-3 font-medium">Referencia</th>
              </tr></thead>
              <tbody className="divide-y divide-[#eeece3]">
                {movementsLoading ? Array.from({ length: 6 }, (_, index) => <tr key={index}><td colSpan={7} className="px-4 py-2.5"><SkeletonBlock className="h-8 w-full" /></td></tr>) :
                  movementsQuery.isError ? <tr><td colSpan={7} className="px-4 py-14">
                    <div className="max-w-[calc(100vw-3rem)] text-left sm:mx-auto sm:max-w-none sm:text-center">
                      <p className="text-sm font-semibold text-foreground">No se puede confirmar si hay movimientos.</p>
                      <p className="mt-1 text-xs text-muted-foreground">Revisa el mensaje de error y vuelve a intentar.</p>
                    </div>
                  </td></tr> :
                  movementItems.length ? movementItems.map((movement) => <tr key={movement.id} className="transition hover:bg-[#faf9f4]" data-testid={`row-finance-movement-${movement.id}`}>
                    <td className="whitespace-nowrap px-4 py-3.5 text-[11px] text-muted-foreground sm:px-5">{formatDateTime(movement.dateTime)}</td>
                    <td className="whitespace-nowrap px-4 py-3.5"><span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-medium ${movement.direction === 'in' ? 'bg-emerald-700/10 text-emerald-800 dark:text-emerald-300' : movement.direction === 'out' ? 'bg-destructive/10 text-destructive' : 'bg-[#eeeae0] text-[#69695b]'}`}>
                      {movement.direction === 'in' ? <ArrowDownLeft className="h-3 w-3" /> : movement.direction === 'out' ? <ArrowUpRight className="h-3 w-3" /> : <ArrowLeftRight className="h-3 w-3" />}{movementLabels[movement.movementType] ?? movement.movementType}
                    </span></td>
                    <td className="max-w-[310px] px-4 py-3.5"><p className="truncate text-sm font-semibold text-foreground">{movement.merchantName}</p><p className="mt-0.5 truncate text-[10px] text-muted-foreground">{movement.description}</p></td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-muted-foreground">{movement.category ?? '—'}</td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-right"><p className={`font-mono text-sm font-medium tabular-nums ${movement.direction === 'out' ? 'text-destructive' : 'text-[#28483c]'}`}>{movement.currency === 'USD' ? usd(movement.amountUsd) : bs(movement.amountBs)}</p><p className="mt-0.5 text-[9px] text-[#8a9389]">{movement.currency === 'USD' ? bs(movement.amountBs) : usd(movement.amountUsd)}</p></td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-xs text-muted-foreground">{methodLabels[movement.method] ?? movement.method}</td>
                    <td className="max-w-[140px] truncate px-4 py-3.5 font-mono text-[10px] text-[#758179]" title={movement.reference ?? undefined}>{movement.reference || '—'}</td>
                  </tr>) :
                    <tr><td colSpan={7} className="px-4 py-14 text-center"><div className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-background text-[#7d877d]"><ArrowLeftRight className="h-5 w-5" /></div><p className="mt-3 text-sm font-semibold text-[#465950]">No hay movimientos en este período</p><p className="mt-1 text-xs text-muted-foreground">Los nuevos registros aparecerán aquí al actualizar.</p></td></tr>}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col items-center justify-between gap-3 border-t border-border px-4 py-3 sm:flex-row sm:px-5">
            <p className="text-[11px] text-[#7b867e]">{movementsQuery.data?.total ? `Mostrando ${((page - 1) * (movementsQuery.data.pageSize || 12)) + 1}–${Math.min(page * (movementsQuery.data.pageSize || 12), movementsQuery.data.total)} de ${movementsQuery.data.total}` : '0 movimientos'}</p>
            <div className="flex items-center gap-2">
              <button onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1 || movementsLoading} className="h-8 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground hover:bg-[#f4f2ea] disabled:opacity-40" data-testid="button-finance-prev-page">Anterior</button>
              <span className="min-w-[72px] text-center font-mono text-[10px] text-[#77847b]">{page} / {Math.max(1, pageCount)}</span>
              <button onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={page >= pageCount || movementsLoading} className="h-8 rounded-lg border border-border px-3 text-xs font-semibold text-muted-foreground hover:bg-[#f4f2ea] disabled:opacity-40" data-testid="button-finance-next-page">Siguiente</button>
            </div>
          </div>
        </section>

        <footer className="mt-5 flex flex-col justify-between gap-2 border-t border-border pt-4 text-[10px] text-muted-foreground sm:flex-row sm:items-center">
          <span className="flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-[#6d856f]" /> Cifras calculadas por el servidor · no se recalculan en pantalla</span>
          <span>{totals ? `${totals.merchantCount} comerciantes · ${totals.webOrdersCount} pedidos web · ${totals.counterSaleCount} ventas de mostrador` : 'Corte financiero global'}</span>
        </footer>
      </div>

      {payoutOpen && <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#132a2b]/45 p-0 backdrop-blur-[2px] print:hidden sm:items-center sm:p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !createPayout.isPending) setPayoutOpen(false); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="payout-title" className="max-h-[94dvh] w-full overflow-y-auto rounded-t-2xl border border-border bg-card shadow-2xl sm:max-w-[520px] sm:rounded-xl" data-testid="dialog-global-payout">
          <div className="flex items-start justify-between gap-4 border-b border-border bg-muted/40 px-5 py-4 sm:px-6">
            <div><p className="text-xs font-medium text-accent">Liquidación · Ruta 44</p><h2 id="payout-title" className="mt-1 font-display text-2xl font-medium tracking-[-.04em]">Registrar pago</h2><p className="mt-1 text-xs text-[#77847b]">Asienta un pago total o parcial al comerciante.</p></div>
            <button onClick={() => setPayoutOpen(false)} disabled={createPayout.isPending} className="grid h-8 w-8 place-items-center rounded-lg text-[#65736b] hover:bg-[#e9e7dd] disabled:opacity-50" aria-label="Cerrar" data-testid="button-close-payout"><X className="h-4 w-4" /></button>
          </div>
          <form onSubmit={submitPayout} className="space-y-4 px-5 py-5 sm:px-6">
            <label className="block"><span className={fieldLabel}>Comerciante</span><select required value={payout.merchantId} onChange={(event) => setPayout({ ...payout, merchantId: event.target.value })} className={inputClass} data-testid="select-payout-merchant"><option value="">Seleccionar comerciante</option>{(summary?.merchants ?? []).map((merchant) => <option key={merchant.merchantId} value={merchant.merchantId}>{merchant.merchantName} · pendiente {usd(merchant.outstandingPayoutUsd)}</option>)}</select></label>
            {selectedMerchant && <div className="flex items-center justify-between rounded-lg border border-[#e5d8bd] bg-muted/40 px-3 py-2.5"><span className="text-[11px] font-semibold text-[#74633f]">Saldo pendiente histórico</span><span className="text-right font-mono text-sm font-medium tabular-nums text-[#855c24]">{usd(selectedMerchant.outstandingPayoutUsd)}<span className="mt-0.5 block text-[10px] font-sans font-medium">{bs(selectedMerchant.outstandingPayoutBs)}</span></span></div>}
            <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-3">
              <label><span className={fieldLabel}>Monto</span><input required type="number" min="0.01" step="0.01" value={payout.amount} onChange={(event) => setPayout({ ...payout, amount: event.target.value })} placeholder="0.00" className={`${inputClass} font-mono tabular-nums`} data-testid="input-payout-amount" /></label>
              <label><span className={fieldLabel}>Moneda</span><select value={payout.currency} onChange={(event) => setPayout({ ...payout, currency: event.target.value as GlobalMerchantPayoutInput['currency'] })} className={inputClass} data-testid="select-payout-currency"><option value="USD">USD</option><option value="Bs">Bolívares</option></select></label>
            </div>
            <label className="block"><span className={fieldLabel}>Método de pago</span><select value={payout.method} onChange={(event) => setPayout({ ...payout, method: event.target.value as GlobalMerchantPayoutInput['method'] })} className={inputClass} data-testid="select-payout-method">{METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}</select></label>
            <label className="block"><span className={fieldLabel}>Referencia</span><input required minLength={3} maxLength={120} value={payout.reference} onChange={(event) => setPayout({ ...payout, reference: event.target.value })} placeholder="Código de operación o comprobante" className={inputClass} data-testid="input-payout-reference" /></label>
            <label className="block"><span className={fieldLabel}>Nota <span className="normal-case tracking-normal">(opcional)</span></span><textarea maxLength={500} rows={3} value={payout.note} onChange={(event) => setPayout({ ...payout, note: event.target.value })} placeholder="Detalle de conciliación" className={`${inputClass} h-auto resize-y py-2.5`} data-testid="input-payout-note" /></label>
            {createPayout.isError && <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="error-payout-submit">{errorText(createPayout.error)}</p>}
            <div className="flex flex-col-reverse gap-2 border-t border-[#eceae1] pt-4 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setPayoutOpen(false)} disabled={createPayout.isPending} className="h-10 rounded-lg border border-input px-4 text-sm font-semibold text-[#59675f] hover:bg-[#f5f3eb] disabled:opacity-50" data-testid="button-cancel-payout">Cancelar</button>
              <button type="submit" disabled={createPayout.isPending || !payout.merchantId} className="flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50" data-testid="button-submit-payout"><Wallet className="h-4 w-4" />{createPayout.isPending ? 'Registrando…' : 'Confirmar pago'}</button>
            </div>
          </form>
        </section>
      </div>}
    </main>
  );
}

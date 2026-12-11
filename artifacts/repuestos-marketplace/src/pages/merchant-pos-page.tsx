import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetMerchantPosReportQueryKey,
  getGetMerchantPosSaleQueryKey,
  getGetMerchantLedgerSummaryQueryKey,
  getGetCurrentUserQueryKey,
  getListMerchantCashbookEntriesQueryKey,
  getListMerchantInventoryAlertsQueryKey,
  getListMerchantInventoryMovementsQueryKey,
  getListMerchantPosSalesQueryKey,
  getListMerchantCustomersQueryKey,
  getListMerchantProductVariantsQueryKey,
  getListProductsQueryKey,
  useAddMerchantPosSalePayment,
  useCreateMerchantCashbookEntry,
  useCreateMerchantPosSale,
  useExportMerchantPosReportCsv,
  useGetMerchantPosReport,
  useGetMerchantPosSale,
  useListMerchantCashbookEntries,
  useListMerchantCustomers,
  useListMerchantPosSales,
  useListMerchantProductVariants,
  useGetCurrentUser,
  useListProducts,
  type MerchantPosSale,
  type Product,
} from '@workspace/api-client-react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  CalendarDays,
  Check,
  CircleDollarSign,
  ClipboardList,
  Download,
  FileText,
  History,
  Minus,
  Plus,
  Printer,
  Package,
  Search,
  ShoppingBag,
  Trash2,
  Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

type Section = 'counter' | 'sales' | 'cashbook';
type Notice = { tone: 'success' | 'error'; text: string };
type CartLine = { product: Product; variantId?: string; variantSku?: string; quantity: number; price: number; stock: number };
type PaymentLine = { amount: string; currency: 'USD' | 'Bs'; method: string; note: string };
type IdempotencySlot = { fingerprint: string; key: string } | null;

const today = () => new Date().toLocaleDateString('en-CA');
const usd = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value || 0);
const bs = (value: number) => `Bs ${new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0)}`;
const dateTime = (value: string) => new Date(value).toLocaleString('es-VE', { dateStyle: 'medium', timeStyle: 'short' });
const inputClass = 'h-10 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground outline-none transition focus:border-accent focus:ring-2 focus:ring-ring/20';
const labelClass = 'grid gap-1.5 text-[11px] font-medium uppercase tracking-[.08em] text-[#64716c]';
const methodLabels: Record<string, string> = {
  cash_usd: 'Efectivo USD', cash_bs: 'Efectivo Bs', mobile_payment: 'Pago móvil',
  bank_transfer: 'Transferencia', zelle: 'Zelle', binance_usdt: 'Binance / USDT', pos: 'Punto de venta', other: 'Otro',
};
const statusText: Record<string, string> = { paid: 'Pagada', partial: 'Abono', unpaid: 'Pendiente', void: 'Anulada' };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'No se pudo completar. Revisa la conexión e intenta de nuevo.';
function idempotencyKey(slot: React.MutableRefObject<IdempotencySlot>, fingerprint: string) {
  if (!slot.current || slot.current.fingerprint !== fingerprint) {
    slot.current = { fingerprint, key: crypto.randomUUID() };
  }
  return slot.current.key;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className={labelClass}>{label}{children}</label>;
}

function Metric({ label, value, detail, tone = 'plain' }: { label: string; value: string; detail: string; tone?: 'plain' | 'gold' | 'red' }) {
  return <div className={`rounded-xl border p-4 ${tone === 'gold' ? 'border-[#d8c18e] bg-[#f4ead0]' : tone === 'red' ? 'border-[#e8c6bb] bg-destructive/10' : 'border-card-border bg-card'}`}>
    <p className="text-xs font-medium text-[#68736e]">{label}</p>
    <p className="mt-2 font-mono text-[22px] font-medium tracking-tight text-foreground tabular-nums">{value}</p>
    <p className="mt-1 text-xs text-[#728078]">{detail}</p>
  </div>;
}

function ProductThumbnail({ src, name, sku, className = '' }: { src: string | null; name: string; sku: string; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  useEffect(() => setFailedSrc(null), [src]);
  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt={`Foto de ${name}`}
        loading="lazy"
        decoding="async"
        onError={() => setFailedSrc(src)}
        className={`shrink-0 rounded-lg object-cover ${className}`}
      />
    );
  }
  return (
    <div
      className={`flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg bg-[#e8e9df] text-[#68776e] ${className}`}
      role="img"
      aria-label={`Sin foto disponible para ${name}`}
      title={`${sku} · Sin fotografía`}
    >
      <Package className="h-4 w-4" aria-hidden="true" />
      <span className="text-[8px]">Sin foto</span>
    </div>
  );
}

export default function MerchantPosPage() {
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>('counter');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [productSearch, setProductSearch] = useState('');
  const [salesSearch, setSalesSearch] = useState('');
  const [cashPage, setCashPage] = useState(1);
  const [salesPage, setSalesPage] = useState(1);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [chosenProductId, setChosenProductId] = useState('');
  const [chosenVariantId, setChosenVariantId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [saleNotes, setSaleNotes] = useState('');
  const [initialPayments, setInitialPayments] = useState<PaymentLine[]>([{ amount: '', currency: 'USD', method: 'cash_usd', note: '' }]);
  const [discountPercent, setDiscountPercent] = useState('0');
  const [selectedSaleId, setSelectedSaleId] = useState('');
  const [range, setRange] = useState({ startDate: today(), endDate: today() });
  const [cashForm, setCashForm] = useState({ entryType: 'expense' as 'expense' | 'cash_in' | 'cash_out', amount: '', currency: 'USD' as 'USD' | 'Bs', method: 'cash_usd', note: '' });
  const [cashFormOpen, setCashFormOpen] = useState(false);
  const [printMode, setPrintMode] = useState<'receipt' | 'delivery'>('receipt');
  const saleIdempotency = useRef<IdempotencySlot>(null);
  const cashIdempotency = useRef<IdempotencySlot>(null);

  const currentUserQuery = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: false },
  });
  const productParams = useMemo(() => ({
    merchantId: currentUserQuery.data?.merchantId ?? undefined,
    page: 1,
    pageSize: 50,
    search: productSearch.trim() || undefined,
  }), [currentUserQuery.data?.merchantId, productSearch]);
  const saleParams = useMemo(() => ({ page: salesPage, pageSize: 20, search: salesSearch.trim() || undefined, startDate: range.startDate || undefined, endDate: range.endDate || undefined }), [salesPage, salesSearch, range.startDate, range.endDate]);
  const cashParams = useMemo(() => ({ page: cashPage, pageSize: 20, startDate: range.startDate || undefined, endDate: range.endDate || undefined }), [cashPage, range.startDate, range.endDate]);
  const productsQuery = useListProducts(productParams, {
    query: {
      enabled: Boolean(productParams.merchantId),
      queryKey: getListProductsQueryKey(productParams),
    },
  });
  const customersQuery = useListMerchantCustomers({ query: { queryKey: getListMerchantCustomersQueryKey() } });
  const variantsQuery = useListMerchantProductVariants(chosenProductId, {
    query: { enabled: Boolean(chosenProductId), queryKey: getListMerchantProductVariantsQueryKey(chosenProductId) },
  });
  const salesQuery = useListMerchantPosSales(saleParams, { query: { queryKey: getListMerchantPosSalesQueryKey(saleParams) } });
  const saleDetailQuery = useGetMerchantPosSale(selectedSaleId, {
    query: { enabled: Boolean(selectedSaleId), queryKey: getGetMerchantPosSaleQueryKey(selectedSaleId) },
  });
  const cashbookQuery = useListMerchantCashbookEntries(cashParams, { query: { queryKey: getListMerchantCashbookEntriesQueryKey(cashParams) } });
  const reportQuery = useGetMerchantPosReport(range, { query: { queryKey: getGetMerchantPosReportQueryKey(range) } });
  const exportQuery = useExportMerchantPosReportCsv(range, {
    query: { enabled: false, queryKey: ['merchant-pos-report-csv', range] },
  });
  const createSale = useCreateMerchantPosSale();
  const createCashEntry = useCreateMerchantCashbookEntry();

  const products = productsQuery.data?.items ?? [];
  const variants = variantsQuery.data ?? [];
  const selectedProduct = products.find((product) => product.id === chosenProductId);
  const selectedVariant = variants.find((variant) => variant.id === chosenVariantId);
  const total = Number(cart.reduce((sum, line) => sum + line.price * line.quantity, 0).toFixed(2));
  const discountValue = Number(discountPercent);
  const discountUsd = Number((total * (Number.isFinite(discountValue) ? discountValue : 0) / 100).toFixed(2));
  const discountedTotal = Number((total - discountUsd).toFixed(2));
  const selectedSale = saleDetailQuery.data;
  const report = reportQuery.data;
  const cashbook = cashbookQuery.data;

  const announce = (tone: Notice['tone'], text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice(null), 5000);
  };
  const invalidatePos = () => {
    queryClient.invalidateQueries({ queryKey: getListMerchantPosSalesQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListMerchantCashbookEntriesQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetMerchantPosReportQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListMerchantInventoryAlertsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListMerchantInventoryMovementsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetMerchantLedgerSummaryQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListMerchantCustomersQueryKey() });
    if (chosenProductId) {
      queryClient.invalidateQueries({ queryKey: getListMerchantProductVariantsQueryKey(chosenProductId) });
    }
  };
  const addLine = () => {
    if (!selectedProduct) return;
    const variant = variants.find((item) => item.id === chosenVariantId);
    const stock = variant?.stock ?? selectedProduct.stock;
    const price = variant?.priceUsd ?? selectedProduct.priceUsd;
    const existing = cart.find((line) => line.product.id === selectedProduct.id && line.variantId === variant?.id);
    if (stock < (existing?.quantity ?? 0) + 1) {
      announce('error', `Stock insuficiente para ${variant?.sku ?? selectedProduct.sku}. Disponible: ${stock}.`);
      return;
    }
    setCart((current) => {
      const found = current.find((line) => line.product.id === selectedProduct.id && line.variantId === variant?.id);
      if (found) return current.map((line) => line === found ? { ...line, quantity: line.quantity + 1 } : line);
      return [...current, { product: selectedProduct, variantId: variant?.id, variantSku: variant?.sku, quantity: 1, price, stock }];
    });
  };
  const changeQuantity = (index: number, delta: number) => setCart((current) => current.flatMap((line, lineIndex) => {
    if (index !== lineIndex) return [line];
    const next = line.quantity + delta;
    if (next < 1) return [];
    if (next > line.stock) {
      announce('error', `Stock insuficiente para ${line.variantSku ?? line.product.sku}. Disponible: ${line.stock}.`);
      return [line];
    }
    return [{ ...line, quantity: next }];
  }));
  const paymentError = (line: PaymentLine, maximum?: number) => {
    const amount = Number(line.amount);
    if (line.amount && (!Number.isFinite(amount) || amount <= 0)) return 'El monto debe ser mayor que cero.';
    if (maximum !== undefined && line.currency === 'USD' && amount > maximum + 0.005) return `El abono supera el saldo pendiente de ${usd(maximum)}.`;
    if (line.currency === 'Bs' && line.method === 'cash_usd') return 'El método no coincide: selecciona efectivo Bs o un medio electrónico.';
    if (line.currency === 'USD' && line.method === 'cash_bs') return 'El método no coincide: selecciona efectivo USD o un medio electrónico.';
    return '';
  };
  const submitSale = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!cart.length) { announce('error', 'Agrega al menos un repuesto antes de registrar la venta.'); return; }
    const stockIssue = cart.find((line) => line.quantity > line.stock);
    if (stockIssue) { announce('error', `Stock insuficiente para ${stockIssue.variantSku ?? stockIssue.product.sku}.`); return; }
    if (!Number.isFinite(discountValue) || discountValue < 0 || discountValue > 100 || discountedTotal <= 0) {
      announce('error', 'El descuento debe estar entre 0 % y menos del total de la venta.'); return;
    }
    const activePayments = initialPayments.filter((payment) => payment.amount.trim());
    const payError = initialPayments.map((payment) => paymentError(payment)).find(Boolean);
    if (payError) { announce('error', payError); return; }
    if (activePayments.length > 5) { announce('error', 'Puedes registrar hasta cinco métodos de pago por venta.'); return; }
    const data = {
      ...(customerId ? { customerId } : {}),
      ...(customerName.trim() ? { customerName: customerName.trim() } : {}),
      ...(customerPhone.trim() ? { customerPhone: customerPhone.trim() } : {}),
      ...(saleNotes.trim() ? { notes: saleNotes.trim() } : {}),
      ...(discountValue > 0 ? { discountPercent: discountValue } : {}),
      items: cart.map((line) => ({ productId: line.product.id, ...(line.variantId ? { variantId: line.variantId } : {}), quantity: line.quantity })),
      ...(activePayments.length ? { payments: activePayments.map((payment) => ({ amount: Number(payment.amount), currency: payment.currency, method: payment.method as 'cash_usd' | 'cash_bs' | 'mobile_payment' | 'bank_transfer' | 'zelle' | 'binance_usdt' | 'pos' | 'other', ...(payment.note.trim() ? { note: payment.note.trim() } : {}) })) } : {}),
    };
    const request = { ...data, idempotencyKey: idempotencyKey(saleIdempotency, JSON.stringify(data)) };
    createSale.mutate({ data: request }, {
      onSuccess: (sale) => {
        saleIdempotency.current = null;
        invalidatePos();
        setCart([]); setCustomerId(''); setCustomerName(''); setCustomerPhone(''); setSaleNotes(''); setDiscountPercent('0');
        setInitialPayments([{ amount: '', currency: 'USD', method: 'cash_usd', note: '' }]);
        setSelectedSaleId(sale.id); setSection('sales');
        announce('success', `Venta ${sale.saleNumber} registrada. Inventario y caja actualizados.`);
      },
      onError: (error) => announce('error', errorText(error)),
    });
  };
  const submitCashEntry = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const amount = Number(cashForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) { announce('error', 'El monto debe ser mayor que cero.'); return; }
    if (cashForm.note.trim().length < 3) { announce('error', 'Describe el movimiento con al menos 3 caracteres.'); return; }
    const entryData = { entryType: cashForm.entryType, amount, currency: cashForm.currency, method: cashForm.method as 'cash_usd' | 'cash_bs' | 'mobile_payment' | 'bank_transfer' | 'zelle' | 'binance_usdt' | 'pos' | 'other', note: cashForm.note.trim() };
    createCashEntry.mutate({ data: { ...entryData, idempotencyKey: idempotencyKey(cashIdempotency, JSON.stringify(entryData)) } }, {
      onSuccess: () => {
        cashIdempotency.current = null;
        invalidatePos();
        setCashFormOpen(false); setCashForm({ entryType: 'expense', amount: '', currency: 'USD', method: 'cash_usd', note: '' });
        announce('success', 'Movimiento asentado en caja.');
      },
      onError: (error) => announce('error', errorText(error)),
    });
  };
  const print = (mode: 'receipt' | 'delivery' = 'receipt') => {
    setPrintMode(mode);
    window.requestAnimationFrame(() => {
      window.print();
      setPrintMode('receipt');
    });
  };
  const download = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportCsv = async () => {
    try {
      const result = await exportQuery.refetch();
      if (!result.data) return;
      const blob = new Blob([result.data], { type: 'text/csv;charset=utf-8' });
      download(blob, `ruta44-reporte-${range.startDate}-${range.endDate}.csv`);
    } catch (error) { announce('error', errorText(error)); }
  };
  const exportXlsx = async () => {
    if (!report) return;
    try {
      const { default: ExcelJS } = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Ruta 44';
      workbook.created = new Date();
      const summary = workbook.addWorksheet('Resumen');
      summary.columns = [{ width: 28 }, { width: 22 }];
      summary.addRows([
        ['Ruta 44 · Reporte financiero local'],
        ['Desde', report.startDate],
        ['Hasta', report.endDate],
        ['Ventas web USD', report.webSalesUsd],
        ['Ventas mostrador USD', report.counterSalesUsd],
        ['Ventas totales USD', report.totalSalesUsd],
        ['Utilidad bruta USD', report.grossProfitUsd],
        ['Gastos USD', report.expensesUsd],
        ['Entradas de caja USD', report.cashInUsd],
        ['Salidas de caja USD', report.cashOutUsd],
        ['Neto de caja USD', report.netCashUsd],
      ]);
      summary.getRow(1).font = { bold: true, size: 14 };
      const daily = workbook.addWorksheet('Detalle diario');
      daily.columns = [
        { header: 'Fecha', key: 'date', width: 16 },
        { header: 'Ventas web USD', key: 'webSalesUsd', width: 20 },
        { header: 'Ventas mostrador USD', key: 'counterSalesUsd', width: 24 },
        { header: 'Gastos USD', key: 'expensesUsd', width: 16 },
        { header: 'Neto de caja USD', key: 'netCashUsd', width: 20 },
      ];
      daily.addRows(report.daily);
      daily.getRow(1).font = { bold: true };
      const productSheet = workbook.addWorksheet('Productos');
      productSheet.columns = [
        { header: 'Producto', key: 'productName', width: 36 },
        { header: 'SKU', key: 'sku', width: 18 },
        { header: 'Unidades', key: 'quantity', width: 12 },
        { header: 'Ventas web USD', key: 'webSalesUsd', width: 18 },
        { header: 'Mostrador USD', key: 'counterSalesUsd', width: 18 },
        { header: 'Ventas totales USD', key: 'totalSalesUsd', width: 20 },
        { header: 'Utilidad bruta USD', key: 'grossProfitUsd', width: 20 },
      ];
      productSheet.addRows(report.products);
      productSheet.getRow(1).font = { bold: true };
      const buffer = await workbook.xlsx.writeBuffer();
      download(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `ruta44-reporte-${range.startDate}-${range.endDate}.xlsx`);
    } catch (error) { announce('error', errorText(error)); }
  };
  const exportPdf = async () => {
    if (!report) return;
    try {
      const { jsPDF } = await import('jspdf');
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(18);
      pdf.text('RUTA 44 · REPORTE FINANCIERO', 14, 18);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(10);
      pdf.text(`Período: ${report.startDate} — ${report.endDate}`, 14, 25);
      const metrics = [
        `Ventas web: ${usd(report.webSalesUsd)}`,
        `Mostrador: ${usd(report.counterSalesUsd)}`,
        `Ventas totales: ${usd(report.totalSalesUsd)}`,
        `Utilidad bruta: ${usd(report.grossProfitUsd)}`,
        `Gastos: ${usd(report.expensesUsd)}`,
        `Neto en caja: ${usd(report.netCashUsd)}`,
      ];
      pdf.setFontSize(11);
      metrics.forEach((metric, index) => {
        const column = index % 3;
        const row = Math.floor(index / 3);
        pdf.text(metric, 14 + column * 90, 37 + row * 8);
      });
      let y = 61;
      pdf.setFont('helvetica', 'bold');
      pdf.text('Fecha', 14, y);
      pdf.text('Ventas web', 62, y);
      pdf.text('Mostrador', 112, y);
      pdf.text('Gastos', 162, y);
      pdf.text('Neto caja', 212, y);
      pdf.setFont('helvetica', 'normal');
      for (const day of report.daily) {
        y += 7;
        if (y > 190) {
          pdf.addPage();
          y = 18;
        }
        pdf.text(day.date, 14, y);
        pdf.text(usd(day.webSalesUsd), 62, y);
        pdf.text(usd(day.counterSalesUsd), 112, y);
        pdf.text(usd(day.expensesUsd), 162, y);
        pdf.text(usd(day.netCashUsd), 212, y);
      }
      pdf.addPage();
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(14);
      pdf.text('PRODUCTOS VENDIDOS', 14, 18);
      pdf.setFontSize(9);
      pdf.text('Producto', 14, 27);
      pdf.text('SKU', 94, 27);
      pdf.text('Unidades', 126, 27);
      pdf.text('Ventas web', 150, 27);
      pdf.text('Mostrador', 187, 27);
      pdf.text('Utilidad', 225, 27);
      pdf.setFont('helvetica', 'normal');
      y = 27;
      for (const product of report.products) {
        y += 7;
        if (y > 190) {
          pdf.addPage();
          y = 18;
        }
        pdf.text(pdf.splitTextToSize(product.productName, 72)[0] ?? '', 14, y);
        pdf.text(pdf.splitTextToSize(product.sku, 28)[0] ?? '', 94, y);
        pdf.text(String(product.quantity), 126, y);
        pdf.text(usd(product.webSalesUsd), 150, y);
        pdf.text(usd(product.counterSalesUsd), 187, y);
        pdf.text(usd(product.grossProfitUsd), 225, y);
      }
      pdf.save(`ruta44-reporte-${range.startDate}-${range.endDate}.pdf`);
    } catch (error) { announce('error', errorText(error)); }
  };

  return <main className="route-enter min-h-[100dvh] bg-background text-foreground" data-print-mode={printMode}>
    <div className="mx-auto max-w-[1500px] px-4 pb-12 pt-5 sm:px-6 lg:px-9 lg:pt-8">
      <header className="flex flex-col justify-between gap-5 border-b border-border pb-6 md:flex-row md:items-end">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-accent">
            <span className="grid h-5 w-5 place-items-center rounded bg-primary text-[9px] text-secondary">R</span> RUTA 44 <span className="text-muted-foreground">/ MOSTRADOR</span>
          </div>
          <h1 className="mt-3 font-display text-[34px] font-medium leading-none tracking-[-.055em] sm:text-[42px]">Punto de venta</h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">Vende, cobra y cierra caja con números que cuadran.</p>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-[#e9dfc5] text-[#775923]"><CalendarDays className="h-4 w-4" /></span>
          <div><p className="text-xs font-medium text-[#7d877f]">Jornada local</p><p className="mt-0.5 font-mono text-sm font-medium">{new Date().toLocaleDateString('es-VE', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}</p></div>
        </div>
      </header>

      {notice && <div role="status" data-testid="status-pos-notice" className={`mt-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${notice.tone === 'success' ? 'border-emerald-700/25 bg-emerald-700/10 text-emerald-800 dark:text-emerald-300' : 'border-destructive/25 bg-destructive/10 text-destructive'}`}><span>{notice.text}</span><button className="font-mono text-xs underline" onClick={() => setNotice(null)} data-testid="button-dismiss-notice">Cerrar</button></div>}

      <nav className="mt-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="Secciones de punto de venta">
        {([
          ['counter', ShoppingBag, 'Nueva venta'],
          ['sales', History, 'Ventas y recibos'],
          ['cashbook', Wallet, 'Caja y reportes'],
        ] as const).map(([key, Icon, title]) => <button key={key} onClick={() => setSection(key)} className={`relative flex shrink-0 items-center gap-2 px-4 py-3 text-sm font-medium transition-colors ${section === key ? 'text-foreground' : 'text-[#77817b] hover:text-foreground'}`} aria-current={section === key ? 'page' : undefined} data-testid={`tab-pos-${key}`}>
          <Icon className="h-4 w-4" />{title}{section === key && <span className="absolute inset-x-3 bottom-0 h-[2px] bg-[#b48732]" />}
        </button>)}
      </nav>

      {section === 'counter' && <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(360px,.78fr)]">
        <section className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex flex-col justify-between gap-3 border-b border-[#e4e2d8] px-5 py-4 sm:flex-row sm:items-center">
            <div><h2 className="font-display text-xl font-medium">Catálogo de mostrador</h2><p className="mt-0.5 text-xs text-[#78837c]">{productsQuery.data?.total ?? 0} productos · solo existencias disponibles</p></div>
            <div className="relative w-full sm:max-w-xs"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#92988e]" /><input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} className={`${inputClass} pl-9`} placeholder="Buscar repuesto o SKU" aria-label="Buscar productos" data-testid="input-pos-product-search" /></div>
          </div>
          {productsQuery.isLoading ? <div className="grid gap-2 p-4">{[0,1,2,3].map((item) => <div key={item} className="h-[66px] rounded-lg bg-[#efeee7]" />)}</div> :
            productsQuery.isError ? <div className="p-8 text-center"><AlertCircle className="mx-auto h-6 w-6 text-destructive" /><p className="mt-2 text-sm font-semibold">No cargó el catálogo</p><Button variant="outline" className="mt-3" onClick={() => productsQuery.refetch()}>Reintentar</Button></div> :
              products.length ? <div className="divide-y divide-[#eeece3]">
                {products.map((product) => <button key={product.id} onClick={() => { setChosenProductId(product.id); setChosenVariantId(''); }} className={`flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-[#f7f5ed] ${chosenProductId === product.id ? 'bg-[#f7f3e7]' : ''}`} data-testid={`button-select-product-${product.id}`}>
                  <ProductThumbnail src={product.imageUrl} name={product.name} sku={product.sku} className="h-10 w-10" />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{product.name}</p><p className="mt-0.5 truncate font-mono text-[10px] text-[#829087]">{product.sku} <span className="font-sans">· {product.category}</span></p></div>
                  <div className="text-right"><p className="font-mono text-sm font-medium tabular-nums">{usd(product.priceUsd)}</p><p className={`mt-0.5 text-[10px] ${product.stock < 1 ? 'text-destructive' : 'text-[#7f8981]'}`}>{product.stock} disp.</p></div>
                  <Plus className="ml-1 h-4 w-4 shrink-0 text-accent" />
                </button>)}
              </div> : <div className="px-5 py-12 text-center"><ShoppingBag className="mx-auto h-7 w-7 text-[#aeb2a5]" /><p className="mt-3 font-semibold">{productSearch ? 'No hay coincidencias' : 'Sin productos para vender'}</p><p className="mt-1 text-xs text-[#77817b]">Revisa el inventario en tu espacio ERP.</p></div>}
          {selectedProduct && <div className="border-t border-[#e4e2d8] bg-muted/40 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <ProductThumbnail src={selectedProduct.imageUrl} name={selectedProduct.name} sku={selectedProduct.sku} className="h-12 w-12" />
                <div className="min-w-0"><p className="mb-1 text-xs font-medium text-[#7c877f]">Agregar selección</p><p className="truncate text-sm font-medium">{selectedProduct.name}</p></div>
              </div>
              {variantsQuery.isLoading ? <div className="h-10 w-full rounded-lg bg-[#e9e7de] sm:w-48" /> : variants.length > 0 ? <Field label="Variante / SKU"><select value={chosenVariantId} onChange={(event) => setChosenVariantId(event.target.value)} className={inputClass} data-testid="select-pos-variant"><option value="">Producto base · {selectedProduct.stock} disp.</option>{variants.filter((variant) => variant.isActive).map((variant) => <option key={variant.id} value={variant.id}>{variant.sku} · {variant.stock} disp. · {usd(variant.priceUsd)}</option>)}</select></Field> : null}
              <Button type="button" onClick={addLine} disabled={chosenVariantId ? (selectedVariant?.stock ?? 0) < 1 : selectedProduct.stock < 1} data-testid="button-add-to-cart"><Plus className="h-4 w-4" /> Agregar</Button>
            </div>
            {variantsQuery.isError && <p className="mt-2 text-xs text-destructive">No se pudieron cargar las variantes. Reintenta antes de agregar.</p>}
          </div>}
        </section>

        <section className="overflow-hidden rounded-xl border border-[#18363a] bg-card">
          <div className="flex items-center justify-between bg-primary px-5 py-4 text-primary-foreground">
            <div><p className="text-xs font-medium text-[#d6b766]">Venta de mostrador</p><h2 className="mt-1 font-display text-xl font-medium">Cuenta actual</h2></div>
            <span className="rounded-md border border-white/20 px-2 py-1 font-mono text-[10px] text-[#e0e4d8]">{cart.reduce((sum, line) => sum + line.quantity, 0)} uds.</span>
          </div>
          <form onSubmit={submitSale}>
            <div className="max-h-[250px] min-h-[116px] divide-y divide-[#eeece3] overflow-y-auto">
              {!cart.length ? <div className="grid min-h-[116px] place-items-center px-6 text-center"><div><ShoppingBag className="mx-auto h-6 w-6 text-[#b5b9ad]" /><p className="mt-2 text-xs text-muted-foreground">Selecciona un repuesto para empezar.</p></div></div> :
                cart.map((line, index) => <div key={`${line.product.id}-${line.variantId ?? 'base'}`} className="flex items-center gap-2 px-4 py-3" data-testid={`row-cart-item-${line.product.id}`}>
                  <ProductThumbnail src={line.product.imageUrl} name={line.product.name} sku={line.variantSku ?? line.product.sku} className="h-9 w-9" />
                  <div className="min-w-0 flex-1"><p className="truncate text-xs font-medium">{line.product.name}</p><p className="mt-0.5 font-mono text-[9px] text-[#849087]">{line.variantSku ?? line.product.sku} · {usd(line.price)}</p></div>
                  <div className="flex items-center gap-1 rounded-md border border-[#e0dfd5] p-0.5"><button type="button" aria-label="Reducir cantidad" onClick={() => changeQuantity(index, -1)} className="grid h-6 w-6 place-items-center rounded hover:bg-[#efeee7]" data-testid={`button-cart-minus-${index}`}><Minus className="h-3 w-3" /></button><span className="w-5 text-center font-mono text-xs tabular-nums">{line.quantity}</span><button type="button" aria-label="Aumentar cantidad" onClick={() => changeQuantity(index, 1)} className="grid h-6 w-6 place-items-center rounded hover:bg-[#efeee7]" data-testid={`button-cart-plus-${index}`}><Plus className="h-3 w-3" /></button></div>
                  <span className="w-[74px] text-right font-mono text-xs font-medium tabular-nums">{usd(line.price * line.quantity)}</span>
                  <button type="button" aria-label={`Quitar ${line.product.name}`} onClick={() => setCart((current) => current.filter((_, itemIndex) => index !== itemIndex))} className="rounded p-1 text-[#9b6c60] hover:bg-destructive/10" data-testid={`button-remove-cart-${index}`}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>)}
            </div>
            <div className="grid gap-3 border-t border-border p-4 sm:grid-cols-2">
              <Field label="Cliente registrado"><select value={customerId} onChange={(event) => {
                const id = event.target.value; setCustomerId(id);
                const customer = (customersQuery.data ?? []).find((item) => item.id === id);
                if (customer) { setCustomerName(customer.name); setCustomerPhone(customer.phone); }
                else { setCustomerName(''); setCustomerPhone(''); }
              }} className={inputClass} data-testid="select-pos-customer"><option value="">Venta sin asociar</option>{(customersQuery.data ?? []).map((customer) => <option key={customer.id} value={customer.id}>{customer.name}{customer.phone ? ` · ${customer.phone}` : ''}</option>)}</select></Field>
              <Field label="Nombre / teléfono (opcional)"><input value={customerId ? customerName : customerName} onChange={(event) => { setCustomerId(''); setCustomerName(event.target.value); }} placeholder="Nombre del cliente" className={inputClass} data-testid="input-pos-customer-name" /></Field>
              <Field label="Teléfono"><input value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} placeholder="0412…" className={inputClass} data-testid="input-pos-customer-phone" /></Field>
              <Field label="Nota de venta"><input value={saleNotes} onChange={(event) => setSaleNotes(event.target.value)} placeholder="Referencia o detalle" className={inputClass} data-testid="input-pos-sale-note" /></Field>
            </div>
            <div className="mx-4 border-t border-dashed border-border pt-3">
              <div className="mb-2 flex items-center justify-between"><p className="text-xs font-medium text-[#738078]">Pagos iniciales · opcionales</p>{initialPayments.length < 5 && <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => setInitialPayments((rows) => [...rows, { amount: '', currency: 'USD', method: 'cash_usd', note: '' }])} data-testid="button-add-pos-payment">Agregar método</button>}</div>
              <div className="space-y-2">
                {initialPayments.map((payment, index) => <div key={index} className="grid grid-cols-[1fr_90px_1fr_auto] gap-2">
                  <input type="number" min="0.01" step="0.01" value={payment.amount} onChange={(event) => setInitialPayments((rows) => rows.map((row, i) => i === index ? { ...row, amount: event.target.value } : row))} placeholder="Monto" className={inputClass} aria-label={`Monto del cobro ${index + 1}`} data-testid={index === 0 ? 'input-pos-initial-payment' : `input-pos-payment-${index}`} />
                  <select value={payment.currency} onChange={(event) => setInitialPayments((rows) => rows.map((row, i) => i === index ? { ...row, currency: event.target.value as 'USD' | 'Bs', method: event.target.value === 'Bs' ? 'cash_bs' : 'cash_usd' } : row))} className={inputClass} aria-label={`Moneda del cobro ${index + 1}`} data-testid={index === 0 ? 'select-pos-initial-currency' : `select-pos-payment-currency-${index}`}><option value="USD">USD</option><option value="Bs">Bs</option></select>
                  <select value={payment.method} onChange={(event) => setInitialPayments((rows) => rows.map((row, i) => i === index ? { ...row, method: event.target.value } : row))} className={inputClass} aria-label={`Método de pago ${index + 1}`} data-testid={index === 0 ? 'select-pos-initial-method' : `select-pos-payment-method-${index}`}>{Object.entries(methodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
                  {initialPayments.length > 1 && <button type="button" className="rounded px-2 text-[#9b6c60] hover:bg-destructive/10" aria-label={`Quitar cobro ${index + 1}`} onClick={() => setInitialPayments((rows) => rows.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" /></button>}
                  {paymentError(payment) && <p className="col-span-4 text-[11px] font-medium text-destructive" data-testid="status-pos-payment-validation">{paymentError(payment)}</p>}
                </div>)}
              </div>
            </div>
            <div className="mt-4 border-t border-[#e4e2d8] bg-muted/40 p-4">
              <div className="grid grid-cols-[1fr_110px] items-end gap-3"><div><p className="text-xs font-medium text-[#7d877e]">Total de la venta</p><p className="mt-1 font-mono text-[26px] font-medium tracking-tight tabular-nums">{usd(discountedTotal)}</p><p className="text-[10px] text-[#77827b]">Subtotal {usd(total)}{discountUsd > 0 ? ` · Descuento −${usd(discountUsd)}` : ''}</p></div><Field label="Descuento %"><input type="number" min="0" max="100" step="0.01" value={discountPercent} onChange={(event) => setDiscountPercent(event.target.value)} className={inputClass} data-testid="input-pos-discount-percent" /></Field></div>
              <Button className="mt-3 h-11 w-full" type="submit" disabled={createSale.isPending || !cart.length || initialPayments.some((payment) => Boolean(paymentError(payment)))} data-testid="button-submit-pos-sale">
                {createSale.isPending ? 'Registrando venta…' : <><Check className="h-4 w-4" /> Registrar venta</>}
              </Button>
            </div>
          </form>
        </section>
      </div>}

      {section === 'sales' && <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(350px,.78fr)]">
        <section className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex flex-col justify-between gap-3 border-b border-[#e4e2d8] px-5 py-4 sm:flex-row sm:items-center">
            <div><h2 className="font-display text-xl font-medium">Ventas recientes</h2><p className="mt-0.5 text-xs text-[#78837c]">Consulta detalle, pagos y recibos</p></div>
            <div className="grid gap-2 sm:max-w-[500px] sm:grid-cols-[1fr_1fr_1.3fr]">
              <Field label="Desde"><input type="date" value={range.startDate} onChange={(event) => { setRange((current) => ({ ...current, startDate: event.target.value })); setSalesPage(1); }} className={inputClass} data-testid="input-pos-sales-start-date" /></Field>
              <Field label="Hasta"><input type="date" value={range.endDate} onChange={(event) => { setRange((current) => ({ ...current, endDate: event.target.value })); setSalesPage(1); }} className={inputClass} data-testid="input-pos-sales-end-date" /></Field>
              <div className="relative self-end"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#92988e]" /><input value={salesSearch} onChange={(event) => { setSalesSearch(event.target.value); setSalesPage(1); }} className={`${inputClass} pl-9`} placeholder="N.º venta o cliente" aria-label="Buscar ventas" data-testid="input-pos-sales-search" /></div>
            </div>
          </div>
          {salesQuery.isLoading ? <div className="grid gap-2 p-4">{[0,1,2,3].map((item) => <div key={item} className="h-14 rounded-lg bg-[#efeee7]" />)}</div> :
            salesQuery.isError ? <QueryError label="No se pudo cargar el historial" retry={() => salesQuery.refetch()} /> :
              (salesQuery.data?.items ?? []).length ? <div className="divide-y divide-[#eeece3]">
                {(salesQuery.data?.items ?? []).map((sale) => <button key={sale.id} onClick={() => setSelectedSaleId(sale.id)} className={`grid w-full grid-cols-[1fr_auto] items-center gap-3 px-5 py-3 text-left transition hover:bg-[#f7f5ed] sm:grid-cols-[1fr_1fr_auto_auto] ${selectedSaleId === sale.id ? 'bg-[#f7f3e7]' : ''}`} data-testid={`button-open-sale-${sale.id}`}>
                  <div className="min-w-0"><p className="font-mono text-xs font-medium">{sale.saleNumber}</p><p className="mt-1 truncate text-xs text-[#718078]">{sale.customerName || 'Venta sin cliente'}</p></div>
                  <p className="hidden text-xs text-[#7b867e] sm:block">{dateTime(sale.createdAt)}</p>
                  <span className={`justify-self-start rounded-md px-2 py-1 text-xs font-medium ${sale.status === 'paid' ? 'bg-[#e5efe7] text-[#37654b]' : sale.status === 'void' ? 'bg-[#f8e5df] text-[#974a3b]' : 'bg-[#f3ead3] text-[#806125]'}`}>{statusText[sale.status] ?? sale.status}</span>
                  <p className="text-right font-mono text-sm font-medium tabular-nums">{usd(sale.totalUsd)}</p>
                </button>)}
              </div> : <div className="px-5 py-12 text-center"><History className="mx-auto h-7 w-7 text-[#aeb2a5]" /><p className="mt-3 font-semibold">Todavía no hay ventas en este rango</p><p className="mt-1 text-xs text-[#77817b]">Las ventas registradas aparecerán aquí con su recibo.</p></div>}
          <div className="flex items-center justify-between border-t border-[#e4e2d8] px-5 py-3 text-xs text-[#77817b]"><span>{salesQuery.data?.total ?? 0} registros</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={salesPage <= 1 || salesQuery.isFetching} onClick={() => setSalesPage((page) => Math.max(1, page - 1))} data-testid="button-sales-prev">Anterior</Button><Button variant="outline" size="sm" disabled={salesPage >= (salesQuery.data?.totalPages ?? 1) || salesQuery.isFetching} onClick={() => setSalesPage((page) => page + 1)} data-testid="button-sales-next">Siguiente</Button></div></div>
        </section>

        <section className="overflow-hidden rounded-xl border border-border bg-card">
          {selectedSale ? <Receipt sale={selectedSale} onPrint={print} printMode={printMode} /> : saleDetailQuery.isLoading ? <div className="grid gap-3 p-5"><div className="h-8 rounded bg-[#efeee7]" /><div className="h-36 rounded bg-[#efeee7]" /><div className="h-20 rounded bg-[#efeee7]" /></div> : saleDetailQuery.isError ? <QueryError label="No se pudo cargar el recibo" retry={() => saleDetailQuery.refetch()} /> : <div className="grid min-h-[360px] place-items-center px-6 text-center"><div><div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-[#e8e9df] text-[#63736a]"><FileText className="h-5 w-5" /></div><h3 className="mt-4 font-display text-lg font-medium">Recibo y cobros</h3><p className="mt-1 max-w-xs text-xs leading-5 text-[#77817b]">Elige una venta para imprimir el recibo, revisar pagos o cobrar un saldo.</p></div></div>}
        </section>
      </div>}

      {section === 'cashbook' && <div className="mt-5">
        <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <div><h2 className="font-display text-2xl font-medium">Caja y finanzas locales</h2><p className="mt-1 text-sm text-[#718078]">Cierre claro: lo vendido, lo cobrado y lo que salió.</p></div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Desde"><input type="date" value={range.startDate} onChange={(event) => { setRange((current) => ({ ...current, startDate: event.target.value })); setCashPage(1); }} className={`${inputClass} w-[145px]`} data-testid="input-pos-start-date" /></Field>
            <Field label="Hasta"><input type="date" value={range.endDate} onChange={(event) => { setRange((current) => ({ ...current, endDate: event.target.value })); setCashPage(1); }} className={`${inputClass} w-[145px]`} data-testid="input-pos-end-date" /></Field>
            <Button variant="outline" onClick={() => print()} data-testid="button-print-pos-report"><Printer className="h-4 w-4" /> Imprimir</Button>
            <Button variant="outline" onClick={exportCsv} disabled={exportQuery.isFetching} data-testid="button-export-pos-report"><Download className="h-4 w-4" /> {exportQuery.isFetching ? 'Preparando…' : 'CSV'}</Button>
            <Button variant="outline" onClick={exportXlsx} disabled={!report || reportQuery.isFetching} data-testid="button-export-pos-xlsx"><Download className="h-4 w-4" /> XLSX</Button>
            <Button variant="outline" onClick={exportPdf} disabled={!report || reportQuery.isFetching} data-testid="button-export-pos-pdf"><Download className="h-4 w-4" /> PDF</Button>
          </div>
        </div>
        {reportQuery.isLoading ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0,1,2,3].map((item) => <div key={item} className="h-28 rounded-xl bg-[#e4e3d9]" />)}</div> :
          reportQuery.isError ? <QueryError label="No se pudo cargar el reporte" retry={() => reportQuery.refetch()} /> :
            <div className="print-report">
              <div className="mb-3 hidden print:block"><p className="font-mono text-xs font-medium">RUTA 44 / CIERRE DE CAJA</p><p className="mt-1 text-sm">{range.startDate} — {range.endDate}</p></div>
              <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Metric label="Ventas de mostrador" value={usd(report?.counterSalesUsd ?? 0)} detail={`De ${usd(report?.totalSalesUsd ?? 0)} en ventas totales`} tone="gold" />
                <Metric label="Utilidad bruta" value={usd(report?.grossProfitUsd ?? 0)} detail="Ventas menos costo de repuestos" />
                <Metric label="Gastos registrados" value={usd(report?.expensesUsd ?? 0)} detail={`${usd(report?.cashOutUsd ?? 0)} de salida de caja`} tone="red" />
                <Metric label="Neto en caja" value={usd(report?.netCashUsd ?? 0)} detail={`Entradas ${usd(report?.cashInUsd ?? 0)} · Salidas ${usd(report?.cashOutUsd ?? 0)}`} tone="gold" />
              </section>
              <div className="mt-3 flex flex-wrap gap-x-8 gap-y-2 rounded-lg border border-card-border bg-card px-4 py-3 text-xs">
                <p className="text-[#78837c]">Venta total <strong className="ml-1 font-mono text-foreground">{usd(report?.totalSalesUsd ?? 0)}</strong></p>
                <p className="text-[#78837c]">Ventas web <strong className="ml-1 font-mono text-foreground">{usd(report?.webSalesUsd ?? 0)}</strong></p>
              </div>
              <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,.8fr)]">
                <section className="overflow-hidden rounded-xl border border-border bg-card">
                  <div className="flex items-center justify-between border-b border-[#e4e2d8] px-5 py-4"><div><h3 className="font-display text-lg font-medium">Ritmo diario</h3><p className="mt-0.5 text-xs text-[#78837c]">Resumen por fecha del período</p></div><ClipboardList className="h-4 w-4 text-accent" /></div>
                  {report?.daily.length ? <div className="divide-y divide-[#eeece3]">
                    {report.daily.map((day) => <div key={day.date} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-5 py-3 text-xs sm:grid-cols-[1fr_1fr_1fr_1fr]">
                      <p className="font-mono font-medium">{new Date(`${day.date}T12:00:00`).toLocaleDateString('es-VE', { day: '2-digit', month: 'short' })}</p>
                      <p className="hidden text-right text-[#748078] sm:block">Mostrador <span className="ml-1 font-mono font-medium text-foreground">{usd(day.counterSalesUsd)}</span></p>
                      <p className="hidden text-right text-[#748078] sm:block">Gastos <span className="ml-1 font-mono font-medium text-foreground">{usd(day.expensesUsd)}</span></p>
                      <p className="text-right font-mono font-medium tabular-nums">{usd(day.netCashUsd)}</p>
                    </div>)}
                  </div> : <div className="px-5 py-10 text-center text-sm text-[#77817b]">No hay movimientos diarios en este período.</div>}
                </section>
                <section className="overflow-hidden rounded-xl border border-border bg-card">
                  <div className="flex items-center justify-between border-b border-[#e4e2d8] px-5 py-4"><div><h3 className="font-display text-lg font-medium">Libro de caja</h3><p className="mt-0.5 text-xs text-[#78837c]">Ventas, cobros y movimientos manuales</p></div><Button size="sm" onClick={() => setCashFormOpen((open) => !open)} data-testid="button-toggle-cash-entry"><Plus className="h-4 w-4" /> Movimiento</Button></div>
                  {cashFormOpen && <form onSubmit={submitCashEntry} className="grid gap-3 border-b border-[#e4e2d8] bg-muted/40 p-4 sm:grid-cols-2">
                    <Field label="Tipo"><select value={cashForm.entryType} onChange={(event) => setCashForm({ ...cashForm, entryType: event.target.value as typeof cashForm.entryType })} className={inputClass} data-testid="select-cash-entry-type"><option value="expense">Gasto</option><option value="cash_in">Entrada</option><option value="cash_out">Salida</option></select></Field>
                    <Field label="Moneda"><select value={cashForm.currency} onChange={(event) => setCashForm({ ...cashForm, currency: event.target.value as 'USD' | 'Bs', method: event.target.value === 'Bs' ? 'cash_bs' : 'cash_usd' })} className={inputClass} data-testid="select-cash-entry-currency"><option value="USD">USD</option><option value="Bs">Bs</option></select></Field>
                    <Field label="Monto"><input type="number" min="0.01" step="0.01" required value={cashForm.amount} onChange={(event) => setCashForm({ ...cashForm, amount: event.target.value })} className={inputClass} placeholder="0.00" data-testid="input-cash-entry-amount" /></Field>
                    <Field label="Método"><select value={cashForm.method} onChange={(event) => setCashForm({ ...cashForm, method: event.target.value })} className={inputClass} data-testid="select-cash-entry-method">{Object.entries(methodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
                    <Field label="Concepto / nota"><input required minLength={3} maxLength={240} value={cashForm.note} onChange={(event) => setCashForm({ ...cashForm, note: event.target.value })} className={`${inputClass} sm:col-span-2`} placeholder="Ej. Compra de material de embalaje" data-testid="input-cash-entry-note" /></Field>
                    <div className="flex justify-end gap-2 sm:col-span-2"><Button type="button" variant="outline" onClick={() => setCashFormOpen(false)}>Cancelar</Button><Button type="submit" disabled={createCashEntry.isPending} data-testid="button-submit-cash-entry">{createCashEntry.isPending ? 'Guardando…' : 'Guardar movimiento'}</Button></div>
                  </form>}
                  {cashbookQuery.isLoading ? <div className="grid gap-2 p-4">{[0,1,2].map((item) => <div key={item} className="h-12 rounded-lg bg-[#efeee7]" />)}</div> :
                    cashbookQuery.isError ? <QueryError label="No se pudo cargar caja" retry={() => cashbookQuery.refetch()} /> :
                      (cashbook?.items ?? []).length ? <div className="divide-y divide-[#eeece3]">
                        {(cashbook?.items ?? []).map((entry) => <div key={entry.id} className="flex items-center gap-3 px-4 py-3" data-testid={`row-cashbook-entry-${entry.id}`}>
                          <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${entry.direction === 'in' ? 'bg-[#e5efe7] text-[#3c7252]' : 'bg-destructive/10 text-[#9a4e3e]'}`}>{entry.direction === 'in' ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}</span>
                          <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold">{entry.note || (entry.entryType === 'sale_payment' ? 'Cobro de venta' : entry.entryType)}</p><p className="mt-0.5 text-[10px] text-[#829087]">{dateTime(entry.createdAt)} · {methodLabels[entry.method] ?? entry.method}</p></div>
                          <p className={`text-right font-mono text-xs font-medium tabular-nums ${entry.direction === 'in' ? 'text-[#386b4c]' : 'text-[#9b4d3d]'}`}>{entry.direction === 'in' ? '+' : '−'}{entry.currency === 'USD' ? usd(entry.amountUsd) : bs(entry.amountBs)}<span className="block text-[9px] font-normal text-[#899189]">{entry.currency === 'Bs' ? usd(entry.amountUsd) : bs(entry.amountBs)}</span></p>
                        </div>)}
                      </div> : <div className="px-5 py-10 text-center"><Wallet className="mx-auto h-6 w-6 text-[#aeb2a5]" /><p className="mt-2 text-sm font-semibold">Caja sin movimientos</p><p className="mt-1 text-xs text-[#77817b]">Ajusta el período o registra una entrada o gasto.</p></div>}
                  <div className="flex items-center justify-between border-t border-[#e4e2d8] px-4 py-3 text-xs text-[#77817b]"><span>{cashbook?.total ?? 0} movimientos</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={cashPage <= 1 || cashbookQuery.isFetching} onClick={() => setCashPage((page) => Math.max(1, page - 1))} data-testid="button-cash-prev">Anterior</Button><Button variant="outline" size="sm" disabled={cashPage >= (cashbook?.totalPages ?? 1) || cashbookQuery.isFetching} onClick={() => setCashPage((page) => page + 1)} data-testid="button-cash-next">Siguiente</Button></div></div>
                </section>
              </div>
              <section className="mt-5 overflow-hidden rounded-xl border border-border bg-card" data-testid="section-pos-report-products">
                <div className="border-b border-[#e4e2d8] px-5 py-4"><h3 className="font-display text-lg font-medium">Productos vendidos</h3><p className="mt-0.5 text-xs text-[#78837c]">Unidades e ingresos del comercio en el período seleccionado</p></div>
                {report?.products.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs">
                  <thead className="bg-muted/40 text-[10px] uppercase tracking-wide text-[#78837c]"><tr><th className="px-5 py-3">Producto</th><th className="px-3 py-3">Unidades</th><th className="px-3 py-3 text-right">Web USD</th><th className="px-3 py-3 text-right">Mostrador USD</th><th className="px-5 py-3 text-right">Utilidad USD</th></tr></thead>
                  <tbody className="divide-y divide-[#eeece3]">{report.products.map((product) => <tr key={product.productId}><td className="px-5 py-3"><p className="font-medium">{product.productName}</p><p className="mt-0.5 font-mono text-[9px] text-[#829087]">{product.sku}</p></td><td className="px-3 py-3 font-mono">{product.quantity}</td><td className="px-3 py-3 text-right font-mono">{usd(product.webSalesUsd)}</td><td className="px-3 py-3 text-right font-mono">{usd(product.counterSalesUsd)}</td><td className="px-5 py-3 text-right font-mono">{usd(product.grossProfitUsd)}</td></tr>)}</tbody>
                </table></div> : <p className="px-5 py-8 text-center text-xs text-[#77817b]">No hay productos vendidos en este período.</p>}
              </section>
            </div>}
      </div>}
      <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-[10px] text-muted-foreground"><span className="font-mono font-medium uppercase tracking-[.12em]">Ruta 44 · operación local</span><span>Importes de venta expresados en USD; caja conserva moneda y tasa de cada movimiento.</span></footer>
    </div>
    <style>{`@media print { body * { visibility: hidden !important; } .receipt-content, .receipt-content *,.print-report,.print-report * { visibility: visible !important; } .receipt-content,.print-report { position: absolute; inset: 0; width: 100%; border: 0 !important; background: #fff !important; } .receipt-content button,.receipt-content form,.receipt-content a { display: none !important; } .receipt-content[data-print-mode="delivery"] .receipt-pricing,.receipt-content[data-print-mode="delivery"] .receipt-payments { display: none !important; } }`}</style>
  </main>;
}

function QueryError({ label, retry }: { label: string; retry: () => void }) {
  return <div className="p-8 text-center"><AlertCircle className="mx-auto h-6 w-6 text-destructive" /><p className="mt-2 text-sm font-semibold">{label}</p><Button variant="outline" size="sm" className="mt-3" onClick={retry}>Reintentar</Button></div>;
}

function Receipt({ sale, onPrint, printMode }: { sale: MerchantPosSale; onPrint: (mode?: 'receipt' | 'delivery') => void; printMode: 'receipt' | 'delivery' }) {
  const [paymentLine, setPaymentLine] = useState<PaymentLine>({ amount: '', currency: 'USD', method: 'cash_usd', note: '' });
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const paymentIdempotency = useRef<IdempotencySlot>(null);
  const addPayment = useAddMerchantPosSalePayment();
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const amount = Number(paymentLine.amount);
    if (!Number.isFinite(amount) || amount <= 0) { setError('Indica un monto mayor que cero.'); return; }
    if (paymentLine.currency === 'USD' && amount > sale.balanceUsd + 0.005) { setError(`El abono supera el saldo de ${usd(sale.balanceUsd)}.`); return; }
    if (paymentLine.currency === 'USD' && paymentLine.method === 'cash_bs' || paymentLine.currency === 'Bs' && paymentLine.method === 'cash_usd') { setError('La moneda y el método de pago no coinciden.'); return; }
    setError('');
    const paymentData = { amount, currency: paymentLine.currency, method: paymentLine.method as 'cash_usd' | 'cash_bs' | 'mobile_payment' | 'bank_transfer' | 'zelle' | 'binance_usdt' | 'pos' | 'other', ...(paymentLine.note.trim() ? { note: paymentLine.note.trim() } : {}) };
    addPayment.mutate({ saleId: sale.id, data: { ...paymentData, idempotencyKey: idempotencyKey(paymentIdempotency, JSON.stringify({ saleId: sale.id, ...paymentData })) } }, {
      onSuccess: (updated) => {
        paymentIdempotency.current = null;
        queryClient.setQueryData(getGetMerchantPosSaleQueryKey(updated.id), updated);
        queryClient.invalidateQueries({ queryKey: getListMerchantPosSalesQueryKey() });
        queryClient.invalidateQueries({ queryKey: getListMerchantCashbookEntriesQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetMerchantPosReportQueryKey() });
        queryClient.invalidateQueries({ queryKey: getGetMerchantLedgerSummaryQueryKey() });
        queryClient.invalidateQueries({ queryKey: getListMerchantCustomersQueryKey() });
        setPaymentLine({ amount: '', currency: 'USD', method: 'cash_usd', note: '' });
      },
      onError: (mutationError) => setError(errorText(mutationError)),
    });
  };
  const cleanPhone = sale.customerPhone.replace(/\D/g, '');
  const shareText = encodeURIComponent(`Comprobante ${sale.saleNumber} · Total ${usd(sale.totalUsd)} · Saldo ${usd(sale.balanceUsd)}. Gracias por su compra.`);
  const shareUrl = cleanPhone.length >= 7 ? `https://wa.me/${cleanPhone.startsWith('58') ? cleanPhone : `58${cleanPhone.replace(/^0/, '')}`}?text=${shareText}` : null;
  return <div className="receipt-content" data-print-mode={printMode}>
    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#e4e2d8] px-5 py-4"><div><p className="text-xs font-medium text-accent">{printMode === 'delivery' ? 'Nota de entrega' : 'Comprobante de venta'}</p><h2 className="mt-1 font-display text-xl font-medium">{sale.saleNumber}</h2><p className="mt-1 text-xs text-[#78837c]">{dateTime(sale.createdAt)}</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => onPrint('receipt')} data-testid="button-print-receipt"><Printer className="h-4 w-4" /> Recibo</Button><Button variant="outline" size="sm" onClick={() => onPrint('delivery')} data-testid="button-print-delivery-note"><Printer className="h-4 w-4" /> Nota de entrega</Button>{shareUrl && <a href={shareUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-muted" data-testid="link-share-receipt-whatsapp">Compartir</a>}</div></div>
    <div className="space-y-2 border-b border-[#e4e2d8] px-5 py-4 text-xs"><div className="flex justify-between"><span className="text-[#7b867e]">Cliente</span><strong>{sale.customerName || 'Venta sin cliente'}</strong></div>{sale.customerPhone && <div className="flex justify-between"><span className="text-[#7b867e]">Teléfono</span><span>{sale.customerPhone}</span></div>}{sale.notes && <div className="flex justify-between gap-3"><span className="text-[#7b867e]">Nota</span><span className="text-right">{sale.notes}</span></div>}</div>
    <div className="border-b border-[#e4e2d8] px-5 py-4">
      <p className="mb-3 text-xs font-medium text-muted-foreground">Detalle</p>
      <div className="space-y-3">{sale.items.map((item) => <div key={item.id} className="flex justify-between gap-3 text-xs"><div><p className="font-semibold">{item.productName}</p><p className="mt-0.5 font-mono text-[9px] text-muted-foreground">{item.sku} · {item.quantity} × {usd(item.unitPriceUsd)}</p></div><p className="receipt-pricing font-mono font-medium tabular-nums">{usd(item.subtotalUsd)}</p></div>)}</div>
      <div className="receipt-pricing">{sale.discountUsd > 0 && <div className="mt-3 flex justify-between border-t border-dashed border-[#dddcd1] pt-3 text-xs"><span>Descuento</span><span className="font-mono">−{usd(sale.discountUsd)}</span></div>}
      <div className="mt-4 flex justify-between border-t border-dashed border-[#dddcd1] pt-3 text-sm font-medium"><span>Total</span><span className="font-mono">{usd(sale.totalUsd)}</span></div>
      <p className="mt-1 text-right font-mono text-[10px] text-[#7d877e]">Equivalente al registrar: {bs(sale.totalBs)} · Tasa {new Intl.NumberFormat('es-VE').format(sale.exchangeRate)}</p></div>
    </div>
    <div className="receipt-payments border-b border-[#e4e2d8] px-5 py-4">
      <div className="mb-3 flex items-center justify-between"><p className="text-xs font-medium text-muted-foreground">Pagos recibidos</p><span className={`rounded px-2 py-1 text-[9px] font-medium uppercase ${sale.status === 'paid' ? 'bg-[#e5efe7] text-[#37654b]' : 'bg-[#f3ead3] text-[#806125]'}`}>{statusText[sale.status]}</span></div>
      {sale.payments.length ? <div className="space-y-2">{sale.payments.map((item) => <div key={item.id} className="flex justify-between gap-3 text-xs"><span className="text-[#738078]">{methodLabels[item.method] ?? item.method} · {dateTime(item.createdAt)}</span><span className="font-mono font-medium">{item.currency === 'USD' ? usd(item.amountUsd) : bs(item.amountBs)}</span></div>)}</div> : <p className="text-xs text-[#899189]">Aún no hay pagos registrados.</p>}
      <div className="mt-3 flex justify-between border-t border-[#eeece3] pt-2 text-xs"><span className="text-[#77817b]">Saldo pendiente</span><strong className="font-mono text-[#9a4e3e]">{usd(sale.balanceUsd)}</strong></div>
    </div>
    {sale.balanceUsd > 0 && sale.status !== 'void' && <form onSubmit={submit} className="grid gap-3 bg-muted/40 p-4">
      <p className="text-xs font-medium text-[#738078]">Registrar abono</p>
      <div className="grid grid-cols-2 gap-2"><input type="number" min="0.01" step="0.01" max={sale.balanceUsd} value={paymentLine.amount} onChange={(event) => setPaymentLine({ ...paymentLine, amount: event.target.value })} placeholder="Monto" className={inputClass} aria-label="Monto de abono" data-testid="input-sale-payment-amount" /><select value={paymentLine.currency} onChange={(event) => setPaymentLine({ ...paymentLine, currency: event.target.value as 'USD' | 'Bs', method: event.target.value === 'Bs' ? 'cash_bs' : 'cash_usd' })} className={inputClass} aria-label="Moneda del abono" data-testid="select-sale-payment-currency"><option value="USD">USD</option><option value="Bs">Bs</option></select>
      <select value={paymentLine.method} onChange={(event) => setPaymentLine({ ...paymentLine, method: event.target.value })} className={`${inputClass} col-span-2`} aria-label="Método del abono" data-testid="select-sale-payment-method">{Object.entries(methodLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
      <input value={paymentLine.note} onChange={(event) => setPaymentLine({ ...paymentLine, note: event.target.value })} maxLength={240} placeholder="Nota opcional" className={inputClass} aria-label="Nota del abono" data-testid="input-sale-payment-note" />
      {error && <p className="text-xs font-medium text-destructive" data-testid="status-sale-payment-error">{error}</p>}
      <Button type="submit" disabled={addPayment.isPending} data-testid="button-submit-sale-payment">{addPayment.isPending ? 'Registrando…' : <><CircleDollarSign className="h-4 w-4" /> Registrar abono</>}</Button>
    </form>}
    <div className="hidden print:block p-6 text-center text-[10px] text-[#7b867e]">Ruta 44 · Gracias por su compra</div>
  </div>;
}

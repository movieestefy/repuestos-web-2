import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BadgeCheck,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  History,
  LoaderCircle,
  LockKeyhole,
  PackageSearch,
  Percent,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  X,
} from 'lucide-react';
import {
  getListPricingRuleHistoryQueryKey,
  useApplyPricingRule,
  useListPricingRuleHistory,
  usePreviewPricingRule,
  type PricingPreview,
  type PricingRuleHistory,
  type PricingRuleInput,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const ruleSchema = z
  .object({
    scope: z.enum(['global', 'category', 'match', 'product']),
    category: z.string().optional(),
    matchText: z.string().optional(),
    productId: z.string().optional(),
    percentage: z.coerce.number().min(0, 'El recargo no puede ser menor que 0%.').max(100, 'El recargo máximo es 100%.'),
  })
  .superRefine((values, context) => {
    if (values.scope === 'category' && (values.category?.trim().length ?? 0) < 2) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['category'], message: 'Indica una categoría de al menos 2 caracteres.' });
    }
    if (values.scope === 'match' && (values.matchText?.trim().length ?? 0) < 2) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['matchText'], message: 'Escribe al menos 2 caracteres para buscar.' });
    }
    if (values.scope === 'product' && !z.string().uuid().safeParse(values.productId?.trim()).success) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['productId'], message: 'Ingresa un UUID de producto válido.' });
    }
  });

type RuleFormValues = z.infer<typeof ruleSchema>;

const scopeLabels: Record<PricingRuleInput['scope'], string> = {
  global: 'Todo el catálogo',
  category: 'Categoría',
  match: 'Nombre o SKU',
  product: 'Producto específico',
};

function formatUsd(value: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(value);
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('es-VE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Caracas',
  }).format(date);
}

function describeRule(rule: Pick<PricingRuleHistory, 'scope' | 'category' | 'matchText' | 'productId'>) {
  if (rule.scope === 'category') return rule.category || 'Categoría';
  if (rule.scope === 'match') return `Coincidencia: “${rule.matchText || '—'}”`;
  if (rule.scope === 'product') return rule.productId || 'Producto específico';
  return 'Todo el catálogo';
}

function getBackendError(error: unknown) {
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; error?: unknown; data?: { message?: unknown; error?: unknown } };
    if (typeof candidate.data?.message === 'string') return candidate.data.message;
    if (typeof candidate.data?.error === 'string') return candidate.data.error;
    if (typeof candidate.message === 'string') return candidate.message;
    if (typeof candidate.error === 'string') return candidate.error;
  }
  return 'No se pudo completar la operación. Intenta nuevamente.';
}

function buildRule(values: RuleFormValues): PricingRuleInput {
  const rule: PricingRuleInput = {
    scope: values.scope,
    percentage: Number(values.percentage),
  };
  if (values.scope === 'category') rule.category = values.category?.trim();
  if (values.scope === 'match') rule.matchText = values.matchText?.trim();
  if (values.scope === 'product') rule.productId = values.productId?.trim();
  return rule;
}

function MetricChip({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center rounded-full border border-[#d9ded2] bg-[#f4f3eb] px-3 py-1 text-xs font-semibold tracking-wide text-[#52645f]">{children}</span>;
}

function PriceChange({ before, after }: { before: number; after: number }) {
  const increased = after >= before;
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="tabular-nums text-[#687871]">{formatUsd(before)}</span>
      <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#9aa39c]" />
      <span className="font-semibold tabular-nums text-[#17333a]">{formatUsd(after)}</span>
      {increased ? <ArrowUp aria-hidden="true" className="h-3 w-3 text-[#256b55]" /> : <ArrowDown aria-hidden="true" className="h-3 w-3 text-[#a94535]" />}
    </div>
  );
}

function PreviewTable({ preview }: { preview: PricingPreview }) {
  if (preview.items.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[#d4d9cd] bg-[#f8f8f1] px-6 py-10 text-center" data-testid="empty-preview-results">
        <PackageSearch className="mx-auto mb-3 h-8 w-8 text-[#8a9890]" aria-hidden="true" />
        <p className="font-semibold text-[#17333a]">No hay productos que coincidan</p>
        <p className="mt-1 text-sm text-[#687871]">Prueba otro alcance o término. No se aplicará ningún cambio.</p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-[#d9ded2] bg-[#fbfaf4]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[690px] text-left text-sm">
          <thead className="bg-[#f1f1e9] text-[11px] uppercase tracking-[0.14em] text-[#65736e]">
            <tr>
              <th className="px-5 py-3 font-semibold">Artículo</th>
              <th className="px-5 py-3 font-semibold">Precio actual</th>
              <th className="px-5 py-3 font-semibold">Nuevo precio</th>
              <th className="px-5 py-3 font-semibold">Recargo</th>
              <th className="px-5 py-3 font-semibold">Regla aplicada</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#e5e5dc]">
            {preview.items.map((item, index) => (
              <tr key={`${item.productId}-${item.variantId ?? 'product'}-${index}`} data-testid={`row-preview-item-${index}`}>
                <td className="px-5 py-4">
                  <div className="font-semibold text-[#17333a]" data-testid={`text-preview-name-${index}`}>{item.name}</div>
                  <div className="mt-1 font-mono text-[11px] text-[#77847e]">{item.sku}</div>
                </td>
                <td className="px-5 py-4">
                  <div className="tabular-nums text-[#687871]">{formatUsd(item.currentPriceUsd)}</div>
                  <div className="mt-1 text-[11px] text-[#88938d]">Base {formatUsd(item.basePriceUsd)}</div>
                </td>
                <td className="px-5 py-4 font-semibold tabular-nums text-[#17333a]" data-testid={`text-next-price-${index}`}>{formatUsd(item.nextPriceUsd)}</td>
                <td className="px-5 py-4">
                  <span className="rounded-md bg-[#e5f0e8] px-2 py-1 text-xs font-semibold tabular-nums text-[#256b55]">{item.nextMarkupPercent}%</span>
                </td>
                <td className="px-5 py-4 text-xs text-[#687871]">{item.winningScope}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {preview.matchedCount > preview.items.length && (
        <div className="border-t border-[#e5e5dc] px-5 py-3 text-xs text-[#687871]" data-testid="text-preview-truncated">
          Se muestran {preview.items.length} de {preview.matchedCount} artículos coincidentes.
        </div>
      )}
    </div>
  );
}

function HistoryRow({ entry }: { entry: PricingRuleHistory }) {
  const changedCount = entry.snapshots?.length ?? 0;
  return (
    <details className="group border-b border-[#e5e5dc] last:border-b-0" data-testid={`history-entry-${entry.id}`}>
      <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-4 outline-none transition-colors hover:bg-[#f7f7ef] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#256b55] sm:grid-cols-[minmax(0,1fr)_130px_150px_20px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-[#17333a]">{scopeLabels[entry.scope as PricingRuleInput['scope']] ?? entry.scope}</span>
            <span className="rounded-md bg-[#f1f1e9] px-2 py-0.5 text-xs text-[#5d6d67]">{entry.percentage}%</span>
          </div>
          <p className="mt-1 truncate text-xs text-[#78857f]">{describeRule(entry)}</p>
        </div>
        <div className="text-sm font-medium tabular-nums text-[#17333a]" data-testid={`text-history-count-${entry.id}`}>
          {entry.matchedCount} <span className="font-normal text-[#78857f]">artículos</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-[#78857f]" data-testid={`text-history-time-${entry.id}`}>
          <Clock3 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <time dateTime={entry.createdAt}>{formatDate(entry.createdAt)}</time>
        </div>
        <ChevronDown aria-hidden="true" className="hidden h-4 w-4 text-[#75827b] transition-transform group-open:rotate-180 sm:block" />
      </summary>
      <div className="border-t border-[#e5e5dc] bg-[#f7f7ef] px-5 py-4">
        <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.13em] text-[#738079]">
          <History aria-hidden="true" className="h-3.5 w-3.5" />
          Registro de cambios · {changedCount} {changedCount === 1 ? 'detalle' : 'detalles'}
        </div>
        {changedCount === 0 ? (
          <p className="text-sm text-[#78857f]">El servidor no devolvió instantáneas para esta aplicación.</p>
        ) : (
          <div className="space-y-2">
            {entry.snapshots.slice(0, 5).map((snapshot, index) => (
              <div key={`${snapshot.productId}-${index}`} className="grid gap-1 rounded-lg border border-[#e2e4d9] bg-[#fbfaf4] px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center" data-testid={`history-snapshot-${entry.id}-${index}`}>
                <span className="truncate font-mono text-[11px] text-[#61716a]">{snapshot.productId}</span>
                <PriceChange before={snapshot.before.priceUsd} after={snapshot.after.priceUsd} />
              </div>
            ))}
            {changedCount > 5 && <p className="pt-1 text-xs text-[#78857f]">Y {changedCount - 5} cambios adicionales en la auditoría.</p>}
          </div>
        )}
      </div>
    </details>
  );
}

export default function PricingRulesPage() {
  const queryClient = useQueryClient();
  const historyQuery = useListPricingRuleHistory({ query: { queryKey: getListPricingRuleHistoryQueryKey() } });
  const previewMutation = usePreviewPricingRule();
  const applyMutation = useApplyPricingRule();
  const [preview, setPreview] = useState<PricingPreview | null>(null);
  const [previewRule, setPreviewRule] = useState<PricingRuleInput | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');

  const form = useForm<RuleFormValues>({
    resolver: zodResolver(ruleSchema),
    defaultValues: { scope: 'global', category: '', matchText: '', productId: '', percentage: 10 },
    mode: 'onSubmit',
  });
  const scope = form.watch('scope');
  const category = form.watch('category');
  const matchText = form.watch('matchText');
  const productId = form.watch('productId');
  const percentage = form.watch('percentage');

  const watchedRule = useMemo(() => {
    const parsed = ruleSchema.safeParse({ scope, category, matchText, productId, percentage });
    return parsed.success ? buildRule(parsed.data) : null;
  }, [scope, category, matchText, productId, percentage]);

  useEffect(() => {
    if (!previewRule || !watchedRule) return;
    if (JSON.stringify(previewRule) !== JSON.stringify(watchedRule)) {
      setPreview(null);
      setPreviewRule(null);
      setConfirmed(false);
      setSuccessMessage('');
    }
  }, [previewRule, watchedRule]);

  const onPreview = form.handleSubmit((values) => {
    const rule = buildRule(values);
    setPreview(null);
    setPreviewRule(null);
    setSuccessMessage('');
    previewMutation.mutate({ data: rule }, {
      onSuccess: (result) => {
        setPreview(result);
        setPreviewRule(rule);
      },
    });
  });

  const onApply = () => {
    if (!previewRule || !preview || !confirmed) return;
    applyMutation.mutate({ data: previewRule }, {
      onSuccess: async (result) => {
        await queryClient.invalidateQueries({ queryKey: getListPricingRuleHistoryQueryKey() });
        setSuccessMessage(`Regla aplicada. ${result.matchedCount} artículos quedaron registrados en la auditoría.`);
        setPreview(null);
        setPreviewRule(null);
        setConfirmOpen(false);
        setConfirmed(false);
      },
    });
  };

  const history = historyQuery.data ?? [];
  const historyTotal = history.reduce((count, entry) => count + (entry.matchedCount ?? 0), 0);

  return (
    <main className="route-enter min-h-[100dvh] px-4 pb-14 pt-7 text-[#17333a] sm:px-7 sm:pt-10 lg:px-10">
      <div className="mx-auto max-w-[1480px]">
        <header className="mb-7 flex flex-col justify-between gap-5 border-b border-[#d8dbcf] pb-6 sm:flex-row sm:items-end">
          <div>
            <div className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-[#638078]">
              <span className="h-2 w-2 rounded-full bg-[#256b55]" />
              Operaciones · Administración
            </div>
            <h1 className="font-display text-3xl font-bold tracking-[-0.04em] sm:text-[2.6rem]" data-testid="text-page-title">Reglas de precios</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#65736e] sm:text-[15px]">
              Previsualiza cada recargo antes de actualizar los precios publicados y las ganancias de los comercios.
            </p>
          </div>
          <div className="flex w-fit items-center gap-2 rounded-xl border border-[#d4ded4] bg-[#eef4ed] px-3.5 py-2.5 text-xs font-semibold text-[#256b55]" data-testid="status-superadmin-context">
            <BadgeCheck aria-hidden="true" className="h-4 w-4" />
            Control superadministrador
          </div>
        </header>

        <div className="mb-7 grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(270px,.55fr)]">
          <section className="relative overflow-hidden rounded-[1.35rem] bg-[#17333a] p-5 text-[#fbfaf4] shadow-workshop sm:p-7">
            <div className="pointer-events-none absolute -right-10 -top-12 h-56 w-56 rounded-full border border-[#fbfaf4]/10" />
            <div className="pointer-events-none absolute -right-1 top-1 h-40 w-40 rounded-full border border-[#fbfaf4]/10" />
            <div className="relative">
              <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#fbfaf4]/15 bg-[#fbfaf4]/[0.07] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.17em] text-[#e3c982]">
                <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                Cambio con trazabilidad
              </div>
              <h2 className="max-w-2xl font-display text-2xl font-bold leading-tight tracking-[-0.035em] sm:text-[2rem]">Primero revisa. Después aplica.</h2>
              <p className="mt-3 max-w-xl text-sm leading-6 text-[#d5dfd9]">
                La vista previa muestra los precios que recibirán los compradores. Ningún precio cambia hasta confirmar la aplicación.
              </p>
              <div className="mt-6 flex flex-wrap gap-2">
                <MetricChip><LockKeyhole className="mr-1.5 inline h-3 w-3" />Aplicación explícita</MetricChip>
                <MetricChip><History className="mr-1.5 inline h-3 w-3" />Historial auditable</MetricChip>
              </div>
            </div>
          </section>
          <section className="flex flex-col justify-between rounded-[1.35rem] border border-[#d9ded2] bg-[#fbfaf4] p-5 shadow-sm sm:p-6" aria-label="Resumen de actividad">
            <div>
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#75827b]">
                <History aria-hidden="true" className="h-4 w-4 text-[#256b55]" />
                Actividad reciente
              </div>
              <div className="mt-4 flex items-baseline gap-2">
                <span className="font-display text-4xl font-bold tracking-tight text-[#17333a]" data-testid="text-history-total">{history.length}</span>
                <span className="text-sm text-[#687871]">reglas aplicadas</span>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-between border-t border-[#e5e5dc] pt-4 text-xs text-[#687871]">
              <span>{historyTotal.toLocaleString('es-VE')} artículos afectados</span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#256b55]"><span className="h-1.5 w-1.5 rounded-full bg-[#4e9a76]" />Registro activo</span>
            </div>
          </section>
        </div>

        <div className="grid items-start gap-7 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,1.4fr)]">
          <section className="overflow-hidden rounded-[1.35rem] border border-[#d9ded2] bg-[#fbfaf4] shadow-sm" aria-labelledby="rule-builder-title">
            <div className="flex items-start justify-between gap-4 border-b border-[#e5e5dc] px-5 py-5 sm:px-6">
              <div>
                <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#75827b]"><SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />Configuración</div>
                <h2 id="rule-builder-title" className="font-display text-xl font-bold tracking-tight">Definir recargo</h2>
                <p className="mt-1 text-xs leading-5 text-[#75827b]">Los porcentajes aceptados van de 0% a 100%.</p>
              </div>
              <div className="hidden h-10 w-10 items-center justify-center rounded-xl bg-[#f1f1e9] text-[#63746d] sm:flex">
                <Percent aria-hidden="true" className="h-5 w-5" />
              </div>
            </div>

            <Form {...form}>
              <form onSubmit={onPreview} className="space-y-5 p-5 sm:p-6">
                <FormField
                  control={form.control}
                  name="scope"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold text-[#263f43]">Alcance de la regla</FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger data-testid="select-rule-scope" className="h-11 border-[#d9ded2] bg-[#f7f7ef] text-[#17333a] focus:ring-[#256b55]">
                            <SelectValue placeholder="Selecciona un alcance" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="global">Todo el catálogo</SelectItem>
                          <SelectItem value="category">Una categoría</SelectItem>
                          <SelectItem value="match">Nombre o SKU contiene</SelectItem>
                          <SelectItem value="product">Un producto por UUID</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription className="text-xs text-[#75827b]">El cambio se aplicará solo a los artículos que coincidan con este criterio.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {scope === 'category' && (
                  <FormField control={form.control} name="category" render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold text-[#263f43]">Categoría</FormLabel>
                      <FormControl><Input {...field} value={field.value ?? ''} data-testid="input-rule-category" placeholder="Ej. Frenos y suspensión" className="h-11 border-[#d9ded2] bg-[#f7f7ef]" /></FormControl>
                      <FormDescription className="text-xs text-[#75827b]">Debe coincidir con la categoría del catálogo.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )} />
                )}
                {scope === 'match' && (
                  <FormField control={form.control} name="matchText" render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold text-[#263f43]">Texto a buscar</FormLabel>
                      <FormControl><Input {...field} value={field.value ?? ''} data-testid="input-rule-match" placeholder="Nombre de pieza o SKU" className="h-11 border-[#d9ded2] bg-[#f7f7ef]" /></FormControl>
                      <FormDescription className="text-xs text-[#75827b]">Búsqueda parcial, sin distinguir mayúsculas y minúsculas.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )} />
                )}
                {scope === 'product' && (
                  <FormField control={form.control} name="productId" render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold text-[#263f43]">UUID del producto</FormLabel>
                      <FormControl><Input {...field} value={field.value ?? ''} data-testid="input-rule-product-id" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" className="h-11 border-[#d9ded2] bg-[#f7f7ef] font-mono text-xs" /></FormControl>
                      <FormDescription className="text-xs text-[#75827b]">Identificador exacto del producto en el catálogo.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )} />
                )}

                <FormField
                  control={form.control}
                  name="percentage"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold text-[#263f43]">Nuevo recargo</FormLabel>
                      <div className="relative">
                        <FormControl>
                          <Input
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            {...field}
                            value={field.value ?? ''}
                            onChange={(event) => field.onChange(event.target.value)}
                            data-testid="input-rule-percentage"
                            className="h-12 border-[#d9ded2] bg-[#f7f7ef] pr-12 font-mono text-lg font-bold tabular-nums"
                          />
                        </FormControl>
                        <span className="pointer-events-none absolute inset-y-0 right-4 flex items-center font-mono text-sm font-bold text-[#75827b]">%</span>
                      </div>
                      <FormDescription className="text-xs text-[#75827b]">Reemplaza el recargo vigente en los artículos seleccionados.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {previewMutation.isError && (
                  <div className="flex gap-2.5 rounded-xl border border-[#e8bdb3] bg-[#fae9e5] px-3.5 py-3 text-sm text-[#8f3d31]" role="alert" data-testid="status-preview-error">
                    <CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{getBackendError(previewMutation.error)}</span>
                  </div>
                )}

                <Button type="submit" disabled={previewMutation.isPending} data-testid="button-preview-rule" className="h-12 w-full justify-center gap-2 rounded-xl bg-[#17333a] font-semibold text-[#fbfaf4] hover:bg-[#256b55]">
                  {previewMutation.isPending ? <><LoaderCircle className="h-4 w-4 animate-spin" />Calculando vista previa…</> : <><PackageSearch className="h-4 w-4" />Previsualizar cambios</>}
                </Button>
              </form>
            </Form>
          </section>

          <section className="min-w-0" aria-labelledby="preview-title">
            <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
              <div>
                <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#75827b]"><Tag aria-hidden="true" className="h-3.5 w-3.5 text-[#b27c2b]" />Revisión del catálogo</div>
                <h2 id="preview-title" className="font-display text-xl font-bold tracking-tight">Vista previa</h2>
              </div>
              {preview && <span className="rounded-full border border-[#d4ded4] bg-[#eef4ed] px-3 py-1.5 text-xs font-semibold text-[#256b55]" data-testid="status-preview-count">{preview.matchedCount} artículos coincidentes</span>}
            </div>

            {successMessage && (
              <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#c8ddca] bg-[#edf5eb] px-3.5 py-3 text-sm text-[#256b55]" role="status" data-testid="status-apply-success">
                <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{successMessage}</span>
              </div>
            )}

            {previewMutation.isPending ? (
              <div className="overflow-hidden rounded-2xl border border-[#d9ded2] bg-[#fbfaf4]" aria-label="Calculando vista previa" data-testid="loading-preview">
                <div className="space-y-0 divide-y divide-[#e5e5dc]">
                  {[0, 1, 2].map((row) => <div key={row} className="flex items-center gap-4 px-5 py-5"><div className="h-9 w-9 animate-pulse rounded-lg bg-[#e9ebe2]" /><div className="flex-1 space-y-2"><div className="h-3 w-2/5 animate-pulse rounded bg-[#e9ebe2]" /><div className="h-2.5 w-1/4 animate-pulse rounded bg-[#eff0e9]" /></div><div className="h-4 w-28 animate-pulse rounded bg-[#e9ebe2]" /></div>)}
                </div>
              </div>
            ) : preview ? (
              <div className="space-y-4 rise-in">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d9ded2] bg-[#f4f3eb] px-4 py-3 text-xs">
                  <span className="font-semibold text-[#52645f]">Regla: {scopeLabels[previewRule?.scope ?? 'global']}{previewRule?.scope === 'category' ? ` · ${previewRule.category}` : previewRule?.scope === 'match' ? ` · ${previewRule.matchText}` : ''}</span>
                  <span className="font-mono font-bold text-[#256b55]">{previewRule?.percentage}%</span>
                </div>
                <PreviewTable preview={preview} />
                <div className="rounded-xl border border-[#e6d7af] bg-[#fbf4df] px-4 py-3 text-xs leading-5 text-[#705d31]" data-testid="notice-preview-impact">
                  <span className="font-bold">Antes de aplicar:</span> revisa los precios nuevos. El recargo también modifica el importe que recibe cada comercio.
                </div>
                {applyMutation.isError && (
                  <div className="flex gap-2.5 rounded-xl border border-[#e8bdb3] bg-[#fae9e5] px-3.5 py-3 text-sm text-[#8f3d31]" role="alert" data-testid="status-apply-error">
                    <CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{getBackendError(applyMutation.error)}</span>
                  </div>
                )}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button type="button" variant="outline" onClick={onPreview} disabled={previewMutation.isPending} data-testid="button-refresh-preview" className="h-11 gap-2 rounded-xl border-[#d9ded2] bg-[#fbfaf4] text-[#52645f] hover:bg-[#f1f1e9]">
                    <RotateCcw className="h-4 w-4" />Actualizar vista previa
                  </Button>
                  <Button
                    type="button"
                    onClick={() => { setConfirmed(false); setConfirmOpen(true); }}
                    disabled={preview.matchedCount === 0 || applyMutation.isPending}
                    data-testid="button-open-apply-confirmation"
                    className="h-11 flex-1 gap-2 rounded-xl bg-[#256b55] font-semibold text-white hover:bg-[#1b5544] disabled:bg-[#aab8ad]"
                  >
                    <Check className="h-4 w-4" />Aplicar regla
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex min-h-[340px] flex-col items-center justify-center rounded-[1.35rem] border border-dashed border-[#d4d9cd] bg-[#f7f7ef] px-6 py-10 text-center" data-testid="empty-preview">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#e8ece3] text-[#60766b]">
                  <PackageSearch aria-hidden="true" className="h-6 w-6" />
                </div>
                <h3 className="font-display text-lg font-bold text-[#17333a]">Todavía no hay una vista previa</h3>
                <p className="mt-2 max-w-sm text-sm leading-6 text-[#75827b]">Define el alcance y el porcentaje. Verás los precios afectados antes de poder aplicar el cambio.</p>
              </div>
            )}
          </section>
        </div>

        <section className="mt-10 overflow-hidden rounded-[1.35rem] border border-[#d9ded2] bg-[#fbfaf4] shadow-sm" aria-labelledby="history-title">
          <div className="flex flex-col justify-between gap-3 border-b border-[#e5e5dc] px-5 py-5 sm:flex-row sm:items-center sm:px-6">
            <div>
              <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#75827b]"><History aria-hidden="true" className="h-3.5 w-3.5 text-[#256b55]" />Trazabilidad</div>
              <h2 id="history-title" className="font-display text-xl font-bold tracking-tight">Historial de recargos aplicados</h2>
              <p className="mt-1 text-xs text-[#75827b]">Registro de solo lectura de los cambios realizados.</p>
            </div>
            {historyQuery.isLoading ? <span className="text-xs text-[#75827b]" data-testid="loading-history">Cargando auditoría…</span> : <span className="rounded-full bg-[#f1f1e9] px-3 py-1.5 text-xs font-semibold text-[#61716a]" data-testid="text-history-count">{history.length} registros</span>}
          </div>

          {historyQuery.isLoading ? (
            <div className="divide-y divide-[#e5e5dc]" aria-label="Cargando historial">
              {[0, 1, 2].map((row) => <div key={row} className="flex items-center gap-5 px-5 py-5"><div className="h-3 w-2/5 animate-pulse rounded bg-[#e9ebe2]" /><div className="ml-auto h-3 w-24 animate-pulse rounded bg-[#eff0e9]" /><div className="h-3 w-28 animate-pulse rounded bg-[#eff0e9]" /></div>)}
            </div>
          ) : historyQuery.isError ? (
            <div className="flex flex-col items-start gap-3 px-5 py-8 sm:flex-row sm:items-center sm:px-6" data-testid="error-history">
              <div className="flex flex-1 items-start gap-2.5 text-sm text-[#8f3d31]" role="alert">
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{getBackendError(historyQuery.error)}</span>
              </div>
              <Button type="button" variant="outline" onClick={() => historyQuery.refetch()} data-testid="button-retry-history" className="gap-2 border-[#d9ded2] text-[#52645f]">
                <RotateCcw className="h-3.5 w-3.5" />Reintentar
              </Button>
            </div>
          ) : history.length === 0 ? (
            <div className="px-6 py-12 text-center" data-testid="empty-history">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-[#f1f1e9] text-[#738079]"><History aria-hidden="true" className="h-5 w-5" /></div>
              <p className="font-semibold text-[#17333a]">Aún no se han aplicado reglas</p>
              <p className="mt-1 text-sm text-[#75827b]">Las aplicaciones confirmadas aparecerán aquí con su fecha y cantidad de artículos.</p>
            </div>
          ) : (
            <div data-testid="list-pricing-rule-history">
              {history.map((entry) => <HistoryRow key={entry.id} entry={entry} />)}
            </div>
          )}
        </section>
      </div>

      {confirmOpen && preview && previewRule && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#10272b]/60 p-4 backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget && !applyMutation.isPending) setConfirmOpen(false); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="confirm-title" className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#d9ded2] bg-[#fbfaf4] shadow-[0_24px_80px_rgba(16,39,43,.28)] rise-in" data-testid="dialog-confirm-apply">
            <div className="flex items-start justify-between border-b border-[#e5e5dc] px-5 py-5 sm:px-6">
              <div>
                <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#9a702d]"><CircleAlert aria-hidden="true" className="h-3.5 w-3.5" />Confirmación requerida</div>
                <h2 id="confirm-title" className="font-display text-xl font-bold tracking-tight text-[#17333a]">Aplicar cambio de precios</h2>
              </div>
              <button type="button" onClick={() => setConfirmOpen(false)} disabled={applyMutation.isPending} aria-label="Cerrar confirmación" data-testid="button-close-confirmation" className="rounded-lg p-2 text-[#78857f] hover:bg-[#f1f1e9] hover:text-[#17333a] disabled:opacity-50"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-4 px-5 py-5 sm:px-6">
              <div className="rounded-xl border border-[#d9ded2] bg-[#f4f3eb] p-4">
                <div className="flex items-center justify-between gap-3 text-sm"><span className="text-[#687871]">Alcance</span><span className="text-right font-semibold text-[#17333a]">{scopeLabels[previewRule.scope]}{previewRule.scope === 'category' ? ` · ${previewRule.category}` : previewRule.scope === 'match' ? ` · ${previewRule.matchText}` : ''}</span></div>
                <div className="mt-3 flex items-center justify-between border-t border-[#dfe1d7] pt-3 text-sm"><span className="text-[#687871]">Nuevo recargo</span><span className="font-mono font-bold text-[#256b55]">{previewRule.percentage}%</span></div>
                <div className="mt-3 flex items-center justify-between border-t border-[#dfe1d7] pt-3 text-sm"><span className="text-[#687871]">Artículos coincidentes</span><span className="font-semibold tabular-nums text-[#17333a]">{preview.matchedCount}</span></div>
              </div>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#e6d7af] bg-[#fbf4df] px-4 py-3.5 text-sm leading-5 text-[#705d31]">
                <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} data-testid="checkbox-confirm-apply" className="mt-1 h-4 w-4 shrink-0 accent-[#256b55]" />
                <span>Confirmo que revisé los precios de la vista previa y autorizo actualizar el catálogo y los importes de los comercios.</span>
              </label>
              {applyMutation.isError && <div className="flex gap-2 text-sm text-[#8f3d31]" role="alert" data-testid="status-confirm-apply-error"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" /><span>{getBackendError(applyMutation.error)}</span></div>}
              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)} disabled={applyMutation.isPending} data-testid="button-cancel-apply" className="rounded-xl border-[#d9ded2] text-[#52645f]">Volver a revisar</Button>
                <Button type="button" onClick={onApply} disabled={!confirmed || applyMutation.isPending} data-testid="button-confirm-apply" className="gap-2 rounded-xl bg-[#256b55] font-semibold text-white hover:bg-[#1b5544] disabled:bg-[#aab8ad]">
                  {applyMutation.isPending ? <><LoaderCircle className="h-4 w-4 animate-spin" />Aplicando…</> : <><Check className="h-4 w-4" />Confirmar y aplicar</>}
                </Button>
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

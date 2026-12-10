import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import {
  getListPriceMarkupRulesQueryKey,
  getListProductsQueryKey,
  useApplyPriceMarkup,
  useListPriceMarkupRules,
  usePreviewPriceMarkup,
  type PriceMarkupPreview,
  type PriceMarkupRule,
  type PriceMarkupScope,
} from '@workspace/api-client-react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  Check,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Layers3,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';

const markupSchema = z
  .object({
    scope: z.enum(['global', 'category', 'match']),
    matcher: z.string().max(120, 'Usa máximo 120 caracteres.'),
    markupPercent: z.number({ invalid_type_error: 'Ingresa un porcentaje válido.' })
      .min(0, 'El mínimo es 0%.')
      .max(500, 'El máximo es 500%.'),
  })
  .superRefine((values, context) => {
    if (values.scope !== 'global' && !values.matcher.trim()) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['matcher'],
        message: values.scope === 'category' ? 'Indica una categoría.' : 'Indica un SKU o nombre.',
      });
    }
  });

type MarkupFormValues = z.infer<typeof markupSchema>;
type PreviewSnapshot = {
  input: { scope: PriceMarkupScope; matcher?: string; markupPercent: number };
  result: PriceMarkupPreview;
};

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
});

const scopeLabels: Record<PriceMarkupScope, string> = {
  global: 'Todo el catálogo',
  category: 'Categoría',
  match: 'SKU o nombre',
};

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : new Intl.DateTimeFormat('es-VE', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function ruleTarget(rule: PriceMarkupRule) {
  if (rule.scope === 'global') return 'Todos los repuestos';
  return rule.matcher || 'Sin coincidencia definida';
}

function RuleRow({ rule }: { rule: PriceMarkupRule }) {
  return (
    <div
      className="grid gap-3 border-b border-border/75 px-5 py-4 last:border-b-0 sm:grid-cols-[minmax(0,1.4fr)_minmax(100px,.7fr)_minmax(120px,.8fr)_minmax(130px,.9fr)] sm:items-center sm:px-6"
      data-testid={`row-pricing-rule-${rule.id}`}
    >
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-foreground" data-testid={`text-rule-target-${rule.id}`}>
          {ruleTarget(rule)}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {scopeLabels[rule.scope]} · Creada {formatDate(rule.createdAt)}
        </p>
      </div>
      <div className="flex items-center gap-2 sm:block">
        <span className="font-mono text-lg font-bold tracking-tight text-foreground" data-testid={`text-rule-markup-${rule.id}`}>
          +{rule.markupPercent}%
        </span>
        <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground sm:hidden">recargo</span>
      </div>
      <div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
            rule.isActive
              ? 'bg-emerald-900/8 text-emerald-800 ring-1 ring-inset ring-emerald-800/15'
              : 'bg-muted text-muted-foreground ring-1 ring-inset ring-border'
          }`}
          data-testid={`status-rule-${rule.id}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${rule.isActive ? 'bg-emerald-700' : 'bg-muted-foreground/50'}`} />
          {rule.isActive ? 'Activa' : 'Inactiva'}
        </span>
      </div>
      <div className="text-xs text-muted-foreground">
        <span className="text-foreground/80">Por </span>{rule.createdBy || 'Administrador'}
      </div>
    </div>
  );
}

function PricePreviewTable({ preview }: { preview: PriceMarkupPreview }) {
  if (preview.sample.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-background/70 px-5 py-8 text-center">
        <Search className="mx-auto h-5 w-5 text-muted-foreground/70" />
        <p className="mt-2 text-sm font-medium">No hay ejemplos para mostrar</p>
        <p className="mt-1 text-xs text-muted-foreground">La regla coincide con {preview.matchedProductCount} productos.</p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-background/80">
      <div className="hidden grid-cols-[minmax(0,1fr)_90px_110px_110px] gap-3 border-b border-border bg-muted/50 px-4 py-2.5 font-mono text-[9px] uppercase tracking-[.14em] text-muted-foreground sm:grid">
        <span>Repuesto</span><span className="text-right">Actual</span><span className="text-right">Nuevo</span><span className="text-right">Cambio</span>
      </div>
      <div className="divide-y divide-border/75">
        {preview.sample.map((item) => (
          <div
            key={item.productId}
            className="grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_90px_110px_110px] sm:items-center sm:gap-3"
            data-testid={`row-price-preview-${item.productId}`}
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-medium" data-testid={`text-preview-name-${item.productId}`}>{item.name}</p>
              <p className="mt-0.5 font-mono text-[10px] tracking-wide text-muted-foreground">{item.sku}</p>
            </div>
            <div className="flex justify-between gap-2 text-xs sm:block sm:text-right">
              <span className="text-muted-foreground sm:hidden">Actual</span>
              <span className="font-mono text-muted-foreground">{currency.format(item.currentPriceUsd)}</span>
            </div>
            <div className="flex justify-between gap-2 text-xs sm:block sm:text-right">
              <span className="text-muted-foreground sm:hidden">Nuevo</span>
              <span className="font-mono font-semibold text-foreground">{currency.format(item.newPriceUsd)}</span>
            </div>
            <div className="flex justify-between gap-2 text-xs sm:block sm:text-right">
              <span className="text-muted-foreground sm:hidden">Cambio</span>
              <span className="inline-flex items-center gap-1 font-mono font-semibold text-emerald-800">
                <ArrowDownRight className="h-3 w-3 rotate-180" />
                {item.currentMarkupPercent}% → {item.newMarkupPercent}%
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function PricingRulesPage() {
  const queryClient = useQueryClient();
  const rulesQuery = useListPriceMarkupRules({
    query: { queryKey: getListPriceMarkupRulesQueryKey() },
  });
  const previewMutation = usePreviewPriceMarkup();
  const applyMutation = useApplyPriceMarkup();
  const [previewSnapshot, setPreviewSnapshot] = useState<PreviewSnapshot | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applyResult, setApplyResult] = useState<{ affected: number; changed: number } | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const form = useForm<MarkupFormValues>({
    resolver: zodResolver(markupSchema),
    defaultValues: { scope: 'global', matcher: '', markupPercent: 10 },
    mode: 'onChange',
  });
  const currentValues = form.watch();
  const previewInput = useMemo(() => {
    const input: PreviewSnapshot['input'] = {
      scope: currentValues.scope,
      markupPercent: currentValues.markupPercent,
    };
    if (currentValues.scope !== 'global' && currentValues.matcher.trim()) {
      input.matcher = currentValues.matcher.trim();
    }
    return input;
  }, [currentValues.scope, currentValues.matcher, currentValues.markupPercent]);

  const isPreviewStale = Boolean(
    previewSnapshot && JSON.stringify(previewSnapshot.input) !== JSON.stringify(previewInput),
  );
  const preview = previewSnapshot?.result ?? null;

  const onPreview = (values: MarkupFormValues) => {
    setApplyResult(null);
    setApplyError(null);
    setPreviewSnapshot(null);
    const input: PreviewSnapshot['input'] = {
      scope: values.scope,
      markupPercent: values.markupPercent,
    };
    if (values.scope !== 'global') input.matcher = values.matcher.trim();
    previewMutation.mutate(
      { data: input },
      {
        onSuccess: (result) => setPreviewSnapshot({ input, result }),
      },
    );
  };

  const onApply = () => {
    if (!previewSnapshot || isPreviewStale) return;
    setApplyError(null);
    applyMutation.mutate(
      {
        data: {
          ...previewSnapshot.input,
          expectedProductCount: previewSnapshot.result.matchedProductCount,
          previewToken: previewSnapshot.result.previewToken,
        },
      },
      {
        onSuccess: (result) => {
          setApplyResult({ affected: result.affectedProducts, changed: result.changedProducts });
          setPreviewSnapshot(null);
          setConfirmOpen(false);
          void queryClient.invalidateQueries({ queryKey: getListPriceMarkupRulesQueryKey() });
          void queryClient.invalidateQueries({ queryKey: getListProductsQueryKey() });
        },
        onError: (error) => {
          setApplyError(error.message || 'No se pudo aplicar el recargo. Vuelve a revisar la vista previa.');
          setConfirmOpen(false);
        },
      },
    );
  };

  const activeRules = (rulesQuery.data ?? []).filter((rule) => rule.isActive).length;
  const canApply = Boolean(previewSnapshot && !isPreviewStale && !previewMutation.isPending && !applyMutation.isPending);

  return (
    <main className="route-enter mx-auto min-h-[70dvh] max-w-[1440px] px-4 pb-16 pt-8 sm:px-6 sm:pt-11 lg:px-10">
      <header className="relative overflow-hidden rounded-[1.65rem] bg-primary px-6 py-7 text-primary-foreground shadow-workshop sm:px-9 sm:py-9">
        <div className="pointer-events-none absolute -right-16 -top-24 h-72 w-72 rounded-full border border-secondary/20" />
        <div className="pointer-events-none absolute -right-2 -top-10 h-52 w-52 rounded-full border border-secondary/15" />
        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <div className="mb-3 flex items-center gap-2 font-mono text-[10px] uppercase tracking-[.2em] text-secondary">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Control de administración</span>
              <ChevronRight className="h-3 w-3 opacity-60" />
              <span className="text-primary-foreground/60">Precios</span>
            </div>
            <h1 className="font-display text-4xl font-bold tracking-[-.055em] sm:text-5xl">Reglas de recargo</h1>
            <p className="mt-3 max-w-xl text-sm leading-6 text-primary-foreground/70 sm:text-base">
              Ajusta precios de catálogo con una vista previa antes de actualizar los repuestos.
            </p>
          </div>
          <div className="flex w-fit items-center gap-3 rounded-xl border border-primary-foreground/15 bg-primary-foreground/[.06] px-4 py-3">
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-secondary text-primary">
              <LockKeyhole className="h-4 w-4" />
            </div>
            <div>
              <p className="text-xs font-semibold">Acceso verificado</p>
              <p className="mt-0.5 font-mono text-[9px] uppercase tracking-wider text-primary-foreground/55">Superadministrador</p>
            </div>
          </div>
        </div>
        <div className="relative mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-primary-foreground/15 pt-4 font-mono text-[10px] uppercase tracking-wider text-primary-foreground/55">
          <span className="inline-flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-secondary" /> Precios base en USD</span>
          <span className="inline-flex items-center gap-2"><ShieldCheck className="h-3.5 w-3.5" /> Vista previa requerida para aplicar</span>
        </div>
      </header>

      <div className="mt-7 grid gap-7 xl:grid-cols-[minmax(0,1.04fr)_minmax(400px,.96fr)] xl:items-start">
        <section className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-xs" aria-labelledby="rule-builder-title">
          <div className="flex items-start justify-between gap-4 border-b border-border/80 px-5 py-5 sm:px-7">
            <div>
              <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[.18em] text-accent">
                <SlidersHorizontal className="h-3.5 w-3.5" /> Aplicación controlada
              </div>
              <h2 id="rule-builder-title" className="mt-2 font-display text-2xl font-bold tracking-tight">Definir recargo</h2>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">Primero simula el impacto; ningún precio cambia hasta confirmar.</p>
            </div>
            <span className="hidden rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[10px] text-muted-foreground sm:inline-flex">01 / CONFIGURAR</span>
          </div>

          <div className="p-5 sm:p-7">
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onPreview)} className="space-y-5" data-testid="form-pricing-preview">
                <FormField
                  control={form.control}
                  name="scope"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-sm font-semibold">Alcance de la regla</FormLabel>
                      <FormControl>
                        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Alcance de la regla">
                          {([
                            { value: 'global', title: 'Catálogo', caption: 'Todos', icon: Layers3 },
                            { value: 'category', title: 'Categoría', caption: 'Un grupo', icon: Tag },
                            { value: 'match', title: 'Coincidencia', caption: 'SKU o nombre', icon: Search },
                          ] as const).map(({ value, title, caption, icon: Icon }) => (
                            <button
                              key={value}
                              type="button"
                              role="radio"
                              aria-checked={field.value === value}
                              onClick={() => {
                                field.onChange(value);
                                form.setValue('matcher', '', { shouldValidate: true });
                              }}
                              className={`group flex min-h-[76px] items-center gap-3 rounded-xl border p-3 text-left transition ${
                                field.value === value
                                  ? 'border-accent bg-accent/[.07] ring-1 ring-accent/30'
                                  : 'border-border bg-background/70 hover:border-accent/50'
                              }`}
                              data-testid={`button-scope-${value}`}
                            >
                              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${
                                field.value === value ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground'
                              }`}><Icon className="h-4 w-4" /></span>
                              <span className="min-w-0">
                                <span className="block text-xs font-semibold">{title}</span>
                                <span className="mt-0.5 block text-[10px] text-muted-foreground">{caption}</span>
                              </span>
                            </button>
                          ))}
                        </div>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {currentValues.scope !== 'global' && (
                  <FormField
                    control={form.control}
                    name="matcher"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{currentValues.scope === 'category' ? 'Nombre de categoría' : 'Buscar repuestos'}</FormLabel>
                        <FormControl>
                          <div className="relative">
                            {currentValues.scope === 'category'
                              ? <Tag className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                              : <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />}
                            <input
                              {...field}
                              value={field.value ?? ''}
                              maxLength={120}
                              placeholder={currentValues.scope === 'category' ? 'Ej. Frenos' : 'Ej. FR-120 o pastillas delanteras'}
                              className="h-11 w-full rounded-lg border border-input bg-background pl-10 pr-3 text-sm outline-none transition placeholder:text-muted-foreground/65 focus:border-accent focus:ring-2 focus:ring-accent/15"
                              data-testid="input-pricing-matcher"
                            />
                          </div>
                        </FormControl>
                        <FormDescription className="text-[11px]">
                          {currentValues.scope === 'category'
                            ? 'Se aplicará a los productos de esta categoría.'
                            : 'Busca por SKU o nombre del repuesto.'}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                <FormField
                  control={form.control}
                  name="markupPercent"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Nuevo recargo</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <CircleDollarSign className="pointer-events-none absolute left-3 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-accent" />
                          <input
                            type="number"
                            min="0"
                            max="500"
                            step="0.1"
                            value={field.value}
                            onChange={(event) => field.onChange(event.target.value === '' ? Number.NaN : event.target.valueAsNumber)}
                            className="h-12 w-full rounded-lg border border-input bg-background pl-10 pr-12 font-mono text-lg font-semibold outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/15"
                            data-testid="input-pricing-markup"
                          />
                          <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-sm text-muted-foreground">%</span>
                        </div>
                      </FormControl>
                      <FormDescription className="text-[11px]">Entre 0% y 500%. Los precios mostrados se calculan en USD.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {previewMutation.isError && (
                  <div className="flex gap-2.5 rounded-xl border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive" role="alert" data-testid="status-preview-error">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div><p className="font-semibold">No se pudo generar la vista previa</p><p className="mt-0.5 opacity-80">{previewMutation.error.message || 'Revisa la conexión e inténtalo de nuevo.'}</p></div>
                  </div>
                )}

                <div className="flex flex-col gap-3 border-t border-border/75 pt-5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="max-w-xs text-[11px] leading-4 text-muted-foreground">La regla se guarda junto al cambio de precios para mantener trazabilidad.</p>
                  <Button
                    type="submit"
                    disabled={previewMutation.isPending || !form.formState.isValid}
                    className="h-11 w-full gap-2 px-5 sm:w-auto"
                    data-testid="button-preview-pricing"
                  >
                    {previewMutation.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    {previewMutation.isPending ? 'Calculando...' : 'Ver vista previa'}
                  </Button>
                </div>
              </form>
            </Form>
          </div>
        </section>

        <section className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-xs" aria-labelledby="preview-title">
          <div className="flex items-start justify-between gap-4 border-b border-border/80 px-5 py-5 sm:px-6">
            <div>
              <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[.18em] text-accent">
                <CircleDollarSign className="h-3.5 w-3.5" /> Impacto en catálogo
              </div>
              <h2 id="preview-title" className="mt-2 font-display text-2xl font-bold tracking-tight">Vista previa</h2>
              <p className="mt-1 text-xs text-muted-foreground">Revisa precios antes de aplicarlos.</p>
            </div>
            <span className="rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[10px] text-muted-foreground">02 / REVISAR</span>
          </div>

          <div className="space-y-4 p-5 sm:p-6">
            {previewMutation.isPending ? (
              <div className="space-y-4" aria-label="Calculando vista previa" data-testid="status-preview-loading">
                <div className="grid grid-cols-2 gap-3">
                  <div className="h-[82px] animate-pulse rounded-xl bg-muted" />
                  <div className="h-[82px] animate-pulse rounded-xl bg-muted" />
                </div>
                <div className="space-y-2 rounded-xl border border-border p-4">
                  <div className="h-3 w-2/5 animate-pulse rounded bg-muted" />
                  <div className="h-9 animate-pulse rounded bg-muted/75" />
                  <div className="h-9 animate-pulse rounded bg-muted/75" />
                </div>
              </div>
            ) : preview ? (
              <>
                {isPreviewStale && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-800/20 bg-amber-900/[.045] p-3 text-xs text-amber-950" role="status" data-testid="status-preview-stale">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
                    <span><strong>Vista previa desactualizada.</strong> Cambiaste la regla; vuelve a calcular antes de aplicar.</span>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-border bg-background/70 p-4">
                    <p className="font-mono text-[9px] uppercase tracking-[.14em] text-muted-foreground">Productos incluidos</p>
                    <p className="mt-2 font-display text-3xl font-bold tracking-tight" data-testid="text-preview-matched-count">{preview.matchedProductCount.toLocaleString('es-VE')}</p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">Coinciden con la regla</p>
                  </div>
                  <div className="rounded-xl border border-accent/25 bg-accent/[.055] p-4">
                    <p className="font-mono text-[9px] uppercase tracking-[.14em] text-muted-foreground">Precios por cambiar</p>
                    <p className="mt-2 font-display text-3xl font-bold tracking-tight text-accent" data-testid="text-preview-changed-count">{preview.changedProductCount.toLocaleString('es-VE')}</p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">Requieren actualización</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[.14em] text-muted-foreground">
                  <span className="h-px flex-1 bg-border" /> Muestra de productos <span className="h-px flex-1 bg-border" />
                </div>
                <PricePreviewTable preview={preview} />
                {applyError && (
                  <div className="flex gap-2 rounded-xl border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive" role="alert" data-testid="status-apply-error">
                    <AlertTriangle className="h-4 w-4 shrink-0" /><span>{applyError}</span>
                  </div>
                )}
                <div className="rounded-xl bg-primary/[.035] p-3.5">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                    <p className="text-[11px] leading-5 text-muted-foreground">
                      Aplicar cambiará los precios de <strong className="text-foreground">{preview.matchedProductCount}</strong> productos según esta simulación. La acción es inmediata.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  disabled={!canApply || preview.matchedProductCount === 0}
                  onClick={() => setConfirmOpen(true)}
                  className="h-11 w-full gap-2"
                  data-testid="button-open-apply-confirm"
                >
                  <Check className="h-4 w-4" /> Confirmar y aplicar regla
                </Button>
              </>
            ) : applyResult ? (
              <div className="grid min-h-[290px] place-items-center rounded-xl border border-emerald-900/15 bg-emerald-900/[.035] px-6 py-9 text-center" role="status" data-testid="status-pricing-success">
                <div className="max-w-xs">
                  <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-emerald-900/10 text-emerald-800"><Check className="h-5 w-5" /></div>
                  <p className="mt-4 text-sm font-semibold text-emerald-950">Recargo aplicado correctamente</p>
                  <p className="mt-1.5 text-xs leading-5 text-emerald-900/75">
                    {applyResult.changed.toLocaleString('es-VE')} precios actualizados de {applyResult.affected.toLocaleString('es-VE')} productos afectados.
                  </p>
                  <span className="mt-4 inline-flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[.16em] text-emerald-800">
                    <Check className="h-3 w-3" /> Cambios guardados
                  </span>
                </div>
              </div>
            ) : (
              <div className="grid min-h-[290px] place-items-center rounded-xl border border-dashed border-border bg-background/60 px-6 py-9 text-center" data-testid="status-preview-empty">
                <div className="max-w-xs">
                  <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                    <ArrowRight className="h-5 w-5" />
                  </div>
                  <p className="mt-4 text-sm font-semibold">Aún no hay una simulación</p>
                  <p className="mt-1.5 text-xs leading-5 text-muted-foreground">Configura el alcance y el porcentaje. La vista previa mostrará cuántos productos cambian y sus nuevos precios.</p>
                  <span className="mt-4 inline-flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[.16em] text-accent">
                    <span className="h-1.5 w-1.5 rounded-full bg-accent" /> Paso 1: configurar
                  </span>
                </div>
              </div>
            )}

          </div>
        </section>
      </div>

      <section className="mt-8 overflow-hidden rounded-2xl border border-card-border bg-card shadow-xs" aria-labelledby="rules-list-title">
        <div className="flex flex-col gap-3 border-b border-border/80 px-5 py-5 sm:flex-row sm:items-end sm:justify-between sm:px-7">
          <div>
            <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[.18em] text-accent">
              <Clock3 className="h-3.5 w-3.5" /> Registro de reglas
            </div>
            <h2 id="rules-list-title" className="mt-2 font-display text-2xl font-bold tracking-tight">Reglas existentes</h2>
          </div>
          {!rulesQuery.isLoading && !rulesQuery.isError && (
            <div className="flex items-center gap-3 text-xs" data-testid="text-rule-summary">
              <span className="font-mono text-muted-foreground">{rulesQuery.data?.length ?? 0} reglas</span>
              <span className="h-4 w-px bg-border" />
              <span className="inline-flex items-center gap-1.5 text-emerald-800"><span className="h-1.5 w-1.5 rounded-full bg-emerald-700" />{activeRules} activas</span>
            </div>
          )}
        </div>

        {rulesQuery.isLoading ? (
          <div className="space-y-3 p-5 sm:p-6" aria-label="Cargando reglas de recargo" data-testid="status-rules-loading">
            {[0, 1, 2].map((item) => <div key={item} className="h-[58px] animate-pulse rounded-lg bg-muted/80" />)}
          </div>
        ) : rulesQuery.isError ? (
          <div className="flex flex-col items-center px-5 py-12 text-center" role="alert" data-testid="status-rules-error">
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-destructive/10 text-destructive"><AlertTriangle className="h-5 w-5" /></div>
            <p className="mt-3 text-sm font-semibold">No se pudieron cargar las reglas</p>
            <p className="mt-1 max-w-sm text-xs text-muted-foreground">{rulesQuery.error.message || 'Comprueba la conexión e inténtalo de nuevo.'}</p>
            <Button type="button" variant="outline" size="sm" className="mt-4 gap-2" onClick={() => void rulesQuery.refetch()} data-testid="button-retry-rules">
              <RefreshCw className="h-3.5 w-3.5" /> Reintentar
            </Button>
          </div>
        ) : (rulesQuery.data ?? []).length === 0 ? (
          <div className="flex flex-col items-center px-5 py-12 text-center" data-testid="status-rules-empty">
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-muted text-muted-foreground"><Layers3 className="h-5 w-5" /></div>
            <p className="mt-3 text-sm font-semibold">Todavía no hay reglas guardadas</p>
            <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">Cuando apliques un recargo, quedará registrado aquí con su alcance y responsable.</p>
          </div>
        ) : (
          <div>
            <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(100px,.7fr)_minmax(120px,.8fr)_minmax(130px,.9fr)] gap-3 bg-muted/45 px-6 py-2.5 font-mono text-[9px] uppercase tracking-[.14em] text-muted-foreground sm:grid">
              <span>Regla / objetivo</span><span>Recargo</span><span>Estado</span><span>Responsable</span>
            </div>
            {(rulesQuery.data ?? []).map((rule) => <RuleRow key={rule.id} rule={rule} />)}
          </div>
        )}
      </section>

      <div className="mt-5 flex items-start gap-2 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-[11px] leading-5 text-muted-foreground">
        <LockKeyhole className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
        <p>Los precios se administran en USD. La conversión a bolívares se calcula con la tasa vigente al momento de compra.</p>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md" data-testid="dialog-confirm-pricing">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Aplicar recargo</DialogTitle>
            <DialogDescription>
              Esta acción actualizará los precios del catálogo. Confirma únicamente si la vista previa está correcta.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-xl border border-amber-800/20 bg-amber-900/[.045] p-4" data-testid="text-apply-confirm-details">
            <div className="flex gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
              <div className="text-xs leading-5 text-amber-950">
                <p className="font-semibold">Se afectarán {previewSnapshot?.result.matchedProductCount.toLocaleString('es-VE') ?? 0} productos.</p>
                <p className="mt-1 opacity-80">
                  Alcance: {previewSnapshot ? scopeLabels[previewSnapshot.input.scope] : ''}.
                  {previewSnapshot?.input.matcher ? ` Coincidencia: ${previewSnapshot.input.matcher}.` : ''}
                  {' '}Nuevo recargo: {previewSnapshot?.input.markupPercent ?? 0}%.
                </p>
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)} data-testid="button-cancel-apply">Volver a revisar</Button>
            <Button type="button" disabled={!canApply || applyMutation.isPending} onClick={onApply} className="gap-2" data-testid="button-confirm-apply">
              {applyMutation.isPending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {applyMutation.isPending ? 'Aplicando...' : 'Sí, aplicar recargo'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetMerchantCustomerQueryKey,
  getGetMerchantLedgerAccountQueryKey,
  getGetMerchantLedgerSummaryQueryKey,
  getGetMerchantSupplierQueryKey,
  getGetMerchantInventorySettingsQueryKey,
  getListMerchantCustomersQueryKey,
  getListMerchantInventoryAlertsQueryKey,
  getListMerchantInventoryMovementsQueryKey,
  getListMerchantLedgerAccountsQueryKey,
  getListMerchantProductVariantsQueryKey,
  getListMerchantSuppliersQueryKey,
  getListMerchantProductsQueryKey,
  useAddMerchantLedgerPayment,
  useAdjustMerchantInventory,
  useCreateMerchantCustomer,
  useCreateMerchantLedgerAccount,
  useCreateMerchantProductVariant,
  useCreateMerchantSupplier,
  useGetMerchantCustomer,
  useGetMerchantLedgerAccount,
  useGetMerchantLedgerSummary,
  useGetMerchantSupplier,
  useGetMerchantInventorySettings,
  useListMerchantCustomers,
  useListMerchantInventoryAlerts,
  useListMerchantInventoryMovements,
  useListMerchantLedgerAccounts,
  useListMerchantProductVariants,
  useListMerchantSuppliers,
  useListMerchantProducts,
  useUpdateMerchantCustomer,
  useUpdateMerchantInventorySettings,
  useUpdateMerchantInventoryVariant,
  useUpdateMerchantSupplier,
  type MerchantCustomer,
  type MerchantSupplier,
  type Product,
} from '@workspace/api-client-react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Boxes,
  Check,
  ChevronRight,
  CircleDollarSign,
  ContactRound,
  FileClock,
  History,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  Truck,
  WalletCards,
  X,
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

type Tab = 'stock' | 'contacts' | 'ledger';
type ContactKind = 'customer' | 'supplier';
type Notice = { tone: 'success' | 'error'; text: string };
type ContactValues = {
  name: string; phone: string; email: string; taxId: string; address: string; notes: string;
};
const blankContact: ContactValues = { name: '', phone: '', email: '', taxId: '', address: '', notes: '' };
const inputClass = 'h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/15';
const labelClass = 'grid gap-1.5 text-xs font-semibold text-foreground';
const usd = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value || 0);
const date = (value?: string | null) => value ? new Date(value).toLocaleDateString('es-VE', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Sin fecha límite';
const errMessage = (error: unknown) => error instanceof Error ? error.message : 'No se pudo completar la operación. Intenta de nuevo.';
type IdempotencySlot = { fingerprint: string; key: string } | null;
function idempotencyKey(slot: React.MutableRefObject<IdempotencySlot>, fingerprint: string) {
  if (!slot.current || slot.current.fingerprint !== fingerprint) {
    slot.current = { fingerprint, key: crypto.randomUUID() };
  }
  return slot.current.key;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className={labelClass}>{label}{children}</label>;
}

function ContactEditor({
  open, kind, contact, pending, onClose, onSave,
}: {
  open: boolean; kind: ContactKind; contact: MerchantCustomer | MerchantSupplier | null;
  pending: boolean; onClose: () => void; onSave: (values: ContactValues) => void;
}) {
  const [values, setValues] = useState<ContactValues>(blankContact);
  useEffect(() => {
    if (!open) return;
    setValues(contact ? {
      name: contact.name || '', phone: contact.phone || '', email: contact.email || '',
      taxId: contact.taxId || '', address: contact.address || '', notes: contact.notes || '',
    } : blankContact);
  }, [open, contact]);
  const set = (key: keyof ContactValues, value: string) => setValues((v) => ({ ...v, [key]: value }));
  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">{contact ? 'Editar contacto' : `Nuevo ${kind === 'customer' ? 'cliente' : 'proveedor'}`}</DialogTitle>
          <DialogDescription>Guarda los datos que necesitas para el trabajo diario.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4 py-2 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); onSave(values); }}>
          <Field label="Nombre o razón social"><input required minLength={2} className={inputClass} value={values.name} onChange={(e) => set('name', e.target.value)} data-testid="input-contact-name" /></Field>
          <Field label="Teléfono"><input className={inputClass} value={values.phone} onChange={(e) => set('phone', e.target.value)} data-testid="input-contact-phone" /></Field>
          <Field label="Correo"><input type="email" className={inputClass} value={values.email} onChange={(e) => set('email', e.target.value)} data-testid="input-contact-email" /></Field>
          <Field label="RIF / identificación fiscal"><input className={inputClass} value={values.taxId} onChange={(e) => set('taxId', e.target.value)} data-testid="input-contact-taxid" /></Field>
          <Field label="Dirección"><input className={inputClass} value={values.address} onChange={(e) => set('address', e.target.value)} data-testid="input-contact-address" /></Field>
          <Field label="Notas"><input className={inputClass} value={values.notes} onChange={(e) => set('notes', e.target.value)} data-testid="input-contact-notes" /></Field>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
            <Button type="submit" disabled={pending}>{pending ? 'Guardando…' : <><Check className="h-4 w-4" /> Guardar contacto</>}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function MerchantErpPage() {
  const client = useQueryClient();
  const [tab, setTab] = useState<Tab>('stock');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [search, setSearch] = useState('');
  const [inventoryPage, setInventoryPage] = useState(1);
  const [contactKind, setContactKind] = useState<ContactKind>('customer');
  const [contactEditorOpen, setContactEditorOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<MerchantCustomer | MerchantSupplier | null>(null);
  const [contactDetail, setContactDetail] = useState<{ kind: ContactKind; id: string } | null>(null);
  const [accountDetailId, setAccountDetailId] = useState('');
  const [variantProduct, setVariantProduct] = useState<Product | null>(null);
  const [adjustmentOpen, setAdjustmentOpen] = useState(false);
  const [variantOpen, setVariantOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountType, setAccountType] = useState<'receivable' | 'payable'>('receivable');
  const [adjustmentProductId, setAdjustmentProductId] = useState('');
  const [adjustmentVariantId, setAdjustmentVariantId] = useState('');
  const [adjustmentMovementType, setAdjustmentMovementType] = useState<'adjustment' | 'purchase' | 'damage'>('adjustment');
  const [thresholdInput, setThresholdInput] = useState('5');
  const [adjustmentQuantity, setAdjustmentQuantity] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [variantForm, setVariantForm] = useState({ sku: '', brand: '', measure: '', side: '', size: '', color: '', condition: 'new', basePriceUsd: '', stock: '' });
  const [accountForm, setAccountForm] = useState({ partyId: '', description: '', totalUsd: '', dueDate: '' });
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentCurrency, setPaymentCurrency] = useState<'USD' | 'Bs'>('USD');
  const [paymentMethod, setPaymentMethod] = useState('cash_usd');
  const [paymentNote, setPaymentNote] = useState('');
  const accountIdempotency = useRef<IdempotencySlot>(null);
  const paymentIdempotency = useRef<IdempotencySlot>(null);

  const customersQuery = useListMerchantCustomers();
  const suppliersQuery = useListMerchantSuppliers();
  const merchantProductsQuery = useListMerchantProducts({
    page: inventoryPage,
    pageSize: 50,
    search: tab === 'stock' ? (search.trim() || undefined) : undefined,
  }, {
    query: { queryKey: getListMerchantProductsQueryKey({ page: inventoryPage, pageSize: 50, search: tab === 'stock' ? (search.trim() || undefined) : undefined }) },
  });
  const ledgerQuery = useListMerchantLedgerAccounts();
  const ledgerSummaryQuery = useGetMerchantLedgerSummary({
    query: { queryKey: getGetMerchantLedgerSummaryQueryKey() },
  });
  const alertsQuery = useListMerchantInventoryAlerts();
  const inventorySettingsQuery = useGetMerchantInventorySettings({
    query: { queryKey: getGetMerchantInventorySettingsQueryKey() },
  });
  const movementsQuery = useListMerchantInventoryMovements({ limit: 20 });
  const activeVariantsProductId = adjustmentOpen ? adjustmentProductId : (variantProduct?.id ?? '');
  const variantsQuery = useListMerchantProductVariants(activeVariantsProductId, {
    query: { enabled: Boolean(activeVariantsProductId), queryKey: getListMerchantProductVariantsQueryKey(activeVariantsProductId) },
  });
  const customerDetailQuery = useGetMerchantCustomer(contactDetail?.kind === 'customer' ? contactDetail.id : '', {
    query: { enabled: contactDetail?.kind === 'customer', queryKey: getGetMerchantCustomerQueryKey(contactDetail?.kind === 'customer' ? contactDetail.id : '') },
  });
  const supplierDetailQuery = useGetMerchantSupplier(contactDetail?.kind === 'supplier' ? contactDetail.id : '', {
    query: { enabled: contactDetail?.kind === 'supplier', queryKey: getGetMerchantSupplierQueryKey(contactDetail?.kind === 'supplier' ? contactDetail.id : '') },
  });
  const accountDetailQuery = useGetMerchantLedgerAccount(accountDetailId, {
    query: { enabled: Boolean(accountDetailId), queryKey: getGetMerchantLedgerAccountQueryKey(accountDetailId) },
  });

  const createCustomer = useCreateMerchantCustomer();
  const updateCustomer = useUpdateMerchantCustomer();
  const createSupplier = useCreateMerchantSupplier();
  const updateSupplier = useUpdateMerchantSupplier();
  const createVariant = useCreateMerchantProductVariant();
  const updateVariant = useUpdateMerchantInventoryVariant();
  const adjustInventory = useAdjustMerchantInventory();
  const updateSettings = useUpdateMerchantInventorySettings();
  const createAccount = useCreateMerchantLedgerAccount();
  const addPayment = useAddMerchantLedgerPayment();

  const customers = customersQuery.data ?? [];
  const suppliers = suppliersQuery.data ?? [];
  const products = merchantProductsQuery.data?.items ?? [];
  const accounts = ledgerQuery.data ?? [];
  const alerts = alertsQuery.data ?? [];
  const movements = movementsQuery.data ?? [];
  const contacts = contactKind === 'customer' ? customers : suppliers;
  const filteredContacts = contacts.filter((item) => `${item.name} ${item.phone} ${item.taxId}`.toLowerCase().includes(search.toLowerCase()));
  const filteredAccounts = accounts.filter((item) => `${item.partyName} ${item.description}`.toLowerCase().includes(search.toLowerCase()));
  const filteredProducts = products;
  const ledgerSummary = ledgerSummaryQuery.data;
  const openReceivables = ledgerSummary?.receivablesUsd ?? 0;
  const openPayables = ledgerSummary?.payablesUsd ?? 0;
  const lowStockCount = alerts.length;
  const selectedAdjustmentProduct = products.find((product) => product.id === adjustmentProductId);
  const variantStock = variantsQuery.data ?? [];
  const recentCustomerSales = customerDetailQuery.data?.sales ?? [];

  useEffect(() => {
    if (adjustmentOpen) {
      setAdjustmentQuantity('');
      setAdjustmentReason('');
    }
  }, [adjustmentOpen]);
  useEffect(() => {
    if (variantOpen) setVariantForm({ sku: '', brand: '', measure: '', side: '', size: '', color: '', condition: 'new', basePriceUsd: '', stock: '' });
  }, [variantOpen]);
  useEffect(() => {
    if (accountOpen) {
      setAccountType('receivable');
      setAccountForm({ partyId: '', description: '', totalUsd: '', dueDate: '' });
    }
  }, [accountOpen]);
  useEffect(() => {
    if (settingsOpen) setThresholdInput(String(inventorySettingsQuery.data?.lowStockThreshold ?? 5));
  }, [settingsOpen, inventorySettingsQuery.data?.lowStockThreshold]);

  const invalidateContacts = (kind: ContactKind, id?: string) => {
    client.invalidateQueries({ queryKey: kind === 'customer' ? getListMerchantCustomersQueryKey() : getListMerchantSuppliersQueryKey() });
    if (id) client.invalidateQueries({ queryKey: kind === 'customer' ? getGetMerchantCustomerQueryKey(id) : getGetMerchantSupplierQueryKey(id) });
  };
  const announce = (tone: Notice['tone'], text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice(null), 4500);
  };
  const startContact = (kind: ContactKind, contact: MerchantCustomer | MerchantSupplier | null = null) => {
    setContactKind(kind); setEditingContact(contact); setContactEditorOpen(true);
  };
  const saveContact = (values: ContactValues) => {
    const payload = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()])) as ContactValues;
    const finish = () => {
      invalidateContacts(contactKind, editingContact?.id);
      setContactEditorOpen(false);
      announce('success', editingContact ? 'Contacto actualizado.' : 'Contacto guardado.');
    };
    const fail = (error: unknown) => announce('error', errMessage(error));
    if (contactKind === 'customer') {
      if (editingContact) updateCustomer.mutate({ customerId: editingContact.id, data: payload }, { onSuccess: finish, onError: fail });
      else createCustomer.mutate({ data: payload }, { onSuccess: finish, onError: fail });
    } else if (editingContact) {
      updateSupplier.mutate({ supplierId: editingContact.id, data: payload }, { onSuccess: finish, onError: fail });
    } else createSupplier.mutate({ data: payload }, { onSuccess: finish, onError: fail });
  };
  const totalPending = createCustomer.isPending || updateCustomer.isPending || createSupplier.isPending || updateSupplier.isPending;
  const openAdjust = (product?: Product) => {
    setAdjustmentProductId(product?.id ?? products[0]?.id ?? '');
    setAdjustmentVariantId('');
    setAdjustmentMovementType('adjustment');
    setAdjustmentOpen(true);
  };
  const submitAdjustment = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    adjustInventory.mutate({
      data: {
        productId: adjustmentProductId,
        variantId: adjustmentVariantId || null,
        quantityDelta: Number(adjustmentQuantity),
        movementType: adjustmentMovementType,
        reason: adjustmentReason.trim(),
      },
    }, {
      onSuccess: () => {
        client.invalidateQueries({ queryKey: getListMerchantInventoryMovementsQueryKey() });
        client.invalidateQueries({ queryKey: getListMerchantInventoryAlertsQueryKey() });
        client.invalidateQueries({ queryKey: getListMerchantProductsQueryKey() });
        if (adjustmentProductId) client.invalidateQueries({ queryKey: getListMerchantProductVariantsQueryKey(adjustmentProductId) });
        setAdjustmentOpen(false);
        announce('success', 'Movimiento de inventario registrado.');
      },
      onError: (error) => announce('error', errMessage(error)),
    });
  };
  const submitVariant = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!variantProduct) return;
    const data = {
      sku: variantForm.sku.trim(),
      brand: variantForm.brand.trim(),
      measure: variantForm.measure.trim(),
      side: variantForm.side.trim(),
      size: variantForm.size.trim(),
      color: variantForm.color.trim(),
      condition: variantForm.condition as 'new' | 'used' | 'refurbished',
      basePriceUsd: Number(variantForm.basePriceUsd),
      stock: Number(variantForm.stock),
    };
    createVariant.mutate({ productId: variantProduct.id, data }, {
      onSuccess: () => {
        client.invalidateQueries({ queryKey: getListMerchantProductVariantsQueryKey(variantProduct.id) });
        client.invalidateQueries({ queryKey: getListMerchantInventoryAlertsQueryKey() });
        setVariantOpen(false); announce('success', 'Variante agregada al inventario.');
      },
      onError: (error) => announce('error', errMessage(error)),
    });
  };
  const submitAccount = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const accountData = {
      accountType,
      ...(accountType === 'receivable' ? { customerId: accountForm.partyId || null } : { supplierId: accountForm.partyId || null }),
      description: accountForm.description.trim(),
      totalUsd: Number(accountForm.totalUsd),
      dueDate: accountForm.dueDate || null,
    };
    const data = { ...accountData, idempotencyKey: idempotencyKey(accountIdempotency, JSON.stringify(accountData)) };
    createAccount.mutate({ data }, {
      onSuccess: () => {
        accountIdempotency.current = null;
        client.invalidateQueries({ queryKey: getListMerchantLedgerAccountsQueryKey() });
        client.invalidateQueries({ queryKey: getListMerchantCustomersQueryKey() });
        client.invalidateQueries({ queryKey: getListMerchantSuppliersQueryKey() });
        client.invalidateQueries({ queryKey: getGetMerchantLedgerSummaryQueryKey() });
        setAccountOpen(false); announce('success', 'Cuenta abierta en el auxiliar.');
      },
      onError: (error) => announce('error', errMessage(error)),
    });
  };
  const submitPayment = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const account = accountDetailQuery.data;
    if (!account) return;
    const paymentData = {
      amount: Number(paymentAmount),
      currency: paymentCurrency,
      method: paymentMethod as 'cash_usd' | 'cash_bs' | 'mobile_payment' | 'bank_transfer' | 'zelle' | 'binance_usdt' | 'pos' | 'other',
      note: paymentNote.trim() || undefined,
    };
    const data = { ...paymentData, idempotencyKey: idempotencyKey(paymentIdempotency, JSON.stringify({ accountId: account.id, ...paymentData })) };
    addPayment.mutate({ accountId: account.id, data }, {
      onSuccess: (updated) => {
        paymentIdempotency.current = null;
        client.setQueryData(getGetMerchantLedgerAccountQueryKey(account.id), updated);
        client.invalidateQueries({ queryKey: getListMerchantLedgerAccountsQueryKey() });
        client.invalidateQueries({ queryKey: getListMerchantCustomersQueryKey() });
        client.invalidateQueries({ queryKey: getListMerchantSuppliersQueryKey() });
        client.invalidateQueries({ queryKey: getGetMerchantLedgerSummaryQueryKey() });
        setPaymentAmount(''); setPaymentNote(''); announce('success', 'Abono registrado y saldo actualizado.');
      },
      onError: (error) => announce('error', errMessage(error)),
    });
  };

  const allLoading = customersQuery.isLoading || suppliersQuery.isLoading || merchantProductsQuery.isLoading || ledgerQuery.isLoading || ledgerSummaryQuery.isLoading;
  const anyError = customersQuery.isError || suppliersQuery.isError || merchantProductsQuery.isError || ledgerQuery.isError || ledgerSummaryQuery.isError || inventorySettingsQuery.isError;
  const retryQueries = () => {
    customersQuery.refetch(); suppliersQuery.refetch(); merchantProductsQuery.refetch(); ledgerQuery.refetch(); ledgerSummaryQuery.refetch(); inventorySettingsQuery.refetch();
  };

  return (
    <main className="min-h-[100dvh] bg-background">
      <div className="mx-auto max-w-[1500px] px-4 pb-14 pt-7 sm:px-6 lg:px-10 lg:pt-10">
        <header className="flex flex-col justify-between gap-5 border-b border-border pb-7 lg:flex-row lg:items-end">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-accent">
              <span className="h-2 w-2 rounded-sm bg-secondary" /> Ruta 44 <span className="text-muted-foreground">/ Operación</span>
            </div>
            <h1 className="mt-3 font-display text-3xl font-medium tracking-[-0.02em] sm:text-5xl">Centro de operaciones</h1>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">Existencias, relaciones comerciales y saldos pendientes. Todo lo esencial del mostrador, en un solo lugar.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {tab === 'stock' && <>
              <Button variant="outline" onClick={() => setSettingsOpen(true)}><Settings2 className="h-4 w-4" /> Umbral de stock</Button>
              <Button onClick={() => openAdjust()}><SlidersHorizontal className="h-4 w-4" /> Ajustar existencia</Button>
            </>}
            {tab === 'contacts' && <Button onClick={() => startContact(contactKind)}><Plus className="h-4 w-4" /> Nuevo {contactKind === 'customer' ? 'cliente' : 'proveedor'}</Button>}
            {tab === 'ledger' && <Button onClick={() => setAccountOpen(true)}><Plus className="h-4 w-4" /> Nueva cuenta</Button>}
          </div>
        </header>

        {notice && <div role="status" className={`mt-4 flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${notice.tone === 'success' ? 'border-emerald-700/20 bg-emerald-700/5 text-emerald-800' : 'border-destructive/20 bg-destructive/5 text-destructive'}`}>
          <span>{notice.text}</span><button onClick={() => setNotice(null)} aria-label="Cerrar aviso" className="rounded-md p-1 hover:bg-black/5"><X className="h-4 w-4" /></button>
        </div>}

        <section className="mt-6 grid gap-3 sm:grid-cols-3">
          <Metric icon={Boxes} label="Alertas de stock" value={String(lowStockCount)} detail={lowStockCount ? 'Artículos para revisar' : 'Sin alertas pendientes'} tone={lowStockCount ? 'warning' : 'green'} />
          <Metric icon={ArrowDownLeft} label="Por cobrar" value={usd(openReceivables)} detail={`${ledgerSummary?.openReceivablesCount ?? 0} cuentas abiertas`} />
          <Metric icon={ArrowUpRight} label="Por pagar" value={usd(openPayables)} detail={`${ledgerSummary?.openPayablesCount ?? 0} cuentas abiertas`} />
        </section>

        <nav className="mt-8 flex flex-wrap items-end gap-x-5 gap-y-2 border-b border-border pb-2" aria-label="Secciones ERP">
          <div className="grid gap-1">
            <span className="px-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Base</span>
            <div className="flex gap-1">
              {([
                ['stock', Boxes, 'Inventario'],
                ['contacts', ContactRound, 'Contactos'],
              ] as const).map(([key, Icon, label]) => <button key={key} onClick={() => { setTab(key); setSearch(''); if (key === 'stock') setInventoryPage(1); }} className={`relative flex shrink-0 items-center gap-2 px-3 py-2 text-sm font-semibold transition ${tab === key ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`} aria-current={tab === key ? 'page' : undefined} data-testid={`tab-erp-${key}`}>
                <Icon className="h-4 w-4" />{label}{tab === key && <span className="absolute inset-x-2 -bottom-2 h-[2px] bg-secondary" />}
              </button>)}
            </div>
          </div>
          <div className="grid gap-1">
            <span className="px-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Esencial</span>
            <button onClick={() => { setTab('ledger'); setSearch(''); }} className={`relative flex shrink-0 items-center gap-2 px-3 py-2 text-sm font-semibold transition ${tab === 'ledger' ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`} aria-current={tab === 'ledger' ? 'page' : undefined} data-testid="tab-erp-ledger">
              <WalletCards className="h-4 w-4" />Cuentas y saldos{tab === 'ledger' && <span className="absolute inset-x-2 -bottom-2 h-[2px] bg-secondary" />}
            </button>
          </div>
          <div className="ml-auto hidden items-center gap-2 pb-2 text-xs text-muted-foreground sm:flex">
            <span className="font-semibold uppercase tracking-[0.12em]">Avanzado</span>
            <span className="rounded-full border border-dashed border-border px-2 py-1">Próximamente</span>
          </div>
        </nav>
        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground sm:hidden">
          <span><strong className="font-semibold text-foreground">Avanzado</strong> · Espacio reservado para nuevas herramientas.</span>
          <span className="shrink-0 rounded-full border border-border px-2 py-1 text-[10px]">Próximamente</span>
        </div>

        {allLoading ? <div className="mt-6 grid gap-4">
          <div className="h-14 rounded-xl bg-muted" /><div className="h-64 rounded-xl bg-muted" />
        </div> : anyError ? <section className="mt-6 rounded-xl border border-destructive/20 bg-card p-8 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-destructive" /><h2 className="mt-3 font-display text-xl font-medium">No pudimos cargar el espacio de trabajo</h2>
          <p className="mt-1 text-sm text-muted-foreground">Verifica tu conexión e intenta actualizar la información.</p>
          <Button variant="outline" className="mt-4" onClick={retryQueries}>Reintentar</Button>
        </section> : <>
          {(tab === 'stock' || tab === 'contacts' || tab === 'ledger') && <div className="mt-5 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="relative w-full sm:max-w-sm"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={(e) => { setSearch(e.target.value); if (tab === 'stock') setInventoryPage(1); }} placeholder={tab === 'stock' ? 'Buscar repuesto o SKU' : tab === 'contacts' ? 'Buscar nombre, teléfono o RIF' : 'Buscar cuenta o descripción'} className={`${inputClass} pl-9`} aria-label="Buscar en esta sección" data-testid="input-erp-search" /></div>
            {tab === 'contacts' && <div className="flex rounded-lg border border-border bg-muted/40 p-1">
              {(['customer', 'supplier'] as const).map((kind) => <button key={kind} onClick={() => { setContactKind(kind); setSearch(''); }} className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${contactKind === kind ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}>{kind === 'customer' ? 'Clientes' : 'Proveedores'}</button>)}
            </div>}
            {tab === 'ledger' && <div className="flex gap-4 font-mono text-[11px] text-muted-foreground"><span>POR COBRAR <b className="ml-1 text-foreground">{usd(openReceivables)}</b></span><span>POR PAGAR <b className="ml-1 text-foreground">{usd(openPayables)}</b></span></div>}
          </div>}

          {tab === 'stock' && <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(320px,.8fr)]">
            <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-xs">
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div><h2 className="font-display text-xl font-medium">Catálogo de existencias</h2><p className="mt-0.5 text-xs text-muted-foreground">{merchantProductsQuery.data?.total ?? 0} productos en este comercio</p></div>
                <span className="rounded-full bg-muted px-2.5 py-1 font-mono text-[10px] text-muted-foreground">Página {merchantProductsQuery.data?.page ?? inventoryPage} / {merchantProductsQuery.data?.totalPages ?? 1}</span>
              </div>
              {filteredProducts.length === 0 ? <Empty icon={Boxes} title={products.length ? 'No hay coincidencias' : 'Aún no hay productos'} text={products.length ? 'Prueba con otro nombre o SKU.' : 'Los productos disponibles aparecerán aquí para que puedas agregar variantes y registrar movimientos.'} /> :
                <div className="divide-y divide-border">
                  {filteredProducts.map((product) => {
                    const productAlerts = alerts.filter((alert) => alert.productId === product.id);
                    return <div key={product.id} className="flex flex-col gap-3 px-5 py-4 transition hover:bg-muted/25 sm:flex-row sm:items-center sm:justify-between" data-testid={`row-erp-product-${product.id}`}>
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary text-secondary"><span className="font-mono text-[10px] font-medium">{product.sku.slice(0, 5).toUpperCase()}</span></div>
                        <div className="min-w-0"><p className="truncate text-sm font-semibold">{product.name}</p><p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{product.sku} <span className="font-sans">· {product.category}</span></p></div>
                      </div>
                      <div className="flex items-center justify-between gap-3 sm:justify-end">
                        <div className="min-w-16 text-right"><p className={`font-mono text-sm font-medium tabular-nums ${productAlerts.length || product.stock <= (inventorySettingsQuery.data?.lowStockThreshold ?? 5) ? 'text-amber-800' : ''}`}>{product.stock}</p><p className="text-[10px] text-muted-foreground">unidades</p></div>
                        <div className="flex gap-1">
                          <button className="rounded-lg border border-border p-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Ver variantes de ${product.name}`} onClick={() => setVariantProduct(product)}><ChevronRight className="h-4 w-4" /></button>
                          <button className="rounded-lg border border-border p-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Ajustar stock de ${product.name}`} onClick={() => openAdjust(product)}><SlidersHorizontal className="h-4 w-4" /></button>
                        </div>
                      </div>
                    </div>;
                  })}
                </div>}
              <div className="flex items-center justify-between border-t border-border px-5 py-3">
                <span className="text-xs text-muted-foreground">Se muestran hasta 50 productos por página.</span>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={inventoryPage <= 1 || merchantProductsQuery.isFetching} onClick={() => setInventoryPage((page) => Math.max(1, page - 1))}>Anterior</Button>
                  <Button type="button" size="sm" variant="outline" disabled={inventoryPage >= (merchantProductsQuery.data?.totalPages ?? 1) || merchantProductsQuery.isFetching} onClick={() => setInventoryPage((page) => page + 1)}>Siguiente</Button>
                </div>
              </div>
            </section>
            <div className="grid content-start gap-5">
              <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-xs">
                <div className="flex items-start justify-between border-b border-border px-5 py-4"><div><div className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-700" /><h2 className="font-display text-xl font-medium">Reponer pronto</h2></div><p className="mt-1 text-xs text-muted-foreground">Al nivel o por debajo de tu umbral</p></div><span className="rounded-full bg-amber-100 px-2 py-1 font-mono text-xs font-medium text-amber-900">{lowStockCount}</span></div>
                {alertsQuery.isLoading ? <div className="space-y-3 p-5"><div className="h-9 rounded bg-muted" /><div className="h-9 rounded bg-muted" /></div> : alertsQuery.isError ? <div className="p-5 text-sm text-destructive"><p>No se pudieron cargar las alertas.</p><button className="mt-2 underline" onClick={() => alertsQuery.refetch()}>Reintentar</button></div> : alerts.length === 0 ? <p className="px-5 py-7 text-center text-sm text-muted-foreground">Sin artículos por reponer.</p> : <div className="divide-y divide-border">{alerts.slice(0, 6).map((alert, index) => <div key={`${alert.productId}-${alert.variantId ?? index}`} className="flex items-center justify-between gap-3 px-5 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{alert.productName}</p><p className="font-mono text-[10px] text-muted-foreground">{alert.sku} · {alert.itemType === 'variant' ? 'Variante' : 'Producto'}</p></div><span className="shrink-0 font-mono text-xs font-medium text-amber-800">{alert.stock} / {alert.threshold}</span></div>)}</div>}
              </section>
              <section className="overflow-hidden rounded-xl border border-card-border bg-card shadow-xs">
                <div className="flex items-center justify-between border-b border-border px-5 py-4"><div><h2 className="font-display text-xl font-medium">Últimos movimientos</h2><p className="mt-0.5 text-xs text-muted-foreground">Registro reciente de cambios en stock</p></div><History className="h-4 w-4 text-muted-foreground" /></div>
                {movementsQuery.isLoading ? <div className="p-5"><div className="h-24 rounded bg-muted" /></div> : movementsQuery.isError ? <div className="p-5 text-sm text-destructive"><p>No se pudo cargar el historial.</p><button className="mt-2 underline" onClick={() => movementsQuery.refetch()}>Reintentar</button></div> : movements.length === 0 ? <p className="px-5 py-7 text-center text-sm text-muted-foreground">Todavía no hay movimientos registrados.</p> : <div className="divide-y divide-border">{movements.slice(0, 5).map((movement) => <div key={movement.id} className="flex items-start justify-between gap-3 px-5 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{movement.productName}</p><p className="mt-0.5 truncate text-xs text-muted-foreground">{movement.reason}</p><p className="mt-1 text-xs font-medium text-muted-foreground">{date(movement.createdAt)} · {movement.movementType}</p></div><span className={`font-mono text-sm font-medium ${movement.quantityDelta > 0 ? 'text-emerald-800' : 'text-destructive'}`}>{movement.quantityDelta > 0 ? '+' : ''}{movement.quantityDelta}</span></div>)}</div>}
              </section>
            </div>
          </div>}

          {tab === 'contacts' && <section className="mt-5 overflow-hidden rounded-xl border border-card-border bg-card shadow-xs">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-border bg-muted/35 px-5 py-3 text-xs font-medium text-muted-foreground sm:grid-cols-[minmax(220px,1.5fr)_minmax(130px,1fr)_minmax(130px,1fr)_auto]"><span>Contacto</span><span className="hidden sm:block">Teléfono</span><span className="hidden sm:block">Saldo abierto</span><span> </span></div>
            {filteredContacts.length === 0 ? <Empty icon={contactKind === 'customer' ? ContactRound : Truck} title={contacts.length ? 'No hay coincidencias' : `Todavía no tienes ${contactKind === 'customer' ? 'clientes' : 'proveedores'}`} text={contacts.length ? 'Prueba con otro término de búsqueda.' : 'Registra contactos para tener sus datos e historial comercial a mano.'} action={<Button onClick={() => startContact(contactKind)}><Plus className="h-4 w-4" /> Agregar {contactKind === 'customer' ? 'cliente' : 'proveedor'}</Button>} /> :
              <div className="divide-y divide-border">{filteredContacts.map((contact) => <div key={contact.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-5 py-4 transition hover:bg-muted/20 sm:grid-cols-[minmax(220px,1.5fr)_minmax(130px,1fr)_minmax(130px,1fr)_auto]" data-testid={`row-contact-${contact.id}`}>
                <button className="min-w-0 text-left" onClick={() => setContactDetail({ kind: contactKind, id: contact.id })}><p className="truncate text-sm font-semibold">{contact.name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{contact.email || contact.taxId || 'Sin correo ni RIF'}</p></button>
                <span className="hidden font-mono text-xs text-muted-foreground sm:block">{contact.phone || '—'}</span>
                <span className={`hidden font-mono text-xs font-semibold tabular-nums sm:block ${contact.openBalanceUsd > 0 ? 'text-amber-900' : 'text-muted-foreground'}`}>{usd(contact.openBalanceUsd)}</span>
                <div className="flex justify-end gap-1"><button onClick={() => setContactDetail({ kind: contactKind, id: contact.id })} className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Ver historial de ${contact.name}`}><FileClock className="h-4 w-4" /></button><button onClick={() => startContact(contactKind, contact)} className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Editar ${contact.name}`}>Editar</button></div>
              </div>)}</div>}
          </section>}

          {tab === 'ledger' && <section className="mt-5 overflow-hidden rounded-xl border border-card-border bg-card shadow-xs">
            <div className="hidden grid-cols-[minmax(180px,1.2fr)_minmax(180px,1.4fr)_100px_100px_110px_110px_auto] gap-3 border-b border-border bg-muted/35 px-5 py-3 text-xs font-medium text-muted-foreground lg:grid"><span>Relación</span><span>Descripción</span><span>Tipo</span><span>Estado</span><span>Total</span><span>Pendiente</span><span /></div>
            {filteredAccounts.length === 0 ? <Empty icon={WalletCards} title={accounts.length ? 'No hay coincidencias' : 'El auxiliar está despejado'} text={accounts.length ? 'Prueba con otro nombre o descripción.' : 'Crea cuentas por cobrar a clientes o por pagar a proveedores; registra abonos parciales desde cada cuenta.'} action={<Button onClick={() => setAccountOpen(true)}><Plus className="h-4 w-4" /> Abrir cuenta</Button>} /> :
              <div className="divide-y divide-border">{filteredAccounts.map((account) => <button key={account.id} onClick={() => { setAccountDetailId(account.id); setPaymentAmount(''); }} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-4 text-left transition hover:bg-muted/25 lg:grid-cols-[minmax(180px,1.2fr)_minmax(180px,1.4fr)_100px_100px_110px_110px_auto]" data-testid={`row-account-${account.id}`}>
                <div className="min-w-0"><p className="truncate text-sm font-semibold">{account.partyName}</p><p className="mt-1 truncate text-xs text-muted-foreground lg:hidden">{account.description}</p></div>
                <p className="hidden truncate text-sm text-muted-foreground lg:block">{account.description}</p>
                <span className={`hidden w-fit rounded-full px-2 py-1 text-[10px] font-semibold lg:inline-flex ${account.accountType === 'receivable' ? 'bg-emerald-800/8 text-emerald-900' : 'bg-amber-800/10 text-amber-950'}`}>{account.accountType === 'receivable' ? 'Cobrar' : 'Pagar'}</span>
                <span className={`hidden w-fit rounded-full px-2 py-1 text-[10px] font-semibold lg:inline-flex ${account.status === 'open' ? 'bg-amber-100 text-amber-900' : 'bg-muted text-muted-foreground'}`}>{account.status === 'open' ? 'Abierta' : 'Pagada'}</span>
                <span className="hidden font-mono text-xs tabular-nums lg:block">{usd(account.totalUsd)}</span>
                <span className="text-right font-mono text-xs font-medium tabular-nums text-foreground lg:text-left">{usd(account.balanceUsd)}<span className="block text-[9px] font-sans font-normal text-muted-foreground lg:hidden">{account.accountType === 'receivable' ? 'por cobrar' : 'por pagar'}</span></span>
                <ChevronRight className="hidden h-4 w-4 text-muted-foreground lg:block" />
              </button>)}</div>}
          </section>}
        </>}
      </div>

      <ContactEditor open={contactEditorOpen} kind={contactKind} contact={editingContact} pending={totalPending} onClose={() => setContactEditorOpen(false)} onSave={saveContact} />

      <Dialog open={Boolean(variantProduct)} onOpenChange={(open) => { if (!open) setVariantProduct(null); }}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle className="font-display text-2xl">Variantes de inventario</DialogTitle><DialogDescription>{variantProduct?.name} <span className="font-mono">· {variantProduct?.sku}</span></DialogDescription></DialogHeader>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 p-3"><p className="text-xs text-muted-foreground">La existencia de cada variante se gestiona con movimientos registrados.</p><Button size="sm" onClick={() => setVariantOpen(true)}><Plus className="h-4 w-4" /> Variante</Button></div>
          {variantsQuery.isLoading ? <div className="space-y-2 py-4"><div className="h-12 rounded bg-muted" /><div className="h-12 rounded bg-muted" /></div> : variantsQuery.isError ? <div className="py-6 text-sm text-destructive">No se pudieron cargar las variantes. <button onClick={() => variantsQuery.refetch()} className="underline">Reintentar</button></div> : variantStock.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">Este producto aún no tiene variantes de inventario.</p> : <div className="divide-y divide-border rounded-xl border border-border">{variantStock.map((variant) => <div key={variant.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><div><p className="text-sm font-semibold">{[variant.brand, variant.measure, variant.side, variant.size, variant.color].filter(Boolean).join(' · ') || 'Variante sin detalles'}</p><p className="mt-1 font-mono text-[10px] text-muted-foreground">{variant.sku} · {variant.condition} · {usd(variant.priceUsd)}</p></div><div className="flex items-center gap-3"><span className="font-mono text-xs font-medium">{variant.stock} uds.</span><button onClick={() => updateVariant.mutate({ variantId: variant.id, data: { isActive: !variant.isActive } }, { onSuccess: () => { client.invalidateQueries({ queryKey: getListMerchantProductVariantsQueryKey(variant.productId) }); announce('success', variant.isActive ? 'Variante desactivada.' : 'Variante activada.'); }, onError: (error) => announce('error', errMessage(error)) })} className={`rounded-full px-2.5 py-1 text-[10px] font-medium ${variant.isActive ? 'bg-emerald-800/10 text-emerald-900' : 'bg-muted text-muted-foreground'}`}>{variant.isActive ? 'Activa' : 'Inactiva'}</button></div></div>)}</div>}
        </DialogContent>
      </Dialog>

      <Dialog open={variantOpen} onOpenChange={(open) => setVariantOpen(open)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle className="font-display text-2xl">Agregar variante</DialogTitle><DialogDescription>Detalla cómo identificas esta presentación y su precio base.</DialogDescription></DialogHeader>
          <form onSubmit={submitVariant} className="grid gap-4 py-2 sm:grid-cols-2">
            <Field label="SKU de variante"><input required className={inputClass} value={variantForm.sku} onChange={(e) => setVariantForm((v) => ({ ...v, sku: e.target.value }))} /></Field>
            <Field label="Marca"><input className={inputClass} value={variantForm.brand} onChange={(e) => setVariantForm((v) => ({ ...v, brand: e.target.value }))} /></Field>
            <Field label="Medida"><input className={inputClass} value={variantForm.measure} onChange={(e) => setVariantForm((v) => ({ ...v, measure: e.target.value }))} /></Field><Field label="Lado"><input className={inputClass} value={variantForm.side} onChange={(e) => setVariantForm((v) => ({ ...v, side: e.target.value }))} /></Field>
            <Field label="Tamaño"><input className={inputClass} value={variantForm.size} onChange={(e) => setVariantForm((v) => ({ ...v, size: e.target.value }))} /></Field><Field label="Color"><input className={inputClass} value={variantForm.color} onChange={(e) => setVariantForm((v) => ({ ...v, color: e.target.value }))} /></Field>
            <Field label="Condición"><select className={inputClass} value={variantForm.condition} onChange={(e) => setVariantForm((v) => ({ ...v, condition: e.target.value }))}><option value="new">Nuevo</option><option value="used">Usado</option><option value="refurbished">Reacondicionado</option></select></Field>
            <Field label="Precio base USD"><input required type="number" min="0" step=".01" className={inputClass} value={variantForm.basePriceUsd} onChange={(e) => setVariantForm((v) => ({ ...v, basePriceUsd: e.target.value }))} /></Field>
            <Field label="Existencia inicial"><input required type="number" min="0" step="1" className={inputClass} value={variantForm.stock} onChange={(e) => setVariantForm((v) => ({ ...v, stock: e.target.value }))} /></Field>
            <DialogFooter className="sm:col-span-2"><Button type="button" variant="outline" onClick={() => setVariantOpen(false)}>Cancelar</Button><Button type="submit" disabled={createVariant.isPending}>{createVariant.isPending ? 'Guardando…' : 'Agregar variante'}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={adjustmentOpen} onOpenChange={setAdjustmentOpen}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg"><DialogHeader><DialogTitle className="font-display text-2xl">Registrar movimiento</DialogTitle><DialogDescription>El sistema conservará el stock anterior, el nuevo y el motivo.</DialogDescription></DialogHeader>
          <form onSubmit={submitAdjustment} className="grid gap-4 py-2">
            <Field label="Producto"><select required className={inputClass} value={adjustmentProductId} onChange={(e) => { setAdjustmentProductId(e.target.value); setAdjustmentVariantId(''); }}><option value="">Selecciona un producto</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></Field>
            <Field label="Variante (opcional)"><select className={inputClass} value={adjustmentVariantId} onChange={(e) => setAdjustmentVariantId(e.target.value)} disabled={!adjustmentProductId || variantsQuery.isLoading}><option value="">Producto completo</option>{(variantsQuery.data ?? []).map((v) => <option key={v.id} value={v.id}>{v.sku} · {v.brand || 'Variante'} · stock {v.stock}</option>)}</select></Field>
            <Field label="Tipo de movimiento"><select className={inputClass} value={adjustmentMovementType} onChange={(e) => setAdjustmentMovementType(e.target.value as typeof adjustmentMovementType)}><option value="adjustment">Ajuste</option><option value="purchase">Compra / entrada</option><option value="damage">Daño / merma</option></select></Field>
            <Field label="Cambio en unidades"><input required type="number" step="1" min="-1000000" max="1000000" className={inputClass} value={adjustmentQuantity} onChange={(e) => setAdjustmentQuantity(e.target.value)} placeholder="Ej. 12 o -2" /><span className="text-[10px] font-normal text-muted-foreground">Usa positivo para entradas y negativo para salidas.</span></Field>
            <Field label="Motivo"><input required minLength={3} maxLength={240} className={inputClass} value={adjustmentReason} onChange={(e) => setAdjustmentReason(e.target.value)} placeholder="Ej. Conteo físico de anaquel" /></Field>
            {selectedAdjustmentProduct && <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">Stock del producto: <strong className="font-mono text-foreground">{selectedAdjustmentProduct.stock}</strong></p>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => setAdjustmentOpen(false)}>Cancelar</Button><Button type="submit" disabled={adjustInventory.isPending || !adjustmentProductId}>{adjustInventory.isPending ? 'Registrando…' : 'Registrar movimiento'}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="sm:max-w-md"><DialogHeader><DialogTitle className="font-display text-2xl">Umbral de reposición</DialogTitle><DialogDescription>Recibirás una alerta cuando el stock llegue a este número o baje de él.</DialogDescription></DialogHeader>
          <form className="grid gap-4 py-3" onSubmit={(event) => { event.preventDefault(); updateSettings.mutate({ data: { lowStockThreshold: Number(thresholdInput) } }, { onSuccess: (updated) => { client.setQueryData(getGetMerchantInventorySettingsQueryKey(), updated); client.invalidateQueries({ queryKey: getListMerchantInventoryAlertsQueryKey() }); setSettingsOpen(false); announce('success', 'Umbral de stock actualizado.'); }, onError: (error) => announce('error', errMessage(error)) }); }}>
            <Field label="Unidades"><input required type="number" min="0" step="1" className={inputClass} value={thresholdInput} onChange={(e) => setThresholdInput(e.target.value)} /></Field>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setSettingsOpen(false)}>Cancelar</Button><Button type="submit" disabled={updateSettings.isPending}>{updateSettings.isPending ? 'Guardando…' : 'Guardar umbral'}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle className="font-display text-2xl">Abrir cuenta</DialogTitle><DialogDescription>Registra un saldo pendiente asociado a un contacto.</DialogDescription></DialogHeader>
          <form onSubmit={submitAccount} className="grid gap-4 py-2">
            <div className="grid grid-cols-2 rounded-lg bg-muted/50 p-1">{(['receivable', 'payable'] as const).map((type) => <button type="button" key={type} onClick={() => setAccountType(type)} className={`rounded-md px-3 py-2 text-sm font-semibold ${accountType === type ? 'bg-card shadow-xs' : 'text-muted-foreground'}`}>{type === 'receivable' ? 'Por cobrar' : 'Por pagar'}</button>)}</div>
            <Field label={accountType === 'receivable' ? 'Cliente' : 'Proveedor'}><select required className={inputClass} value={accountForm.partyId} onChange={(e) => setAccountForm((v) => ({ ...v, partyId: e.target.value }))}><option value="">Selecciona un contacto</option>{(accountType === 'receivable' ? customers : suppliers).map((contact) => <option key={contact.id} value={contact.id}>{contact.name}</option>)}</select></Field>
            <Field label="Descripción"><input required minLength={3} maxLength={240} className={inputClass} value={accountForm.description} onChange={(e) => setAccountForm((v) => ({ ...v, description: e.target.value }))} placeholder="Ej. Factura de repuestos #184" /></Field>
            <div className="grid gap-4 sm:grid-cols-2"><Field label="Total USD"><input required type="number" min=".01" step=".01" className={inputClass} value={accountForm.totalUsd} onChange={(e) => setAccountForm((v) => ({ ...v, totalUsd: e.target.value }))} /></Field><Field label="Vencimiento"><input type="date" className={inputClass} value={accountForm.dueDate} onChange={(e) => setAccountForm((v) => ({ ...v, dueDate: e.target.value }))} /></Field></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setAccountOpen(false)}>Cancelar</Button><Button type="submit" disabled={createAccount.isPending}>{createAccount.isPending ? 'Guardando…' : 'Abrir cuenta'}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(accountDetailId)} onOpenChange={(open) => !open && setAccountDetailId('')}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          {accountDetailQuery.isLoading ? <div className="space-y-3 py-8"><div className="h-7 rounded bg-muted" /><div className="h-24 rounded bg-muted" /></div> : accountDetailQuery.isError ? <div className="py-8 text-center"><AlertTriangle className="mx-auto h-7 w-7 text-destructive" /><p className="mt-2 text-sm">No se pudo abrir el historial.</p><Button variant="outline" className="mt-3" onClick={() => accountDetailQuery.refetch()}>Reintentar</Button></div> : accountDetailQuery.data && <><DialogHeader><DialogTitle className="font-display text-2xl">{accountDetailQuery.data.partyName}</DialogTitle><DialogDescription>{accountDetailQuery.data.description}</DialogDescription></DialogHeader>
            <div className="grid grid-cols-3 gap-2 rounded-xl bg-muted/45 p-3"><Balance label="Total" amount={accountDetailQuery.data.totalUsd} /><Balance label="Pagado" amount={accountDetailQuery.data.paidUsd} /><Balance label="Pendiente" amount={accountDetailQuery.data.balanceUsd} /></div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span className={`rounded-full px-2.5 py-1 font-semibold ${accountDetailQuery.data.accountType === 'receivable' ? 'bg-emerald-800/8 text-emerald-900' : 'bg-amber-800/10 text-amber-950'}`}>{accountDetailQuery.data.accountType === 'receivable' ? 'Por cobrar' : 'Por pagar'} · {accountDetailQuery.data.status === 'open' ? 'Abierta' : 'Pagada'}</span><span>Vence: {date(accountDetailQuery.data.dueDate)}</span></div>
            {accountDetailQuery.data.status === 'open' && <form onSubmit={submitPayment} className="rounded-xl border border-border p-4">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-medium"><CircleDollarSign className="h-4 w-4 text-accent" /> Registrar abono</h3>
              <div className="grid gap-3 sm:grid-cols-2"><Field label="Moneda recibida"><select className={inputClass} value={paymentCurrency} onChange={(e) => setPaymentCurrency(e.target.value as 'USD' | 'Bs')}><option value="USD">USD</option><option value="Bs">Bolívares</option></select></Field><Field label={paymentCurrency === 'USD' ? 'Monto recibido USD' : 'Monto recibido Bs'}><input required type="number" min=".01" step=".01" className={inputClass} value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} /></Field><Field label="Método"><select className={inputClass} value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}><option value="cash_usd">Efectivo USD</option><option value="cash_bs">Efectivo Bs</option><option value="mobile_payment">Pago móvil</option><option value="bank_transfer">Transferencia</option><option value="zelle">Zelle</option><option value="binance_usdt">Binance USDT</option><option value="pos">Punto de venta</option><option value="other">Otro</option></select></Field><div className="sm:col-span-2"><Field label="Nota"><input maxLength={240} className={inputClass} value={paymentNote} onChange={(e) => setPaymentNote(e.target.value)} /></Field><p className="mt-1 text-[10px] text-muted-foreground">La tasa vigente y el equivalente se guardan desde el servidor.</p></div></div>
              <div className="mt-3 flex justify-end"><Button type="submit" size="sm" disabled={addPayment.isPending || !paymentAmount}>{addPayment.isPending ? 'Registrando…' : 'Guardar abono'}</Button></div>
            </form>}
            <section><h3 className="mb-2 flex items-center gap-2 text-sm font-medium"><History className="h-4 w-4 text-muted-foreground" /> Historial de pagos</h3>{accountDetailQuery.data.payments.length === 0 ? <p className="rounded-lg bg-muted/40 px-4 py-5 text-center text-xs text-muted-foreground">Todavía no hay pagos registrados.</p> : <div className="divide-y divide-border rounded-xl border border-border">{accountDetailQuery.data.payments.map((payment) => <div key={payment.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"><div><p className="font-mono text-sm font-medium">{usd(payment.amountUsd)}</p><p className="mt-1 text-xs text-muted-foreground">{payment.method.replaceAll('_', ' ')}{payment.note ? ` · ${payment.note}` : ''}</p></div><div className="text-right"><p className="font-mono text-xs">{payment.amountBs ? `${payment.amountBs.toLocaleString('es-VE')} Bs` : '—'}</p><p className="mt-1 text-[10px] text-muted-foreground">{date(payment.createdAt)}</p></div></div>)}</div>}</section>
          </>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(contactDetail)} onOpenChange={(open) => !open && setContactDetail(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          {(() => {
            const query = contactDetail?.kind === 'customer' ? customerDetailQuery : supplierDetailQuery;
            const detail = query.data;
            return query.isLoading ? <div className="space-y-3 py-8"><div className="h-8 rounded bg-muted" /><div className="h-20 rounded bg-muted" /></div> : query.isError ? <div className="py-8 text-center"><AlertTriangle className="mx-auto h-7 w-7 text-destructive" /><p className="mt-2 text-sm">No se pudo cargar el historial del contacto.</p><Button variant="outline" className="mt-3" onClick={() => query.refetch()}>Reintentar</Button></div> : detail && <><DialogHeader><DialogTitle className="font-display text-2xl">{detail.name}</DialogTitle><DialogDescription>{contactDetail?.kind === 'customer' ? 'Historial de cliente' : 'Historial de proveedor'} · {detail.phone || 'Sin teléfono'}</DialogDescription></DialogHeader>
              <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted/45 p-4"><div><p className="text-xs font-medium text-muted-foreground">Saldo abierto</p><p className="mt-1 font-mono text-lg font-medium">{usd(detail.openBalanceUsd)}</p></div><div><p className="text-xs font-medium text-muted-foreground">Identificación</p><p className="mt-1 text-sm font-semibold">{detail.taxId || 'No registrada'}</p></div></div>
              <div className="space-y-2 text-sm"><p><span className="text-muted-foreground">Correo · </span>{detail.email || 'No registrado'}</p><p><span className="text-muted-foreground">Dirección · </span>{detail.address || 'No registrada'}</p><p><span className="text-muted-foreground">Notas · </span>{detail.notes || 'Sin notas'}</p></div>
              {contactDetail?.kind === 'customer' && <section><h3 className="mb-2 text-sm font-medium">Ventas recientes</h3>{recentCustomerSales.length > 0 ? <div className="divide-y divide-border rounded-xl border border-border">{recentCustomerSales.map((sale) => <div key={sale.id} className="flex items-center justify-between gap-3 px-4 py-3"><div><p className="text-sm font-semibold">{sale.saleNumber}</p><p className="mt-1 text-[10px] text-muted-foreground">{date(sale.createdAt)} · {sale.status === 'paid' ? 'Pagada' : sale.status === 'void' ? 'Anulada' : sale.status === 'partial' ? 'Abonada' : 'Pendiente'}</p></div><div className="text-right"><p className="font-mono text-xs font-medium">{usd(sale.totalUsd)}</p><p className="mt-1 text-[10px] text-muted-foreground">Pagado {usd(sale.amountPaidUsd)}</p></div></div>)}</div> : <p className="rounded-lg bg-muted/40 px-4 py-5 text-center text-xs text-muted-foreground">Este cliente todavía no tiene ventas registradas.</p>}</section>}
              <section><h3 className="mb-2 text-sm font-medium">Cuentas vinculadas</h3>{detail.accounts.length === 0 ? <p className="rounded-lg bg-muted/40 px-4 py-5 text-center text-xs text-muted-foreground">Este contacto todavía no tiene cuentas en el auxiliar.</p> : <div className="divide-y divide-border rounded-xl border border-border">{detail.accounts.map((account) => <button key={account.id} onClick={() => { setContactDetail(null); setAccountDetailId(account.id); }} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/30"><div className="min-w-0"><p className="truncate text-sm font-semibold">{account.description}</p><p className="mt-1 text-[10px] text-muted-foreground">{account.accountType === 'receivable' ? 'Por cobrar' : 'Por pagar'} · {account.status === 'open' ? 'Abierta' : 'Pagada'}</p></div><span className="font-mono text-xs font-medium">{usd(account.balanceUsd)}</span></button>)}</div>}</section>
            </>;
          })()}
        </DialogContent>
      </Dialog>
    </main>
  );
}

function Metric({ icon: Icon, label, value, detail, tone }: { icon: typeof Boxes; label: string; value: string; detail: string; tone?: 'warning' | 'green' }) {
  return <div className="flex items-center gap-3 rounded-xl border border-card-border bg-card px-4 py-4 shadow-xs">
    <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${tone === 'warning' ? 'bg-amber-100 text-amber-900' : tone === 'green' ? 'bg-emerald-800/10 text-emerald-900' : 'bg-primary text-secondary'}`}><Icon className="h-5 w-5" /></div>
    <div className="min-w-0"><p className="text-xs font-medium text-muted-foreground">{label}</p><p className="mt-0.5 truncate font-display text-xl font-medium tabular-nums">{value}</p><p className="truncate text-[10px] text-muted-foreground">{detail}</p></div>
  </div>;
}

function Empty({ icon: Icon, title, text, action }: { icon: typeof Boxes; title: string; text: string; action?: React.ReactNode }) {
  return <div className="grid min-h-52 place-items-center px-6 py-10 text-center"><div><div className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-muted text-muted-foreground"><Icon className="h-5 w-5" /></div><h3 className="mt-3 font-display text-lg font-medium">{title}</h3><p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">{text}</p>{action && <div className="mt-4">{action}</div>}</div></div>;
}

function Balance({ label, amount }: { label: string; amount: number }) {
  return <div><p className="text-xs font-medium text-muted-foreground">{label}</p><p className="mt-1 font-mono text-sm font-medium tabular-nums">{usd(amount)}</p></div>;
}

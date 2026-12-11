/**
 * Inventory management page allowing merchants and admins to create, edit, and archive products.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetCurrentUserQueryKey,
  getListProductsQueryKey,
  useCreateProduct,
  useDeleteProduct,
  useGetCurrentUser,
  useListProducts,
  useUpdateProduct,
  type Product,
  getListProductVariantsQueryKey,
  useDeleteProductVariant,
  useCreateProductVariant,
  useListProductVariants,
  useUpdateProductVariant,
  type ProductVariant,
} from '@workspace/api-client-react';
import {
  Boxes,
  Check,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Upload,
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
import { EmptyState } from '@/components/shared/empty-state';
import { ErrorState } from '@/components/shared/error-state';
import { NoticeBar, type Notice } from '@/components/shared/notice-bar';
import { ProductImageUploader } from '@/components/shared/product-image-uploader';
import { usd } from '@/lib/formatters';


/**
 * Inventory management page allowing merchants and admins to create, edit, and archive products.
 */

type ProductFormValues = {
  name: string;
  sku: string;
  category: string;
  description: string;
  basePriceUsd: number;
  stock: number;
  imageUrl: string | null;
  galleryUrls: string[];
  isVisible: boolean;
  condition: 'new' | 'used' | 'refurbished';
};

interface ProductEditorProps {
  open: boolean;
  product: Product | null;
  pending: boolean;
  onClose: () => void;
  onSave: (values: ProductFormValues) => void;
}

function ProductEditor({ open, product, pending, onClose, onSave }: ProductEditorProps) {
  const [values, setValues] = useState<ProductFormValues>({
    name: '',
    sku: '',
    category: 'Motor',
    description: '',
    basePriceUsd: 0,
    stock: 0,
    imageUrl: null,
    galleryUrls: [],
    isVisible: true,
    condition: 'new',
  });

  useEffect(() => {
    setValues(
      product
        ? {
            name: product.name,
            sku: product.sku,
            category: product.category,
            description: product.description,
            basePriceUsd: product.basePriceUsd ?? product.priceUsd,
            stock: product.stock,
            imageUrl: product.imageUrl,
            galleryUrls: Array.from(
              new Set(
                [product.imageUrl, ...(product.galleryUrls ?? [])].filter(
                  (url): url is string => Boolean(url),
                ),
              ),
            ),
            isVisible: product.isVisible,
            condition: product.condition as ProductFormValues['condition'],
          }
        : {
            name: '',
            sku: '',
            category: 'Motor',
            description: '',
            basePriceUsd: 0,
            stock: 0,
            imageUrl: null,
            galleryUrls: [],
            isVisible: true,
            condition: 'new',
          },
    );
  }, [product, open]);

  const update = (
    key: keyof ProductFormValues,
    value: string | number | boolean | null | string[],
  ) => setValues((current) => ({ ...current, [key]: value }));

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-h-[90dvh] max-w-xl overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">
            {product ? 'Editar repuesto' : 'Nuevo repuesto'}
          </DialogTitle>
          <DialogDescription>
            Los datos claros reducen preguntas y devoluciones.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSave(values);
          }}
          className="grid gap-4 sm:grid-cols-2"
          data-testid="form-product-editor"
        >
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">
            Nombre
            <input
              required
              minLength={2}
              value={values.name}
              onChange={(event) => update('name', event.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm outline-none focus:border-accent"
              placeholder="Ej. Pastillas de freno delanteras"
              data-testid="input-product-name"
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            SKU
            <input
              required
              value={values.sku}
              onChange={(event) => update('sku', event.target.value)}
              disabled={Boolean(product)}
              className="h-10 rounded-md border border-input bg-background px-3 font-mono text-xs outline-none focus:border-accent disabled:bg-muted"
              placeholder="FR-0001"
              data-testid="input-product-sku"
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Categoría
            <input
              required
              value={values.category}
              onChange={(event) => update('category', event.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm outline-none focus:border-accent"
              placeholder="Frenos"
              data-testid="input-product-category"
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Precio base USD · tu monto
            <input
              required
              type="number"
              min="0"
              max="99999999.99"
              step="0.01"
              value={values.basePriceUsd}
              onChange={(event) => update('basePriceUsd', Number(event.target.value))}
              className="h-10 rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus:border-accent"
              data-testid="input-product-base-price"
            />
            <span className="text-xs font-normal text-muted-foreground">
              El precio público se calcula con el recargo vigente
            </span>
          </label>
          {product && (
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm sm:col-span-2">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Precio público</span>
                <strong className="font-mono">{usd(product.priceUsd)}</strong>
              </div>
              {product.markupPercent !== null && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Recargo administrativo aplicado: {Number(product.markupPercent).toFixed(2)}%. No editable por el comerciante.
                </p>
              )}
            </div>
          )}
          <label className="grid gap-1.5 text-sm font-medium">
            Stock
            <input
              required
              type="number"
              min="0"
              max="1000000"
              step="1"
              value={values.stock}
              onChange={(event) => update('stock', Number(event.target.value))}
              className="h-10 rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus:border-accent"
              data-testid="input-product-stock"
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">
            Condición
            <select
              value={values.condition}
              onChange={(event) => update('condition', event.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm outline-none focus:border-accent"
              data-testid="select-product-condition"
            >
              <option value="new">Nuevo</option>
              <option value="used">Usado</option>
              <option value="refurbished">Reacondicionado</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">
            Descripción
            <textarea
              value={values.description}
              onChange={(event) => update('description', event.target.value)}
              className="min-h-20 rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:border-accent"
              placeholder="Qué incluye y para qué modelos sirve"
              data-testid="textarea-product-description"
            />
          </label>
          <ProductImageUploader
            productId={product?.id}
            imageUrl={values.imageUrl}
            galleryUrls={values.galleryUrls}
            onChange={({ imageUrl, galleryUrls }) =>
              setValues((current) => ({ ...current, imageUrl, galleryUrls }))
            }
          />
          <label className="flex items-center gap-3 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={values.isVisible}
              onChange={(event) => update('isVisible', event.target.checked)}
              className="h-4 w-4 accent-[hsl(var(--accent))]"
              data-testid="checkbox-product-visible"
            />
            <span>Mostrar en el catálogo público</span>
          </label>
          <DialogFooter className="sm:col-span-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              data-testid="button-cancel-product"
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={pending}
              data-testid="button-save-product"
            >
              {pending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              <span>{product ? 'Guardar cambios' : 'Publicar repuesto'}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface BulkImportDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (count: number) => void;
}

function BulkImportDialog({ open, onClose, onSuccess }: BulkImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    importedCount: number;
    errorsCount?: number;
    errors?: Array<{ row: number; error: string }>;
  } | null>(null);

  useEffect(() => {
    if (open) {
      setFile(null);
      setError(null);
      setResult(null);
    }
  }, [open]);

  const downloadTemplate = () => {
    const csvContent =
      'data:text/csv;charset=utf-8,' +
      encodeURIComponent(
            'SKU,Nombre,Categoría,Marca,Aplicación,Condición,Precio base USD,Stock,Descripción\n' +
          'BER-001,Pistón Estándar 150cc,Motor,Bera,BR 150 / SBR,new,18.50,15,Pistón con aros y pasador original\n' +
          'EMP-002,Juego de Empacaduras Completo,Motor,EmpaqueTech,Bera 150 / Empire 150,new,9.00,25,Juego completo de juntas\n' +
          'PAS-003,Pastillas de Freno Delanteras,Frenos,Brembo,Universal Moto 150-200,new,6.50,40,Pastillas cerámicas de alta fricción\n'
      );
    const link = document.createElement('a');
    link.setAttribute('href', csvContent);
    link.setAttribute('download', 'plantilla_inventario_ruta44.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleUpload = async () => {
    if (!file) return;
    setLoading(true);
    setError(null);
    setResult(null);

    const reader = new FileReader();
    reader.onerror = () => {
      setError('No se pudo leer el archivo seleccionado.');
      setLoading(false);
    };
    reader.onload = async () => {
      try {
        const base64Data = reader.result as string;
        const res = await fetch('/api/products/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileData: base64Data,
            fileName: file.name,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          setError(data.error || 'Error al procesar el archivo.');
          return;
        }

        setResult(data);
        onSuccess(data.importedCount);
      } catch (err: any) {
        setError(err.message || 'Error de conexión al importar.');
      } finally {
        setLoading(false);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <Dialog open={open} onOpenChange={(val) => !val && onClose()}>
      <DialogContent
        className="max-w-[550px]"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-accent" />
            <span>Importación Masiva de Inventario</span>
          </DialogTitle>
          <DialogDescription>
            Sube un archivo Excel (.xlsx) o CSV. El precio importado se guarda como tu precio base; Ruta 44 calcula el precio público.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-3">
          <div className="flex items-center justify-between rounded-xl border border-border bg-muted/30 p-3 text-xs">
            <span className="text-muted-foreground">¿Primera vez que importas?</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={downloadTemplate}
              className="h-8 gap-1.5 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              Descargar plantilla CSV
            </Button>
          </div>

          <div className="grid gap-2">
            <label className="text-xs font-medium text-muted-foreground">
              Seleccionar archivo (.xlsx ó .csv)
            </label>
            <input
              type="file"
              accept=".csv, .xlsx, text/csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const extension = f.name.split('.').pop()?.toLowerCase();
                if (!extension || !['csv', 'xlsx'].includes(extension)) {
                  setFile(null);
                  setError('Selecciona un archivo CSV o XLSX.');
                  e.target.value = '';
                  return;
                }
                if (f.size > 7 * 1024 * 1024) {
                  setFile(null);
                  setError('El archivo no puede superar 7 MB.');
                  e.target.value = '';
                  return;
                }
                setError(null);
                setFile(f);
              }}
              className="file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-accent/10 file:text-accent hover:file:bg-accent/20 cursor-pointer rounded-lg border border-input bg-background p-2 text-xs outline-none"
              data-testid="input-bulk-import-file"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              {error}
            </div>
          )}

          {result && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-300">
              <p className="font-semibold">Importación completada</p>
              <p className="mt-1">Se agregaron o actualizaron {result.importedCount} repuestos correctamente.</p>
              {Boolean(result.errorsCount) && (
                <div className="mt-2 border-t border-emerald-700/15 pt-2 text-foreground">
                  <p className="font-medium">
                    {result.errorsCount} filas se omitieron por datos inválidos
                  </p>
                  {result.errors?.slice(0, 3).map((item, index) => (
                    <p key={`${item.row}-${index}`} className="mt-1 text-muted-foreground">
                      Fila {item.row}: {item.error}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {result ? 'Cerrar' : 'Cancelar'}
          </Button>
          {!result && (
            <Button
              type="button"
              onClick={handleUpload}
              disabled={!file || loading}
              data-testid="button-confirm-import"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              <span>{loading ? 'Procesando...' : 'Iniciar importación'}</span>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProductVariantsDialog({ product, onClose }: { product: Product; onClose: () => void }) {
  const client = useQueryClient();
  const listKey = getListProductVariantsQueryKey(product.id);
  const query = useListProductVariants(product.id, {
    query: { queryKey: listKey, staleTime: 0 },
  });
  const createVariant = useCreateProductVariant();
  const updateVariant = useUpdateProductVariant();
  const deleteVariant = useDeleteProductVariant();
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [basePrice, setBasePrice] = useState('');
  const [stock, setStock] = useState('');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [galleryUrls, setGalleryUrls] = useState<string[]>([]);
  const [editing, setEditing] = useState<ProductVariant | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = createVariant.isPending || updateVariant.isPending;

  const reset = () => {
    setEditing(null);
    setName('');
    setSku('');
    setBasePrice('');
    setStock('');
    setImageUrl(null);
    setGalleryUrls([]);
    setError(null);
  };
  const refresh = () => {
    client.invalidateQueries({ queryKey: listKey });
    client.invalidateQueries({ queryKey: getListProductsQueryKey() });
  };
  const edit = (variant: ProductVariant) => {
    setEditing(variant);
    setName(variant.name);
    setSku(variant.sku);
    setBasePrice(String(variant.basePriceUsd ?? variant.priceUsd));
    setStock(String(variant.stock));
    setImageUrl(variant.imageUrl);
    setGalleryUrls(Array.from(new Set([variant.imageUrl, ...(variant.galleryUrls ?? [])].filter(
      (url): url is string => Boolean(url),
    ))));
    setError(null);
  };
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const data = {
      name: name.trim(),
      sku: sku.trim(),
      priceUsd: Number(basePrice),
      stock: Number(stock),
      imageUrl,
      galleryUrls,
    };
    if (editing) {
      updateVariant.mutate(
        {
          productId: product.id,
          variantId: editing.id,
          data: {
            name: data.name,
            priceUsd: data.priceUsd,
            stock: data.stock,
            imageUrl: data.imageUrl,
            galleryUrls: data.galleryUrls,
          },
        },
        {
          onSuccess: () => {
            refresh();
            reset();
          },
          onError: (err: any) => setError(err?.message || 'No se pudo actualizar la variación.'),
        },
      );
    } else {
      createVariant.mutate(
        { productId: product.id, data },
        {
          onSuccess: () => {
            refresh();
            reset();
          },
          onError: (err: any) => setError(err?.message || 'No se pudo crear la variación.'),
        },
      );
    }
  };
  const archive = (variant: ProductVariant) => {
    if (!window.confirm(`¿Ocultar la variación ${variant.name}?`)) return;
    deleteVariant.mutate(
      { productId: product.id, variantId: variant.id },
      {
        onSuccess: refresh,
        onError: (err: any) => setError(err?.message || 'No se pudo ocultar la variación.'),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Variaciones de {product.name}</DialogTitle>
          <DialogDescription>
            Cada variación mantiene su precio base y recibe el recargo público automáticamente.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {query.isLoading ? (
            <p className="text-sm text-muted-foreground">Cargando variaciones…</p>
          ) : query.isError ? (
            <ErrorState retry={() => query.refetch()} />
          ) : !query.data?.length ? (
            <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
              Este repuesto todavía no tiene variaciones.
            </p>
          ) : (
            <div className="divide-y rounded-lg border border-border">
              {query.data.map((variant) => (
                <div key={variant.id} className="flex flex-wrap items-center justify-between gap-3 p-3" data-testid={`row-variant-${variant.id}`}>
                  <div className="flex min-w-0 items-center gap-3">
                    {variant.imageUrl ? (
                      <img
                        src={variant.imageUrl}
                        alt={`Foto de ${variant.name}`}
                        loading="lazy"
                        decoding="async"
                        className="h-11 w-11 rounded-md object-cover"
                      />
                    ) : (
                      <div className="grid h-11 w-11 shrink-0 place-items-center rounded-md bg-muted text-xs text-muted-foreground">Sin foto</div>
                    )}
                    <div>
                    <p className="font-medium">{variant.name} <span className="font-mono text-xs text-muted-foreground">{variant.sku}</span></p>
                    <p className="text-xs text-muted-foreground">
                      Base {usd(variant.basePriceUsd ?? variant.priceUsd)} · Público {usd(variant.priceUsd)} · {variant.stock} unid.
                    </p>
                    </div>
                  </div>
                  <div className="flex gap-1">
                    <Button type="button" size="sm" variant="outline" onClick={() => edit(variant)} data-testid={`button-edit-variant-${variant.id}`}>
                      <Pencil className="h-3.5 w-3.5" />
                      Editar
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => archive(variant)} disabled={deleteVariant.isPending} data-testid={`button-hide-variant-${variant.id}`}>
                      <EyeOff className="h-3.5 w-3.5" />
                      Ocultar
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <form onSubmit={save} className="grid gap-3 rounded-xl border border-border bg-muted/30 p-4 sm:grid-cols-2">
          <p className="font-semibold sm:col-span-2">{editing ? 'Editar variación' : 'Agregar variación'}</p>
          <label className="grid gap-1 text-xs font-medium">
            Nombre
            <input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} className="h-9 rounded-md border border-input bg-background px-3" data-testid="input-variant-name" />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            SKU
            <input required maxLength={60} disabled={Boolean(editing)} value={sku} onChange={(event) => setSku(event.target.value)} className="h-9 rounded-md border border-input bg-background px-3 disabled:opacity-60" data-testid="input-variant-sku" />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            Precio base USD
            <input required type="number" min="0" max="99999999.99" step="0.01" value={basePrice} onChange={(event) => setBasePrice(event.target.value)} className="h-9 rounded-md border border-input bg-background px-3 font-mono" data-testid="input-variant-base-price" />
          </label>
          <label className="grid gap-1 text-xs font-medium">
            Stock
            <input required type="number" min="0" max="1000000" step="1" value={stock} onChange={(event) => setStock(event.target.value)} className="h-9 rounded-md border border-input bg-background px-3 font-mono" data-testid="input-variant-stock" />
          </label>
          <ProductImageUploader
            productId={product.id}
            variantId={editing?.id}
            imageUrl={imageUrl}
            galleryUrls={galleryUrls}
            onChange={({ imageUrl: nextImageUrl, galleryUrls: nextGalleryUrls }) => {
              setImageUrl(nextImageUrl);
              setGalleryUrls(nextGalleryUrls);
            }}
          />
          {error && <p className="text-sm text-destructive sm:col-span-2" role="alert" data-testid="text-variant-error">{error}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            {editing && <Button type="button" variant="outline" onClick={reset}>Cancelar edición</Button>}
            <Button type="submit" disabled={pending} data-testid="button-save-variant">
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {editing ? 'Guardar' : 'Agregar'}
            </Button>
          </div>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cerrar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function InventoryPage() {
  const { data: user } = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: false },
  });
  const params = useMemo(
    () => ({ merchantId: user?.merchantId ?? undefined, page: 1, pageSize: 50 }),
    [user?.merchantId],
  );
  const query = useListProducts(params);
  const client = useQueryClient();
  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct();
  const deleteProduct = useDeleteProduct();

  const [editorOpen, setEditorOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [variantsProduct, setVariantsProduct] = useState<Product | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const products = query.data?.items ?? [];

  const openCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openEdit = (product: Product) => {
    setEditing(product);
    setEditorOpen(true);
  };

  const saveProduct = (form: ProductFormValues) => {
    if (editing) {
      const { sku: _sku, ...updatePayload } = form;
      updateProduct.mutate(
        { productId: editing.id, data: updatePayload },
        {
          onSuccess: () => {
            setEditorOpen(false);
            setNotice({ tone: 'success', text: 'Inventario actualizado.' });
            window.setTimeout(() => {
              client.invalidateQueries({ queryKey: getListProductsQueryKey(params) });
            }, 60);
          },
          onError: (err: any) => {
            setNotice({ tone: 'error', text: err?.message || 'Error al actualizar el repuesto.' });
          },
        },
      );
    } else {
      createProduct.mutate(
        { data: form },
        {
          onSuccess: () => {
            setEditorOpen(false);
            setNotice({
              tone: 'success',
              text: 'Repuesto publicado en el catálogo.',
            });
            window.setTimeout(() => {
              client.invalidateQueries({ queryKey: getListProductsQueryKey(params) });
            }, 60);
          },
          onError: (err: any) => {
            setNotice({ tone: 'error', text: err?.message || 'Error al publicar el repuesto.' });
          },
        },
      );
    }
  };

  const archive = (product: Product) => {
    if (!window.confirm(`¿Archivar ${product.name}?`)) return;
    deleteProduct.mutate(
      { productId: product.id },
      {
        onSuccess: () => {
          client.invalidateQueries({ queryKey: getListProductsQueryKey(params) });
          setNotice({ tone: 'success', text: 'Repuesto archivado.' });
        },
        onError: (err: any) => {
          setNotice({
            tone: 'error',
            text: err?.message || 'No tienes permisos para archivar este repuesto.',
          });
        },
      },
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10 lg:py-14">
      <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-accent">
            Comerciante
          </p>
          <h1 className="mt-2 font-display text-3xl font-medium tracking-[-0.02em]">
            Inventario
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Mantén visible lo que de verdad tienes en anaquel.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => setImportOpen(true)}
            data-testid="button-import-products"
          >
            <Upload className="h-4 w-4" />
            Importar Excel/CSV
          </Button>
          <Button type="button" onClick={openCreate} data-testid="button-new-product">
            <Plus className="h-4 w-4" />
            Nuevo repuesto
          </Button>
        </div>
      </div>

      {notice && (
        <div key="inventory-notice" className="mt-5">
          <NoticeBar notice={notice} onDismiss={() => setNotice(null)} />
        </div>
      )}

      <div className="mt-9 overflow-hidden rounded-xl border border-card-border bg-card shadow-xs">
        {query.isLoading ? (
          <div key="inventory-loading" className="p-8">
            <div className="h-10 rounded bg-muted" />
          </div>
        ) : query.isError ? (
          <div key="inventory-error" className="p-6">
            <ErrorState retry={() => query.refetch()} />
          </div>
        ) : products.length === 0 ? (
          <div key="inventory-empty" className="p-6">
            <EmptyState
              icon={Boxes}
              title="Tu inventario está vacío"
              description="Publica tu primer repuesto para empezar a recibir pedidos."
              action={
                <Button
                  type="button"
                  onClick={openCreate}
                  data-testid="button-empty-new-product"
                >
                  <Plus className="h-4 w-4" />
                  Publicar repuesto
                </Button>
              }
            />
          </div>
        ) : (
          <div key="inventory-table" className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className="border-b border-border bg-muted/60 font-mono text-[10px] uppercase tracking-[.14em] text-muted-foreground">
                <tr>
                  <th className="px-5 py-4">Repuesto</th>
                  <th className="px-5 py-4">SKU</th>
                  <th className="px-5 py-4">Base / público</th>
                  <th className="px-5 py-4">Stock</th>
                  <th className="px-5 py-4">Visibilidad</th>
                  <th className="px-5 py-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {products.map((product) => (
                  <tr
                    key={product.id}
                    className="transition hover:bg-muted/30"
                    data-testid={`row-inventory-${product.id}`}
                  >
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        {product.imageUrl ? (
                          <img
                            src={product.imageUrl}
                            alt={product.name}
                            loading="lazy"
                            decoding="async"
                            className="h-10 w-10 shrink-0 rounded-lg border border-border bg-muted object-cover"
                          />
                        ) : (
                          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted font-mono text-xs font-medium text-accent">
                            {product.name
                              .split(' ')
                              .slice(0, 2)
                              .map((word) => word[0])
                              .join('')
                              .toUpperCase()}
                          </div>
                        )}
                        <div>
                          <p className="font-semibold">{product.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {product.category}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-4 font-mono text-xs text-muted-foreground">
                      {product.sku}
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-mono text-xs text-muted-foreground">
                        Base {usd(product.basePriceUsd ?? product.priceUsd)}
                      </p>
                      <p className="font-mono font-bold text-primary">
                        Público {usd(product.priceUsd)}
                      </p>
                      {product.markupPercent !== null && (
                        <p className="font-mono text-[10px] text-muted-foreground">
                          Recargo {Number(product.markupPercent).toFixed(2)}%
                        </p>
                      )}
                    </td>
                    <td className="px-5 py-4">
                      <span
                        className={
                          product.stock < 5 ? 'font-semibold text-destructive' : ''
                        }
                      >
                        {product.stock} unid.
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs ${product.isVisible ? 'text-accent' : 'text-muted-foreground'}`}
                      >
                        {product.isVisible ? (
                          <Eye className="h-3.5 w-3.5" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                        {product.isVisible ? 'Visible' : 'Oculto'}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => setVariantsProduct(product)}
                          aria-label={`Administrar variaciones de ${product.name}`}
                          data-testid={`button-variants-${product.id}`}
                        >
                          <Boxes className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => openEdit(product)}
                          aria-label={`Editar ${product.name}`}
                          data-testid={`button-edit-product-${product.id}`}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-[#f7dfd8] hover:text-destructive"
                          onClick={() => archive(product)}
                          aria-label={`Archivar ${product.name}`}
                          data-testid={`button-delete-product-${product.id}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ProductEditor
        open={editorOpen}
        product={editing}
        pending={createProduct.isPending || updateProduct.isPending}
        onClose={() => setEditorOpen(false)}
        onSave={saveProduct}
      />
      {variantsProduct && (
        <ProductVariantsDialog product={variantsProduct} onClose={() => setVariantsProduct(null)} />
      )}

      <BulkImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={(count) => {
          client.invalidateQueries({ queryKey: getListProductsQueryKey(params) });
          setNotice({
            tone: 'success',
            text: `Importación exitosa: ${count} repuestos cargados o actualizados en inventario.`,
          });
        }}
      />
    </div>
  );
}

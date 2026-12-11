import { useState, type FormEvent } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Check, Info, Loader2, Send, Wrench } from 'lucide-react';

interface PartRequestModalProps {
  open: boolean;
  onClose: () => void;
  defaultPartName?: string;
}

const inputClass =
  'h-10 rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition-colors duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20';

export function PartRequestModal({ open, onClose, defaultPartName }: PartRequestModalProps) {
  const [customerName, setCustomerName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [motorcycleModel, setMotorcycleModel] = useState('');
  const [partDescription, setPartDescription] = useState(defaultPartName || '');
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/part-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName,
          contactPhone,
          motorcycleModel,
          partDescription,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'No se pudo registrar la solicitud');
      }

      setSuccess(true);
      setTimeout(() => {
        setSuccess(false);
        setCustomerName('');
        setContactPhone('');
        setMotorcycleModel('');
        setPartDescription('');
        onClose();
      }, 2500);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error de conexión. Intenta de nuevo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(val) => !val && onClose()}>
      <DialogContent className="max-w-lg rounded-xl border-card-border bg-card" onCloseAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
              <Wrench className="h-4 w-4" strokeWidth={1.5} />
            </span>
            <div>
              <DialogTitle className="font-display text-xl font-medium tracking-[-0.015em] text-foreground">
                ¿No encuentras una pieza?
              </DialogTitle>
              <DialogDescription className="mt-1 text-sm text-muted-foreground">
                La consultamos en nuestra red de comercios aliados en Venezuela.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {success ? (
          <div className="my-4 rounded-xl border border-emerald-700/20 bg-emerald-700/5 p-6 text-center">
            <div className="mx-auto grid h-11 w-11 place-items-center rounded-lg bg-emerald-700/15 text-emerald-800 dark:text-emerald-300">
              <Check className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <h3 className="mt-3 font-display text-lg font-medium text-foreground">Solicitud registrada</h3>
            <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
              Los comercios aliados revisarán su inventario y te escribirán por WhatsApp con precio y disponibilidad.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-2 space-y-4">
            {error && (
              <div className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-xs text-destructive">
                {error}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-1.5 text-xs font-medium text-foreground">
                <span>Nombre y apellido</span>
                <input
                  required
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Carlos Mendoza"
                  className={inputClass}
                  data-testid="input-request-name"
                />
              </label>

              <label className="grid gap-1.5 text-xs font-medium text-foreground">
                <span>Teléfono o WhatsApp</span>
                <input
                  required
                  type="tel"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="0414-1234567"
                  className={inputClass}
                  data-testid="input-request-phone"
                />
              </label>
            </div>

            <label className="grid gap-1.5 text-xs font-medium text-foreground">
              <span>Modelo y año del vehículo</span>
              <input
                required
                type="text"
                value={motorcycleModel}
                onChange={(e) => setMotorcycleModel(e.target.value)}
                placeholder="Bera SBR 150 2024, Empire Horse 150 o Suzuki GN"
                className={inputClass}
                data-testid="input-request-bike-model"
              />
            </label>

            <label className="grid gap-1.5 text-xs font-medium text-foreground">
              <span>Repuesto que necesitas</span>
              <textarea
                required
                rows={3}
                value={partDescription}
                onChange={(e) => setPartDescription(e.target.value)}
                placeholder="Pistón a 0.50 con aros, kit de arrastre o barra de suspensión delantera"
                className="rounded-lg border border-input bg-background p-3 text-sm text-foreground outline-none transition-colors duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
                data-testid="textarea-request-part"
              />
            </label>

            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/50 p-3 text-xs leading-5 text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
              <span>
                Compartimos tu solicitud con talleres y repuesteras verificadas. Quien tenga existencia te contactará con su oferta.
              </span>
            </div>

            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="outline" className="h-9 rounded-lg px-4 text-sm font-medium" onClick={onClose}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={loading}
                className="h-9 gap-2 rounded-lg px-4 text-sm font-medium active:scale-[0.98]"
                data-testid="button-submit-part-request"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : <Send className="h-4 w-4" strokeWidth={1.5} />}
                <span>{loading ? 'Enviando' : 'Enviar solicitud'}</span>
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

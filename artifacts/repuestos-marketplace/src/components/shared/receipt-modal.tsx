/**
 * @file receipt-modal.tsx
 * Visual payment receipt capture viewer, thumbnail preview, and full-resolution lightbox modal.
 * Supports Base64 data URLs, Google Drive file URLs (with direct thumbnail extraction), and standard image links.
 */

import { useState } from 'react';
import { ExternalLink, Eye, FileText, Image as ImageIcon, Maximize2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

export function getReceiptImageSrc(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('data:image')) {
    return trimmed;
  }
  if (trimmed.includes('drive.google.com')) {
    const match = trimmed.match(/\/d\/([a-zA-Z0-9_-]+)/) || trimmed.match(/id=([a-zA-Z0-9_-]+)/);
    if (match && match[1]) {
      return `https://drive.google.com/thumbnail?id=${match[1]}&sz=w1200`;
    }
  }
  return trimmed;
}

export function isGoogleDriveLink(url?: string | null): boolean {
  if (!url) return false;
  return url.includes('drive.google.com');
}

export interface ReceiptViewerProps {
  receiptUrl?: string | null;
  bank?: string;
  reference?: string;
  amountBs?: number;
  className?: string;
}

export function ReceiptViewer({
  receiptUrl,
  bank,
  reference,
  className = '',
}: ReceiptViewerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [imgError, setImgError] = useState(false);

  if (!receiptUrl) {
    return (
      <div className={`rounded-xl border border-dashed border-border bg-muted/40 p-4 text-center text-xs text-muted-foreground ${className}`}>
        <p>El cliente no adjuntó captura para este pago.</p>
      </div>
    );
  }

  const imageSrc = getReceiptImageSrc(receiptUrl);
  const isDrive = isGoogleDriveLink(receiptUrl);

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="group relative overflow-hidden rounded-xl border border-card-border bg-card p-3.5 shadow-2xs transition-colors duration-150 hover:border-foreground/20">
        <div className="flex flex-col items-center gap-4 sm:flex-row">
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="relative h-24 w-24 shrink-0 overflow-hidden rounded-lg border border-border bg-muted/50 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-28 sm:w-28"
            aria-label="Ampliar comprobante de pago"
          >
            {imageSrc && !imgError ? (
              <img
                src={imageSrc}
                alt="Comprobante de pago"
                onError={() => setImgError(true)}
                className="h-full w-full object-cover"
                loading="lazy"
              />
            ) : (
              <div className="grid h-full w-full place-items-center p-2 text-center text-muted-foreground">
                <FileText className="h-5 w-5" strokeWidth={1.5} />
                <span className="mt-1 font-mono text-[11px]">Ver archivo</span>
              </div>
            )}
            <div className="absolute inset-0 grid place-items-center bg-black/35 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
              <Maximize2 className="h-4 w-4 text-white" strokeWidth={1.5} />
            </div>
          </button>

          <div className="min-w-0 flex-1 text-center sm:text-left">
            <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-700/20 bg-emerald-700/10 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                <ImageIcon className="h-3.5 w-3.5" strokeWidth={1.5} />
                Captura adjunta
              </span>
              {isDrive && (
                <span className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  Google Drive
                </span>
              )}
            </div>

            <p className="mt-1.5 text-sm font-medium text-foreground">
              Comprobante de pago móvil
            </p>
            {reference && (
              <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
                Ref. <span className="font-medium text-foreground">{reference}</span>
                {bank ? ` · ${bank}` : ''}
              </p>
            )}

            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setIsOpen(true)}
                className="h-8 gap-1.5 rounded-lg px-3 text-xs font-medium"
                data-testid="button-open-receipt-modal"
              >
                <Eye className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                <span>Ver imagen completa</span>
              </Button>

              <a
                href={receiptUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted"
                data-testid="button-open-receipt-external"
              >
                <span>{isDrive ? 'Abrir en Drive' : 'Abrir original'}</span>
                <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.5} />
              </a>
            </div>
          </div>
        </div>
      </div>

      <ReceiptLightboxDialog
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        receiptUrl={receiptUrl}
        reference={reference}
      />
    </div>
  );
}

export function ReceiptLightboxDialog({
  isOpen,
  onOpenChange,
  receiptUrl,
  reference,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  receiptUrl?: string | null;
  reference?: string;
}) {
  const [imgError, setImgError] = useState(false);
  if (!receiptUrl) return null;

  const imageSrc = getReceiptImageSrc(receiptUrl);

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[700px] overflow-hidden rounded-xl border-card-border bg-card p-0">
        <DialogHeader className="border-b border-border bg-muted/40 p-5">
          <DialogTitle className="flex items-center justify-between gap-3 text-base font-medium text-foreground">
            <span>Captura de pago móvil {reference ? `(Ref. ${reference})` : ''}</span>
            <a
              href={receiptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-normal text-accent hover:underline"
            >
              <span>Abrir en nueva pestaña</span>
              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
            </a>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Verifica datos bancarios, hora, monto acreditado y número de referencia antes de confirmar.
          </DialogDescription>
        </DialogHeader>

        <div className="relative flex max-h-[75vh] items-center justify-center overflow-auto bg-muted/50 p-5">
          {imageSrc && !imgError ? (
            <img
              src={imageSrc}
              alt="Comprobante de pago móvil ampliado"
              onError={() => setImgError(true)}
              className="max-h-[70vh] w-auto rounded-lg object-contain shadow-sm"
            />
          ) : (
            <div className="space-y-3 py-12 text-center">
              <FileText className="mx-auto h-10 w-10 text-muted-foreground" strokeWidth={1.5} />
              <p className="text-xs text-muted-foreground">
                El comprobante está disponible en el enlace original.
              </p>
              <Button
                type="button"
                size="sm"
                onClick={() => window.open(receiptUrl, '_blank')}
                className="h-9 gap-2 rounded-lg px-4 text-xs font-medium"
              >
                <ExternalLink className="h-4 w-4" strokeWidth={1.5} />
                <span>Abrir captura en Google Drive</span>
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ReceiptThumbnailButton({
  receiptUrl,
  reference,
}: {
  receiptUrl?: string | null;
  reference?: string;
  bank?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [imgError, setImgError] = useState(false);

  if (!receiptUrl) {
    return <span className="text-xs text-muted-foreground">Sin captura</span>;
  }

  const imageSrc = getReceiptImageSrc(receiptUrl);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted"
        title="Ver comprobante"
        data-testid={`btn-open-receipt-thumb-${reference || 'item'}`}
      >
        {imageSrc && !imgError ? (
          <img
            src={imageSrc}
            alt="Miniatura"
            onError={() => setImgError(true)}
            className="h-4 w-4 rounded border border-border object-cover"
          />
        ) : (
          <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.5} />
        )}
        <span>Ver captura</span>
        <Eye className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.5} />
      </button>

      <ReceiptLightboxDialog
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        receiptUrl={receiptUrl}
        reference={reference}
      />
    </>
  );
}

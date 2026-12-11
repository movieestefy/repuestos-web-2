/**
 * @file error-state.tsx
 * Error state display component with friendly copy and retry button.
 */

import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface ErrorStateProps {
  retry: () => void;
}

export function ErrorState({ retry }: ErrorStateProps) {
  return (
    <div
      className="rounded-xl border border-destructive/25 bg-destructive/5 px-6 py-10 text-center"
      data-testid="state-error"
    >
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-destructive/10 text-destructive">
        <AlertCircle className="h-5 w-5" strokeWidth={1.5} />
      </span>
      <h3 className="mt-4 font-display text-xl font-medium tracking-[-0.015em] text-foreground">
        No pudimos cargar esta vista
      </h3>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">
        Revisa tu conexión y vuelve a intentarlo. No se ha perdido ningún dato.
      </p>
      <Button
        type="button"
        variant="outline"
        className="mt-5 h-9 gap-2 rounded-lg border-destructive/30 px-4 text-sm font-medium text-destructive hover:bg-destructive/10"
        onClick={retry}
        data-testid="button-retry"
      >
        <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
        <span>Reintentar</span>
      </Button>
    </div>
  );
}

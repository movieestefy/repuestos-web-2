import { Link } from 'wouter';
import { ArrowLeft, SearchX } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-[65vh] max-w-[540px] flex-col items-center justify-center px-4 py-20 text-center sm:px-6">
      <span className="grid h-12 w-12 place-items-center rounded-xl bg-muted text-muted-foreground">
        <SearchX className="h-5 w-5" strokeWidth={1.5} />
      </span>
      <p className="mt-5 font-mono text-xs tabular-nums text-muted-foreground">Error 404</p>
      <h1 className="mt-2 font-display text-3xl font-medium tracking-[-0.02em] text-foreground">
        No encontramos esta página
      </h1>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">
        El enlace puede haber cambiado o el repuesto ya no está disponible en el catálogo.
      </p>
      <Link
        href="/"
        className="mt-8 inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
        data-testid="link-not-found-home"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
        <span>Volver al catálogo</span>
      </Link>
    </div>
  );
}

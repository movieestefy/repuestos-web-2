/**
 * Sign-up page rendering Clerk SignUp component with fallback when auth is unavailable.
 */
import { SignUp } from '@clerk/react';
import { publishableKeyFromHost } from '@clerk/react/internal';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { ErrorBoundary } from '@/components/error-boundary';
import { Logo } from '@/components/layout/logo';

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const DEFAULT_CLERK_KEY = 'pk_test_ZmFzdC1sYWItODQzNS5jbGVyay5hY2NvdW50cy5kZXYk';
const clerkPubKey =
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ||
  publishableKeyFromHost(window.location.hostname, DEFAULT_CLERK_KEY) ||
  DEFAULT_CLERK_KEY;

function AuthUnavailable({ kind }: { kind: 'sign-in' | 'sign-up' }) {
  return (
    <div className="w-full max-w-md rounded-xl border border-card-border bg-card p-8 text-center shadow-workshop">
      <div className="flex justify-center">
        <span className="rounded-lg bg-sidebar px-3 py-2">
          <Logo />
        </span>
      </div>
      <h1 className="mt-6 font-display text-2xl font-medium tracking-[-0.015em] text-foreground">
        {kind === 'sign-in' ? 'Inicia sesión' : 'Crea tu cuenta'}
      </h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        La autenticación está preparándose para este entorno. Vuelve al catálogo para continuar explorando.
      </p>
      <Link
        href="/"
        className="mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 active:scale-[0.98]"
        data-testid={`link-auth-fallback-${kind}`}
      >
        <span>Volver al catálogo</span>
        <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
      </Link>
    </div>
  );
}

export default function SignUpPage() {
  return (
    <div className="flex min-h-[100dvh] flex-col bg-sidebar text-sidebar-foreground">
      <header className="border-b border-sidebar-border">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between px-4 sm:px-6 lg:px-8">
          <Logo />
          <Link
            href="/"
            className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm text-sidebar-foreground/75 transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
            <span>Catálogo</span>
          </Link>
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        {!clerkPubKey ? (
          <AuthUnavailable kind="sign-up" />
        ) : (
          <ErrorBoundary FallbackComponent={() => <AuthUnavailable kind="sign-up" />}>
            <SignUp
              routing="path"
              path={`${basePath}/sign-up`}
              signInUrl={`${basePath}/sign-in`}
            />
          </ErrorBoundary>
        )}
      </main>
    </div>
  );
}

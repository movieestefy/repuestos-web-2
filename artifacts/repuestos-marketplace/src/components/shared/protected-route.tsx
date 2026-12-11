import type { ReactNode } from 'react';
import { useLocation } from 'wouter';
import { useAuth, useUser } from '@clerk/react';
import { getGetCurrentUserQueryKey, useGetCurrentUser } from '@workspace/api-client-react';
import { ShieldAlert, LogIn, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageLoader } from '@/components/shared/page-loader';

interface ProtectedRouteProps {
  children: ReactNode;
  allowedRoles?: Array<'admin' | 'merchant' | 'customer' | 'SUPER_ADMIN'>;
  allowSuperAdmin?: boolean;
}

const roleLabels: Record<string, string> = {
  SUPER_ADMIN: 'Superadministrador',
  admin: 'Administrador',
  merchant: 'Comerciante',
  customer: 'Cliente',
};

export function ProtectedRoute({ children, allowedRoles, allowSuperAdmin = true }: ProtectedRouteProps) {
  const [location, setLocation] = useLocation();
  const { isLoaded: isClerkLoaded, isSignedIn } = useAuth();
  const { user: clerkUser } = useUser();
  const { data: user, isLoading: isUserLoading } = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: 1 },
  });

  if (!isClerkLoaded || (isSignedIn && !clerkUser && isUserLoading)) {
    return <PageLoader />;
  }

  const effectiveUser =
    user ||
    (isSignedIn && clerkUser
      ? {
          id: clerkUser.id,
          name: clerkUser.fullName || clerkUser.firstName || 'Usuario',
          email: clerkUser.primaryEmailAddress?.emailAddress || '',
          role: 'customer' as const,
          isMaster: false,
        }
      : null);

  if (!effectiveUser) {
    return (
      <div className="mx-auto max-w-[540px] px-4 py-20 text-center sm:px-6" data-testid="protected-route-unauthorized">
        <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-destructive/10 text-destructive">
          <ShieldAlert className="h-5 w-5" strokeWidth={1.5} />
        </div>
        <h1 className="mt-5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground">
          Acceso restringido
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          Esta sección requiere iniciar sesión con tu cuenta para acceder a tus pedidos o configuración.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Button
            type="button"
            onClick={() => setLocation(`/sign-in?redirect_url=${encodeURIComponent(location)}`)}
            className="h-10 gap-2 rounded-lg px-5 text-sm font-medium active:scale-[0.98]"
            data-testid="button-redirect-signin"
          >
            <LogIn className="h-4 w-4" strokeWidth={1.5} />
            <span>Iniciar sesión</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation('/')}
            className="h-10 gap-2 rounded-lg px-5 text-sm font-medium"
            data-testid="button-back-home"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
            <span>Volver al catálogo</span>
          </Button>
        </div>
      </div>
    );
  }

  if (allowedRoles && allowedRoles.length > 0) {
    const isAllowed =
      allowedRoles.includes(effectiveUser.role as 'admin' | 'merchant' | 'customer' | 'SUPER_ADMIN') ||
      (allowSuperAdmin && effectiveUser.role === 'SUPER_ADMIN');
    if (!isAllowed) {
      return (
        <div className="mx-auto max-w-[540px] px-4 py-20 text-center sm:px-6" data-testid="protected-route-forbidden">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-secondary/20 text-accent">
            <ShieldAlert className="h-5 w-5" strokeWidth={1.5} />
          </div>
          <h1 className="mt-5 font-display text-3xl font-medium tracking-[-0.02em] text-foreground">
            Permisos insuficientes
          </h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            Tu cuenta tiene el rol <span className="font-medium text-foreground">{roleLabels[effectiveUser.role] ?? effectiveUser.role}</span>. Esta sección está reservada para comerciantes registrados o administradores del sistema.
          </p>
          <div className="mt-8 flex justify-center">
            <Button
              type="button"
              variant="outline"
              onClick={() => setLocation('/')}
              className="h-10 gap-2 rounded-lg px-5 text-sm font-medium"
              data-testid="button-forbidden-home"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
              <span>Volver al catálogo</span>
            </Button>
          </div>
        </div>
      );
    }
  }

  return <>{children}</>;
}

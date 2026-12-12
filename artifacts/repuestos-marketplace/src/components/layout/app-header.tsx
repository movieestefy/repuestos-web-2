/**
 * @file app-header.tsx
 * Top navigation bar containing daily rate strip, brand logo, main nav links,
 * cart indicator, account menu, and mobile drawer.
 */

import { useState, useRef, useEffect } from 'react';
import { Link, useLocation } from 'wouter';
import { useClerk, useUser } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Boxes,
  ChevronDown,
  ClipboardList,
  Gauge,
  Landmark,
  LogIn,
  LogOut,
  Menu,
  Percent,
  Settings,
  Settings2,
  ShieldCheck,
  ShoppingCart,
  ShoppingBag,
  Store,
  UserCheck,
  UserCircle,
  UserPlus,
  X,
} from 'lucide-react';
import {
  getGetCurrentUserQueryKey,
  useGetCurrentUser,
  getGetTodayRateQueryKey,
  useGetTodayRate,
} from '@workspace/api-client-react';
import { useCart } from '@/lib/cart-context';
import { Logo } from '@/components/layout/logo';
import { Button } from '@/components/ui/button';

export function AppHeader() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const { totalItems } = useCart();
  const [location, setLocation] = useLocation();
  const { signOut, openUserProfile } = useClerk();
  const { user: clerkUser, isSignedIn } = useUser();
  const queryClient = useQueryClient();

  const { data: user } = useGetCurrentUser({
    query: { queryKey: getGetCurrentUserQueryKey(), retry: false },
  });
  const { data: todayRate } = useGetTodayRate({
    query: { queryKey: getGetTodayRateQueryKey(), staleTime: 10 * 60 * 1000 },
  });

  const isAuthenticated = Boolean(user || isSignedIn);
  const canManagePlatformSettings =
    user?.role === 'SUPER_ADMIN' ||
    (user?.role === 'admin' && user.canManagePlatformSettings);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (accountRef.current && !accountRef.current.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    }
    if (accountOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [accountOpen]);

  const handleSignOut = async () => {
    try {
      await signOut();
    } catch (err) {
      console.error('Error signing out:', err);
    }
    queryClient.clear();
    setAccountOpen(false);
    setMobileOpen(false);
    setLocation('/');
  };

  const links = [
    { href: '/', label: 'Catálogo', icon: Store },
    { href: '/orders', label: 'Mis pedidos', icon: ClipboardList },
    ...(user?.role === 'admin' || user?.role === 'SUPER_ADMIN' || user?.role === 'merchant'
      ? [{ href: '/dashboard', label: 'Panel de control', icon: Gauge }]
      : []),
      ...(user?.role === 'merchant'
        ? [
            { href: '/merchant/pos', label: 'Punto de venta', icon: ShoppingBag },
            { href: '/merchant/erp', label: 'ERP comerciante', icon: Boxes },
          ]
        : []),
    ...(user?.role === 'SUPER_ADMIN'
      ? [
          { href: '/admin/finance', label: 'Finanzas globales', icon: Landmark },
          { href: '/admin/pricing', label: 'Recargos', icon: Percent },
        ]
      : []),
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-sidebar-border bg-sidebar text-sidebar-foreground">
      {/* Top strip: daily exchange rate & coverage */}
      <div className="border-b border-sidebar-border/80 bg-black/15">
        <div className="mx-auto flex h-8 max-w-[1440px] items-center justify-between px-4 text-xs text-sidebar-foreground/75 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
            <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums">
              <span className="text-sidebar-foreground/65">Tasa del día</span>
              {todayRate?.value ? (
                <span className="font-medium text-secondary">
                  Bs. {Number(todayRate.value).toFixed(2)} / $1
                </span>
              ) : (
                <span className="inline-block h-3 w-16 rounded bg-sidebar-foreground/15" />
              )}
            </span>
          </div>
          <div className="hidden items-center gap-3 text-xs text-sidebar-foreground/65 sm:flex">
            <span>Entregas en Barinas</span>
            <span className="text-sidebar-border">·</span>
            <span>Pago móvil verificado</span>
          </div>
        </div>
      </div>

      {/* Primary navigation row */}
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-6 px-4 sm:px-6 lg:px-8">
        <Logo />
        <div className="hidden h-5 w-px bg-sidebar-border md:block" />

        <nav className="hidden items-center gap-1 md:flex" aria-label="Navegación principal">
          {links.map(({ href, label, icon: Icon }) => {
            const active = location === href;
            return (
              <Link
                key={href}
                href={href}
                className={`flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                  active
                    ? 'bg-sidebar-accent text-sidebar-foreground'
                    : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground'
                }`}
                data-testid={`link-nav-${label.toLowerCase().replaceAll(' ', '-')}`}
              >
                <Icon
                  className={`h-4 w-4 ${active ? 'text-secondary' : 'text-sidebar-foreground/60'}`}
                  strokeWidth={1.5}
                />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <Link
            href="/cart"
            className="relative grid h-9 w-9 place-items-center rounded-lg text-sidebar-foreground/80 transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            aria-label="Ver carrito"
            data-testid="link-cart"
          >
            <ShoppingCart className="h-[18px] w-[18px]" strokeWidth={1.5} />
            {totalItems > 0 && (
              <span
                className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-md bg-secondary px-1 font-mono text-[11px] font-medium tabular-nums text-secondary-foreground"
                data-testid="text-cart-count"
              >
                {totalItems}
              </span>
            )}
          </Link>

          {/* Account Menu Dropdown */}
          <div className="relative hidden sm:block" ref={accountRef}>
            <button
              type="button"
              onClick={() => setAccountOpen((prev) => !prev)}
              className="flex h-9 items-center gap-2 rounded-lg border border-sidebar-border px-3 text-sm font-medium text-sidebar-foreground/85 transition-colors duration-150 hover:border-sidebar-foreground/30 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              data-testid="link-account"
            >
              <UserCircle className="h-4 w-4 text-sidebar-foreground/65" strokeWidth={1.5} />
              <span className="max-w-[120px] truncate">
                {isAuthenticated
                  ? user?.name?.split(' ')[0] ?? clerkUser?.firstName ?? 'Mi cuenta'
                  : 'Mi cuenta'}
              </span>
              <ChevronDown
                className={`h-4 w-4 text-sidebar-foreground/55 transition-transform duration-150 ${
                  accountOpen ? 'rotate-180' : ''
                }`}
                strokeWidth={1.5}
              />
            </button>

            {accountOpen && (
              <div className="absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-workshop">
                {isAuthenticated ? (
                  <>
                    <div className="rounded-lg bg-muted/70 p-3">
                      <div className="flex items-center gap-3">
                        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary font-mono text-sm font-medium text-primary-foreground">
                          {(user?.name || clerkUser?.fullName || 'U').charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">
                            {user?.name ?? clerkUser?.fullName ?? 'Usuario'}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {user?.email ?? clerkUser?.primaryEmailAddress?.emailAddress ?? ''}
                          </p>
                        </div>
                      </div>
                      <div className="mt-2.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>
                          {canManagePlatformSettings
                            ? user?.role === 'SUPER_ADMIN' ? 'Superadministrador' : 'Admin autorizado'
                            : user?.role === 'merchant'
                              ? 'Comerciante'
                              : 'Cliente'}
                        </span>
                      </div>
                    </div>

                    <div className="my-2 h-px bg-border" />

                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          setLocation('/settings');
                        }}
                        className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-foreground transition-colors duration-150 hover:bg-muted"
                        data-testid="button-account-settings"
                      >
                        <Settings className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                        <span>
                          {canManagePlatformSettings ? 'Ajustes de Super Admin' : 'Ajustes del usuario'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          openUserProfile?.();
                        }}
                        className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-foreground transition-colors duration-150 hover:bg-muted"
                        data-testid="button-account-clerk-profile"
                      >
                        <UserCheck className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                        <span>Perfil y seguridad</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          setLocation('/orders');
                        }}
                        className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-foreground transition-colors duration-150 hover:bg-muted"
                        data-testid="button-account-orders"
                      >
                        <ClipboardList className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                        <span>Mis pedidos</span>
                      </button>

                      {(user?.role === 'admin' || user?.role === 'SUPER_ADMIN' || user?.role === 'merchant') && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setAccountOpen(false);
                              setLocation('/inventory');
                            }}
                            className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-foreground transition-colors duration-150 hover:bg-muted"
                          >
                            <Boxes className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                            <span>Inventario</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAccountOpen(false);
                              setLocation('/dashboard');
                            }}
                            className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-foreground transition-colors duration-150 hover:bg-muted"
                          >
                            <Gauge className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
                            <span>Panel de control</span>
                          </button>
                        </>
                      )}
                      {user?.role === 'SUPER_ADMIN' && (
                        <button
                          type="button"
                          onClick={() => {
                            setAccountOpen(false);
                            setLocation('/admin/pricing');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-foreground hover:bg-muted transition text-left"
                          data-testid="button-account-pricing-rules"
                        >
                          <Percent className="h-4 w-4 text-muted-foreground" />
                          <span>Reglas de precios</span>
                        </button>
                      )}
                    </div>

                    <div className="my-2 h-px bg-border" />

                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-destructive transition-colors duration-150 hover:bg-destructive/10"
                      data-testid="button-account-logout"
                    >
                      <LogOut className="h-4 w-4" strokeWidth={1.5} />
                      <span>Cerrar sesión</span>
                    </button>
                  </>
                ) : (
                  <>
                    <div className="p-2">
                      <p className="text-sm font-medium text-foreground">Mi cuenta</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Accede para consultar tus pedidos y datos de compra.
                      </p>
                    </div>

                    <div className="mt-2 space-y-2">
                      <Button
                        type="button"
                        onClick={() => {
                          setAccountOpen(false);
                          setLocation('/sign-in');
                        }}
                        className="h-9 w-full justify-center gap-2 rounded-lg text-sm font-medium"
                        data-testid="button-account-login"
                      >
                        <LogIn className="h-4 w-4" strokeWidth={1.5} />
                        <span>Iniciar sesión</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setAccountOpen(false);
                          setLocation('/sign-up');
                        }}
                        className="h-9 w-full justify-center gap-2 rounded-lg text-sm font-medium"
                        data-testid="button-account-register"
                      >
                        <UserPlus className="h-4 w-4" strokeWidth={1.5} />
                        <span>Crear cuenta</span>
                      </Button>
                    </div>

                    <div className="my-2 h-px bg-border" />

                    <button
                      type="button"
                      onClick={() => {
                        setAccountOpen(false);
                        setLocation('/settings');
                      }}
                      className="flex h-8 w-full items-center justify-center gap-2 rounded-lg text-xs text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                    >
                      <Settings className="h-4 w-4" strokeWidth={1.5} />
                      <span>Ajustes del sistema</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            className="grid h-9 w-9 place-items-center rounded-lg text-sidebar-foreground transition-colors duration-150 hover:bg-sidebar-accent md:hidden"
            onClick={() => setMobileOpen((open) => !open)}
            aria-label="Abrir menú"
            data-testid="button-mobile-menu"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" strokeWidth={1.5} />
            ) : (
              <Menu className="h-5 w-5" strokeWidth={1.5} />
            )}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="border-t border-sidebar-border px-4 py-3 md:hidden">
          <nav className="grid gap-1">
            {links.map(({ href, label, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                onClick={() => setMobileOpen(false)}
                className="flex h-10 items-center gap-2.5 rounded-lg px-3 text-sm text-sidebar-foreground/85 transition-colors duration-150 hover:bg-sidebar-accent"
                data-testid={`link-mobile-${label.toLowerCase().replaceAll(' ', '-')}`}
              >
                <Icon className="h-4 w-4 text-sidebar-foreground/65" strokeWidth={1.5} />
                <span>{label}</span>
              </Link>
            ))}
            {(user?.role === 'admin' || user?.role === 'SUPER_ADMIN' || user?.role === 'merchant') && (
              <Link
                href="/inventory"
                onClick={() => setMobileOpen(false)}
                className="flex h-10 items-center gap-2.5 rounded-lg px-3 text-sm text-sidebar-foreground/85 transition-colors duration-150 hover:bg-sidebar-accent"
                data-testid="link-mobile-inventario"
              >
                <Boxes className="h-4 w-4 text-sidebar-foreground/65" strokeWidth={1.5} />
                <span>Inventario</span>
              </Link>
            )}

            {canManagePlatformSettings && (
              <Link
                href="/settings"
                onClick={() => setMobileOpen(false)}
                className="flex h-10 items-center gap-2.5 rounded-lg px-3 text-sm font-medium text-secondary transition-colors duration-150 hover:bg-sidebar-accent"
                data-testid="link-mobile-super-admin-settings"
              >
                <Settings className="h-4 w-4" strokeWidth={1.5} />
                <span>Ajustes de Super Admin</span>
              </Link>
            )}

            <div className="my-2 h-px bg-sidebar-border" />

            {isAuthenticated ? (
              <div className="space-y-1 rounded-lg bg-sidebar-accent/50 p-3">
                <div className="flex items-center gap-2.5 pb-1">
                  <UserCircle className="h-4 w-4 text-sidebar-foreground/70" strokeWidth={1.5} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-sidebar-foreground">
                      {user?.name ?? clerkUser?.fullName ?? 'Usuario'}
                    </p>
                    <p className="truncate text-xs text-sidebar-foreground/65">
                      {user?.email ?? clerkUser?.primaryEmailAddress?.emailAddress ?? ''}
                    </p>
                    {canManagePlatformSettings && (
                      <p className="mt-0.5 text-[11px] font-medium text-secondary">
                        {user?.role === 'SUPER_ADMIN' ? 'Superadministrador' : 'Admin autorizado'}
                      </p>
                    )}
                  </div>
                </div>
                <Link
                  href="/settings"
                  onClick={() => setMobileOpen(false)}
                  className="flex h-9 items-center gap-2.5 rounded-lg px-2 text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent"
                >
                  <Settings className="h-4 w-4 text-sidebar-foreground/60" strokeWidth={1.5} />
                  <span>
                    {canManagePlatformSettings ? 'Ajustes de Super Admin' : 'Ajustes del usuario'}
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    openUserProfile?.();
                  }}
                  className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent"
                >
                  <UserCheck className="h-4 w-4 text-sidebar-foreground/60" strokeWidth={1.5} />
                  <span>Perfil y seguridad</span>
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm text-rose-400 hover:bg-rose-500/10"
                >
                  <LogOut className="h-4 w-4" strokeWidth={1.5} />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            ) : (
              <div className="grid gap-2 pt-1">
                <Button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    setLocation('/sign-in');
                  }}
                  className="h-10 justify-center gap-2 rounded-lg bg-secondary text-sm font-medium text-secondary-foreground hover:bg-secondary/90"
                >
                  <LogIn className="h-4 w-4" strokeWidth={1.5} />
                  <span>Iniciar sesión</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setMobileOpen(false);
                    setLocation('/sign-up');
                  }}
                  className="h-10 justify-center gap-2 rounded-lg border-sidebar-border text-sm text-sidebar-foreground hover:bg-sidebar-accent"
                >
                  <UserPlus className="h-4 w-4" strokeWidth={1.5} />
                  <span>Crear cuenta</span>
                </Button>
                <Link
                  href="/settings"
                  onClick={() => setMobileOpen(false)}
                  className="flex h-9 items-center justify-center gap-2 text-xs text-sidebar-foreground/70 hover:text-sidebar-foreground"
                >
                  <Settings2 className="h-4 w-4" strokeWidth={1.5} />
                  <span>Ajustes</span>
                </Link>
              </div>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}

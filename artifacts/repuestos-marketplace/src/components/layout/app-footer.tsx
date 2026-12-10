/**
 * @file app-footer.tsx
 * Site-wide footer component with branding, navigation links, and operational links.
 */

import { Link } from 'wouter';
import { Logo } from '@/components/layout/logo';

export function AppFooter() {
  return (
    <footer className="mt-16 shrink-0 border-t border-sidebar-border bg-sidebar text-sidebar-foreground">
      <div className="mx-auto grid max-w-[1440px] gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[1.4fr_.8fr_.8fr] lg:px-8">
        <div>
          <Logo />
          <p className="mt-4 max-w-sm text-sm leading-6 text-sidebar-foreground/70">
            Repuestos verificados, precios al día en USD y bolívares y comercios locales que responden en Venezuela.
          </p>
        </div>
        <div>
          <p className="text-sm font-medium text-sidebar-foreground">Comprar</p>
          <div className="mt-3 grid gap-2.5 text-sm text-sidebar-foreground/70">
            <Link
              href="/"
              className="transition-colors duration-150 hover:text-sidebar-foreground"
              data-testid="link-footer-catalogo"
            >
              Catálogo
            </Link>
            <Link
              href="/orders"
              className="transition-colors duration-150 hover:text-sidebar-foreground"
              data-testid="link-footer-orders"
            >
              Seguimiento de pedidos
            </Link>
            <Link
              href="/cart"
              className="transition-colors duration-150 hover:text-sidebar-foreground"
              data-testid="link-footer-cart"
            >
              Carrito
            </Link>
            <a
              href="https://wa.me/qr/VALY6ZX5YZLKE1"
              target="_blank"
              rel="noreferrer"
              className="text-secondary transition-colors duration-150 hover:text-secondary/80"
              data-testid="link-footer-whatsapp"
            >
              Atención por WhatsApp
            </a>
          </div>
        </div>
        <div>
          <p className="text-sm font-medium text-sidebar-foreground">Operaciones</p>
          <div className="mt-3 grid gap-2.5 text-sm text-sidebar-foreground/70">
            <Link
              href="/inventory"
              className="transition-colors duration-150 hover:text-sidebar-foreground"
              data-testid="link-footer-inventory"
            >
              Inventario
            </Link>
            <Link
              href="/payments"
              className="transition-colors duration-150 hover:text-sidebar-foreground"
              data-testid="link-footer-payments"
            >
              Pagos móviles
            </Link>
            <Link
              href="/settings"
              className="transition-colors duration-150 hover:text-sidebar-foreground"
              data-testid="link-footer-settings"
            >
              Ajustes y tasa
            </Link>
          </div>
        </div>
      </div>
      <div className="border-t border-sidebar-border/80 px-4 py-4 text-center text-xs text-sidebar-foreground/50">
        Ruta 44 · Repuestos automotrices y para motos en Venezuela
      </div>
    </footer>
  );
}

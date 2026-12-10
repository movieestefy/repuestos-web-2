/**
 * @file logo.tsx
 * Brand logo component with link to home and optional compact mode.
 */

import { Link } from 'wouter';
import { Wrench } from 'lucide-react';

export interface LogoProps {
  compact?: boolean;
}

export function Logo({ compact = false }: LogoProps) {
  return (
    <Link
      href="/"
      className="inline-flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      data-testid="link-brand"
    >
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-secondary text-secondary-foreground">
        <Wrench className="h-4 w-4" strokeWidth={1.75} />
      </span>
      {!compact && (
        <span className="font-display text-[17px] font-semibold leading-none tracking-[-0.015em] text-sidebar-foreground">
          Ruta <span className="text-secondary">44</span>
        </span>
      )}
    </Link>
  );
}

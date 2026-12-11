/**
 * @file empty-state.tsx
 * Reusable empty state view with icon, title, description, and optional CTA action.
 */

import type { ElementType, ReactNode } from 'react';

export interface EmptyStateProps {
  icon: ElementType<{ className?: string; strokeWidth?: number }>;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <div
      className="rounded-xl border border-dashed border-border bg-card/70 px-6 py-12 text-center sm:py-14"
      data-testid="state-empty"
    >
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-muted text-muted-foreground">
        <Icon className="h-5 w-5" strokeWidth={1.5} />
      </span>
      <h3 className="mt-4 font-display text-xl font-medium tracking-[-0.015em] text-foreground">
        {title}
      </h3>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">{description}</p>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

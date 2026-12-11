/**
 * Shared OrderRow component for displaying order summary in lists and dashboards.
 */
import type { Order } from '@workspace/api-client-react';
import { Package, ChevronRight } from 'lucide-react';
import { Link } from 'wouter';
import { Badge } from '@/components/ui/badge';
import { usd, bs, dateLabel, statusLabel, statusClass } from '@/lib/formatters';

export interface OrderRowProps {
  order: Order;
}

export function OrderRow({ order }: OrderRowProps) {
  const itemCount = order.items?.length ?? 0;

  return (
    <Link
      href={`/orders/${order.id}`}
      className="group flex flex-col gap-4 rounded-xl border border-card-border bg-card p-5 shadow-2xs transition-[border-color,box-shadow] duration-150 hover:border-foreground/20 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center"
      data-testid={`row-order-${order.id}`}
    >
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
        <Package className="h-4 w-4" strokeWidth={1.5} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono text-xs font-medium tabular-nums text-foreground">
            #{order.id.slice(0, 8).toUpperCase()}
          </span>
          <Badge className={`rounded-md border px-2 py-0.5 text-xs font-medium ${statusClass(order.status)}`}>
            {statusLabel(order.status)}
          </Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {order.customerName ? `${order.customerName} · ` : ''}
          {itemCount} {itemCount === 1 ? 'pieza' : 'piezas'} · {dateLabel(order.createdAt)}
        </p>
      </div>
      <div className="flex items-center justify-between gap-4 sm:justify-end">
        <div className="text-left sm:text-right">
          <p className="font-mono text-base font-medium tabular-nums text-foreground">
            {usd(order.totalUsd)}
          </p>
          <p className="mt-0.5 font-mono text-xs tabular-nums text-muted-foreground">
            {bs(order.totalBs)}
          </p>
        </div>
        <ChevronRight
          className="h-4 w-4 shrink-0 text-muted-foreground transition-colors duration-150 group-hover:text-foreground"
          strokeWidth={1.5}
        />
      </div>
    </Link>
  );
}

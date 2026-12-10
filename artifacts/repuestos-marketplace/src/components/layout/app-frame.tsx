/**
 * @file app-frame.tsx
 * Top-level application layout frame wrapping header, content area, footer, and notice alerts.
 */

import type { ReactNode } from 'react';
import { Phone } from 'lucide-react';
import { AppHeader } from '@/components/layout/app-header';
import { AppFooter } from '@/components/layout/app-footer';
import { NoticeBar, useNotice } from '@/components/shared/notice-bar';

export interface AppFrameProps {
  children: ReactNode;
}

export function AppFrame({ children }: AppFrameProps) {
  const { notice } = useNotice();

  return (
    <div className="flex min-h-[100dvh] flex-col">
      <AppHeader />
      <main className="route-enter flex-1">{children}</main>
      <AppFooter />
      <NoticeBar notice={notice} />

      {/* Quiet floating WhatsApp support action */}
      <a
        href="https://wa.me/qr/VALY6ZX5YZLKE1"
        target="_blank"
        rel="noreferrer"
        aria-label="Atención por WhatsApp"
        className="fixed bottom-6 right-6 z-40 inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-sidebar-border bg-sidebar px-4 text-sm font-medium text-sidebar-foreground shadow-workshop transition-colors duration-150 hover:bg-sidebar-accent active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        data-testid="link-floating-whatsapp"
      >
        <Phone className="h-4 w-4 shrink-0 text-secondary" strokeWidth={1.5} />
        <span>WhatsApp</span>
      </a>
    </div>
  );
}

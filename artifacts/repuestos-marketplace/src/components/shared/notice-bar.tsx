/**
 * @file notice-bar.tsx
 * Floating notification alert component and state management hook.
 */

import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type Notice = {
  tone: 'success' | 'error' | 'info';
  text: string;
};

export interface NoticeBarProps {
  notice: Notice | null;
  onDismiss?: () => void;
}

export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);

  const notify = (next: Notice) => {
    setNotice(next);
    window.setTimeout(() => setNotice(null), 3500);
  };

  return { notice, notify };
}

export function NoticeBar({ notice, onDismiss }: NoticeBarProps) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => setDismissed(false), [notice]);

  if (!notice || dismissed) return null;

  const toneStyles =
    notice.tone === 'success'
      ? 'border-emerald-700/25 bg-card text-foreground'
      : notice.tone === 'error'
        ? 'border-destructive/30 bg-card text-foreground'
        : 'border-accent/30 bg-card text-foreground';

  const iconColor =
    notice.tone === 'success'
      ? 'text-emerald-700 dark:text-emerald-400'
      : notice.tone === 'error'
        ? 'text-destructive'
        : 'text-accent';

  return (
    <div
      role="status"
      className={`fixed right-4 top-20 z-[70] flex max-w-sm items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-workshop ${toneStyles}`}
      data-testid="status-notice"
    >
      {notice.tone === 'success' ? (
        <CheckCircle2 className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} strokeWidth={1.5} />
      ) : notice.tone === 'error' ? (
        <AlertCircle className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} strokeWidth={1.5} />
      ) : (
        <Info className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} strokeWidth={1.5} />
      )}
      <span className="flex-1 leading-5">{notice.text}</span>
      <button
        type="button"
        className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
        onClick={() => {
          setDismissed(true);
          onDismiss?.();
        }}
        aria-label="Cerrar mensaje"
        data-testid="button-dismiss-notice"
      >
        <X className="h-4 w-4" strokeWidth={1.5} />
      </button>
    </div>
  );
}

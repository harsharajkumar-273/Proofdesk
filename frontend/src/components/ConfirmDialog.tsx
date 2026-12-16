import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';

/**
 * One confirmation the app is waiting on. Requests are built by the caller so
 * a dialog can carry the specific consequence ("3 unsaved files will be lost")
 * instead of the browser's generic wording.
 */
export interface ConfirmRequest {
  title: string;
  message?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` styles the confirm button as destructive and shows a warning icon. */
  tone?: 'default' | 'danger';
  onConfirm: () => void;
}

interface ConfirmDialogProps {
  request: ConfirmRequest | null;
  /** Called for Escape, the cancel button and a backdrop click. */
  onCancel: () => void;
}

/**
 * An in-app replacement for `window.confirm`. It is rendered inside the app so
 * it keeps the product's styling, can be translated, works on mobile where
 * browsers suppress repeated native dialogs, and leaves the author's work
 * visible behind it.
 */
const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ request, onCancel }) => {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!request) return;

    // Focus lands on Cancel: the safe choice must be one Enter away.
    cancelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
        return;
      }

      if (event.key !== 'Tab') return;

      // Two focusable controls: keep Tab cycling between them and nothing else,
      // so keyboard focus cannot escape into the editor behind the dialog.
      const confirmButton = confirmRef.current;
      const cancelButton = cancelRef.current;
      if (!confirmButton || !cancelButton) return;

      const active = document.activeElement;
      if (event.shiftKey && active === cancelButton) {
        event.preventDefault();
        confirmButton.focus();
      } else if (!event.shiftKey && active === confirmButton) {
        event.preventDefault();
        cancelButton.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [request, onCancel]);

  if (!request) {
    return null;
  }

  const danger = request.tone === 'danger';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 px-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={request.message ? 'confirm-dialog-message' : undefined}
        className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-start gap-3">
          {danger && (
            <span className="mt-0.5 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-rose-50 dark:bg-rose-950/40">
              <AlertTriangle className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0">
            <h2
              id="confirm-dialog-title"
              className="text-base font-bold text-zinc-900 dark:text-zinc-50"
            >
              {request.title}
            </h2>
            {request.message && (
              <div
                id="confirm-dialog-message"
                className="mt-1.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400"
              >
                {request.message}
              </div>
            )}
          </div>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-zinc-200 px-3.5 py-2 text-xs font-bold text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {request.cancelLabel || 'Cancel'}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => request.onConfirm()}
            className={`rounded-lg px-3.5 py-2 text-xs font-bold text-white transition-colors ${
              danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-indigo-600 hover:bg-indigo-700'
            }`}
          >
            {request.confirmLabel || 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * Holds the pending request and renders the dialog for it:
 *
 * ```tsx
 * const { confirm, confirmDialog } = useConfirmDialog();
 * …
 * confirm({ title: '…', tone: 'danger', onConfirm: doIt });
 * return <>{confirmDialog}{rest}</>;
 * ```
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useConfirmDialog(): {
  confirm: (request: ConfirmRequest) => void;
  confirmDialog: React.ReactNode;
} {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);

  const confirm = useCallback((next: ConfirmRequest) => {
    setRequest(next);
  }, []);

  // Cleared before running the action so a dialog that triggers a re-render
  // never stays on screen over the work it just changed.
  const close = useCallback(() => setRequest(null), []);

  const confirmDialog: React.ReactNode = request ? (
    <ConfirmDialog
      request={{
        ...request,
        onConfirm: () => {
          close();
          request.onConfirm();
        },
      }}
      onCancel={close}
    />
  ) : null;

  return { confirm, confirmDialog };
}

export default ConfirmDialog;

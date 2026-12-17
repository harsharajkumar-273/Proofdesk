import React from 'react';
import { AlertTriangle, CheckCircle2, Info, Sparkles, X } from 'lucide-react';

interface WorkspaceNotice {
  tone: 'error' | 'success' | 'info';
  title: string;
  advice?: string;
  details?: string;
  actionLabel?: string;
}

interface WorkspaceNoticeBannerProps {
  notice: WorkspaceNotice | null;
  /** Runs the notice's main action; used when the notice names only an action type. */
  onAction: () => void;
  /**
   * Runs the notice's main action when the notice carries its own closure
   * (e.g. "retry loading this folder"). Takes precedence over `onAction`.
   */
  action?: () => void;
  onDismiss: () => void;
  /** An extra action shown before the main one, e.g. "Explain this error". */
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
}

/**
 * The single place save, build, load and export failures surface. It is a live
 * region: an author using a screen reader is told that their work was not
 * stored, which they would otherwise never learn while typing.
 */
const WorkspaceNoticeBanner: React.FC<WorkspaceNoticeBannerProps> = ({
  notice,
  onAction,
  action,
  onDismiss,
  secondaryActionLabel,
  onSecondaryAction,
}) => {
  if (!notice) {
    return null;
  }

  const isError = notice.tone === 'error';
  const ToneIcon = isError ? AlertTriangle : notice.tone === 'success' ? CheckCircle2 : Info;
  const runAction = action || onAction;

  return (
    <div
      // Errors interrupt; successes and hints wait their turn.
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={`border-b px-4 py-3 text-sm ${
        isError
          ? 'border-rose-900/50 bg-rose-950/70 text-rose-100'
          : notice.tone === 'success'
            ? 'border-emerald-900/50 bg-emerald-950/60 text-emerald-100'
            : 'border-cyan-900/40 bg-slate-900/80 text-cyan-100'
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ToneIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="font-medium">{notice.title}</p>
          </div>
          {notice.advice && (
            <p className="mt-1 text-xs opacity-90">{notice.advice}</p>
          )}
          {notice.details && (
            <details className="mt-2 text-xs opacity-90">
              <summary className="cursor-pointer select-none">Show details</summary>
              <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-950/70 p-3 text-[11px] leading-5 text-slate-200">
                {notice.details}
              </pre>
            </details>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {secondaryActionLabel && onSecondaryAction && (
            <button
              onClick={onSecondaryAction}
              className="inline-flex items-center gap-1.5 rounded-full border border-indigo-300/30 bg-indigo-500/20 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500/30"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {secondaryActionLabel}
            </button>
          )}
          {notice.actionLabel && (
            <button
              onClick={runAction}
              className="rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/15"
            >
              {notice.actionLabel}
            </button>
          )}
          <button
            onClick={onDismiss}
            className="rounded-full border border-white/10 p-1.5 text-white/70 hover:bg-white/10 hover:text-white"
            title="Dismiss notice"
            aria-label="Dismiss notice"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default WorkspaceNoticeBanner;

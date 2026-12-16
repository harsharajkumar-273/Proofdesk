import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  X,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  Sparkles,
  Lightbulb,
  StopCircle,
  WifiOff,
  RefreshCw,
  ArrowDown,
} from 'lucide-react';
import BuildErrorExplanation from './BuildErrorExplanation';
import type { BuildErrorExplainer } from '../../hooks/useBuildErrorExplanation';

interface LogLine {
  line: string;
  stream: 'stdout' | 'stderr';
}

interface BuildResult {
  success: boolean;
  entryFile?: string | null;
  artifacts?: Array<{ path: string; type: string }>;
  error?: string;
  stderr?: string;
  stdout?: string;
  sessionId?: string;
  fromCache?: boolean;
  buildType?: string;
  buildInProgress?: boolean;
  /** Keyword-based hint the server attaches to a failed build. */
  advice?: string;
  code?: string;
}

interface BuildLogPanelProps {
  sessionId: string;
  apiUrl: string;
  onComplete: (result: BuildResult) => void;
  onClose: () => void;
  /** Opens a source file at a line; the panel closes so the editor is visible. */
  onOpenLocation?: (path: string, line: number) => void;
  /**
   * Stops the build on the server. The Cancel control is only rendered when
   * this is provided, so a caller that cannot cancel never shows the button.
   */
  onCancel?: () => void;
  /**
   * The editor's explanation state for this session. It lives outside the
   * panel so an explanation survives closing it and can be reopened from the
   * build-failure notice.
   */
  explainer: BuildErrorExplainer;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A log line only counts as "at the bottom" within this many pixels. */
const BOTTOM_SLACK_PX = 24;

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

/**
 * The stages the build script inside the container announces with a step
 * header. Matching them costs one regex test per arriving line, so a long
 * build can say what it is doing instead of only how long it has been running.
 */
const PHASE_MARKERS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /finding entry point|=== step 7/i, label: 'Finishing up' },
  { pattern: /copying output|final copy to \/output|=== step 6/i, label: 'Collecting the output files' },
  { pattern: /\bscons\b|pretext build|=== step 5/i, label: 'Building the book' },
  { pattern: /submodule|=== step 1/i, label: 'Fetching shared book parts' },
  { pattern: /npm (install|ci)|yarn install|=== step 3/i, label: 'Installing the build tools' },
  { pattern: /pretext build started|working directory|=== step 2/i, label: 'Starting the build' },
];

function phaseForLine(line: string): string | null {
  for (const marker of PHASE_MARKERS) {
    if (marker.pattern.test(line)) return marker.label;
  }
  return null;
}

const BuildLogPanel: React.FC<BuildLogPanelProps> = ({
  sessionId,
  apiUrl,
  onComplete,
  onClose,
  onOpenLocation,
  onCancel,
  explainer: ai,
}) => {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [done, setDone] = useState(false);
  const [result, setResult] = useState<BuildResult | null>(null);
  const [elapsed, setElapsed] = useState(0);
  /** The stage named by the newest recognisable log line, if any. */
  const [phase, setPhase] = useState<string | null>(null);
  /** True once the stream has failed and the build has not finished. */
  const [connectionLost, setConnectionLost] = useState(false);
  /** Bumped by Reconnect; a new value opens a fresh EventSource. */
  const [attempt, setAttempt] = useState(0);
  /** False once the author scrolls up, so new lines stop moving the view. */
  const [followingLog, setFollowingLog] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const startedAt = useRef(Date.now());
  const esRef = useRef<EventSource | null>(null);
  const doneRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const onCompleteRef = useRef(onComplete);
  const titleId = useId();
  // Once an explanation arrives it takes the log's place; the author can switch back.
  const [showLog, setShowLog] = useState(true);

  // The mount effect below must not re-run (and steal focus again) when the
  // editor passes a new onClose closure, so the handler is read through a ref.
  useEffect(() => {
    onCloseRef.current = onClose;
    onCompleteRef.current = onComplete;
  }, [onClose, onComplete]);

  // Focus moves into the dialog, Tab stays inside it, Escape closes it, and the
  // author's focus returns to whatever they were on before it opened.
  useEffect(() => {
    const panel = panelRef.current;
    const previouslyFocused = document.activeElement;
    (panel ?? closeButtonRef.current)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;

      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);

      if (event.shiftKey && (!inside || active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    if (ai.status === 'success') setShowLog(false);
  }, [ai.status]);

  const failed = done && !result?.success;
  const showExplanation = failed && ai.status === 'success' && ai.explanation && !showLog;

  // Elapsed timer
  useEffect(() => {
    if (done) return;
    const id = setInterval(() => setElapsed(Date.now() - startedAt.current), 1000);
    return () => clearInterval(id);
  }, [done]);

  // Auto-scroll to bottom, but only while the author is still at the bottom.
  useEffect(() => {
    if (!followingLog) return;
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lines, followingLog]);

  const handleScroll = useCallback(() => {
    const container = logRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    setFollowingLog(distanceFromBottom < BOTTOM_SLACK_PX);
  }, []);

  const jumpToLatest = useCallback(() => {
    const container = logRef.current;
    if (container) container.scrollTop = container.scrollHeight;
    setFollowingLog(true);
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  /**
   * The server replays the whole log and re-sends the result to a new
   * subscriber, so the lines already on screen are dropped before reconnecting
   * to avoid showing every line twice.
   */
  const reconnect = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
    setLines([]);
    setPhase(null);
    setConnectionLost(false);
    setAttempt((count) => count + 1);
  }, []);

  // SSE connection. `onComplete` is read through a ref: the editor passes a new
  // closure on every render, and a fresh EventSource would replay the whole log.
  useEffect(() => {
    const url = `${apiUrl}/build/logs/${sessionId}`;
    const es = new EventSource(url, { withCredentials: true });
    esRef.current = es;
    doneRef.current = false;
    setConnectionLost(false);

    // A successful (re)connect clears the failure: the server only replays the
    // log and the result to a stream it accepted.
    es.onopen = () => setConnectionLost(false);

    es.onmessage = (e) => {
      setConnectionLost(false);
      try {
        const data = JSON.parse(e.data) as { line: string; stream: 'stdout' | 'stderr' };
        const phaseLabel = phaseForLine(data.line);
        if (phaseLabel) setPhase(phaseLabel);
        setLines((prev) => [...prev, { line: data.line, stream: data.stream }]);
      } catch {
        // ignore malformed messages (heartbeats are comments, not messages)
      }
    };

    es.addEventListener('done', (e: MessageEvent) => {
      doneRef.current = true;
      es.close();
      esRef.current = null;
      try {
        const buildResult = JSON.parse(e.data) as BuildResult;
        setResult(buildResult);
        setDone(true);
        setPhase(null);
        setElapsed(Date.now() - startedAt.current);
        onCompleteRef.current(buildResult);
      } catch {
        const fallback: BuildResult = { success: false, error: 'Failed to parse build result' };
        setResult(fallback);
        setDone(true);
        setPhase(null);
        onCompleteRef.current(fallback);
      }
    });

    es.onerror = () => {
      // EventSource retries by itself, but a session that has expired or a
      // backend that is down never succeeds again. Surface it so the author can
      // ask for a new stream instead of watching a spinner forever.
      if (doneRef.current) return;
      setConnectionLost(true);
    };

    return () => {
      es.close();
      esRef.current = null;
    };
  }, [sessionId, apiUrl, attempt]);

  // While the build runs the status doubles as the stage it has reached, so a
  // long build says what it is doing instead of spinning one generic word.
  const statusLabel = done
    ? result?.success
      ? 'Build complete'
      : 'Build failed'
    : connectionLost
      ? 'Lost the connection'
      : phase ?? 'Building…';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="flex flex-col w-full max-w-3xl mx-4 h-[70vh] rounded-2xl overflow-hidden shadow-2xl border border-zinc-700 bg-zinc-950 outline-none"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 bg-zinc-900 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {done ? (
              result?.success ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
              )
            ) : connectionLost ? (
              <WifiOff className="w-4 h-4 text-amber-400 flex-shrink-0" />
            ) : (
              <Loader2 className="w-4 h-4 text-indigo-400 animate-spin flex-shrink-0" />
            )}
            <h2 id={titleId} className="text-sm font-bold text-zinc-100 flex-shrink-0">
              Build log
            </h2>
            <span
              className={`truncate text-xs font-semibold ${
                done
                  ? result?.success
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                  : connectionLost
                    ? 'text-amber-300'
                    : 'text-zinc-400'
              }`}
              title={statusLabel}
            >
              {statusLabel}
            </span>
            <span className="text-xs text-zinc-500 font-mono flex-shrink-0">{formatElapsed(elapsed)}</span>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {!done && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-bold text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <StopCircle className="h-3.5 w-3.5" aria-hidden="true" />
                Cancel build
              </button>
            )}
            <button
              ref={closeButtonRef}
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
              title="Close"
              aria-label="Close build log"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* The stream never arrived (or died): say so and offer a new one */}
        {connectionLost && !done && (
          <div
            role="alert"
            className="flex flex-shrink-0 items-center gap-3 border-b border-amber-900/40 bg-amber-950/30 px-4 py-2"
          >
            <WifiOff className="h-4 w-4 flex-shrink-0 text-amber-300" aria-hidden="true" />
            <p className="min-w-0 flex-1 text-xs text-amber-100">
              Lost the connection to the build. The build may still be running on the server.
            </p>
            <button
              type="button"
              onClick={reconnect}
              className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg border border-amber-700/60 px-3 py-1.5 text-xs font-bold text-amber-100 transition-colors hover:bg-amber-900/40"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Reconnect
            </button>
          </div>
        )}

        {/* Log output, or the AI explanation in its place */}
        {showExplanation && ai.explanation ? (
          <BuildErrorExplanation
            explanation={ai.explanation}
            feedback={ai.feedback}
            onFeedback={ai.canSendFeedback ? (helpful) => void ai.sendFeedback(helpful) : undefined}
            onOpenLocation={
              onOpenLocation
                ? (path, line) => {
                    onOpenLocation(path, line);
                    onClose();
                  }
                : undefined
            }
          />
        ) : (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={logRef}
              onScroll={handleScroll}
              data-testid="build-log-output"
              className="min-h-0 flex-1 overflow-y-auto font-mono text-[11px] leading-5 px-4 py-3 bg-zinc-950"
            >
              {lines.length === 0 && !done && !connectionLost && (
                <p className="text-zinc-600 italic">Waiting for build output…</p>
              )}
              {lines.map((entry, i) => (
                <div
                  key={i}
                  className={entry.stream === 'stderr' ? 'text-amber-400/80' : 'text-zinc-300'}
                >
                  {entry.line}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>
            {!followingLog && (
              <button
                type="button"
                onClick={jumpToLatest}
                className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900/95 px-3 py-1.5 text-xs font-bold text-zinc-200 shadow-lg transition-colors hover:bg-zinc-800 hover:text-zinc-50"
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                Jump to latest
              </button>
            )}
          </div>
        )}

        {/* After a failure: the instant keyword hint, and the AI explanation on request */}
        {failed && (result?.advice || !ai.unavailable) && (
          <div className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-zinc-800 bg-zinc-900/60 px-4 py-2">
            {result?.advice && (
              <p className="flex min-w-0 flex-1 items-start gap-1.5 text-xs text-zinc-300">
                <Lightbulb className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
                <span>{result.advice}</span>
              </p>
            )}
            {ai.unavailable && (
              // The button used to disappear mid-click with no explanation.
              <p className="ml-auto text-xs text-zinc-500">{ai.unavailableReason}</p>
            )}
            {!ai.unavailable && (
              <div className="ml-auto flex items-center gap-3">
                {ai.status === 'error' && (
                  <p role="alert" className="flex items-center gap-1.5 text-xs text-rose-300">
                    <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                    {ai.errorMessage}
                  </p>
                )}
                {ai.status === 'success' ? (
                  <button
                    type="button"
                    onClick={() => setShowLog((value) => !value)}
                    className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-bold text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    {showLog ? 'Show explanation' : 'Show build log'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void ai.explain()}
                    disabled={ai.status === 'loading'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {ai.status === 'loading' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {ai.status === 'loading' ? 'Analyzing…' : ai.status === 'error' ? 'Try again' : 'Explain this error'}
                  </button>
                )}
                {ai.status === 'loading' && <span role="status" className="sr-only">Analyzing the build error</span>}
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        {done && (
          <div
            className={`flex items-center justify-between px-4 py-2.5 border-t flex-shrink-0 ${
              result?.success
                ? 'border-emerald-900/40 bg-emerald-950/30'
                : 'border-rose-900/40 bg-rose-950/30'
            }`}
          >
            <span className={`text-xs font-semibold ${result?.success ? 'text-emerald-400' : 'text-rose-400'}`}>
              {result?.success
                ? `Done in ${formatElapsed(elapsed)} — preview ready`
                : `Failed after ${formatElapsed(elapsed)}`}
            </span>
            <button
              onClick={onClose}
              className="text-xs font-bold text-zinc-400 hover:text-zinc-100 transition-colors"
            >
              {result?.success ? 'Open preview' : 'Dismiss'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default BuildLogPanel;

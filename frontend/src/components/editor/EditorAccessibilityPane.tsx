import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, FileCode, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';

export interface AccessibilityFinding {
  rule: string;
  wcag: string;
  severity: 'error' | 'warning';
  message: string;
  hint: string;
  page: string;
  source?: { path: string; line: number };
  sourceId?: string;
}

interface AccessibilityReport {
  pagesAudited: number;
  pagesSkipped: number;
  findings: AccessibilityFinding[];
  rulesChecked: string[];
}

interface EditorAccessibilityPaneProps {
  sessionId: string | null;
  apiUrl: string;
  activeFilePath?: string | null;
  /** Opens a source file at a line, like every other diagnostic in the editor. */
  onNavigate: (path: string, line: number) => void | Promise<void>;
  /** Called with the error count so the activity rail can show a badge. */
  onReport?: (summary: { errors: number; warnings: number; pages: number } | null) => void;
}

interface FindingGroup {
  key: string;
  fileName: string;
  filePath: string | null;
  line: number | null;
  errors: AccessibilityFinding[];
  warnings: AccessibilityFinding[];
}

/**
 * Group findings by the source file that produces them, because that is where
 * the author fixes them. Findings whose section could not be traced keep their
 * built page as the heading so nothing is lost.
 */
// eslint-disable-next-line react-refresh/only-export-components
export const groupFindings = (findings: AccessibilityFinding[]): FindingGroup[] => {
  const groups = new Map<string, FindingGroup>();

  for (const finding of findings) {
    const key = finding.source ? `src:${finding.source.path}` : `page:${finding.page}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        fileName: finding.source ? finding.source.path.split('/').pop() || finding.source.path : finding.page,
        filePath: finding.source?.path ?? null,
        line: finding.source?.line ?? null,
        errors: [],
        warnings: [],
      });
    }
    const group = groups.get(key)!;
    if (finding.severity === 'error') group.errors.push(finding);
    else group.warnings.push(finding);
  }

  // Files with errors first: that is the work queue.
  return [...groups.values()].sort((a, b) => {
    if (Boolean(a.errors.length) !== Boolean(b.errors.length)) return a.errors.length ? -1 : 1;
    return b.errors.length + b.warnings.length - (a.errors.length + a.warnings.length);
  });
};

const EditorAccessibilityPane: React.FC<EditorAccessibilityPaneProps> = ({
  sessionId,
  apiUrl,
  activeFilePath,
  onNavigate,
  onReport,
}) => {
  const [report, setReport] = useState<AccessibilityReport | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!sessionId) {
      setReport(null);
      setStatus('idle');
      onReport?.(null);
      return;
    }

    setStatus('loading');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiUrl}/build/a11y/${sessionId}`, { credentials: 'include' });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          response.status === 409
            ? 'Build the book first — there are no compiled pages to check yet.'
            : (data as { error?: string } | null)?.error ||
                `The check could not run (${response.status}).`,
        );
      }
      const next = data as AccessibilityReport;
      setReport(next);
      setStatus('idle');
      onReport?.({
        errors: next.findings.filter((f) => f.severity === 'error').length,
        warnings: next.findings.filter((f) => f.severity === 'warning').length,
        pages: next.pagesAudited,
      });
    } catch (error) {
      setReport(null);
      setStatus('error');
      setErrorMessage(error instanceof Error ? error.message : 'The check could not run.');
      onReport?.(null);
    }
  }, [apiUrl, sessionId, onReport]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => (report ? groupFindings(report.findings) : []), [report]);
  const errorCount = report?.findings.filter((f) => f.severity === 'error').length ?? 0;
  const warningCount = report?.findings.filter((f) => f.severity === 'warning').length ?? 0;

  const toggleGroup = (key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <div className="flex min-w-0 items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 flex-shrink-0 text-indigo-500" aria-hidden="true" />
          <span className="truncate text-xs font-bold text-zinc-700 dark:text-zinc-300">
            Accessibility of the built book
          </span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={!sessionId || status === 'loading'}
          aria-label="Check the built book again"
          title={sessionId ? 'Check the built book again' : 'Build the book first'}
          className="flex-shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${status === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      {!sessionId && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
          <ShieldCheck className="h-8 w-8 text-zinc-300 dark:text-zinc-700" aria-hidden="true" />
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Nothing built yet</p>
          <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            This checks the pages Proofdesk compiles: headings, alt text, table headers, link text and
            mathematics. Run Build Preview first.
          </p>
        </div>
      )}

      {sessionId && status === 'loading' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-500" aria-hidden="true" />
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Reading the built pages…</p>
        </div>
      )}

      {sessionId && status === 'error' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center" role="alert">
          <AlertCircle className="h-7 w-7 text-rose-500" aria-hidden="true" />
          <p className="text-xs text-zinc-600 dark:text-zinc-300">{errorMessage}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-1 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Try again
          </button>
        </div>
      )}

      {sessionId && status === 'idle' && report && report.pagesAudited === 0 && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
          <ShieldCheck className="h-8 w-8 text-zinc-300 dark:text-zinc-700" aria-hidden="true" />
          <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">No compiled pages yet</p>
          <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            Run Build Preview — this checks the pages the build produces. Nothing has been
            checked, so nothing has passed.
          </p>
        </div>
      )}

      {sessionId && status === 'idle' && report && report.pagesAudited > 0 && report.findings.length === 0 && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
          <CheckCircle2 className="h-8 w-8 text-emerald-500/70" aria-hidden="true" />
          <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
            No issues in {report.pagesAudited} page{report.pagesAudited === 1 ? '' : 's'}
          </p>
          <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {report.rulesChecked.length} checks passed: language, title, alt text, heading order, table
            headers, link text, duplicate ids and embedded frames.
          </p>
          <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            This does not prove conformance — contrast and reading order still need a human.
          </p>
        </div>
      )}

      {sessionId && status === 'idle' && report && report.findings.length > 0 && (
        <>
          <div className="flex flex-shrink-0 items-center gap-3 border-b border-zinc-200 px-3 py-1.5 text-xs font-bold dark:border-zinc-800">
            <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400">
              <AlertCircle className="h-3 w-3" aria-hidden="true" />
              {errorCount}
            </span>
            <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {warningCount}
            </span>
            <span className="ml-auto font-medium text-zinc-400">
              {report.pagesAudited} page{report.pagesAudited === 1 ? '' : 's'} checked
            </span>
          </div>

          <div className="flex-1 overflow-y-auto">
            {groups.map((group) => {
              const isCollapsed = collapsed.has(group.key);
              const issues = [...group.errors, ...group.warnings];
              return (
                <div key={group.key}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={!isCollapsed}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60 ${
                      group.filePath && group.filePath === activeFilePath
                        ? 'bg-indigo-50/50 dark:bg-indigo-950/20'
                        : ''
                    }`}
                  >
                    <FileCode
                      className={`h-3.5 w-3.5 flex-shrink-0 ${
                        group.filePath ? 'text-zinc-400' : 'text-zinc-300 dark:text-zinc-600'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                      {group.fileName}
                    </span>
                    <span className="flex-shrink-0 text-xs font-bold text-zinc-400">{issues.length}</span>
                  </button>

                  {!isCollapsed && (
                    <ul>
                      {issues.map((finding, index) => (
                        <li key={`${finding.rule}-${index}`}>
                          <button
                            type="button"
                            onClick={() => {
                              if (finding.source) void onNavigate(finding.source.path, finding.source.line);
                            }}
                            disabled={!finding.source}
                            title={finding.source ? `Open ${finding.source.path}:${finding.source.line}` : `On the built page ${finding.page}`}
                            className="group flex w-full items-start gap-2 py-1 pl-8 pr-3 text-left transition-colors enabled:hover:bg-zinc-100 disabled:cursor-default dark:enabled:hover:bg-zinc-800"
                          >
                            {finding.severity === 'error' ? (
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-rose-500" aria-hidden="true" />
                            ) : (
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-amber-500" aria-hidden="true" />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block whitespace-pre-wrap break-words text-xs leading-snug text-zinc-700 group-hover:text-zinc-900 dark:text-zinc-300 dark:group-hover:text-zinc-100">
                                {finding.message}
                              </span>
                              <span className="mt-0.5 block text-xs leading-snug text-zinc-500 dark:text-zinc-400">
                                {finding.hint}
                              </span>
                              <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
                                {finding.wcag}
                                <span className="ml-1.5 text-zinc-300 dark:text-zinc-600">{finding.page}</span>
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>

          <p className="flex-shrink-0 border-t border-zinc-200 px-3 py-2 text-xs leading-snug text-zinc-400 dark:border-zinc-800 dark:text-zinc-500">
            Automated checks cover part of WCAG 2.1 AA. Contrast, reading order and whether alt text is
            <em> helpful</em> still need a person.
          </p>
        </>
      )}
    </div>
  );
};

export default EditorAccessibilityPane;

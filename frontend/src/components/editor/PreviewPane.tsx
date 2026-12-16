import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { editor } from 'monaco-editor';
import type * as Monaco from 'monaco-editor';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  Download,
  Eye,
  FileText,
  LayoutGrid,
  Link,
  MoreHorizontal,
  Package,
  RefreshCw,
  SplitSquareHorizontal,
} from 'lucide-react';
import { formatPreviewSnapshotLabel, type PreviewSnapshotEntry } from '../../utils/previewDiff';

interface CollaborationParticipant {
  clientId: string;
  color: string;
  isSelf?: boolean;
}

interface PreviewPaneProps {
  compilationMode: 'repository' | 'file';
  activeTab: { language?: string; content: string } | null;
  editorWidth: number;
  onEditorResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
  /** Arrow-key resizing for the split, so it works without a mouse. */
  onEditorResizeKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  /** Current split, exposed to assistive technology on the separator. */
  editorWidthPercent?: number;
  onEditorDidMount: (editor: editor.IStandaloneCodeEditor, monaco: typeof Monaco) => void;
  onEditorChange: (value?: string) => void;
  MonacoEditor: React.ComponentType<Record<string, unknown>>;
  srcDocContent: string | null;
  compiling: boolean;
  collaborationEnabled: boolean;
  collaborators: CollaborationParticipant[];
  collaborationStatus: string;
  getParticipantName: (participant: CollaborationParticipant) => string;
  getParticipantInitials: (participant: CollaborationParticipant) => string;
  compileRepository: () => void;
  jumpToRelatedPreview: () => Promise<void>;
  setEditorWidth: (value: number) => void;
  previewUrl: string | null;
  previewFrameKey: number;
  compiledOutput: string;
  sessionId?: string | null;
  apiUrl?: string;
  previewHistory: PreviewSnapshotEntry[];
  previewDiffEnabled: boolean;
  previewBaseSnapshotId: string | null;
  onTogglePreviewDiff: () => void;
  onSelectPreviewBaseSnapshot: (snapshotId: string) => void;
  splitView: boolean;
  compilerRuntime?: 'docker' | 'wasm';
  onChangeCompilerRuntime?: (runtime: 'docker' | 'wasm') => void;
  /** Set when the last successful build covered one section only. */
  builtSectionXmlId?: string | null;
  /** Builds only the open file's section; offered in the preview menu. */
  onBuildSection?: () => void;
  /** The xml:id the section build would use, when the open file has one. */
  sectionXmlId?: string | null;
  /**
   * What the author is looking at when the last build failed: the title of the
   * problem in plain English and, when we know it, what to do next.
   */
  buildFailure?: { title: string; advice?: string } | null;
  /**
   * Where the rendered pages come from: a draft drawn in the browser while you
   * type, or a full build of the whole book on the server.
   */
  previewSource?: 'in-browser' | 'server';
  /** True when the last build failed and an older, successful build is still on screen. */
  stale?: boolean;
}

const SOURCE_BADGE: Record<'in-browser' | 'server', { label: string; hint: string; className: string }> = {
  'in-browser': {
    label: 'Draft preview (in browser, partial)',
    hint: 'Drawn in your browser as you type. Common PreTeXt elements only — run a full build to see the finished book.',
    className: 'bg-amber-900/60 text-amber-200',
  },
  server: {
    label: 'Server build',
    hint: 'Built by the full PreTeXt toolchain on the server, so every element your book uses is rendered.',
    className: 'bg-emerald-900/60 text-emerald-200',
  },
};

/** An icon-only toolbar button. The label doubles as tooltip and accessible name. */
const ToolbarButton: React.FC<{
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  /** Marks a button that opens a menu. */
  haspopup?: boolean;
  children: React.ReactNode;
}> = ({ label, onClick, disabled, pressed, haspopup, children }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={label}
    aria-label={label}
    aria-pressed={haspopup ? undefined : pressed}
    aria-haspopup={haspopup ? 'menu' : undefined}
    aria-expanded={haspopup ? Boolean(pressed) : undefined}
    className={`rounded p-1.5 transition-colors disabled:opacity-50 ${
      pressed ? 'bg-indigo-600 text-white hover:bg-indigo-500' : 'text-gray-400 hover:bg-gray-700 hover:text-white'
    }`}
  >
    {children}
  </button>
);

/** One row of the toolbar's "More" menu: an icon and a readable label. */
const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}> = ({ icon, label, onClick, disabled }) => (
  <button
    type="button"
    role="menuitem"
    onClick={onClick}
    disabled={disabled}
    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50"
  >
    <span className="flex-shrink-0 text-gray-400" aria-hidden="true">{icon}</span>
    {label}
  </button>
);

const PreviewPane: React.FC<PreviewPaneProps> = ({
  compilationMode,
  activeTab,
  editorWidth,
  onEditorResizeStart,
  onEditorResizeKeyDown,
  editorWidthPercent,
  builtSectionXmlId,
  onEditorDidMount,
  onEditorChange,
  MonacoEditor,
  srcDocContent,
  compiling,
  collaborationEnabled,
  collaborators,
  collaborationStatus,
  getParticipantName,
  getParticipantInitials,
  compileRepository,
  jumpToRelatedPreview,
  setEditorWidth,
  previewUrl,
  previewFrameKey,
  compiledOutput,
  sessionId,
  apiUrl = 'http://localhost:4000',
  previewHistory,
  previewDiffEnabled,
  previewBaseSnapshotId,
  onTogglePreviewDiff,
  onSelectPreviewBaseSnapshot,
  splitView,
  compilerRuntime = 'wasm',
  onChangeCompilerRuntime,
  onBuildSection,
  sectionXmlId,
  buildFailure = null,
  previewSource,
  stale = false,
}) => {
  const [shareState, setShareState] = useState<'idle' | 'loading' | 'copied'>('idle');
  const [reviewLinkCopied, setReviewLinkCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Set when the browser refuses a clipboard write: the URL is then shown in a
  // read-only field so the author can select and copy it themselves.
  const [manualCopy, setManualCopy] = useState<{ label: string; url: string } | null>(null);
  const [copyNotice, setCopyNotice] = useState('');
  const manualCopyRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // The URL lands in the field already selected, ready for Ctrl/⌘ + C.
  useEffect(() => {
    if (!manualCopy) return;
    manualCopyRef.current?.focus();
    manualCopyRef.current?.select();
  }, [manualCopy]);

  // The "More" menu closes on an outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const handleDownloadZip = useCallback(() => {
    if (!sessionId) return;
    const url = `${apiUrl}/build/export/${encodeURIComponent(sessionId)}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `proofdesk-output-${sessionId.slice(0, 8)}.zip`;
    a.click();
  }, [sessionId, apiUrl]);

  /** Copies `url`, reporting whether the browser allowed it. Never throws. */
  const copyToClipboard = useCallback(async (url: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleCopyReviewLink = useCallback(async () => {
    if (!sessionId) return;
    const url = `${window.location.origin}/review/${sessionId}`;
    setCopyNotice('');
    if (!(await copyToClipboard(url))) {
      setManualCopy({ label: 'Review link', url });
      return;
    }
    setManualCopy(null);
    setReviewLinkCopied(true);
    setTimeout(() => setReviewLinkCopied(false), 2500);
  }, [sessionId, copyToClipboard]);

  const handleSharePreview = useCallback(async () => {
    if (!sessionId || shareState === 'loading') return;
    setShareState('loading');
    setCopyNotice('');
    try {
      const res = await fetch(`${apiUrl}/build/share/${encodeURIComponent(sessionId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryFile: previewUrl?.split('/').pop() ?? 'overview.html' }),
      });
      if (!res.ok) throw new Error('Failed to create share link');
      const { url } = await res.json() as { url: string };
      if (!(await copyToClipboard(url))) {
        setManualCopy({ label: 'Share link', url });
        setShareState('idle');
        return;
      }
      setManualCopy(null);
      setShareState('copied');
      setTimeout(() => setShareState('idle'), 2500);
    } catch {
      // Say what happened and what to do; a share link can always be tried again.
      setShareState('idle');
      setCopyNotice('We could not create a share link just now. Please try again.');
    }
  }, [sessionId, apiUrl, previewUrl, shareState, copyToClipboard]);

  // Monaco stays mounted even with no file open (its instance is wired into
  // collaboration and markers), so the empty state is laid over it.
  const renderEditor = () => (
    <div className="relative h-full">
      <MonacoEditor
        height="100%"
        language={activeTab?.language || 'plaintext'}
        value={activeTab?.content}
        onChange={onEditorChange}
        onMount={onEditorDidMount}
        theme="handshake-light"
        options={{
          minimap: { enabled: true },
          fontSize: 14,
          wordWrap: 'on',
          renderLineHighlight: 'gutter',
        }}
      />
      {!activeTab && (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center bg-white p-6 dark:bg-zinc-950"
          data-testid="editor-empty-state"
        >
          <div className="max-w-xs text-center">
            <FileText className="mx-auto mb-3 h-10 w-10 text-zinc-300" aria-hidden="true" />
            <p className="text-sm font-semibold text-zinc-700 dark:text-zinc-200">No file open</p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-500">
              Choose a file from the explorer to start editing. The preview updates as you type.
              Press <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 py-0.5 font-mono text-xs">Ctrl/⌘ K</kbd> to find a file or command.
            </p>
          </div>
        </div>
      )}
    </div>
  );

  const baseSnapshot = previewHistory.find((snapshot) => snapshot.snapshotId === previewBaseSnapshotId) || null;
  const baseSnapshotUrl = sessionId && baseSnapshot
    ? `${apiUrl}/build/preview-history/${encodeURIComponent(sessionId)}/${encodeURIComponent(baseSnapshot.snapshotId)}?entryFile=${encodeURIComponent(baseSnapshot.entryFile)}`
    : null;

  // Opening a file switches to "file" mode, but a draft preview (PreTeXt, XML
  // and HTML render in the browser as you type) is still worth showing beside
  // the editor. Other file types have no draft, so the editor takes the width.
  const showPreview = splitView && (compilationMode === 'repository' || Boolean(srcDocContent));

  // Say plainly what is on screen. A draft drawn in the browser is not the
  // finished book, so it is labelled as such instead of passing for a build.
  const source: 'in-browser' | 'server' | null = previewSource
    ?? (srcDocContent ? 'in-browser' : previewUrl || compiledOutput ? 'server' : null);

  if (!showPreview) {
    return (
      <div className="flex-1">
        <React.Suspense fallback={<div className="flex h-full items-center justify-center bg-gray-900 text-sm text-gray-400">Loading editor…</div>}>
          {renderEditor()}
        </React.Suspense>
      </div>
    );
  }

  return (
    <>
      <div className="editor-source-pane overflow-hidden" style={{ width: `${editorWidth}%` }}>
        <React.Suspense fallback={<div className="flex h-full items-center justify-center bg-gray-900 text-sm text-gray-400">Loading editor…</div>}>
          {renderEditor()}
        </React.Suspense>
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the editor and the preview"
        aria-valuenow={editorWidthPercent}
        aria-valuemin={30}
        aria-valuemax={70}
        tabIndex={0}
        className="editor-split-resizer w-1 flex-shrink-0 cursor-col-resize transition-colors hover:bg-blue-500 focus:bg-blue-500 focus:outline-none active:bg-blue-500"
        onPointerDown={onEditorResizeStart}
        onKeyDown={onEditorResizeKeyDown}
        style={{ cursor: 'col-resize', touchAction: 'none' }}
      >
        <div className="flex h-full w-full items-center justify-center">
          <LayoutGrid className="h-3 w-3 rotate-90 text-gray-600" />
        </div>
      </div>

      <div className="editor-preview-surface overflow-hidden bg-gray-900" style={{ width: `${100 - editorWidth}%` }}>
        <div className="flex h-full flex-col">
          <div className="editor-preview-toolbar flex h-10 flex-shrink-0 items-center justify-between gap-2 border-b border-gray-700 bg-gray-800 px-3">
            <div className="flex min-w-0 items-center gap-2 overflow-hidden">
              <Eye className="h-4 w-4 flex-shrink-0 text-gray-400" aria-hidden="true" />
              <span className="text-sm font-medium text-gray-300">Preview</span>
              {compiling && (
                <div className="flex flex-shrink-0 items-center whitespace-nowrap text-xs text-blue-400" role="status">
                  <RefreshCw className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
                  {srcDocContent ? 'Syncing…' : 'Building…'}
                </div>
              )}
              {collaborationEnabled && collaborators.length > 0 && (
                <div className="ml-1 flex flex-shrink-0 items-center space-x-1">
                  {collaborators.slice(0, 4).map((participant) => (
                    <div
                      key={participant.clientId}
                      className="flex h-6 w-6 items-center justify-center rounded-full border border-gray-800 text-xs font-semibold text-white"
                      style={{ backgroundColor: participant.color }}
                      title={`${getParticipantName(participant)}${participant.isSelf ? ' (You)' : ''}`}
                    >
                      {getParticipantInitials(participant)}
                    </div>
                  ))}
                </div>
              )}
              {collaborationEnabled && collaborationStatus && (
                <span className="flex-shrink-0 whitespace-nowrap rounded-full bg-cyan-900 px-2 py-0.5 text-xs text-cyan-300">
                  {collaborationStatus}
                </span>
              )}
            </div>
            <div className="flex flex-shrink-0 items-center gap-0.5">
              <ToolbarButton
                label="Open the preview page for this file"
                onClick={() => void jumpToRelatedPreview()}
              >
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </ToolbarButton>
              <select
                value={compilerRuntime}
                onChange={(e) => onChangeCompilerRuntime?.(e.target.value as 'docker' | 'wasm')}
                aria-label="Preview engine"
                className="mx-1 max-w-[6.5rem] cursor-pointer rounded-md border border-gray-700 bg-gray-900 px-1.5 py-1 text-xs font-medium text-gray-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                title="WASM Sandbox renders a quick draft here, covering common PreTeXt elements only. Cloud Docker runs the full PreTeXt build of the whole book on the server."
              >
                <option value="wasm" className="bg-gray-800 text-gray-200">In browser (draft)</option>
                <option value="docker" className="bg-gray-800 text-gray-200">On server (full)</option>
              </select>
              <ToolbarButton label="Rebuild preview" onClick={compileRepository}>
                <RefreshCw className={`h-4 w-4 ${compiling ? 'animate-spin' : ''}`} aria-hidden="true" />
              </ToolbarButton>
              <div className="relative" ref={menuRef}>
                <ToolbarButton label="More preview actions" pressed={menuOpen} onClick={() => setMenuOpen((open) => !open)} haspopup>
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </ToolbarButton>
                {menuOpen && (
                  <div
                    role="menu"
                    aria-label="Preview actions"
                    className="absolute right-0 top-full z-30 mt-1 w-64 overflow-hidden rounded-lg border border-gray-700 bg-gray-800 py-1 shadow-xl"
                  >
                    {onBuildSection && sectionXmlId && (
                      <MenuItem
                        icon={<RefreshCw className="h-4 w-4" />}
                        label={`Build only this section (${sectionXmlId}) — faster than the whole book`}
                        disabled={compiling}
                        onClick={() => {
                          setMenuOpen(false);
                          onBuildSection();
                        }}
                      />
                    )}
                    {previewHistory.length > 1 && previewUrl && (
                      <MenuItem
                        icon={<SplitSquareHorizontal className="h-4 w-4" />}
                        label={previewDiffEnabled ? 'Stop comparing with an earlier build' : 'Compare with an earlier build'}
                        onClick={() => {
                          onTogglePreviewDiff();
                          setMenuOpen(false);
                        }}
                      />
                    )}
                    {sessionId && (previewUrl || compiledOutput) && (
                      <>
                        <MenuItem
                          icon={reviewLinkCopied ? <Check className="h-4 w-4 text-green-400" /> : <BookOpen className="h-4 w-4" />}
                          label={reviewLinkCopied ? 'Review link copied' : 'Copy review link (read-only, no login)'}
                          onClick={() => void handleCopyReviewLink()}
                        />
                        <MenuItem
                          icon={shareState === 'copied' ? <Check className="h-4 w-4 text-green-400" /> : <Link className="h-4 w-4" />}
                          label={shareState === 'copied' ? 'Share link copied' : 'Copy share link (valid 7 days)'}
                          disabled={shareState === 'loading'}
                          onClick={() => void handleSharePreview()}
                        />
                        <MenuItem
                          icon={<Download className="h-4 w-4" />}
                          label="Download the built site as a ZIP"
                          onClick={() => {
                            handleDownloadZip();
                            setMenuOpen(false);
                          }}
                        />
                      </>
                    )}
                    <MenuItem
                      icon={<LayoutGrid className="h-4 w-4" />}
                      label="Reset the split to 50/50"
                      onClick={() => {
                        setEditorWidth(50);
                        setMenuOpen(false);
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {(manualCopy || copyNotice) && (
            <div className="flex-shrink-0 border-b border-gray-700 bg-gray-800 px-3 py-2" data-testid="copy-fallback">
              {manualCopy && (
                <>
                  <p className="text-xs leading-relaxed text-amber-300">
                    Copying to the clipboard is not available in this browser. Select the{' '}
                    {manualCopy.label.toLowerCase()} below and copy it.
                  </p>
                  <div className="mt-1.5 flex items-center gap-2">
                    <input
                      ref={manualCopyRef}
                      readOnly
                      value={manualCopy.url}
                      aria-label={`${manualCopy.label} to copy`}
                      onFocus={(event) => event.currentTarget.select()}
                      className="min-w-0 flex-1 rounded border border-gray-600 bg-gray-900 px-2 py-1 font-mono text-xs text-gray-100"
                    />
                    <button
                      type="button"
                      onClick={() => setManualCopy(null)}
                      className="flex-shrink-0 rounded bg-gray-700 px-2 py-1 text-xs text-gray-200 hover:bg-gray-600"
                    >
                      Done
                    </button>
                  </div>
                </>
              )}
              {copyNotice && (
                <p className="mt-1.5 text-xs leading-relaxed text-amber-300" role="alert">
                  {copyNotice}
                </p>
              )}
            </div>
          )}

          {(source || stale) && (
            <div className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-gray-700 bg-gray-800/60 px-3 py-1.5">
              {source && (
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${SOURCE_BADGE[source].className}`}
                  title={SOURCE_BADGE[source].hint}
                  data-testid="preview-source-badge"
                >
                  {SOURCE_BADGE[source].label}
                </span>
              )}
              {stale && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-amber-900/60 px-2 py-0.5 text-xs font-semibold text-amber-200"
                  data-testid="stale-preview-badge"
                >
                  <AlertTriangle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
                  Showing the last successful build — your latest changes are not in it
                </span>
              )}
              {builtSectionXmlId && (
                // A section build is much faster but only that page is fresh.
                <span
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-indigo-900/60 px-2 py-0.5 text-xs font-semibold text-indigo-200"
                  data-testid="section-build-badge"
                  title={`Only "${builtSectionXmlId}" was rebuilt. Other pages come from the last full build and may be out of date.`}
                >
                  Section build: {builtSectionXmlId}
                </span>
              )}
            </div>
          )}

          {previewDiffEnabled && previewHistory.length > 1 && (
            <div className="border-b border-gray-700 bg-gray-900 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-300">
                <span className="font-medium text-gray-400">Compare current preview against</span>
                <select
                  value={previewBaseSnapshotId ?? ''}
                  onChange={(event) => onSelectPreviewBaseSnapshot(event.target.value)}
                  className="rounded border border-gray-600 bg-gray-900 px-2 py-1 text-xs text-gray-100"
                >
                  {previewHistory.slice(1).map((snapshot) => (
                    <option key={snapshot.snapshotId} value={snapshot.snapshotId}>
                      {formatPreviewSnapshotLabel(snapshot)}
                    </option>
                  ))}
                </select>
                {baseSnapshot?.excerpt && (
                  <span className="truncate text-gray-500" title={baseSnapshot.excerpt}>
                    {baseSnapshot.excerpt.slice(0, 80)}{baseSnapshot.excerpt.length > 80 ? '…' : ''}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="relative flex-1 overflow-hidden">
            {srcDocContent ? (
              <iframe
                srcDoc={srcDocContent}
                key={`srcdoc-${previewFrameKey}`}
                className="h-full w-full"
                style={{ border: 'none', background: 'white' }}
                title="Build Preview"
                data-testid="preview-frame"
                sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-modals allow-downloads"
              />
            ) : previewDiffEnabled && previewUrl && baseSnapshotUrl ? (
              <div className="grid h-full grid-cols-1 divide-y divide-gray-700 md:grid-cols-2 md:divide-x md:divide-y-0">
                <div className="flex min-h-0 flex-col">
                  <div className="flex items-center justify-between border-b border-gray-700 bg-gray-900 px-3 py-2 text-xs text-gray-300">
                    <span>Earlier compiled snapshot</span>
                    {baseSnapshot && <span className="text-gray-500">{formatPreviewSnapshotLabel(baseSnapshot)}</span>}
                  </div>
                  <iframe
                    src={baseSnapshotUrl}
                    className="h-full w-full"
                    style={{ border: 'none', background: 'white' }}
                    title="Previous Build Preview"
                  />
                </div>
                <div className="flex min-h-0 flex-col">
                  <div className="flex items-center justify-between border-b border-gray-700 bg-gray-900 px-3 py-2 text-xs text-gray-300">
                    <span>Current compiled preview</span>
                    <span className="text-gray-500" title={stale ? 'The last build that worked. Your latest changes are not in it.' : 'The newest build of the whole book.'}>
                      {stale ? 'Last successful build' : 'Latest build'}
                    </span>
                  </div>
                  <iframe
                    src={previewUrl}
                    key={`preview-diff-${previewFrameKey}-${previewUrl}`}
                    className="h-full w-full"
                    style={{ border: 'none' }}
                    title="Build Preview Diff Current"
                    data-testid="preview-frame"
                  />
                </div>
              </div>
            ) : previewUrl ? (
              <iframe
                src={previewUrl}
                key={`preview-${previewFrameKey}-${previewUrl}`}
                className="h-full w-full"
                style={{ border: 'none' }}
                title="Build Preview"
                data-testid="preview-frame"
              />
            ) : compiledOutput ? (
              <div className="h-full w-full overflow-auto" dangerouslySetInnerHTML={{ __html: compiledOutput }} />
            ) : (
              <div className="flex h-full items-center justify-center overflow-y-auto p-6 text-gray-500">
                {buildFailure ? (
                  <div className="max-w-sm text-center" data-testid="build-failure-state">
                    <AlertTriangle className="mx-auto mb-3 h-10 w-10 text-rose-400" aria-hidden="true" />
                    <p className="text-sm font-semibold text-gray-200">The build did not finish</p>
                    <p className="mt-1.5 text-sm leading-relaxed text-gray-300">{buildFailure.title}</p>
                    {buildFailure.advice && (
                      <p className="mt-2 text-xs leading-relaxed text-gray-400">{buildFailure.advice}</p>
                    )}
                    <button
                      onClick={compileRepository}
                      className="mt-3 rounded bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700"
                    >
                      Try building again
                    </button>
                  </div>
                ) : (
                  <div className="text-center">
                    <Package className="mx-auto mb-3 h-12 w-12 opacity-50" aria-hidden="true" />
                    <p className="text-sm">Open an HTML file or build the repository to see preview</p>
                    <button
                      onClick={compileRepository}
                      className="mt-3 rounded bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700"
                    >
                      Build Repository
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
};

export default PreviewPane;

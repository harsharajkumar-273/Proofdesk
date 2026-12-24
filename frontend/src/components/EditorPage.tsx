import React, { lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { loader } from '@monaco-editor/react';
import {
  getSelectedRepo,
  setSelectedRepo,
  setTeamSession as saveTeamSessionToStorage,
} from '../utils/workspaceStorage';
import * as monacoRuntime from 'monaco-editor/esm/vs/editor/editor.api';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import TypeScriptWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import type { editor } from 'monaco-editor';
import type * as Monaco from 'monaco-editor';
import {
  GitBranch, Search, FolderTree,
  AlertCircle,
  ClipboardCheck,
  UploadCloud,
  History,
  ShieldCheck,
  X,
} from 'lucide-react';
import { applyHandshakeTheme } from '../themes/handshakeTheme';
import '../themes/handshakeeditor.css';
import SaveReviewDialog from './SaveReviewDialog';
import OnboardingTour from './OnboardingTour';
import EditorTopBar, { type RepositorySearchResult } from './editor/EditorTopBar';
import PreviewPane from './editor/PreviewPane';
import EditorStatusBar from './editor/EditorStatusBar';
import EditorTabBar from './editor/EditorTabBar';
import WorkspaceNoticeBanner from './editor/WorkspaceNoticeBanner';
import EditorExplorerPane from './editor/EditorExplorerPane';
import ReviewWorkflowPanel from './editor/ReviewWorkflowPanel';
import EditorSearchPane from './editor/EditorSearchPane';
import EditorProblemsPane, { type Diagnostic } from './editor/EditorProblemsPane';
import BuildLogPanel from './editor/BuildLogPanel';
import EditorImportPane from './editor/EditorImportPane';
import CommandPalette from './editor/CommandPalette';
import { EditorHistoryPane } from './editor/EditorHistoryPane';
import EditorRepoTabBar, { type RepoTabEntry } from './editor/EditorRepoTabBar';
import { useConfirmDialog } from './ConfirmDialog';

// The graph pane is only opened on request, so it is loaded on demand instead
// of on the way into the editor.
const EditorGraphPane = lazy(() => import('./editor/EditorGraphPane'));
import EditorAccessibilityPane from './editor/EditorAccessibilityPane';
import {
  buildPreviewHref,
  getLanguageFromFilename,
  getPreviewBaseHref,
  prepareHtmlForSrcDoc,
} from '../utils/editorPreview';
import {
  EditorApiError,
  formatEditorError,
  isAuthExpiredError,
  requestJson,
} from '../utils/editorApi';
import {
  applyRemoteEditorUpdate,
  buildCollaborationRoomId,
  getCollaborationColor,
  getOrCreateCollabClientId,
  getParticipantInitials,
  getParticipantName,
  syncCollaborativePreview,
} from '../utils/editorCollaboration';
import {
  getReviewMarkerLabel,
  pushRecentFile,
  readRecentFiles,
  readReviewMarkers,
  resolvePreviewTarget,
  upsertReviewMarker,
  type RecentFileEntry,
  type ReviewCommentEntry,
  type ReviewMarkerEntry,
  type ReviewMarkerStatus,
  type ReviewThreadEntry,
} from '../utils/editorWorkspace';
import { useEditorLayout } from '../hooks/useEditorLayout';
import { usePdfExport } from '../hooks/usePdfExport';
import { useTeamSession } from '../hooks/useTeamSession';
import { summarizeUnsavedTabs, type TabChangeSummary } from '../utils/editorDiff';
import { isPreTeXtFile } from '../utils/pretexPreview';
import { explainXmlError } from '../utils/xmlErrorExplainer';
import { useSectionFollow } from '../hooks/useSectionFollow';
import { describeFollow } from '../utils/sectionFocus';
import { GOTO_SOURCE_MESSAGE, HIGHLIGHT_LINE_MESSAGE } from '../utils/wasmCompiler';
import { isMathValidatableFile, validateMathInBuffer } from '../utils/mathValidator';
import { isPtxFile, validatePtxBuffer } from '../utils/pretexValidator';
import {
  DRAFT_SAVE_INTERVAL_MS,
  applyDraftSaveError,
  applyDraftSaveResult,
  formatDraftSavedLabel,
  initialDraftSaveState,
  requestDraftSave,
  shouldAttemptDraftSave,
  type DraftSaveState,
} from '../utils/draftSaveService';
import type { PaletteCommand } from '../utils/commandPalette';
import { PTX_SNIPPETS, indentSnippet, leadingWhitespace, withUniqueIds, firstFillPoint } from '../utils/ptxSnippets';
import { findTagAtPosition, getTagDoc, formatTagDocMarkdown } from '../utils/ptxHoverDocs';
import {
  isSpellCheckableFile,
  spellCheckBuffer,
  type SpellChecker,
} from '../utils/proseSpellCheck';
import { loadSpellChecker } from '../utils/spellDictionary';
import { parseBuildErrors } from '../utils/buildErrorParser';
import { parseLocation } from '../utils/buildErrorLocation';
import { useBuildErrorExplanation } from '../hooks/useBuildErrorExplanation';
import { type PreviewSnapshotEntry } from '../utils/previewDiff';
import { MonacoYjsCollaborationSession } from '../utils/yjsCollaboration';

const monacoGlobal = self as Window & typeof globalThis & {
  MonacoEnvironment?: {
    getWorker: (workerId: string, label: string) => Worker;
  };
};

monacoGlobal.MonacoEnvironment = {
  getWorker(_workerId, label) {
    if (label === 'json') {
      return new JsonWorker();
    }

    if (label === 'css' || label === 'scss' || label === 'less') {
      return new CssWorker();
    }

    if (label === 'html' || label === 'handlebars' || label === 'razor') {
      return new HtmlWorker();
    }

    if (label === 'typescript' || label === 'javascript') {
      return new TypeScriptWorker();
    }

    return new EditorWorker();
  },
};

loader.config({ monaco: monacoRuntime });

const MonacoEditor = lazy(() => import('@monaco-editor/react'));
const GitPanel = lazy(() => import('./GitPanel'));

interface Repository {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
}

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  sha?: string;
  size?: number;
  download_url?: string;
}

interface CompilationResult {
  success: boolean;
  output: string;
  projectType?: string;
  fileCount?: number;
  mainFile?: string;
}

interface BuildArtifact {
  path: string;
  type: string;
  fullPath?: string;
}

interface BuildResponse {
  success: boolean;
  sessionId?: string;
  buildType?: string;
  stdout?: string;
  stderr?: string;
  command?: string;
  entryFile?: string | null;
  artifacts?: BuildArtifact[];
  fromCache?: boolean;
  error?: string;
  code?: string;
  advice?: string;
  details?: string;
  /** Set when only one section was built rather than the whole book. */
  xmlId?: string | null;
}

interface WorkspaceInitResponse {
  sessionId: string;
  tree?: FileNode[];
  repoFullName?: string;
  fromCache?: boolean;
}

interface QueuedRebuild {
  filePath: string;
  value: string;
  editToken: number;
  clearDraftOnSuccess: boolean;
  sectionXmlId: string | null;
}

interface UserData {
  login: string;
  name?: string;
  avatar_url?: string;
  email?: string;
}

interface Tab {
  id: string;
  path: string;
  name: string;
  content: string;
  originalContent: string;
  sha: string;
  hasUnsavedChanges: boolean;
  language?: string;
}

/**
 * Local CSS/JS from the workspace to inline into the WASM preview.
 *
 * Sourced from open tabs so the preview reflects unsaved edits — an asset the
 * author is actively editing should render as edited, which is the point of a
 * live preview. Assets are inlined rather than linked because a srcDoc iframe
 * has no base URL for a relative href to resolve against.
 *
 * Defined at module scope so it is a stable reference and does not become a
 * dependency of the preview effect, which already re-runs on `tabs`.
 */
const collectWorkspaceAssets = (openTabs: Tab[]): { path: string; content: string }[] =>
  openTabs
    .filter((tab) => tab.path.endsWith('.css') || tab.path.endsWith('.js'))
    .map((tab) => ({ path: tab.path, content: tab.content }));

interface EditorPageProps {
  onLogout: () => void;
}

interface WorkspaceNotice {
  tone: 'error' | 'success' | 'info';
  title: string;
  advice?: string;
  details?: string;
  actionLabel?: string;
  actionType?: 'signin' | 'retry-build' | 'open-preview';
  /**
   * Runs the notice's action directly. Used when retrying needs the specific
   * arguments of the thing that failed (e.g. reopening one folder).
   */
  action?: () => void;
}

interface WorkspaceSnapshot {
  repo: Repository;
  sessionId: string | null;
  tabs: Tab[];
  activeTabId: string | null;
  fileTree: FileNode[];
  folderContents: Record<string, FileNode[]>;
  buildResult: BuildResponse | null;
  buildErrors: Diagnostic[];
  previewUrl: string | null;
  previewEntryFile: string | null;
  expandedFolders: Set<string>;
  compilationMode: 'repository' | 'file';
  recentFiles: RecentFileEntry[];
  previewHistory: PreviewSnapshotEntry[];
  previewBaseSnapshotId: string | null;
  previewDiffEnabled: boolean;
}

type EditorTimer = ReturnType<typeof window.setTimeout> | null;

type EditorTestWindow = Window & {
  __MRA_TEST__?: boolean;
  __mraSetActiveEditorValue?: (value: string) => void;
  __mraIsActiveEditorReady?: boolean;
  __mraCollaborationSnapshot?: {
    count: number;
    status: string;
    enabled?: boolean;
    teamCode?: string | null;
    repoFullName?: string | null;
    activePath?: string | null;
    userLogin?: string | null;
    editorReady?: boolean;
    hasEditor?: boolean;
    roomId?: string | null;
    sessionActive?: boolean;
  };
  __mraWorkspaceSnapshot?: {
    loading: boolean;
    repoFullName: string | null;
    filePaths: string[];
  };
};

/** "chapter-1.xml and 2 more files have unsaved edits." — used in confirmations. */
function describeUnsaved(tabs: Tab[]): string {
  if (tabs.length === 0) return '';
  if (tabs.length === 1) return `${tabs[0].name} has unsaved edits.`;
  return `${tabs[0].name} and ${tabs.length - 1} other file${tabs.length === 2 ? '' : 's'} have unsaved edits.`;
}

const EditorPage: React.FC<EditorPageProps> = ({ onLogout }) => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const API_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:4000';
  const { confirm, confirmDialog } = useConfirmDialog();
  
  const [repo, setRepo] = useState<Repository | null>(null);
  const [fileTree, setFileTree] = useState<FileNode[]>([]);
  const [folderContents, setFolderContents] = useState<Record<string, FileNode[]>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingFolders, setLoadingFolders] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState<boolean>(false);
  const [compiling, setCompiling] = useState<boolean>(false);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [compiledOutput, setCompiledOutput] = useState<string>('');
  const [repoCompilationResult, setRepoCompilationResult] = useState<CompilationResult | null>(null);
  
  // Prose spell-check diagnostics for the active tab. Held in state rather
  // than derived synchronously because the Hunspell dictionary is fetched
  // lazily on first use.
  const [spellDiagnostics, setSpellDiagnostics] = useState<Diagnostic[]>([]);

  const [buildSessionId, setBuildSessionId] = useState<string | null>(null);
  const [buildResult, setBuildResult] = useState<BuildResponse | null>(null);
  const [streamingBuildSessionId, setStreamingBuildSessionId] = useState<string | null>(null);
  // Bumped for every streamed build so a rebuild of the same session gets a fresh log panel.
  const [streamingBuildKey, setStreamingBuildKey] = useState(0);
  const [buildErrors, setBuildErrors] = useState<Diagnostic[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewEntryFile, setPreviewEntryFile] = useState<string | null>(null);
  const [previewFrameKey, setPreviewFrameKey] = useState<number>(0);

  const [, setLastSavedAt] = useState<Date | null>(null);
  const [editorReady, setEditorReady] = useState<boolean>(false);
  const [collaborationRetryKey, setCollaborationRetryKey] = useState<number>(0);
  const [workspaceNotice, setWorkspaceNotice] = useState<WorkspaceNotice | null>(null);
  // AI explanation of the session's latest failed build. Held here, not in the
  // log panel, so it survives closing the panel and is reachable from the
  // failure notice after a live rebuild (which never opens the panel).
  const buildExplainer = useBuildErrorExplanation(API_URL, buildSessionId ?? '');
  const resetBuildExplanation = buildExplainer.reset;
  // True when the log panel was reopened over a build that already finished,
  // so its result is not applied a second time.
  const [buildLogReplay, setBuildLogReplay] = useState(false);
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>([]);
  const [reviewMarkers, setReviewMarkers] = useState<Record<string, ReviewMarkerEntry>>({});
  const [reviewStatus, setReviewStatus] = useState<ReviewMarkerStatus>('needs-review');
  const [reviewNote, setReviewNote] = useState<string>('');
  const [reviewCommentDraft, setReviewCommentDraft] = useState<string>('');
  const [selectedReviewLine, setSelectedReviewLine] = useState<number | null>(1);
  const [saveReviewOpen, setSaveReviewOpen] = useState<boolean>(false);
  const [pendingSaveChanges, setPendingSaveChanges] = useState<TabChangeSummary[]>([]);
  const [previewHistory, setPreviewHistory] = useState<PreviewSnapshotEntry[]>([]);
  const [previewDiffEnabled, setPreviewDiffEnabled] = useState<boolean>(false);
  const [previewBaseSnapshotId, setPreviewBaseSnapshotId] = useState<string | null>(null);

  // GoLive: instant HTML preview via srcDoc
  const [srcDocContent, setSrcDocContent] = useState<string | null>(null);
  const livePreviewTimerRef = useRef<EditorTimer>(null);
  const buildInitPromiseRef = useRef<Promise<string | null> | null>(null);
  const latestEditTokenRef = useRef<number>(0);
  // The retry loop that waits for a build already running on the server.
  const buildWaitTimerRef = useRef<EditorTimer>(null);
  const buildWaitAttemptRef = useRef<number>(0);
  const rebuildInFlightRef = useRef<boolean>(false);
  const queuedRebuildRef = useRef<QueuedRebuild | null>(null);
  const workspaceInitPromiseRef = useRef<Promise<WorkspaceInitResponse | null> | null>(null);
  const collabClientIdRef = useRef<string>(getOrCreateCollabClientId());
  const collabRoomIdRef = useRef<string | null>(null);
  const suppressEditorChangeRef = useRef<boolean>(false);
  const collabSessionRef = useRef<MonacoYjsCollaborationSession | null>(null);
  const activeTabRef = useRef<Tab | null>(null);
  const handleEditorChangeRef = useRef<(value: string | undefined) => void>(() => {});
  // Assigned further down; the global key handler runs before that in source order.
  const openSaveReviewRef = useRef<() => void>(() => {});
  const compilationModeRef = useRef<'repository' | 'file'>('repository');
  const buildSessionIdRef = useRef<string | null>(buildSessionId);
  const previewUrlRef = useRef<string | null>(previewUrl);
  const previewEntryFileRef = useRef<string | null>(previewEntryFile);
  const compilerRuntimeRef = useRef<'docker' | 'wasm'>('wasm');

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const activeTabIdRef = useRef<string | null>(activeTabId);
  const activeSectionXmlIdRef = useRef<string | null>(null);
  
  const {
    isCompactViewport,
    sidebarOpen,
    setSidebarOpen,
    sidebarWidth,
    editorWidth,
    setEditorWidth,
    splitView,
    toggleSplitView,
    handleSidebarResizeStart,
    handleEditorResizeStart,
    handleSidebarResizeKeyDown,
    handleEditorResizeKeyDown,
  } = useEditorLayout();
  // 'graph' is a member because the render branch at the bottom of this file
  // compares against it. Without it that comparison is between types with no
  // overlap, which tsc -b reports as TS2367 and treats as an error — failing
  // `npm run build`, and with it the frontend stage of docker/Dockerfile.nginx.
  const [activityBarTab, setActivityBarTab] = useState<'explorer' | 'search' | 'review' | 'git' | 'problems' | 'a11y' | 'import' | 'debug' | 'extensions' | 'history' | 'graph'>('explorer');
  const [profileDropdownOpen, setProfileDropdownOpen] = useState<boolean>(false);
  const [userData, setUserData] = useState<UserData | null>(null);
  // `null` means "not asked yet", so a slow or failed session check never
  // blocks Push. Only an explicit read-only answer gates it.
  const [gitWriteAccess, setGitWriteAccess] = useState<boolean | null>(null);
  const [userRepos, setUserRepos] = useState<RepositorySearchResult[]>([]);
  const [showRepoSwitcher, setShowRepoSwitcher] = useState<boolean>(false);
  
  const [compilerRuntime, setCompilerRuntime] = useState<'docker' | 'wasm'>('wasm');

  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  // Error count from the last accessibility check of the built book, for the rail badge.
  const [a11ySummary, setA11ySummary] = useState<{ errors: number; warnings: number; pages: number } | null>(null);
  /** Build session whose built book has already been checked, so it happens once per build. */
  const a11yCheckedSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isMac = navigator.userAgent.indexOf('Mac OS X') !== -1;
      const modifierPressed = isMac ? e.metaKey : e.ctrlKey;
      if (modifierPressed && e.key === '\\') {
        e.preventDefault();
        toggleSplitView();
      }
      // Cmd/Ctrl+K opens the command palette. Monaco treats Ctrl+K as a chord
      // prefix, so it is also registered as an editor command in
      // handleEditorDidMount for when focus is inside the editor.
      if (modifierPressed && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }

      // Authors reflexively press Ctrl/Cmd+S. Without this the browser offered
      // to save the page and the author walked away believing the file was safe.
      // Monaco swallows some keys when it has focus, so the same shortcut is
      // also registered as an editor command in handleEditorDidMount.
      if (modifierPressed && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        openSaveReviewRef.current();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [toggleSplitView]);

  const [compilationMode, setCompilationMode] = useState<'repository' | 'file'>('repository');
  // Off by default: with it on, every file the author opened started a server
  // build, so browsing a repository queued builds the author never asked for
  // and the editor felt busy for no visible reason. Switching tabs still
  // renders a preview (see the GoLive effect), and the toggle in the explorer
  // restores the old behaviour.
  const [autoCompile, setAutoCompile] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // On a phone the sidebar is an overlay: Escape must get the author back to
  // the code without hunting for the rail icon.
  useEffect(() => {
    if (!isCompactViewport || !sidebarOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [isCompactViewport, sidebarOpen, setSidebarOpen]);

  const setCompilationModeState = (nextMode: 'repository' | 'file') => {
    compilationModeRef.current = nextMode;
    setCompilationMode(nextMode);
  };

  // ── Multi-repo workspace management ──────────────────────────────────────────
  const [openRepoKeys, setOpenRepoKeys] = useState<string[]>([]);
  const [activeRepoKey, setActiveRepoKey] = useState<string | null>(null);
  const workspaceSnapshots = useRef<Map<string, WorkspaceSnapshot>>(new Map());

  const activeTab = tabs.find(t => t.id === activeTabId);
  const unsavedTabs = useMemo(() => tabs.filter((tab) => tab.hasUnsavedChanges), [tabs]);
  const unsavedCountRef = useRef<number>(0);
  unsavedCountRef.current = unsavedTabs.length;
  const reviewEntries = useMemo(
    () => Object.values(reviewMarkers).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [reviewMarkers]
  );
  const activeReviewThreads = useMemo<ReviewThreadEntry[]>(
    () => (activeTab ? [...(reviewMarkers[activeTab.path]?.threads || [])].sort((left, right) => left.lineNumber - right.lineNumber) : []),
    [activeTab, reviewMarkers]
  );
  const reviewSummary = useMemo(() => {
    let approvedFiles = 0;
    let requestedFiles = 0;
    let verifyPreviewFiles = 0;
    let openThreads = 0;

    for (const entry of Object.values(reviewMarkers)) {
      if (entry.status === 'approved' || entry.status === 'ready') approvedFiles += 1;
      if (entry.status === 'changes-requested') requestedFiles += 1;
      if (entry.status === 'verify-preview') verifyPreviewFiles += 1;
      openThreads += (entry.threads || []).filter((thread) => thread.status === 'open').length;
    }

    return {
      filesTracked: Object.keys(reviewMarkers).length,
      approvedFiles,
      requestedFiles,
      verifyPreviewFiles,
      openThreads,
    };
  }, [reviewMarkers]);

  useEffect(() => {
    resetBuildExplanation();
  }, [buildSessionId, resetBuildExplanation]);

  // The AI's pointer to the failure, shown like any other build problem.
  const buildDiagnostics = useMemo<Diagnostic[]>(() => {
    const explanation = buildExplainer.explanation;
    const target = explanation ? parseLocation(explanation.location) : null;
    if (!explanation || !target) return buildErrors;
    return [
      ...buildErrors,
      {
        filePath: target.path,
        fileName: target.path.split('/').pop() ?? target.path,
        startLineNumber: target.line,
        startColumn: 1,
        endLineNumber: target.line,
        endColumn: 1000,
        message: `AI: ${explanation.summary}`,
        hint: explanation.fixSteps[0],
        severity: 'warning',
        source: 'AI explanation',
        code: 'ai_explanation',
      },
    ];
  }, [buildErrors, buildExplainer.explanation]);

  // Per-file validation results, keyed by path and invalidated by content.
  // Validating every open buffer on every render meant a full KaTeX + tag scan
  // of the whole workspace on each keystroke, which is what made typing in a
  // long chapter feel sluggish.
  const validationCacheRef = useRef<Map<string, { content: string; issues: Diagnostic[] }>>(new Map());

  const validateTabDiagnostics = (tab: Tab): Diagnostic[] => {
    const cached = validationCacheRef.current.get(tab.path);
    if (cached && cached.content === tab.content) {
      return cached.issues;
    }

    const issues: Diagnostic[] = [];
    if (isMathValidatableFile(tab.path)) {
      for (const issue of validateMathInBuffer(tab.content, tab.path)) {
        issues.push({ filePath: tab.path, fileName: tab.name, ...issue });
      }
    }
    if (isPtxFile(tab.path)) {
      for (const issue of validatePtxBuffer(tab.content, tab.path)) {
        issues.push({ filePath: tab.path, fileName: tab.name, ...issue });
      }
    }

    validationCacheRef.current.set(tab.path, { content: tab.content, issues });
    return issues;
  };

  // Deferred so that typing is never blocked by the diagnostics pass: React
  // renders the keystroke first and recomputes problems at a lower priority.
  const deferredTabs = useDeferredValue(tabs);

  const allDiagnostics = useMemo<Diagnostic[]>(() => {
    const result: Diagnostic[] = [];
    for (const tab of deferredTabs) {
      result.push(...validateTabDiagnostics(tab));
    }
    // Build errors: match parsed errors against open tabs
    for (const err of buildDiagnostics) {
      const tab = deferredTabs.find(
        (t) => t.path === err.filePath || err.filePath.endsWith(t.name),
      );
      if (tab) result.push({ ...err, filePath: tab.path, fileName: tab.name });
    }
    // Spell-check diagnostics are produced asynchronously (the dictionary is
    // fetched on first use), so they arrive via state rather than being
    // recomputed synchronously here.
    result.push(...spellDiagnostics);
    return result;
  }, [deferredTabs, buildDiagnostics, spellDiagnostics]);

  // Forgetting closed files keeps the cache from growing with every chapter the
  // author reads during a session.
  useEffect(() => {
    const openPaths = new Set(tabs.map((tab) => tab.path));
    for (const path of validationCacheRef.current.keys()) {
      if (!openPaths.has(path)) validationCacheRef.current.delete(path);
    }
  }, [tabs]);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const reviewDecorationIdsRef = useRef<string[]>([]);
  const mathValidationTimerRef = useRef<number | null>(null);
  const ptxValidationTimerRef = useRef<number | null>(null);
  const spellCheckTimerRef = useRef<number | null>(null);
  // Cached across renders so the 550 KB dictionary is fetched at most once
  // per editor session.
  const spellCheckerRef = useRef<SpellChecker | null>(null);

  // Background draft auto-save. The backend commits the workspace to
  // drafts/<username> using git plumbing, so this never switches the author's
  // branch or disturbs their staged and unstaged state.
  const [draftSave, setDraftSave] = useState<DraftSaveState>(initialDraftSaveState);
  const draftSaveRef = useRef<DraftSaveState>(draftSave);
  draftSaveRef.current = draftSave;

  useEffect(() => {
    const runDraftSave = async () => {
      if (
        !shouldAttemptDraftSave({
          sessionId: buildSessionIdRef.current,
          status: draftSaveRef.current.status,
          unsavedCount: unsavedCountRef.current,
        })
      ) {
        return;
      }

      const sessionId = buildSessionIdRef.current;
      if (!sessionId) return;

      setDraftSave((previous) => ({ ...previous, status: 'saving' }));
      try {
        const result = await requestDraftSave({ apiUrl: API_URL, sessionId });
        setDraftSave((previous) => applyDraftSaveResult(previous, result));
      } catch (error) {
        // A failed draft save is background housekeeping — surface it in the
        // status bar but never interrupt the author with a modal or a toast.
        console.warn('[proofdesk] Draft auto-save failed:', error);
        setDraftSave((previous) => applyDraftSaveError(previous, error));
      }
    };

    const timer = window.setInterval(() => {
      void runDraftSave();
    }, DRAFT_SAVE_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [API_URL]);
  // Monaco language providers are registered globally, not per-editor, so the
  // registration must be disposed if the editor remounts — otherwise every
  // remount stacks another provider and hovers are duplicated.
  const hoverProviderRef = useRef<Monaco.IDisposable | null>(null);
  const rebuildTimer = useRef<EditorTimer>(null);
  
  const saveCurrentSnapshot = () => {
    if (!repo) return;
    workspaceSnapshots.current.set(repo.fullName, {
      repo,
      sessionId: buildSessionIdRef.current,
      tabs,
      activeTabId,
      fileTree,
      folderContents,
      buildResult,
      buildErrors,
      previewUrl: previewUrlRef.current,
      previewEntryFile: previewEntryFileRef.current,
      expandedFolders,
      compilationMode,
      recentFiles,
      previewHistory,
      previewBaseSnapshotId,
      previewDiffEnabled,
    });
  };

  const restoreFromSnapshot = (snapshot: WorkspaceSnapshot) => {
    setRepo(snapshot.repo);
    buildSessionIdRef.current = snapshot.sessionId;
    setBuildSessionId(snapshot.sessionId);
    activeTabIdRef.current = snapshot.activeTabId;
    activeTabRef.current = snapshot.tabs.find((t) => t.id === snapshot.activeTabId) ?? null;
    setTabs(snapshot.tabs);
    setActiveTabId(snapshot.activeTabId);
    setFileTree(snapshot.fileTree);
    setFolderContents(snapshot.folderContents);
    setBuildResult(snapshot.buildResult);
    setBuildErrors(snapshot.buildErrors);
    previewUrlRef.current = snapshot.previewUrl;
    setPreviewUrl(snapshot.previewUrl);
    previewEntryFileRef.current = snapshot.previewEntryFile;
    setPreviewEntryFile(snapshot.previewEntryFile);
    setExpandedFolders(snapshot.expandedFolders);
    setCompilationModeState(snapshot.compilationMode);
    setRecentFiles(snapshot.recentFiles);
    setPreviewHistory(snapshot.previewHistory);
    setPreviewBaseSnapshotId(snapshot.previewBaseSnapshotId);
    setPreviewDiffEnabled(snapshot.previewDiffEnabled);
    setSrcDocContent(null);
    setWorkspaceNotice(null);
    workspaceInitPromiseRef.current = null;
    buildInitPromiseRef.current = null;
    rebuildInFlightRef.current = false;
    queuedRebuildRef.current = null;
    setStreamingBuildSessionId(null);
    setLoading(false);
    setCompiling(false);
    setSaving(false);
  };

  const closeRepo = (repoKey: string) => {
    const newKeys = openRepoKeys.filter((k) => k !== repoKey);

    const sessionToClean =
      repoKey === activeRepoKey
        ? buildSessionIdRef.current
        : workspaceSnapshots.current.get(repoKey)?.sessionId ?? null;

    if (sessionToClean) {
      fetch(`${API_URL}/build/cleanup`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionToClean }),
      }).catch(() => {});
    }

    workspaceSnapshots.current.delete(repoKey);

    if (repoKey === activeRepoKey) {
      const nextKey = newKeys[newKeys.length - 1] ?? null;
      if (nextKey) {
        const snap = workspaceSnapshots.current.get(nextKey);
        if (snap) {
          restoreFromSnapshot(snap);
          setActiveRepoKey(nextKey);
          setSelectedRepo(snap.repo);
        }
      } else {
        navigate('/repo-input');
      }
    }

    setOpenRepoKeys(newKeys);
  };

  /**
   * Closing a repository tab ends its server session and drops every open and
   * unsaved file in it, so it asks first when there is work to lose.
   */
  const requestCloseRepo = (repoKey: string) => {
    const dirtyTabs =
      repoKey === activeRepoKey
        ? unsavedTabs
        : workspaceSnapshots.current.get(repoKey)?.tabs.filter((tab) => tab.hasUnsavedChanges) ?? [];

    if (dirtyTabs.length === 0) {
      closeRepo(repoKey);
      return;
    }

    confirm({
      title: `Close ${repoKey}?`,
      message: `${describeUnsaved(dirtyTabs)} ${dirtyTabs.length === 1 ? 'It is' : 'They are'} not saved, and closing the repository tab ends this workspace.`,
      confirmLabel: 'Close and discard',
      tone: 'danger',
      onConfirm: () => closeRepo(repoKey),
    });
  };

  /**
   * Leaving the editor through the app's own controls (dashboard, sign out).
   * The browser only guards reloads and tab closes, so without this the most
   * ordinary clicks lost work silently.
   */
  const leaveWorkspace = (proceed: () => void) => {
    if (unsavedTabs.length === 0) {
      proceed();
      return;
    }

    confirm({
      title: 'Leave without saving?',
      message: `${describeUnsaved(unsavedTabs)} Leaving now discards ${unsavedTabs.length === 1 ? 'it' : 'them'}.`,
      confirmLabel: 'Leave without saving',
      tone: 'danger',
      onConfirm: proceed,
    });
  };

  const jsonHeaders = (headers: HeadersInit = {}, includeJson = false): HeadersInit => ({
    ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  });

  const apiRequest = async <T,>(pathname: string, init: RequestInit = {}, fallbackMessage = 'Request failed') =>
    requestJson<T>(`${API_URL}${pathname}`, {
      ...init,
      credentials: 'include',
      headers: jsonHeaders(init.headers, typeof init.body === 'string'),
    }, fallbackMessage);

  // Files pulled in by <xi:include> that the author hasn't opened, fetched once
  // per workspace session. An open tab always wins, so unsaved edits show.
  const includeCacheRef = useRef<Map<string, string | null>>(new Map());

  const readFileForDraft = async (path: string): Promise<string | null> => {
    const openTab = tabsRef.current.find((tab) => tab.path === path);
    if (openTab) return openTab.content;
    const sessionId = buildSessionIdRef.current;
    if (!sessionId) return null;
    const key = `${sessionId}:${path}`;
    if (includeCacheRef.current.has(key)) return includeCacheRef.current.get(key) ?? null;
    try {
      const data = await apiRequest<{ decoded_content?: string }>(
        `/workspace/${sessionId}/contents/${path}`,
        {},
        `Failed to open ${path}`,
      );
      const content = typeof data.decoded_content === 'string' ? data.decoded_content : null;
      includeCacheRef.current.set(key, content);
      return content;
    } catch {
      // Not cached: the file may appear once the workspace finishes syncing.
      return null;
    }
  };

  /** Renders a PreTeXt file in the browser, with its xi:include files. */
  const renderDraft = async (path: string, content: string, openTabs: Tab[]): Promise<string> => {
    const { compilePretextXmlWasm, collectIncludeFiles } = await import('../utils/wasmCompiler');
    const includeFiles = await collectIncludeFiles(path, content, readFileForDraft);
    return compilePretextXmlWasm(content, collectWorkspaceAssets(openTabs), { currentPath: path, includeFiles });
  };
  // The tab-switch effect reads this through a ref so it doesn't re-run when the
  // function identity changes on every render.
  const renderDraftRef = useRef(renderDraft);
  renderDraftRef.current = renderDraft;

  const { pdfBuilding, exportPdf: handleExportPdf, exportError: pdfExportError, clearError: clearPdfExportError } = usePdfExport({
    getSessionId: () => buildSessionIdRef.current,
    request: apiRequest,
    apiUrl: API_URL,
    filename: repo ? `${repo.name}.pdf` : 'textbook.pdf',
  });

  // A PDF export that produces nothing has to say so: the button used to stop
  // spinning with no file, no reason and no retry.
  useEffect(() => {
    if (!pdfExportError) return;
    setWorkspaceNotice({
      tone: 'error',
      title: 'Could not export the PDF',
      advice: pdfExportError.message,
      actionLabel: 'Try again',
      action: () => {
        clearPdfExportError();
        void handleExportPdf();
      },
    });
    // handleExportPdf is recreated with the hook's callbacks; the error itself
    // is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfExportError, clearPdfExportError]);

  const loadPreviewHistory = async (sessionId: string, preserveSelection = false) => {
    try {
      const data = await apiRequest<{ snapshots: PreviewSnapshotEntry[] }>(
        `/build/preview-history/${sessionId}`,
        {},
        'Failed to load preview history'
      );
      const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
      setPreviewHistory(snapshots);
      setPreviewBaseSnapshotId((current) => {
        if (preserveSelection && current && snapshots.some((snapshot) => snapshot.snapshotId === current)) {
          return current;
        }
        return snapshots[1]?.snapshotId || null;
      });
      return snapshots;
    } catch {
      setPreviewHistory([]);
      setPreviewBaseSnapshotId(null);
      return [];
    }
  };

  const [loadingMessage, setLoadingMessage] = useState<string>('Initializing workspace...');
  // Set when the workspace could not be prepared at all. The author used to be
  // bounced back to the repository picker with no explanation, which reads as
  // "the button does nothing" and invites retrying the same failing repository.
  const [workspaceInitError, setWorkspaceInitError] = useState<{
    title: string;
    advice: string;
    details?: string;
    canSignIn: boolean;
  } | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);

  const initializeWorkspaceSession = async (
    repoData: Repository | null = repo,
    options: { hydrateTree?: boolean } = {}
  ): Promise<WorkspaceInitResponse | null> => {
    if (!repoData) return null;

    if (buildSessionIdRef.current) {
      console.log('Reusing existing session:', buildSessionIdRef.current);
      return {
        sessionId: buildSessionIdRef.current,
        tree: options.hydrateTree ? fileTree : undefined,
      };
    }

    if (workspaceInitPromiseRef.current) {
      return workspaceInitPromiseRef.current;
    }

    setLoadingMessage('Contacting server...');
    const initPromise = apiRequest<WorkspaceInitResponse>('/workspace/init', {
      method: 'POST',
      body: JSON.stringify({
        owner: repoData.owner,
        repo: repoData.name,
        defaultBranch: repoData.defaultBranch,
        preferSeed: true,
      }),
    }, 'Failed to prepare repository workspace')
      .then((data) => {
        buildSessionIdRef.current = data.sessionId;
        setBuildSessionId(data.sessionId);

        if (options.hydrateTree && Array.isArray(data.tree)) {
          setFileTree(data.tree);
          setWorkspaceNotice(null);
        }

        return data;
      })
      .catch((error: unknown) => {
        workspaceInitPromiseRef.current = null;
        throw error;
      })
      .finally(() => {
        workspaceInitPromiseRef.current = null;
      });

    workspaceInitPromiseRef.current = initPromise;

    return workspaceInitPromiseRef.current;
  };

  /**
   * Reports a draft-render failure in the author's terms and, when the mistake
   * is mechanical (a stray "&", an unclosed tag), offers to repair it in place.
   */
  const reportDraftError = (error: unknown, xml: string, fallbackTitle: string) => {
    const raw = error instanceof Error ? error.message : String(error);
    if (!/^XML Parse Error/i.test(raw)) {
      setWorkspaceNotice({
        tone: 'error',
        title: fallbackTitle,
        advice: 'The in-browser renderer stopped on this file. Use Cloud build for the full server build, or fix the problem it reports.',
        details: raw,
        actionLabel: 'Build Preview',
        actionType: 'retry-build',
      });
      return;
    }
    const explanation = explainXmlError(raw, xml);
    const fix = explanation.fix;
    setWorkspaceNotice({
      tone: 'error',
      title: explanation.title,
      advice: explanation.advice,
      details: raw,
      actionLabel: fix?.label,
      action: fix
        ? () => {
            const editorInstance = editorRef.current;
            const model = editorInstance?.getModel?.();
            if (!editorInstance || !model) return;
            editorInstance.executeEdits('xml-quick-fix', [
              { range: model.getFullModelRange(), text: fix.apply(model.getValue()) },
            ]);
            setWorkspaceNotice(null);
            editorInstance.focus();
          }
        : undefined,
    });
    if (explanation.line) {
      editorRef.current?.revealLineInCenterIfOutsideViewport?.(explanation.line);
    }
  };

  const showNoticeFromError = (
    error: unknown,
    fallbackMessage: string,
    tone: WorkspaceNotice['tone'] = 'error',
    overrides: Partial<WorkspaceNotice> = {}
  ) => {
    const formatted = formatEditorError(error, fallbackMessage);
    const authExpired = isAuthExpiredError(error);
    setWorkspaceNotice({
      tone,
      title: overrides.title || formatted.title,
      advice: overrides.advice || formatted.advice,
      details: overrides.details || formatted.details,
      actionLabel: overrides.actionLabel || (authExpired ? 'Sign in again' : undefined),
      actionType: overrides.actionType || (authExpired ? 'signin' : undefined),
      action: overrides.action,
    });
  };

  const {
    initialSession: initialTeamSession,
    teamSession,
    collaborationEnabled,
    setCollaborationEnabled,
    collaborationStatus,
    setCollaborationStatus,
    collaborators,
    setCollaborators,
    teamSessionBusy,
    teamSessionNotice,
    persistTeamSession,
    showTeamNotice,
    copyTeamInviteCode,
    createTeamSession,
    switchToSoloMode,
    switchToTeamMode,
  } = useTeamSession<Repository>({
    repo,
    user: userData,
    request: apiRequest,
    onCreateError: (error) => showNoticeFromError(error, 'Failed to create invite code'),
    onCreated: () => setWorkspaceNotice(null),
  });

  /**
   * Reopens the log panel over the session's finished build (the server
   * replays its log) and asks for an explanation if there is none yet.
   */
  const openBuildExplanation = () => {
    const sid = buildSessionIdRef.current || buildSessionId;
    if (!sid) return;
    setBuildLogReplay(true);
    setStreamingBuildKey((key) => key + 1);
    setStreamingBuildSessionId(sid);
    if (buildExplainer.status !== 'success' && buildExplainer.status !== 'loading') {
      void buildExplainer.explain();
    }
  };

  const handleWorkspaceNoticeAction = () => {
    if (!workspaceNotice?.actionType) return;

    if (workspaceNotice.actionType === 'signin') {
      onLogout();
      navigate('/');
      return;
    }

    if (workspaceNotice.actionType === 'retry-build') {
      void compileRepository();
      return;
    }

    if (workspaceNotice.actionType === 'open-preview') {
      void jumpToRelatedPreview();
    }
  };

  /** Tells the in-browser preview which source line the cursor is on. */
  const postHighlightToPreview = (line: number) => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[data-testid="preview-frame"]');
    frame?.contentWindow?.postMessage({ type: HIGHLIGHT_LINE_MESSAGE, line }, '*');
  };

  // Clicking a block in the in-browser preview jumps the editor to its source.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; line?: number } | null;
      if (!data || data.type !== GOTO_SOURCE_MESSAGE || typeof data.line !== 'number') return;
      // Only the preview frame may drive the editor.
      const frame = document.querySelector<HTMLIFrameElement>('iframe[data-testid="preview-frame"]');
      if (!frame || event.source !== frame.contentWindow) return;
      const editorInstance = editorRef.current;
      if (!editorInstance) return;
      editorInstance.revealLineInCenter(data.line);
      editorInstance.setPosition({ lineNumber: data.line, column: 1 });
      editorInstance.focus();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const handleEditorDidMount = (editor: editor.IStandaloneCodeEditor, monaco: typeof Monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    setEditorReady(true);
    setSelectedReviewLine(editor.getPosition()?.lineNumber ?? 1);

    applyHandshakeTheme(monaco);
    
    editor.updateOptions({
      fontSize: 14,
      fontFamily: "'SF Mono', Monaco, 'Cascadia Code', 'Roboto Mono', Consolas, 'Courier New', monospace",
      fontLigatures: true,
      renderLineHighlight: 'all',
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      renderWhitespace: 'selection',
      minimap: {
        enabled: true,
        maxColumn: 80
      },
      scrollbar: {
        verticalScrollbarSize: 10,
        horizontalScrollbarSize: 10
      },
      lineNumbers: 'on',
      glyphMargin: true,
      folding: true,
      lineDecorationsWidth: 10,
      lineNumbersMinChars: 4,
      renderLineHighlightOnlyWhenFocus: false,
      roundedSelection: true,
      selectOnLineNumbers: true,
      readOnly: false,
      automaticLayout: true,
      wordWrap: 'on',
      wrappingStrategy: 'advanced',
      bracketPairColorization: {
        enabled: true,
        independentColorPoolPerBracketType: true
      },
      guides: {
        bracketPairs: true,
        bracketPairsHorizontal: 'active',
        highlightActiveBracketPair: true,
        indentation: true,
        highlightActiveIndentation: true
      }
    });

    editor.onDidChangeCursorPosition((event) => {
      setSelectedReviewLine(event.position.lineNumber);
      postHighlightToPreview(event.position.lineNumber);
    });

    // Cmd/Ctrl+K while the editor has focus. Registered here as well as on
    // window because Monaco consumes Ctrl+K as a chord prefix and would
    // otherwise swallow the shortcut.
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
      setCommandPaletteOpen((open) => !open);
    });

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      openSaveReviewRef.current();
    });

    // PreTeXt hover documentation. Registered against 'xml' because
    // getLanguageFromFilename maps both .xml and .ptx to it, and guarded by
    // the active tab so it cannot fire for unrelated XML files.
    hoverProviderRef.current?.dispose();
    hoverProviderRef.current = monaco.languages.registerHoverProvider('xml', {
      provideHover: (model, position) => {
        if (!isPtxFile(activeTabRef.current?.path)) return null;

        const line = model.getLineContent(position.lineNumber);
        const tag = findTagAtPosition(line, position.column);
        if (!tag) return null;

        const doc = getTagDoc(tag);
        if (!doc) return null;

        return {
          contents: [{ value: formatTagDocMarkdown(doc), isTrusted: false }],
        };
      },
    });
  };

  useEffect(
    () => () => {
      hoverProviderRef.current?.dispose();
      hoverProviderRef.current = null;
    },
    [],
  );

  useEffect(() => {
    const fetchUserData = async () => {
      try {
        const data = await apiRequest<UserData>('/user', {}, 'Failed to fetch user profile');
        setUserData(data);
      } catch (error) {
        console.error('Error fetching user data:', error);
        showNoticeFromError(error, 'Failed to fetch user profile');
      }
    };

    // Sign-in is read-only by default; GitHub write access is granted only when
    // the author first pushes. GitPanel needs to know which mode it is in.
    const fetchAccessLevel = async () => {
      try {
        const session = await apiRequest<{ canWriteToRepos?: boolean }>(
          '/auth/session',
          {},
          'Failed to check GitHub access',
        );
        if (typeof session?.canWriteToRepos === 'boolean') {
          setGitWriteAccess(session.canWriteToRepos);
        }
      } catch (error) {
        // Leaving it null keeps Push enabled: the server rejects the push with
        // its own message rather than the UI inventing one.
        console.error('Error checking GitHub access level:', error);
      }
    };

    void fetchUserData();
    void fetchAccessLevel();
    // Load the signed-in user once when the editor shell mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Read-only sessions reach this when they press Push. Sending an author to
   * GitHub's consent screen from a bare button press would lose their place,
   * so the trade is explained first.
   */
  const requestGitWriteAccess = useCallback(() => {
    confirm({
      title: 'Pushing needs write access',
      message:
        'Proofdesk signs in read-only. Opening, editing, building and saving a repository all happen in your own workspace, so none of it needs write access — only sending a branch back to GitHub does. GitHub will ask you to approve write access for your public repositories, then return you to this page.',
      confirmLabel: 'Ask GitHub for write access',
      cancelLabel: 'Keep working offline',
      onConfirm: () => {
        const returnTo = `${window.location.pathname}${window.location.search}`;
        window.location.assign(
          `${API_URL}/auth/github?access=public&returnTo=${encodeURIComponent(returnTo)}`,
        );
      },
    });
  }, [confirm, API_URL]);

  const fetchUserRepos = async () => {
    try {
      const data = await apiRequest<RepositorySearchResult[]>('/repos', {}, 'Failed to fetch repositories');
      setUserRepos(data);
    } catch (error) {
      console.error('Error fetching repositories:', error);
      showNoticeFromError(error, 'Failed to fetch repositories');
    }
  };

  useEffect(() => {
    const initializeRepo = async () => {
      let parsed = getSelectedRepo();
      
      if (!parsed) {
        const repoParam = searchParams.get('repo');
        if (repoParam) {
          const [owner, name] = repoParam.split('/');
          if (owner && name) {
            const newRepoData = {
              owner,
              name,
              fullName: `${owner}/${name}`,
              defaultBranch: 'main'
            };
            setSelectedRepo(newRepoData);
            parsed = newRepoData;
          }
        }
      }

      if (parsed) {
        try {
          
          if (!parsed.owner || !parsed.name) {
            navigate('/repo-input');
            return;
          }
          
          setRepo(parsed);
          setActiveRepoKey(parsed.fullName);
          setOpenRepoKeys((prev) =>
            prev.includes(parsed.fullName) ? prev : [...prev, parsed.fullName],
          );

          setLoading(true);
          setLoadingMessage('Initializing repository environment...');
          const workspace = await initializeWorkspaceSession(parsed, { hydrateTree: true });
          if (!workspace?.sessionId) {
            throw new Error('Failed to prepare the repository workspace');
          }

          if (initialTeamSession?.repo?.fullName && initialTeamSession.repo.fullName !== parsed.fullName) {
            persistTeamSession(null);
            setCollaborationEnabled(false);
          }

          if (!Array.isArray(workspace.tree) || workspace.tree.length === 0) {
            setLoadingMessage('Fetching file tree...');
            await fetchFileTree(parsed);
          } else {
            setLoading(false);
          }
          
          if (autoCompile) {
            setLoadingMessage('Performing initial build...');
            setTimeout(() => compileRepository(parsed), 100);
          }
        } catch (error) {
          console.error('Error parsing repository data:', error);
          setLoading(false);
          const formatted = formatEditorError(error, 'Could not open this repository');
          const expired = isAuthExpiredError(error);
          setWorkspaceInitError({
            title: expired ? 'Your sign-in expired' : formatted.title,
            advice: expired
              ? 'Sign in again to reopen the workspace. Nothing in your repository was changed.'
              : formatted.advice,
            details: formatted.details,
            canSignIn: expired,
          });
        }
      } else {
        setLoading(false);
        navigate('/repo-input');
      }
    };

    initializeRepo();
    // Repository initialization intentionally runs from the route/session seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, navigate, autoCompile, initAttempt]);

  useEffect(() => {
    return () => {
      void leaveCollaborationRoom();

      if (buildSessionId) {
        fetch(`${API_URL}/build/cleanup`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ sessionId: buildSessionId })
        }).catch(() => {});
      }
      
      if (rebuildTimer.current) {
        clearTimeout(rebuildTimer.current);
      }

      if (livePreviewTimerRef.current) {
        clearTimeout(livePreviewTimerRef.current);
      }

      if (buildWaitTimerRef.current !== null) {
        window.clearTimeout(buildWaitTimerRef.current);
        buildWaitTimerRef.current = null;
      }
    };
    // Unmount cleanup should use the session/timer refs captured by the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Warn the user before leaving when there are unsaved changes
  useEffect(() => {
    if (unsavedTabs.length === 0) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Modern browsers show their own message; setting returnValue keeps legacy support
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [unsavedTabs.length]);
  // The in-browser renderer (Pyodide, ~10 MB from a CDN) used to be downloaded
  // and started on mount, competing with Monaco for bandwidth while the author
  // waited for the editor to appear. It is now loaded by the first render that
  // actually needs it, with its own "Loading the in-browser renderer" state.

  // GoLive: keep srcDocContent in sync when the author *switches* tabs.
  //
  // Editing is compiled by the debounced rebuild path in
  // applyEditorValueChange. This effect used to depend on `tabs`, which meant a
  // complete in-browser compile — Python, via Pyodide — on every single
  // keystroke, in addition to the debounced one. It now runs only when the
  // active tab, the preview base or the engine actually changes.
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  useEffect(() => {
    const tab = tabsRef.current.find((currentTab) => currentTab.id === activeTabId);
    if (!tab) {
      setSrcDocContent(null);
      return;
    }

    if (tab.language === 'html') {
      const baseHref = getPreviewBaseHref(previewUrl, API_URL);
      setSrcDocContent(prepareHtmlForSrcDoc(tab.content, baseHref, tab.path));
      return;
    }

    if (compilerRuntime === 'wasm' && (tab.path.endsWith('.xml') || tab.path.endsWith('.ptx'))) {
      const cancelled = false;
      const runWasmCompile = async () => {
        try {
          const html = await renderDraftRef.current(tab.path, tab.content, tabsRef.current);
          if (!cancelled) setSrcDocContent(html);
        } catch (error) {
          console.error('[WASM] Auto-compile failed:', error);
          if (!cancelled) {
            reportDraftError(error, tab.content, 'Could not render the preview');
          }
        }
      };

      void runWasmCompile();
      return;
    }

    setSrcDocContent(null);
    // Content is read through tabsRef on purpose: re-running this on every tab
    // change is the keystroke cost this effect was moved away from.
  }, [API_URL, activeTabId, previewUrl, compilerRuntime]);

  useEffect(() => {
    activeTabRef.current = activeTab || null;
  }, [activeTab]);

  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  useEffect(() => {
    const monaco = monacoRef.current;
    const editor = editorRef.current;
    const model = editor?.getModel?.();
    if (!monaco || !model) return;

    if (!activeTab || !isMathValidatableFile(activeTab.path)) {
      monaco.editor.setModelMarkers(model, 'proofdesk-math', []);
      return;
    }

    if (mathValidationTimerRef.current !== null) {
      window.clearTimeout(mathValidationTimerRef.current);
    }

    const content = activeTab.content;
    const path = activeTab.path;
    mathValidationTimerRef.current = window.setTimeout(() => {
      const latestEditor = editorRef.current;
      const latestModel = latestEditor?.getModel?.();
      const latestMonaco = monacoRef.current;
      if (!latestModel || !latestMonaco) return;
      if (activeTabRef.current?.path !== path) return;

      const issues = validateMathInBuffer(content, path);
      const markers = issues.map((issue) => ({
        severity: latestMonaco.MarkerSeverity.Error,
        message: issue.message,
        source: issue.source,
        startLineNumber: issue.startLineNumber,
        startColumn: issue.startColumn,
        endLineNumber: issue.endLineNumber,
        endColumn: issue.endColumn,
      }));
      latestMonaco.editor.setModelMarkers(latestModel, 'proofdesk-math', markers);
    }, 300);

    return () => {
      if (mathValidationTimerRef.current !== null) {
        window.clearTimeout(mathValidationTimerRef.current);
        mathValidationTimerRef.current = null;
      }
    };
  }, [activeTab, editorReady]);

  // Slice 2: PreTeXt tag structure validation (nesting rules, unmatched tags)
  useEffect(() => {
    const monaco = monacoRef.current;
    const editor = editorRef.current;
    const model = editor?.getModel?.();
    if (!monaco || !model) return;

    if (!activeTab || !isPtxFile(activeTab.path)) {
      monaco.editor.setModelMarkers(model, 'proofdesk-ptx', []);
      return;
    }

    if (ptxValidationTimerRef.current !== null) {
      window.clearTimeout(ptxValidationTimerRef.current);
    }

    const content = activeTab.content;
    const path = activeTab.path;
    ptxValidationTimerRef.current = window.setTimeout(() => {
      const latestEditor = editorRef.current;
      const latestModel = latestEditor?.getModel?.();
      const latestMonaco = monacoRef.current;
      if (!latestModel || !latestMonaco) return;
      if (activeTabRef.current?.path !== path) return;

      const issues = validatePtxBuffer(content, path);
      const markers = issues.map((issue) => ({
        severity: issue.severity === 'error'
          ? latestMonaco.MarkerSeverity.Error
          : latestMonaco.MarkerSeverity.Warning,
        message: issue.message,
        source: issue.source,
        startLineNumber: issue.startLineNumber,
        startColumn: issue.startColumn,
        endLineNumber: issue.endLineNumber,
        endColumn: issue.endColumn,
      }));
      latestMonaco.editor.setModelMarkers(latestModel, 'proofdesk-ptx', markers);
    }, 300);

    return () => {
      if (ptxValidationTimerRef.current !== null) {
        window.clearTimeout(ptxValidationTimerRef.current);
        ptxValidationTimerRef.current = null;
      }
    };
  }, [activeTab, editorReady]);

  // Slice 3: prose spell checking.
  //
  // Mirrors the validator effects above but is asynchronous: the Hunspell
  // dictionary is fetched from public/dictionaries/ on first use, so the
  // debounce window is longer (600ms) and the results are written to state as
  // well as to Monaco, since the Problems panel aggregates diagnostics
  // synchronously and cannot await the dictionary.
  useEffect(() => {
    const monaco = monacoRef.current;
    const editor = editorRef.current;
    const model = editor?.getModel?.();
    if (!monaco || !model) return;

    if (!activeTab || !isSpellCheckableFile(activeTab.path)) {
      monaco.editor.setModelMarkers(model, 'proofdesk-spell', []);
      setSpellDiagnostics((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    if (spellCheckTimerRef.current !== null) {
      window.clearTimeout(spellCheckTimerRef.current);
    }

    const content = activeTab.content;
    const path = activeTab.path;
    const name = activeTab.name;
    let cancelled = false;

    spellCheckTimerRef.current = window.setTimeout(() => {
      void (async () => {
        let checker = spellCheckerRef.current;
        if (!checker) {
          checker = await loadSpellChecker();
          // A failed dictionary load disables spell checking silently rather
          // than breaking the editor; loadSpellChecker already warned.
          if (!checker) return;
          spellCheckerRef.current = checker;
        }

        // The tab may have changed while the dictionary was downloading.
        if (cancelled) return;
        if (activeTabRef.current?.path !== path) return;

        const latestEditor = editorRef.current;
        const latestModel = latestEditor?.getModel?.();
        const latestMonaco = monacoRef.current;
        if (!latestModel || !latestMonaco) return;

        const issues = spellCheckBuffer(content, checker);
        latestMonaco.editor.setModelMarkers(
          latestModel,
          'proofdesk-spell',
          issues.map((issue) => ({
            severity: latestMonaco.MarkerSeverity.Warning,
            message: issue.message,
            source: issue.source,
            startLineNumber: issue.startLineNumber,
            startColumn: issue.startColumn,
            endLineNumber: issue.endLineNumber,
            endColumn: issue.endColumn,
          })),
        );

        setSpellDiagnostics(
          issues.map((issue) => ({
            filePath: path,
            fileName: name,
            startLineNumber: issue.startLineNumber,
            startColumn: issue.startColumn,
            endLineNumber: issue.endLineNumber,
            endColumn: issue.endColumn,
            message: issue.message,
            severity: 'warning' as const,
            source: issue.source,
          })),
        );
      })();
    }, 600);

    return () => {
      cancelled = true;
      if (spellCheckTimerRef.current !== null) {
        window.clearTimeout(spellCheckTimerRef.current);
        spellCheckTimerRef.current = null;
      }
    };
  }, [activeTab, editorReady]);

  // Apply build-error markers for the currently visible tab whenever the
  // active tab or the set of build errors changes.
  useEffect(() => {
    const monaco = monacoRef.current;
    const model = editorRef.current?.getModel?.();
    if (!monaco || !model) return;
    if (!activeTab || buildDiagnostics.length === 0) {
      monaco.editor.setModelMarkers(model, 'proofdesk-build', []);
      return;
    }
    const tabErrors = buildDiagnostics.filter(
      (e) => e.filePath === activeTab.path || e.filePath.endsWith(activeTab.name),
    );
    monaco.editor.setModelMarkers(
      model,
      'proofdesk-build',
      tabErrors.map((e) => ({
        startLineNumber: e.startLineNumber,
        startColumn: e.startColumn,
        endLineNumber: e.endLineNumber,
        endColumn: e.endColumn,
        message: e.message,
        severity: e.severity === 'error'
          ? monaco.MarkerSeverity.Error
          : monaco.MarkerSeverity.Warning,
        source: e.source === 'AI explanation' ? 'AI explanation' : 'Build',
      })),
    );
  }, [activeTab, buildDiagnostics, editorReady]);

  useEffect(() => {
    const editorInstance = editorRef.current;
    const monaco = monacoRef.current;
    const model = editorInstance?.getModel?.();
    if (!editorInstance || !monaco || !model) return;

    reviewDecorationIdsRef.current = editorInstance.deltaDecorations(
      reviewDecorationIdsRef.current,
      activeReviewThreads.map((thread) => ({
        range: new monaco.Range(thread.lineNumber, 1, thread.lineNumber, 1),
        options: {
          isWholeLine: true,
          glyphMarginClassName: thread.status === 'open' ? 'proofdesk-review-glyph-open' : 'proofdesk-review-glyph-resolved',
          glyphMarginHoverMessage: [{ value: `Review thread on line ${thread.lineNumber} (${thread.status})` }],
          linesDecorationsClassName: thread.status === 'open' ? 'proofdesk-review-line-open' : 'proofdesk-review-line-resolved',
        },
      }))
    );
  }, [activeReviewThreads, activeTabId, editorReady]);

  useEffect(() => {
    setRecentFiles(readRecentFiles(repo?.fullName || null));
    setReviewMarkers(readReviewMarkers(repo?.fullName || null));
  }, [repo?.fullName]);

  // When a workspace session is ready, load persisted review markers from the backend
  // and merge them on top of any locally-stored markers so no data is lost.
  useEffect(() => {
    if (!buildSessionId) return;

    void apiRequest<Record<string, ReviewMarkerEntry>>(
      `/workspace/${buildSessionId}/review-markers`,
      {},
      'Failed to load review markers'
    ).then((serverMarkers) => {
      setReviewMarkers((local) => ({ ...local, ...serverMarkers }));
    }).catch(() => {
      // Non-fatal: local markers remain in use
    });
    // Review markers are loaded when the workspace session changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildSessionId]);

  useEffect(() => {
    if (!buildSessionId) {
      setPreviewHistory([]);
      setPreviewBaseSnapshotId(null);
      setPreviewDiffEnabled(false);
      return;
    }

    void loadPreviewHistory(buildSessionId);
    // Preview history is tied to the active build session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildSessionId]);

  useEffect(() => {
    if (previewHistory.length < 2) {
      setPreviewDiffEnabled(false);
      setPreviewBaseSnapshotId(null);
    } else if (!previewBaseSnapshotId) {
      setPreviewBaseSnapshotId(previewHistory[1]?.snapshotId || null);
    }
  }, [previewBaseSnapshotId, previewHistory]);

  useEffect(() => {
    if (!activeTab || !repo?.fullName) {
      setReviewStatus('needs-review');
      setReviewNote('');
      setReviewCommentDraft('');
      return;
    }

    const existingMarker = reviewMarkers[activeTab.path];
    if (existingMarker) {
      setReviewStatus(existingMarker.status === 'ready' ? 'approved' : existingMarker.status);
      setReviewNote(existingMarker.note);
      setReviewCommentDraft('');
      return;
    }

    setReviewStatus('needs-review');
    setReviewNote('');
    setReviewCommentDraft('');
  }, [activeTab, activeTabId, repo?.fullName, reviewMarkers]);

  useEffect(() => {
    compilationModeRef.current = compilationMode;
  }, [compilationMode]);

  useEffect(() => {
    buildSessionIdRef.current = buildSessionId;
  }, [buildSessionId]);

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

  useEffect(() => {
    previewEntryFileRef.current = previewEntryFile;
  }, [previewEntryFile]);

  useEffect(() => {
    compilerRuntimeRef.current = compilerRuntime;
  }, [compilerRuntime]);

  useEffect(() => {
    const testWindow = window as EditorTestWindow;
    if (!testWindow.__MRA_TEST__) return undefined;

    let animationFrameId = 0;
    const syncEditorReadiness = () => {
      testWindow.__mraIsActiveEditorReady = Boolean(
        editorRef.current?.getModel?.() && activeTabRef.current?.path && activeTabIdRef.current
      );
      animationFrameId = window.requestAnimationFrame(syncEditorReadiness);
    };

    testWindow.__mraSetActiveEditorValue = (value: string) => {
      const model = editorRef.current?.getModel?.();
      if (!model) {
        throw new Error('Editor model is not ready');
      }
      suppressEditorChangeRef.current = true;
      model.setValue(value);
      applyEditorValueChange(value, activeTabRef.current);
    };
    syncEditorReadiness();

    return () => {
      window.cancelAnimationFrame(animationFrameId);
      delete testWindow.__mraSetActiveEditorValue;
      delete testWindow.__mraIsActiveEditorReady;
    };
    // Test-only hook mirrors the current active editor through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, editorReady]);

  useEffect(() => {
    const testWindow = window as EditorTestWindow;
    if (!testWindow.__MRA_TEST__) return;

    testWindow.__mraCollaborationSnapshot = {
      count: collaborators.length,
      status: collaborationStatus,
      enabled: collaborationEnabled,
      teamCode: teamSession?.code || null,
      repoFullName: repo?.fullName || null,
      activePath: activeTab?.path || null,
      userLogin: userData?.login || null,
      editorReady,
      hasEditor: Boolean(editorRef.current),
      roomId: buildCollaborationRoomId(teamSession?.code, activeTab?.path),
      sessionActive: Boolean(collabSessionRef.current),
    };
  }, [
    activeTab?.path,
    collaborationEnabled,
    collaborationStatus,
    collaborators,
    editorReady,
    repo?.fullName,
    teamSession?.code,
    userData?.login,
  ]);

  useEffect(() => {
    const testWindow = window as EditorTestWindow;
    if (!testWindow.__MRA_TEST__) return;

    const collectFilePaths = (items: FileNode[]): string[] =>
      items.flatMap((item) => {
        const childPaths = folderContents[item.path] ? collectFilePaths(folderContents[item.path]) : [];
        return [item.path, ...childPaths];
      });

    testWindow.__mraWorkspaceSnapshot = {
      loading,
      repoFullName: repo?.fullName || null,
      filePaths: collectFilePaths(fileTree),
    };
  }, [fileTree, folderContents, loading, repo?.fullName]);

  const leaveCollaborationRoom = async (roomId: string | null = collabRoomIdRef.current) => {
    collabSessionRef.current?.destroy();
    collabSessionRef.current = null;
    if (!roomId) {
      collabRoomIdRef.current = null;
      setCollaborators([]);
      return;
    }

    collabRoomIdRef.current = null;
    setCollaborators([]);
  };

  useEffect(() => {
    if (!collaborationEnabled || !teamSession?.code || !repo || !activeTab || !userData || !editorReady || !editorRef.current) {
      void leaveCollaborationRoom();
      if (!collaborationEnabled) {
        setCollaborationStatus('');
      } else if (!teamSession?.code) {
        setCollaborationStatus(teamSessionBusy ? 'Generating invite code…' : 'Switch to team mode to start collaboration');
      }
      return;
    }

    const roomId = buildCollaborationRoomId(teamSession?.code, activeTab?.path);
    const model = editorRef.current.getModel?.();

    if (!roomId) {
      setCollaborationStatus('Team room unavailable');
      return;
    }

    if (!model) {
      setCollaborationStatus('Preparing team room…');
      const retryTimer = window.setTimeout(() => {
        setCollaborationRetryKey((key) => key + 1);
      }, 150);
      return () => window.clearTimeout(retryTimer);
    }

    collabSessionRef.current?.destroy();
    collabSessionRef.current = null;
    collabRoomIdRef.current = roomId;
    setCollaborators([]);

    const session = new MonacoYjsCollaborationSession({
      serverUrl: API_URL,
      roomId,
      editor: editorRef.current,
      model,
      initialContent: activeTab.content,
      user: {
        clientId: collabClientIdRef.current,
        login: userData.login,
        name: userData.name,
        avatarUrl: userData.avatar_url,
        color: getCollaborationColor(collabClientIdRef.current),
      },
      onStatus: setCollaborationStatus,
      onParticipantsChange: (participants) => {
        setCollaborators(participants);
        if (participants.length <= 1) return;
        setCollaborationStatus(`${participants.length} people in this file`);
      },
      onRemoteContent: (content) => {
        const latestTab = activeTabRef.current?.id === activeTab.id
          ? activeTabRef.current
          : activeTab;

        if (!latestTab || latestTab.content === content) return;

        applyRemoteEditorUpdate({
          activeTab: activeTabRef.current,
          content,
          editor: editorRef.current,
          setCollaborationStatus,
          suppressEditorChangeRef,
          tab: latestTab,
          updateTabContent,
        });
        void syncCollaborativePreview({
          apiUrl: API_URL,
          buildSessionId: buildSessionIdRef.current,
          compilationMode: compilationModeRef.current,
          enqueueRebuild,
          latestEditTokenRef,
          previewUrl: previewUrlRef.current,
          setSrcDocContent,
          tab: latestTab,
          value: content,
        });
      },
    });

    collabSessionRef.current = session;
    session.connect();

    return () => {
      if (collabSessionRef.current === session) {
        collabSessionRef.current = null;
      }
      session.destroy();
      collabRoomIdRef.current = null;
      setCollaborators([]);
    };
  // Collaboration setup is keyed to room identity; helpers read current data from refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [API_URL, collaborationEnabled, teamSession?.code, repo?.fullName, activeTabId, userData?.login, editorReady, collaborationRetryKey]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.profile-dropdown')) {
        setProfileDropdownOpen(false);
      }
      if (!target.closest('.repo-switcher')) {
        setShowRepoSwitcher(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const switchRepository = async (newRepo: RepositorySearchResult) => {
    const repoData: Repository = {
      owner: newRepo.owner.login,
      name: newRepo.name,
      fullName: newRepo.full_name,
      defaultBranch: newRepo.default_branch || 'main',
    };
    const repoKey = repoData.fullName;
    setShowRepoSwitcher(false);

    // Already active — nothing to do
    if (repoKey === repo?.fullName) return;

    // Already open in a background tab — just switch to it
    if (workspaceSnapshots.current.has(repoKey)) {
      saveCurrentSnapshot();
      restoreFromSnapshot(workspaceSnapshots.current.get(repoKey)!);
      setActiveRepoKey(repoKey);
      setSelectedRepo(repoData);
      return;
    }

    // New repo — snapshot current state and initialize the new workspace
    saveCurrentSnapshot();
    setOpenRepoKeys((prev) => (prev.includes(repoKey) ? prev : [...prev, repoKey]));
    setActiveRepoKey(repoKey);
    saveTeamSessionToStorage(null);
    setSelectedRepo(repoData);

    // Reset active workspace state
    setRepo(repoData);
    buildSessionIdRef.current = null;
    workspaceInitPromiseRef.current = null;
    buildInitPromiseRef.current = null;
    rebuildInFlightRef.current = false;
    queuedRebuildRef.current = null;
    activeTabIdRef.current = null;
    activeTabRef.current = null;
    previewUrlRef.current = null;
    previewEntryFileRef.current = null;
    setBuildSessionId(null);
    setTabs([]);
    setActiveTabId(null);
    setFileTree([]);
    setFolderContents({});
    setBuildResult(null);
    setBuildErrors([]);
    setPreviewUrl(null);
    setPreviewEntryFile(null);
    setPreviewHistory([]);
    setPreviewBaseSnapshotId(null);
    setPreviewDiffEnabled(false);
    setExpandedFolders(new Set());
    setRecentFiles([]);
    setSrcDocContent(null);
    setWorkspaceNotice(null);
    setStreamingBuildSessionId(null);
    setCompiling(false);
    setSaving(false);

    setLoading(true);
    setLoadingMessage('Initializing workspace...');
    try {
      const workspace = await initializeWorkspaceSession(repoData, { hydrateTree: true });
      if (!workspace?.sessionId) throw new Error('Failed to prepare workspace');
      if (!Array.isArray(workspace.tree) || workspace.tree.length === 0) {
        await fetchFileTree(repoData);
      } else {
        setLoading(false);
      }
      if (autoCompile) {
        setTimeout(() => void compileRepository(repoData), 100);
      }
    } catch (error) {
      setLoading(false);
      showNoticeFromError(error, 'Failed to open repository');
    }
  };

  const fetchFileTree = async (repoData: Repository, path: string = ''): Promise<FileNode[] | undefined> => {
    if (path) {
      setLoadingFolders(prev => new Set(prev).add(path));
    } else {
      setLoading(true);
    }
    
    try {
      const workspaceSessionId = buildSessionIdRef.current || (await initializeWorkspaceSession(repoData))?.sessionId;
      if (!workspaceSessionId) {
        throw new EditorApiError('Workspace session is not ready yet.');
      }

      const url = `${API_URL}/workspace/${workspaceSessionId}/tree${path ? `?path=${encodeURIComponent(path)}` : ''}`;

      const data = await requestJson<FileNode[]>(url, {
        credentials: 'include',
        headers: jsonHeaders(),
      }, 'Failed to fetch file tree');
      const files = Array.isArray(data) ? data : [];

      if (path === '') {
        setFileTree(files);
      } else {
        setFolderContents(prev => ({
          ...prev,
          [path]: files
        }));
      }
      setWorkspaceNotice(null);
      return files;
    } catch (error: unknown) {
      console.error('Error fetching file tree:', error);
      if (path === '') {
        showNoticeFromError(error, 'Error loading repository files', 'error', {
          actionLabel: 'Try again',
          action: () => void fetchFileTree(repoData, ''),
        });
      } else {
        // A folder that fails to list used to stay open and empty, which reads
        // as "this chapter has no files" rather than "the request failed".
        const folderName = path.split('/').filter(Boolean).pop() || path;
        showNoticeFromError(error, `Could not open the ${folderName} folder`, 'error', {
          actionLabel: 'Try again',
          action: () => void fetchFileTree(repoData, path),
        });
      }
      return undefined;
    } finally {
      if (path) {
        setLoadingFolders(prev => {
          const next = new Set(prev);
          next.delete(path);
          return next;
        });
      } else {
        setLoading(false);
      }
    }
  };

  const openFileInTab = async (path: string, line?: number) => {
    if (!repo) return;

    const existingTab = tabs.find(t => t.path === path);
    if (existingTab) {
      setActiveTabId(existingTab.id);
      if (line) {
        setTimeout(() => {
          editorRef.current?.revealLineInCenter(line);
          editorRef.current?.setPosition({ lineNumber: line, column: 1 });
        }, 50);
      }
      return;
    }

    setCompilationModeState('file');

    try {
      const workspaceSessionId = buildSessionIdRef.current || (await initializeWorkspaceSession(repo))?.sessionId;
      if (!workspaceSessionId) {
        throw new EditorApiError('Workspace session is not ready yet.');
      }

      const data = await apiRequest<{
        decoded_content?: string;
        sha: string;
      }>(
        `/workspace/${workspaceSessionId}/contents/${path}`,
        {},
        `Failed to open ${path}`
      );
      const content = data.decoded_content || '';

      const lang = getLanguageFromFilename(path);
      const newTab: Tab = {
        id: Date.now().toString(),
        path,
        name: path.split('/').pop() || '',
        content,
        originalContent: content,
        sha: data.sha,
        hasUnsavedChanges: false,
        language: lang
      };

      setTabs(prev => [...prev, newTab]);
      setActiveTabId(newTab.id);
      setRecentFiles(pushRecentFile(repo.fullName, { path, name: newTab.name }));
      // Opening a file clears stale notices, but not a build failure: the build
      // is still broken, and that notice is the way back to its explanation.
      setWorkspaceNotice((notice) => (notice?.actionType === 'retry-build' ? notice : null));
      if (line) {
        setTimeout(() => {
          editorRef.current?.revealLineInCenter(line);
          editorRef.current?.setPosition({ lineNumber: line, column: 1 });
        }, 150);
      }

      // GoLive: for HTML files, show instant srcDoc preview and switch to repo mode
      if (lang === 'html') {
        setCompilationModeState('repository');
        const baseHref = getPreviewBaseHref(previewUrl, API_URL);
        setSrcDocContent(prepareHtmlForSrcDoc(content, baseHref, path));
      } else if (autoCompile) {
        void compileCode(newTab.name, content);
      }
    } catch (error) {
      console.error('Error fetching file:', error);
      showNoticeFromError(error, `Failed to open ${path}`);
    }
  };

  /**
   * Inserts a PreTeXt snippet at the cursor, re-indented to match the current
   * line so the block lines up with its siblings.
   */
  const insertSnippet = (snippetId: string) => {
    const editor = editorRef.current;
    if (!editor) return;

    const snippet = PTX_SNIPPETS.find((entry) => entry.id === snippetId);
    if (!snippet) return;

    const selection = editor.getSelection();
    const model = editor.getModel();
    if (!selection || !model) return;

    const currentLine = model.getLineContent(selection.startLineNumber);
    const body = indentSnippet(withUniqueIds(snippet.body, model.getValue()), leadingWhitespace(currentLine));

    const range = new monacoRuntime.Range(
      selection.startLineNumber,
      selection.startColumn,
      selection.endLineNumber,
      selection.endColumn,
    );

    editor.executeEdits('snippet', [
      { range, text: body, forceMoveMarkers: true },
    ]);

    // Leave the cursor where the author types next, not after the block.
    const fill = firstFillPoint(body);
    const indentWidth = fill.line === 0 ? 0 : leadingWhitespace(currentLine).length;
    editor.setPosition({
      lineNumber: selection.startLineNumber + fill.line,
      column: (fill.line === 0 ? selection.startColumn : 1) + indentWidth + fill.column,
    });
    editor.focus();
  };

  /**
   * Every action the command palette can run.
   *
   * Built from the same handlers the toolbar uses, so the palette cannot drift
   * out of sync with what the buttons do. Commands that need context the user
   * does not currently have are listed but disabled, which keeps the palette a
   * complete index of the editor rather than a shifting subset.
   */
  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const commands: PaletteCommand[] = [
      {
        id: 'build.compile-repository',
        title: 'Compile Repository',
        group: 'Build',
        keywords: ['build', 'render', 'make'],
        enabled: !compiling,
        run: () => { void compileRepository(); },
      },
      {
        id: 'build.compile-section',
        title: 'Compile Current Section',
        group: 'Build',
        keywords: ['build', 'partial'],
        enabled: !compiling && !!activeSectionXmlIdRef.current,
        run: () => { void compileSectionById(); },
      },
      {
        id: 'file.save-review',
        title: 'Review and Save Changes',
        group: 'File',
        keywords: ['commit', 'stage', 'push'],
        run: () => openSaveReview(),
      },
      {
        id: 'layout.toggle-split',
        title: 'Toggle Split View',
        group: 'Layout',
        hint: 'Ctrl+\\',
        keywords: ['preview', 'pane'],
        run: () => toggleSplitView(),
      },
      {
        id: 'layout.toggle-sidebar',
        title: 'Toggle Sidebar',
        group: 'Layout',
        keywords: ['explorer', 'panel'],
        run: () => setSidebarOpen((open) => !open),
      },
    ];

    const panes: Array<{ id: typeof activityBarTab; label: string }> = [
      { id: 'explorer', label: 'Explorer' },
      { id: 'search', label: 'Search' },
      { id: 'git', label: 'Save to GitHub' },
      { id: 'problems', label: 'Problems' },
      { id: 'import', label: 'Import PDF / LaTeX' },
      { id: 'history', label: 'History' },
    ];
    for (const pane of panes) {
      commands.push({
        id: `view.${pane.id}`,
        title: `Show ${pane.label}`,
        group: 'View',
        keywords: ['panel', 'sidebar', 'open'],
        run: () => {
          setActivityBarTab(pane.id);
          setSidebarOpen(true);
        },
      });
    }

    for (const snippet of PTX_SNIPPETS) {
      commands.push({
        id: `snippet.${snippet.id}`,
        title: `Insert ${snippet.title}`,
        group: 'Snippet',
        hint: snippet.description,
        keywords: snippet.keywords,
        enabled: !!activeTab,
        run: () => insertSnippet(snippet.id),
      });
    }

    return commands;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compiling, activeTab, activityBarTab]);

  const handleInsertImportedText = (text: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    // Use monaco runtime's Range class to construct the insertion target
    const range = new monacoRuntime.Range(
      selection.startLineNumber,
      selection.startColumn,
      selection.endLineNumber,
      selection.endColumn
    );

    const id = { major: 1, minor: 1 };
    const op = { identifier: id, range, text, forceMoveMarkers: true };
    editor.executeEdits('importer', [op]);
    editor.focus();
  };

  const handleCreateImportedFile = async (filePath: string, content: string) => {
    if (!repo) return;

    const workspaceSessionId = buildSessionIdRef.current || (await initializeWorkspaceSession(repo))?.sessionId;
    if (!workspaceSessionId) {
      throw new Error('Workspace session is not ready.');
    }

    await apiRequest(
      `/workspace/${workspaceSessionId}/contents/${filePath}`,
      {
        method: 'PUT',
        body: JSON.stringify({ content }),
      },
      `Failed to create file: ${filePath}`
    );

    // Refresh file tree
    await fetchFileTree(repo);

    // Open file in active tab
    await openFileInTab(filePath);

    // Switch sidebar pane focus to explorer tab
    setActivityBarTab('explorer');
    setSidebarOpen(true);

    setWorkspaceNotice({
      tone: 'success',
      title: `File ${filePath.split('/').pop()} created`,
      advice: 'You can now edit the imported PreTeXt XML content.',
    });
  };

  const removeTab = (tabId: string) => {
    const tabIndex = tabs.findIndex(t => t.id === tabId);
    const newTabs = tabs.filter(t => t.id !== tabId);
    setTabs(newTabs);

    if (activeTabId === tabId) {
      if (newTabs.length > 0) {
        const newActiveIndex = Math.min(tabIndex, newTabs.length - 1);
        setActiveTabId(newTabs[newActiveIndex].id);
      } else {
        setActiveTabId(null);
      }
    }
  };

  const closeTab = (tabId: string) => {
    const tab = tabs.find(t => t.id === tabId);

    if (tab?.hasUnsavedChanges) {
      confirm({
        title: `Discard changes to ${tab.name}?`,
        message: 'This file has edits that were never saved. Closing it loses them; there is no undo.',
        confirmLabel: 'Discard and close',
        tone: 'danger',
        onConfirm: () => removeTab(tabId),
      });
      return;
    }

    removeTab(tabId);
  };

  const closeAllTabs = () => {
    const dirtyCount = tabs.filter(t => t.hasUnsavedChanges).length;
    if (dirtyCount > 0) {
      confirm({
        title: 'Close all tabs?',
        message: `${describeUnsaved(tabs.filter(t => t.hasUnsavedChanges))} Closing every tab discards ${dirtyCount === 1 ? 'it' : 'them'}.`,
        confirmLabel: 'Close and discard',
        tone: 'danger',
        onConfirm: () => {
          setTabs([]);
          setActiveTabId(null);
        },
      });
      return;
    }
    setTabs([]);
    setActiveTabId(null);
  };

  const closeOtherTabs = (tabId: string) => {
    const tabToKeep = tabs.find(t => t.id === tabId);
    if (!tabToKeep) return;

    const others = tabs.filter(t => t.id !== tabId);
    const dirtyOthers = others.filter(t => t.hasUnsavedChanges);

    const keepOnly = () => {
      setTabs([tabToKeep]);
      setActiveTabId(tabId);
    };

    if (dirtyOthers.length > 0) {
      confirm({
        title: 'Close the other tabs?',
        message: `${describeUnsaved(dirtyOthers)} Only ${tabToKeep.name} will stay open.`,
        confirmLabel: 'Close and discard',
        tone: 'danger',
        onConfirm: keepOnly,
      });
      return;
    }

    keepOnly();
  };

  const updateTabContent = (tabId: string, content: string) => {
    setTabs(prev => prev.map(tab => 
      tab.id === tabId 
        ? { ...tab, content, hasUnsavedChanges: content !== tab.originalContent }
        : tab
    ));
  };

  const persistReviewMarkersToBackend = (markers: Record<string, ReviewMarkerEntry>) => {
    const sessionId = buildSessionIdRef.current;
    if (!sessionId) return;
    void apiRequest(`/workspace/${sessionId}/review-markers`, {
      method: 'PUT',
      body: JSON.stringify(markers),
    }, 'Failed to save review markers').catch(() => {});
  };

  const buildReviewAuthor = () => userData?.name || userData?.login || 'Reviewer';

  const saveReviewMarkersState = (nextMarkers: Record<string, ReviewMarkerEntry>) => {
    setReviewMarkers(nextMarkers);
    persistReviewMarkersToBackend(nextMarkers);
  };

  const saveReviewMarker = () => {
    if (!repo?.fullName || !activeTab) return;

    const nextMarkers = upsertReviewMarker(repo.fullName, {
      path: activeTab.path,
      status: reviewStatus,
      note: reviewNote.trim(),
      threads: reviewMarkers[activeTab.path]?.threads || [],
    });
    saveReviewMarkersState(nextMarkers);
    setWorkspaceNotice({
      tone: 'success',
      title: `${activeTab.name} marked as ${getReviewMarkerLabel(reviewStatus).toLowerCase()}`,
      advice: reviewNote.trim() ? 'Review note saved for this file.' : 'Status saved for this file.',
    });
  };

  const addReviewComment = () => {
    if (!repo?.fullName || !activeTab || !selectedReviewLine || !reviewCommentDraft.trim()) return;

    const currentEntry = reviewMarkers[activeTab.path];
    const author = buildReviewAuthor();
    const comment: ReviewCommentEntry = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      author,
      message: reviewCommentDraft.trim(),
      createdAt: new Date().toISOString(),
    };

    const existingThreads = currentEntry?.threads || [];
    const matchingThread = existingThreads.find((thread) => thread.lineNumber === selectedReviewLine && thread.status === 'open');
    const nextThreads = matchingThread
      ? existingThreads.map((thread) =>
          thread.id === matchingThread.id
            ? {
                ...thread,
                comments: [...thread.comments, comment],
                updatedAt: comment.createdAt,
              }
            : thread
        )
      : [
          ...existingThreads,
          {
            id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
            lineNumber: selectedReviewLine,
            status: 'open' as const,
            comments: [comment],
            updatedAt: comment.createdAt,
          },
        ];

    const nextMarkers = upsertReviewMarker(repo.fullName, {
      path: activeTab.path,
      status: currentEntry?.status || reviewStatus,
      note: currentEntry?.note || reviewNote.trim(),
      threads: nextThreads,
    });
    saveReviewMarkersState(nextMarkers);
    setReviewCommentDraft('');
    setWorkspaceNotice({
      tone: 'success',
      title: `Comment added on line ${selectedReviewLine}`,
      advice: 'The review thread is now attached to this file and will stay with the workspace.',
    });
  };

  const updateReviewThreadState = (threadId: string, status: 'open' | 'resolved') => {
    if (!repo?.fullName || !activeTab) return;
    const currentEntry = reviewMarkers[activeTab.path];
    if (!currentEntry) return;

    const nextMarkers = upsertReviewMarker(repo.fullName, {
      path: activeTab.path,
      status: currentEntry.status,
      note: currentEntry.note,
      threads: (currentEntry.threads || []).map((thread) =>
        thread.id === threadId
          ? {
              ...thread,
              status,
              updatedAt: new Date().toISOString(),
            }
          : thread
      ),
    });
    saveReviewMarkersState(nextMarkers);
  };

  const jumpToRelatedPreview = async () => {
    const sessionId = buildSessionIdRef.current || await ensureBuildSession({ quiet: true, statusMessage: 'Preparing preview…' });
    if (!sessionId) {
      showNoticeFromError(
        new EditorApiError('Preview session is not ready yet.'),
        'Preview session is not ready yet',
        'info',
        { actionLabel: 'Build again', actionType: 'retry-build' }
      );
      return;
    }

    const nextTarget = resolvePreviewTarget({
      activeFilePath: activeTab?.path,
      previewEntryFile: previewEntryFileRef.current,
      artifacts: buildResult?.artifacts || [],
    });

    if (!nextTarget) {
      setWorkspaceNotice({
        tone: 'info',
        title: 'No related preview page was found for this source file.',
        advice: 'Build the repository once, then try again from a chapter or HTML source file.',
        actionLabel: 'Build again',
        actionType: 'retry-build',
      });
      return;
    }

    setSrcDocContent(null);
    setPreviewEntryFile(nextTarget);
    setPreviewUrl(buildPreviewHref(API_URL, sessionId, nextTarget));
    setCompilationModeState('repository');
    setWorkspaceNotice({
      tone: 'info',
      title: `Opened the related preview page for ${activeTab?.name || nextTarget}.`,
      advice: nextTarget,
    });
  };

  const setPreviewFromEntry = (sessionId: string, entryFile?: string | null) => {
    const resolvedEntry = entryFile || previewEntryFileRef.current;
    if (!resolvedEntry) return;
    const nextPreviewUrl = buildPreviewHref(API_URL, sessionId, resolvedEntry);

    previewEntryFileRef.current = resolvedEntry;
    previewUrlRef.current = nextPreviewUrl;
    setPreviewEntryFile(resolvedEntry);
    setPreviewUrl(nextPreviewUrl);
    setPreviewFrameKey((current) => current + 1);
    setCompiledOutput('');
  };

  // A successful build is the moment the compiled pages exist, so that is when
  // the accessibility check is worth running: the badge fills in on its own and
  // the author hears about problems without opening a panel to look for them.
  useEffect(() => {
    const sid = buildSessionId;
    if (!sid || !buildResult?.success) return;
    if (a11yCheckedSessionRef.current === sid) return;
    a11yCheckedSessionRef.current = sid;

    void (async () => {
      try {
        const response = await fetch(`${API_URL}/build/a11y/${sid}`, { credentials: 'include' });
        if (!response.ok) return;
        const report = (await response.json()) as {
          findings?: Array<{ severity: 'error' | 'warning' }>;
          pagesAudited?: number;
        };
        const findings = report.findings ?? [];
        const errors = findings.filter((finding) => finding.severity === 'error').length;
        const warnings = findings.filter((finding) => finding.severity === 'warning').length;
        setA11ySummary({ errors, warnings, pages: report.pagesAudited ?? 0 });

        if (errors > 0) {
          setWorkspaceNotice({
            tone: 'info',
            title: `The built book has ${errors} accessibility problem${errors === 1 ? '' : 's'}`,
            advice: 'Each one is traced to the source line that causes it, in the Accessibility panel.',
            actionLabel: 'Show them',
            action: () => {
              setActivityBarTab('a11y');
              setSidebarOpen(true);
            },
          });
        }
      } catch {
        // The check is advisory: a build that succeeded stays a success.
      }
    })();
  }, [buildSessionId, buildResult?.success, API_URL, setSidebarOpen]);

  const applyBuildResponse = (data: BuildResponse, options: { quiet?: boolean } = {}) => {
    // Any explanation was of the build this result replaces.
    resetBuildExplanation();
    const nextSessionId = data.sessionId || buildSessionId || null;
    const entryFile = data.entryFile || data.artifacts?.find((a) => a.type === '.html')?.path || null;

    if (nextSessionId) {
      buildSessionIdRef.current = nextSessionId;
      setBuildSessionId(nextSessionId);
    }
    setBuildResult(data);
    setRepoCompilationResult({
      success: data.success,
      output: data.stdout || data.stderr || '',
      projectType: data.buildType,
      fileCount: data.artifacts?.length || 0
    });

    if (!data.success) {
      // Parse build errors and surface them as inline Monaco markers
      const parsed = parseBuildErrors(
        data.stdout || '',
        data.stderr || '',
        tabs.map((t) => t.path),
      );
      setBuildErrors(
        parsed.map((e) => ({
          ...e,
          fileName: e.filePath.split('/').pop() ?? e.filePath,
        })),
      );

      setWorkspaceNotice({
        tone: 'error',
        title: data.error || 'Build failed',
        advice: data.advice || 'Review the latest source change and retry the build.',
        details: data.details || data.stderr || data.stdout || '',
        actionLabel: 'Build again',
        actionType: 'retry-build',
      });
      if (!options.quiet) {
        setPreviewUrl(null);
        setPreviewDiffEnabled(false);
        setCompiledOutput(`
          <div style="background: #1e1e1e; color: #f44336; padding: 20px; font-family: monospace;">
            <h3>Build Failed</h3>
            <pre>${data.stderr || data.stdout || 'Unknown error'}</pre>
            ${data.command ? `<p>Command: ${data.command}</p>` : ''}
          </div>
        `);
      }
      return false;
    }

    setBuildErrors([]);

    if (entryFile && nextSessionId) {
      setPreviewFromEntry(nextSessionId, entryFile);
      void loadPreviewHistory(nextSessionId, true);
      setWorkspaceNotice(null);
      return true;
    }

    if (!options.quiet) {
      setPreviewUrl(null);
      setCompiledOutput(`
        <div style="background: #1e1e1e; color: #4caf50; padding: 20px; font-family: monospace;">
          <h3>Build Output</h3>
          <pre>${data.stdout || 'Build completed'}</pre>
          <p>Build Type: ${data.buildType || 'unknown'}</p>
        </div>
      `);
    }

    return true;
  };

  const initializeBuildSession = async (
    repoData: Repository | null = repo,
    options: { quiet?: boolean; statusMessage?: string; xmlId?: string | null } = {}
  ): Promise<string | null> => {
    if (!repoData) return null;

    setCompiling(true);
    setCompilationModeState('repository');

    try {
      const workspaceSessionId = buildSessionIdRef.current || (await initializeWorkspaceSession(repoData))?.sessionId;
      const data = await apiRequest<BuildResponse>('/build/init', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: workspaceSessionId,
          owner: repoData.owner,
          repo: repoData.name,
          defaultBranch: repoData.defaultBranch,
          preferSeed: options.quiet === true,
          ...(options.xmlId ? { xmlId: options.xmlId } : {}),
        })
      }, 'Build initialization failed');

      // Another build is already running for this repo — wait for it, but let
      // the author stop the loop and see how long it has been going on.
      if ((data as { buildInProgress?: boolean }).buildInProgress) {
        buildWaitAttemptRef.current += 1;
        const attempt = buildWaitAttemptRef.current;
        if (buildWaitTimerRef.current !== null) {
          window.clearTimeout(buildWaitTimerRef.current);
        }
        setWorkspaceNotice({
          tone: 'info',
          title: 'A build is already running for this repository',
          advice: `Checking again in 20 seconds (check ${attempt}). You do not need to do anything, and you can keep editing.`,
          actionLabel: 'Stop checking',
          action: () => {
            if (buildWaitTimerRef.current !== null) {
              window.clearTimeout(buildWaitTimerRef.current);
              buildWaitTimerRef.current = null;
            }
            setWorkspaceNotice({
              tone: 'info',
              title: 'Stopped checking for the running build',
              advice: 'Press Build Preview when you want to start a new build.',
            });
          },
        });
        buildWaitTimerRef.current = window.setTimeout(() => {
          buildWaitTimerRef.current = null;
          void initializeBuildSession(repoData, options);
        }, 20000);
        return workspaceSessionId || null;
      }

      // Fresh Docker build kicked off in background — open log stream
      if ((data as { building?: boolean }).building) {
        const sid = data.sessionId || workspaceSessionId;
        if (sid) {
          buildSessionIdRef.current = sid;
          setBuildSessionId(sid);
          setStreamingBuildKey((key) => key + 1);
          setBuildLogReplay(false);
          setStreamingBuildSessionId(sid);
        }
        return sid || null;
      }

      applyBuildResponse(data, { quiet: options.quiet });
      return data.sessionId || null;
    } catch (error) {
      console.error('Repository compilation error:', error);
      if (!options.quiet) {
        const formatted = formatEditorError(error, 'Build failed');
        setWorkspaceNotice({
          tone: 'error',
          title: formatted.title,
          advice: formatted.advice,
          details: formatted.details,
          actionLabel: 'Build again',
          actionType: 'retry-build',
        });
        setCompiledOutput(`
          <div style="background: #1e1e1e; color: #f44336; padding: 20px;">
            <h1>Build Failed</h1>
            <pre>${formatted.title}</pre>
          </div>
        `);
      }
      return null;
    } finally {
      setCompiling(false);
    }
  };

  const ensureBuildSession = async (options: { quiet?: boolean; statusMessage?: string } = {}) => {
    if (buildSessionIdRef.current && (previewUrlRef.current || previewEntryFileRef.current || buildResult?.success)) {
      return buildSessionIdRef.current;
    }

    if (buildInitPromiseRef.current) {
      return buildInitPromiseRef.current;
    }

    const initPromise = initializeBuildSession(repo, { quiet: true, ...options });
    buildInitPromiseRef.current = initPromise.finally(() => {
      buildInitPromiseRef.current = null;
    });
    return buildInitPromiseRef.current;
  };

  // Extract the first xml:id from the active PTX/XML file — used for per-section builds.
  // Deferred: scanning the whole buffer for xml:id on every keystroke was part
  // of the typing cost, and a section id does not need to be known mid-word.
  const deferredActiveContent = useDeferredValue(activeTab?.content ?? '');
  const activeSectionXmlId = useMemo<string | null>(() => {
    if (!activeTab) return null;
    const ext = activeTab.path.split('.').pop()?.toLowerCase();
    if (ext !== 'xml' && ext !== 'ptx') return null;
    const m = /xml:id="([a-zA-Z0-9_-]+)"/.exec(deferredActiveContent);
    return m?.[1] ?? null;
  // Recompute when the tab or its deferred content changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeTab?.path, deferredActiveContent]);

  // Keep ref in sync so runQueuedRebuild (a closure) can read the latest value
  useEffect(() => {
    activeSectionXmlIdRef.current = activeSectionXmlId;
  }, [activeSectionXmlId]);

  // Follow the cursor: the server builds the section being edited first, then the
  // whole book. Off by default because it starts and stops builds on its own.
  const [followCursor, setFollowCursor] = useState<boolean>(
    () => typeof localStorage !== 'undefined' && localStorage.getItem('proofdesk.followCursor') === 'true',
  );
  const toggleFollowCursor = () => {
    setFollowCursor((current) => {
      const next = !current;
      try {
        localStorage.setItem('proofdesk.followCursor', String(next));
      } catch {
        /* storage unavailable; the choice lasts for this visit */
      }
      return next;
    });
  };
  const sectionFollow = useSectionFollow({
    apiUrl: API_URL,
    sessionId: buildSessionId,
    enabled: followCursor && compilerRuntime === 'docker',
    // An edit rebuild or explicit build owns the output folder while it runs.
    idle: !compiling,
    filePath: activeTab && isPreTeXtFile(activeTab.name) ? activeTab.path : null,
    line: selectedReviewLine ?? 1,
  });

  // When a background build finishes, show it: the preview frame would otherwise
  // keep the page it loaded before the build started.
  const previousFollowPhase = useRef(sectionFollow.phase);
  useEffect(() => {
    if (previousFollowPhase.current !== 'idle' && sectionFollow.phase === 'idle') {
      setPreviewFrameKey((current) => current + 1);
    } else if (previousFollowPhase.current === 'section' && sectionFollow.phase === 'book') {
      // The section is ready to read while the rest of the book still builds.
      setPreviewFrameKey((current) => current + 1);
    }
    previousFollowPhase.current = sectionFollow.phase;
  }, [sectionFollow.phase]);

  const handleCompilerRuntimeChange = async (runtime: 'docker' | 'wasm') => {
    setCompilerRuntime(runtime);
    if (runtime === 'docker') {
      const activeTab = tabs.find(t => t.id === activeTabId);
      if (activeTab && (activeTab.path.endsWith('.xml') || activeTab.path.endsWith('.ptx'))) {
        setSrcDocContent(null);
        void compileRepository();
      }
    } else {
      // Switch to WASM
      const activeTab = tabs.find(t => t.id === activeTabId);
      if (activeTab && (activeTab.path.endsWith('.xml') || activeTab.path.endsWith('.ptx'))) {
        setCompiling(true);
        try {
          const html = await renderDraft(activeTab.path, activeTab.content, tabs);
          setSrcDocContent(html);
        } catch (err) {
          // Without this the pane kept the previous page and the author had no
          // way to tell that the new engine had rejected the file.
          console.error('[WASM] Switch compile failed:', err);
          reportDraftError(err, activeTab.content, 'The in-browser renderer stopped on this file');
        } finally {
          setCompiling(false);
        }
      }
    }
  };


  const compileRepository = async (repoData: Repository | null = repo) => {
    setSrcDocContent(null);

    const isPretextXmlFile = (filePath: string) => filePath.endsWith('.xml') || filePath.endsWith('.ptx');
    if (compilerRuntime === 'wasm') {
      const activeTab = tabs.find(t => t.id === activeTabId);
      if (activeTab && isPretextXmlFile(activeTab.path)) {
        setCompiling(true);
        try {
          const html = await renderDraft(activeTab.path, activeTab.content, tabs);
          setSrcDocContent(html);
          setCompilationModeState('repository');
        } catch (err) {
          console.error('[WASM] Compilation failed:', err);
          reportDraftError(err, activeTab.content, 'The in-browser renderer stopped on this file');
        } finally {
          setCompiling(false);
        }
        return;
      }
    }

    await initializeBuildSession(repoData);
  };

  const compileSectionById = async () => {
    if (!activeSectionXmlId) return;
    setSrcDocContent(null);
    await initializeBuildSession(repo, { xmlId: activeSectionXmlId });
  };

  const handleExportZip = () => {
    const sessionId = buildSessionIdRef.current;
    if (!sessionId) return;
    const a = document.createElement('a');
    a.href = `${API_URL}/build/export/${sessionId}`;
    a.download = repo ? `${repo.name}-proofdesk.zip` : 'proofdesk-export.zip';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const saveFile = async (tab: Tab | undefined = activeTab) => {
    if (!tab || !tab.hasUnsavedChanges || !repo) return false;
    
    setSaving(true);
    try {
      const workspaceSessionId = buildSessionIdRef.current || (await initializeWorkspaceSession(repo))?.sessionId;
      if (!workspaceSessionId) {
        throw new EditorApiError('Workspace session is not ready yet.');
      }

      const data = await apiRequest<{ content: { sha: string } }>(
        `/workspace/${workspaceSessionId}/contents/${tab.path}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            content: tab.content,
          })
        },
        `Failed to save ${tab.name}`
      );
      setTabs(prev => prev.map(t =>
        t.id === tab.id
          ? { ...t, originalContent: tab.content, hasUnsavedChanges: false, sha: data.content.sha }
          : t
      ));
      
      console.log(`Saved ${tab.name} successfully`);
      setWorkspaceNotice({
        tone: 'success',
        title: `${tab.name} saved successfully`,
        advice: 'The workspace copy is updated and ready for review, diff, or commit.',
      });
      
      if (buildSessionId && compilationMode === 'repository') {
        setTimeout(() => {
          void compileRepository();
        }, 1000);
      }
      return true;
    } catch (error) {
      console.error('Error saving file:', error);
      showNoticeFromError(error, `Failed to save ${tab.name}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveAllFiles = async (tabsToSave: Tab[] = unsavedTabs) => {
    for (const tab of tabsToSave) {
      const didSave = await saveFile(tab);
      if (!didSave) {
        return false;
      }
    }
    return true;
  };

  const openSaveReview = () => {
    if (unsavedTabs.length === 0) return;
    setPendingSaveChanges(summarizeUnsavedTabs(tabs));
    setSaveReviewOpen(true);
  };

  openSaveReviewRef.current = openSaveReview;

  const compileCode = async (filename: string = 'untitled', content: string | undefined = activeTab?.content) => {
    if (compilationMode !== 'file' || !content) return;
    
    setCompiling(true);
    try {
      const data = await apiRequest<{ preview?: string; output?: string }>('/compile', {
        method: 'POST',
        body: JSON.stringify({
          filename: filename || activeTab?.name || 'untitled',
          content: content
        })
      }, `Failed to compile ${filename}`);

      setCompiledOutput(data.preview || data.output || '');
      setWorkspaceNotice(null);
    } catch (error) {
      console.error('Compilation error:', error instanceof Error ? error.message : error);
      showNoticeFromError(error, `Failed to compile ${filename}`);
      setCompiledOutput('Error compiling code');
    } finally {
      setCompiling(false);
    }
  };

  const toggleFolder = async (path: string) => {
    const newExpanded = new Set(expandedFolders);
    
    if (newExpanded.has(path)) {
      newExpanded.delete(path);
      setExpandedFolders(newExpanded);
    } else {
      newExpanded.add(path);
      setExpandedFolders(newExpanded);
      
      if (repo && !folderContents[path] && !loadingFolders.has(path)) {
        await fetchFileTree(repo, path);
      }
    }
  };

  const runQueuedRebuild = async () => {
    if (rebuildInFlightRef.current) return;

    const next = queuedRebuildRef.current;
    if (!next) return;

    queuedRebuildRef.current = null;
    rebuildInFlightRef.current = true;
    setCompiling(true);
      try {
        if (compilerRuntime === 'wasm' && (next.filePath.endsWith('.xml') || next.filePath.endsWith('.ptx'))) {
          const html = await renderDraft(next.filePath, next.value, tabs);
          setSrcDocContent(html);
          setLastSavedAt(new Date());
          rebuildInFlightRef.current = false;
          setCompiling(false);
          if (queuedRebuildRef.current) {
            void runQueuedRebuild();
        }
        return;
      }

      const sessionId = buildSessionIdRef.current || await ensureBuildSession({ quiet: true, statusMessage: 'Preparing preview…' });
      if (!sessionId) {
        return;
      }

      const data = await apiRequest<BuildResponse>('/build/update', {
        method: 'POST',
        body: JSON.stringify({
          sessionId,
          filePath: next.filePath,
          content: next.value,
          sectionXmlId: next.sectionXmlId,
        })
      }, 'Rebuild failed');
      const isLatestEdit = next.editToken === latestEditTokenRef.current;
      const applied = applyBuildResponse(data, { quiet: !isLatestEdit && next.clearDraftOnSuccess });

      if (!applied) {
        return;
      }

      setLastSavedAt(new Date());

      if (next.clearDraftOnSuccess && isLatestEdit) {
        setSrcDocContent(null);
      }
    } catch (error) {
      console.error('Live rebuild error:', error);
      showNoticeFromError(error, 'Rebuild failed');
    } finally {
      rebuildInFlightRef.current = false;
      setCompiling(false);
      if (queuedRebuildRef.current) {
        void runQueuedRebuild();
      }
    }
  };

  const enqueueRebuild = (
    filePath: string,
    value: string,
    options: { editToken: number; clearDraftOnSuccess: boolean; sectionXmlId?: string | null }
  ) => {
    queuedRebuildRef.current = {
      filePath,
      value,
      editToken: options.editToken,
      clearDraftOnSuccess: options.clearDraftOnSuccess,
      sectionXmlId: options.sectionXmlId ?? null,
    };

    if (rebuildInFlightRef.current) {
      return;
    }

    void runQueuedRebuild();
  };

  const applyEditorValueChange = (value: string, currentTabOverride?: Tab | null) => {
    const resolvedTabId = activeTabIdRef.current || activeTabId;
    if (!resolvedTabId) return;
    const currentTab = currentTabOverride || activeTabRef.current || activeTab;
    if (!currentTab) return;
    const currentCompilationMode = compilationModeRef.current;

    updateTabContent(resolvedTabId, value);

    const editToken = Date.now();
    latestEditTokenRef.current = editToken;
    const lastDotIndex = currentTab.path.lastIndexOf('.');
    const currentExt = lastDotIndex >= 0 ? currentTab.path.slice(lastDotIndex).toLowerCase() : '';

    // HTML files render instantly in the preview pane.
    if (currentExt === '.html' || currentExt === '.htm') {
      if (livePreviewTimerRef.current !== null) {
        window.clearTimeout(livePreviewTimerRef.current);
      }
      livePreviewTimerRef.current = window.setTimeout(() => {
        const baseHref = getPreviewBaseHref(previewUrlRef.current, API_URL);
        setSrcDocContent(prepareHtmlForSrcDoc(value, baseHref, currentTab.path));
      }, 300);
      return;
    }

    if (currentCompilationMode !== 'repository') return;

    if (rebuildTimer.current !== null) {
      window.clearTimeout(rebuildTimer.current);
    }

    const currentCompilerRuntime = compilerRuntimeRef.current;
    const shouldUseShortDebounce = currentCompilerRuntime === 'wasm' && isPreTeXtFile(currentTab.name);
    rebuildTimer.current = window.setTimeout(() => {
      enqueueRebuild(currentTab.path, value, {
        editToken,
        clearDraftOnSuccess: false,
        sectionXmlId: isPreTeXtFile(currentTab.name) ? activeSectionXmlIdRef.current : null,
      });
    }, shouldUseShortDebounce ? 300 : 2000);
  };

  const handleEditorChange = (value: string | undefined) => {
    if (value === undefined) return;

    if (suppressEditorChangeRef.current) {
      suppressEditorChangeRef.current = false;
      return;
    }

    applyEditorValueChange(value);
  };

  handleEditorChangeRef.current = handleEditorChange;

  if (workspaceInitError) {
    return (
      <div className="h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center px-4">
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-7 text-center shadow-xl dark:border-rose-900/60 dark:bg-zinc-900"
        >
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 dark:bg-rose-950/40">
            <AlertCircle className="h-6 w-6 text-rose-600 dark:text-rose-400" aria-hidden="true" />
          </div>
          <h2 className="text-lg font-black tracking-tight text-zinc-900 dark:text-zinc-50">
            {workspaceInitError.title}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
            {workspaceInitError.advice}
          </p>
          {workspaceInitError.details && (
            <details className="mt-3 text-left">
              <summary className="cursor-pointer text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                Show details
              </summary>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-950 p-3 text-[11px] leading-5 text-zinc-200">
                {workspaceInitError.details}
              </pre>
            </details>
          )}

          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            {workspaceInitError.canSignIn ? (
              <button
                onClick={() => {
                  onLogout();
                  navigate('/');
                }}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
              >
                Sign in again
              </button>
            ) : (
              <button
                onClick={() => {
                  setWorkspaceInitError(null);
                  setLoading(true);
                  setLoadingMessage('Retrying…');
                  setInitAttempt((attempt) => attempt + 1);
                }}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700"
              >
                Try again
              </button>
            )}
            <button
              onClick={() => navigate('/repo-input')}
              className="rounded-lg border border-zinc-200 px-4 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Choose another repository
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading && !activeTabId) {
    return (
      <div className="h-screen bg-zinc-50 dark:bg-zinc-950 flex items-center justify-center">
        <div className="flex flex-col items-center gap-6 max-w-sm text-center animate-in fade-in zoom-in-95 duration-700">
          <div className="relative">
            <div className="w-16 h-16 border-4 border-zinc-200 border-t-indigo-600 rounded-full animate-spin shadow-lg" />
            <div className="absolute inset-0 flex items-center justify-center">
              <FolderTree className="w-6 h-6 text-indigo-600 animate-pulse" />
            </div>
          </div>
          <div>
            <h2 className="text-xl font-black text-zinc-900 dark:text-zinc-50 tracking-tight mb-2 uppercase">Setting Up Workspace</h2>
            <p className="text-sm font-medium text-zinc-500 dark:text-zinc-400 leading-relaxed italic">{loadingMessage}</p>
            {/* An honest indeterminate bar: the old one sat at 40% forever,
                which is why authors decided the page had hung. */}
            <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-500">
              The first build of a repository can take a few minutes. You can leave this tab open.
            </p>
          </div>
          <div className="w-48 h-1 bg-zinc-100 dark:bg-zinc-800 rounded-full overflow-hidden">
            <div className="h-full w-full bg-indigo-600 animate-loading" />
          </div>
          <button
            onClick={() => navigate('/repo-input')}
            className="text-xs font-bold text-zinc-500 underline-offset-2 hover:text-zinc-900 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Cancel and pick a different repository
          </button>
        </div>
      </div>
    );
  }

  // Export used to be enabled as soon as a session existed, so the author could
  // click it before anything had been built and get an empty archive.
  const hasExportableOutput = Boolean(
    buildSessionId && (previewUrl || previewEntryFile || buildResult?.success),
  );

  const sidebarPanelWidth = isCompactViewport
    ? 'min(300px, calc(100vw - 3.5rem))'
    : `${sidebarWidth}px`;

  return (
    <div className="h-screen bg-zinc-50 dark:bg-zinc-950 flex flex-col overflow-hidden selection:bg-indigo-100 selection:text-indigo-900">
      <OnboardingTour />
      <EditorTopBar
        repo={repo}
        userRepos={userRepos}
        userData={userData}
        showRepoSwitcher={showRepoSwitcher}
        setShowRepoSwitcher={setShowRepoSwitcher}
        fetchUserRepos={fetchUserRepos}
        switchRepository={switchRepository}
        sidebarOpen={sidebarOpen}
        setSidebarOpen={setSidebarOpen}
        openSaveReview={openSaveReview}
        saving={saving}
        unsavedCount={unsavedTabs.length}
        compileRepository={() => compileRepository()}
        compiling={compiling}
        collaborationEnabled={collaborationEnabled}
        switchToSoloMode={switchToSoloMode}
        switchToTeamMode={switchToTeamMode}
        teamSessionBusy={teamSessionBusy}
        teamSession={teamSession}
        copyTeamInviteCode={copyTeamInviteCode}
        createTeamSession={createTeamSession}
        teamSessionNotice={teamSessionNotice}
        onExportZip={handleExportZip}
        canExport={hasExportableOutput}
        onExportPdf={handleExportPdf}
        pdfBuilding={pdfBuilding}
        canExportPdf={hasExportableOutput}
        profileDropdownOpen={profileDropdownOpen}
        setProfileDropdownOpen={setProfileDropdownOpen}
        onLogout={() => leaveWorkspace(onLogout)}
        navigateToRepoInput={() => leaveWorkspace(() => navigate('/repo-input'))}
        splitView={splitView}
        toggleSplitView={toggleSplitView}
      />

      <WorkspaceNoticeBanner
        notice={workspaceNotice}
        onAction={handleWorkspaceNoticeAction}
        action={workspaceNotice?.action}
        onDismiss={() => setWorkspaceNotice(null)}
        secondaryActionLabel={
          workspaceNotice?.actionType === 'retry-build' && buildSessionId && !buildExplainer.unavailable
            ? buildExplainer.status === 'success' ? 'Show explanation' : 'Explain this error'
            : undefined
        }
        onSecondaryAction={openBuildExplanation}
      />

      {openRepoKeys.length >= 1 && (
        <EditorRepoTabBar
          repos={openRepoKeys.map((key: string): RepoTabEntry => ({
            repoKey: key,
            fullName: key,
            hasUnsaved:
              key === activeRepoKey
                ? unsavedTabs.length > 0
                : (workspaceSnapshots.current.get(key)?.tabs.some((t) => t.hasUnsavedChanges) ?? false),
          }))}
          activeRepoKey={activeRepoKey}
          onSwitch={(key: string) => {
            if (key === repo?.fullName) return;
            const snap = workspaceSnapshots.current.get(key);
            if (snap) {
              saveCurrentSnapshot();
              restoreFromSnapshot(snap);
              setActiveRepoKey(key);
              setSelectedRepo(snap.repo);
            }
          }}
          onClose={requestCloseRepo}
          onOpenNew={() => {
            fetchUserRepos();
            setShowRepoSwitcher(true);
          }}
        />
      )}

      <main className="relative flex-1 flex overflow-hidden">
        {/* Activity Rail */}
        <nav className="w-14 bg-zinc-100 dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800 flex flex-col items-center py-4 gap-4 flex-shrink-0 z-30">
          <button
            onClick={() => {
              if (activityBarTab === 'explorer' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('explorer');
                setSidebarOpen(true);
              }
            }}
            className={`p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'explorer' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Repository Explorer"
            aria-label="Repository Explorer"
          >
            <FolderTree className="w-5 h-5" />
          </button>
          
          <button
            onClick={() => {
              if (activityBarTab === 'search' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('search');
                setSidebarOpen(true);
              }
            }}
            className={`p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'search' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Global Search"
            aria-label="Global Search"
          >
            <Search className="w-5 h-5" />
          </button>

          <button
            onClick={() => {
              if (activityBarTab === 'review' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('review');
                setSidebarOpen(true);
              }
            }}
            className={`relative p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'review' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Review and comments"
            aria-label="Review and comments"
          >
            <ClipboardCheck className="w-5 h-5" />
            {reviewSummary.openThreads > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-3.5 flex items-center justify-center rounded-full bg-indigo-600 text-white text-[9px] font-bold px-0.5">
                {reviewSummary.openThreads}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              if (activityBarTab === 'git' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('git');
                setSidebarOpen(true);
              }
            }}
            className={`p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'git' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Save to GitHub"
          >
            <GitBranch className="w-5 h-5" />
          </button>

          <button
            onClick={() => {
              if (activityBarTab === 'problems' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('problems');
                setSidebarOpen(true);
              }
            }}
            className={`relative p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'problems' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : allDiagnostics.some((d) => d.severity === 'error')
                  ? 'text-rose-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                  : allDiagnostics.length > 0
                    ? 'text-amber-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                    : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Problems"
          >
            <AlertCircle className="w-5 h-5" />
            {allDiagnostics.some((d) => d.severity === 'error') && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-3.5 flex items-center justify-center rounded-full bg-rose-500 text-white text-[9px] font-bold px-0.5">
                {allDiagnostics.filter((d) => d.severity === 'error').length}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              if (activityBarTab === 'a11y' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('a11y');
                setSidebarOpen(true);
              }
            }}
            className={`relative p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'a11y' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : a11ySummary && a11ySummary.errors > 0
                  ? 'text-rose-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                  : a11ySummary && a11ySummary.warnings > 0
                    ? 'text-amber-500 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                    : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Accessibility of the built book"
            aria-label="Accessibility of the built book"
          >
            <ShieldCheck className="w-5 h-5" />
            {a11ySummary && a11ySummary.errors > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-3.5 flex items-center justify-center rounded-full bg-rose-500 text-white text-[9px] font-bold px-0.5">
                {a11ySummary.errors}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              if (activityBarTab === 'import' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('import');
                setSidebarOpen(true);
              }
            }}
            className={`p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'import' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="Import PDF / LaTeX"
          >
            <UploadCloud className="w-5 h-5" />
          </button>

          <button
            onClick={() => {
              if (activityBarTab === 'history' && sidebarOpen) setSidebarOpen(false);
              else {
                setActivityBarTab('history');
                setSidebarOpen(true);
              }
            }}
            className={`p-2.5 rounded-xl transition-all active:scale-90 ${
              activityBarTab === 'history' && sidebarOpen
                ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-400 shadow-sm ring-1 ring-zinc-900/5'
                : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
            }`}
            title="History of this file"
          >
            <History className="w-5 h-5" />
          </button>

        </nav>

        {/* Sidebar Container */}
        {sidebarOpen && isCompactViewport && (
          // On a phone the sidebar covers nearly the whole editor. A backdrop
          // gives an obvious way out by tapping, which the rail icon alone was not.
          <div
            data-testid="sidebar-backdrop"
            className="absolute inset-0 z-20 bg-zinc-950/40"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}

        {sidebarOpen && (
          <aside
            aria-label="Workspace sidebar"
            className={`bg-white dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800 flex flex-col flex-shrink-0 animate-in slide-in-from-left duration-300 z-30 ${
              isCompactViewport ? 'absolute bottom-0 left-14 top-0 shadow-2xl' : ''
            }`}
            style={{ width: sidebarPanelWidth }}
          >
            {isCompactViewport && (
              <button
                onClick={() => setSidebarOpen(false)}
                className="absolute right-2 top-2 z-30 rounded-lg bg-zinc-100 p-1.5 text-zinc-500 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400"
                aria-label="Close sidebar"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <div className="flex-1 overflow-hidden">
              {activityBarTab === 'explorer' && (
                <EditorExplorerPane
                  activeTabId={activeTabId}
                  autoCompile={autoCompile}
                  compilationMode={compilationMode}
                  expandedFolders={expandedFolders}
                  fileTree={fileTree}
                  folderContents={folderContents}
                  loading={loading}
                  loadingFolders={loadingFolders}
                  recentFiles={recentFiles}
                  reviewMarkers={reviewMarkers}
                  openReviewThreads={reviewSummary.openThreads}
                  onOpenReview={() => setActivityBarTab('review')}
                  setAutoCompile={setAutoCompile}
                  setCompilationMode={setCompilationMode}
                  tabs={tabs}
                  onOpenFile={openFileInTab}
                  onRefresh={() => {
                    if (repo) {
                      return fetchFileTree(repo).then(() => {});
                    }
                  }}
                  onToggleFolder={toggleFolder}
                />
              )}
              
              {activityBarTab === 'review' && (
                <div className="h-full overflow-y-auto bg-zinc-50/50 p-3 dark:bg-zinc-950/50">
                  <ReviewWorkflowPanel
                    activeFilePath={activeTab?.path}
                    reviewSummary={reviewSummary}
                    reviewEntries={reviewEntries}
                    reviewStatus={reviewStatus}
                    reviewNote={reviewNote}
                    selectedReviewLine={selectedReviewLine}
                    reviewCommentDraft={reviewCommentDraft}
                    activeThreads={activeReviewThreads}
                    setReviewStatus={setReviewStatus}
                    setReviewNote={setReviewNote}
                    setSelectedReviewLine={setSelectedReviewLine}
                    setReviewCommentDraft={setReviewCommentDraft}
                    onSaveReviewMarker={saveReviewMarker}
                    onAddReviewComment={addReviewComment}
                    onResolveThread={(threadId) => updateReviewThreadState(threadId, 'resolved')}
                    onReopenThread={(threadId) => updateReviewThreadState(threadId, 'open')}
                    onOpenFile={openFileInTab}
                  />
                </div>
              )}

              {activityBarTab === 'search' && (
                <EditorSearchPane
                  activeTabId={activeTabId}
                  fileTree={fileTree}
                  folderContents={folderContents}
                  searchQuery={searchQuery}
                  setSearchQuery={setSearchQuery}
                  tabs={tabs}
                  onOpenFile={openFileInTab}
                  sessionId={buildSessionId}
                  apiUrl={API_URL}
                />
              )}
              
              {activityBarTab === 'git' && repo && (
                <GitPanel
                  repo={repo}
                  apiUrl={API_URL}
                  workspaceSessionId={buildSessionId}
                  canPush={gitWriteAccess !== false}
                  onRequestWriteAccess={requestGitWriteAccess}
                  onFileClick={openFileInTab}
                  onWorkspaceRefresh={() => {
                    if (repo) {
                      void fetchFileTree(repo);
                    }
                  }}
                />
              )}

              {activityBarTab === 'problems' && (
                <EditorProblemsPane
                  diagnostics={allDiagnostics}
                  activeFilePath={activeTab?.path}
                  onNavigate={openFileInTab}
                />
              )}

              {activityBarTab === 'import' && (
                <EditorImportPane
                  sessionId={buildSessionId}
                  apiUrl={API_URL}
                  onInsertAtCursor={handleInsertImportedText}
                  onCreateNewFile={handleCreateImportedFile}
                  activeTabOpen={!!activeTab}
                />
              )}

              {activityBarTab === 'history' && (
                <EditorHistoryPane
                  sessionId={buildSessionId}
                  apiUrl={API_URL}
                  onRollbackSuccess={async (filePath) => {
                    const openTab = tabs.find((t) => t.path === filePath);
                    if (openTab) {
                      setTabs((prev) => prev.filter((t) => t.path !== openTab.path));
                    }
                    await openFileInTab(filePath);
                    showTeamNotice(`Restored ${filePath.split('/').pop()} successfully!`);
                  }}
                />
              )}

              {activityBarTab === 'a11y' && (
                <EditorAccessibilityPane
                  sessionId={buildSessionId}
                  apiUrl={API_URL}
                  activeFilePath={activeTab?.path}
                  onNavigate={(path, line) => void openFileInTab(path, line)}
                  onReport={setA11ySummary}
                />
              )}

              {activityBarTab === 'graph' && (
                <EditorGraphPane
                  activeFilePath={activeTab?.path}
                />
              )}
            </div>

            {/* Resize Handle. Pointer events cover mouse, touch and pen; the
                separator role and arrow keys make it usable without a mouse. */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the sidebar"
              aria-valuenow={Math.round(sidebarWidth)}
              aria-valuemin={200}
              aria-valuemax={500}
              tabIndex={isCompactViewport ? -1 : 0}
              className={`${isCompactViewport ? 'hidden' : 'absolute'} top-0 right-0 w-1 h-full cursor-col-resize hover:bg-indigo-500/30 focus:bg-indigo-500/50 focus:outline-none transition-colors z-30`}
              style={{ touchAction: 'none' }}
              onPointerDown={handleSidebarResizeStart}
              onKeyDown={handleSidebarResizeKeyDown}
            />
          </aside>
        )}

        {/* Main Workspace Area */}
        <div className="flex-1 flex flex-col min-w-0 bg-white dark:bg-zinc-950">
          <EditorTabBar
            tabs={tabs}
            activeTabId={activeTabId}
            setActiveTabId={(id) => setActiveTabId(id)}
            closeTab={closeTab}
            closeOtherTabs={closeOtherTabs}
            closeAllTabs={closeAllTabs}
            onInsertBlock={activeTab && isPreTeXtFile(activeTab.name) ? insertSnippet : undefined}
          />

          <div className="editor-workspace-split flex-1 flex overflow-hidden">
            <PreviewPane
              compilationMode={compilationMode}
              activeTab={activeTab ? { language: activeTab.language, content: activeTab.content } : null}
              editorWidth={editorWidth}
              onEditorResizeStart={handleEditorResizeStart}
              onEditorDidMount={handleEditorDidMount}
              onEditorChange={handleEditorChange}
              MonacoEditor={MonacoEditor}
              srcDocContent={srcDocContent}
              compiling={compiling}
              collaborationEnabled={collaborationEnabled}
              collaborators={collaborators}
              collaborationStatus={collaborationStatus}
              getParticipantName={getParticipantName}
              getParticipantInitials={getParticipantInitials}
              compileRepository={() => compileRepository()}
              jumpToRelatedPreview={jumpToRelatedPreview}
              setEditorWidth={setEditorWidth}
              previewUrl={previewUrl}
              previewFrameKey={previewFrameKey}
              compiledOutput={compiledOutput}
              sessionId={buildSessionId}
              apiUrl={API_URL}
              previewHistory={previewHistory}
              previewDiffEnabled={previewDiffEnabled}
              previewBaseSnapshotId={previewBaseSnapshotId}
              onTogglePreviewDiff={() => setPreviewDiffEnabled((current) => !current)}
              onSelectPreviewBaseSnapshot={setPreviewBaseSnapshotId}
              splitView={splitView}
              compilerRuntime={compilerRuntime}
              onChangeCompilerRuntime={handleCompilerRuntimeChange}
              // What the pane is actually showing, so an in-browser draft is
              // never mistaken for the real book, and a failed build is never
              // silently replaced by the last page that worked.
              previewSource={srcDocContent && !previewUrl ? 'in-browser' : previewUrl ? 'server' : undefined}
              stale={Boolean(repoCompilationResult && repoCompilationResult.success === false && previewUrl)}
              builtSectionXmlId={buildResult?.xmlId ?? null}
              buildFailure={
                repoCompilationResult && repoCompilationResult.success === false
                  ? {
                      title: workspaceNotice?.title || 'The build did not finish',
                      advice: workspaceNotice?.advice,
                    }
                  : null
              }
              onEditorResizeKeyDown={handleEditorResizeKeyDown}
              editorWidthPercent={editorWidth}
              onBuildSection={activeSectionXmlId ? compileSectionById : undefined}
              sectionXmlId={activeSectionXmlId}
            />
          </div>
        </div>
      </main>

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        commands={paletteCommands}
      />

      <EditorStatusBar
        compilationMode={compilationMode}
        autoCompile={autoCompile}
        repoCompilationResult={repoCompilationResult}
        openTabsCount={tabs.length}
        unsavedCount={unsavedTabs.length}
        draftSaveLabel={formatDraftSavedLabel(draftSave)}
        draftSaveFailed={draftSave.status === 'error'}
        userLogin={userData?.login}
        sectionFollow={
          compilerRuntime === 'docker' && buildSessionId
            ? {
                enabled: followCursor,
                onToggle: toggleFollowCursor,
                label: describeFollow(followCursor, sectionFollow.phase, sectionFollow.building, sectionFollow.bookFresh),
              }
            : undefined
        }
        errorCount={allDiagnostics.filter((d) => d.severity === 'error').length}
        warningCount={allDiagnostics.filter((d) => d.severity === 'warning').length}
        onOpenProblems={() => {
          setActivityBarTab('problems');
          setSidebarOpen(true);
        }}
      />

      {streamingBuildSessionId && (
        <BuildLogPanel
          key={streamingBuildKey}
          sessionId={streamingBuildSessionId}
          apiUrl={API_URL}
          onComplete={(result) => {
            if (buildLogReplay) return;
            // A failed build keeps the panel open so the author can read the
            // log and ask for an explanation; they close it themselves.
            if (result.success) setStreamingBuildSessionId(null);
            applyBuildResponse(result as BuildResponse);
          }}
          onClose={() => setStreamingBuildSessionId(null)}
          onOpenLocation={(path, line) => void openFileInTab(path, line)}
          onCancel={() => {
            const sid = buildSessionIdRef.current;
            if (!sid) return;
            // The panel stays open: the build reports its cancelled result
            // through the same stream, so the author sees it stop.
            void apiRequest(`/build/cancel/${sid}`, { method: 'POST' }, 'Could not cancel the build').catch(
              (error: unknown) => showNoticeFromError(error, 'Could not cancel the build'),
            );
          }}
          explainer={buildExplainer}
        />
      )}

      {/* The app's own confirmation dialog: native confirm()/alert()/prompt()
          are blocked or suppressed by many browsers and look nothing like the
          product the author is working in. */}
      {confirmDialog}

      <SaveReviewDialog
        isOpen={saveReviewOpen}
        changes={pendingSaveChanges}
        isSaving={saving}
        onClose={() => setSaveReviewOpen(false)}
        onConfirm={async () => {
          const savedAll = await saveAllFiles();
          if (savedAll) {
            setSaveReviewOpen(false);
          }
        }}
      />
    </div>
  );
};

export default EditorPage;

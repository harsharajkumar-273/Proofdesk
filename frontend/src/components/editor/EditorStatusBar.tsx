import React from 'react';
import { User, CheckCircle2, AlertCircle, AlertTriangle, Cpu, Zap, Files, CloudUpload } from 'lucide-react';

interface EditorStatusBarProps {
  compilationMode: 'repository' | 'file';
  autoCompile: boolean;
  repoCompilationResult: { success: boolean } | null;
  openTabsCount: number;
  unsavedCount: number;
  userLogin?: string;
  errorCount?: number;
  warningCount?: number;
  onOpenProblems?: () => void;
  /** Status-bar label for the background draft auto-save, if enabled. */
  draftSaveLabel?: string | null;
  draftSaveFailed?: boolean;
  /** Build-the-section-I'm-in switch; shown only when the server build is in use. */
  sectionFollow?: { enabled: boolean; onToggle: () => void; label: string };
}

const EditorStatusBar: React.FC<EditorStatusBarProps> = ({
  compilationMode,
  autoCompile,
  repoCompilationResult,
  openTabsCount,
  unsavedCount,
  userLogin,
  errorCount = 0,
  warningCount = 0,
  onOpenProblems,
  draftSaveLabel = null,
  draftSaveFailed = false,
  sectionFollow,
}) => (
  <footer className="editor-statusbar h-7 bg-zinc-100 dark:bg-zinc-900 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-4 overflow-x-auto px-3 text-[11px] font-medium text-zinc-500 dark:text-zinc-500 flex-shrink-0 z-40">
    <div className="flex flex-shrink-0 items-center gap-3 sm:gap-5">
      {draftSaveLabel && (
        <div
          className="flex items-center gap-1.5"
          title="A copy of the files you have already saved is kept on the server, so a crash does not lose them. Edits you have not saved yet are not covered."
        >
          <CloudUpload
            className={`w-3 h-3 ${draftSaveFailed ? 'text-amber-500' : 'text-zinc-400'}`}
          />
          <span className={draftSaveFailed ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-900 dark:text-zinc-300'}>
            {draftSaveLabel}
          </span>
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <Cpu className="w-3 h-3 text-zinc-400" />
        <span className="hidden text-zinc-400 sm:inline">Mode</span>
        <span className="text-zinc-900 dark:text-zinc-300">{compilationMode === 'repository' ? 'Repository build' : 'Single file'}</span>
      </div>

      {sectionFollow && (
        <button
          type="button"
          role="switch"
          aria-checked={sectionFollow.enabled}
          onClick={sectionFollow.onToggle}
          title="When on, the server builds the section you are editing first, then the whole book, and switches when you move to another section."
          className="flex items-center gap-1.5 rounded px-1 outline-none hover:bg-zinc-200 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:bg-zinc-800"
        >
          <Files className={`w-3 h-3 ${sectionFollow.enabled ? 'text-indigo-500' : 'text-zinc-400'}`} aria-hidden="true" />
          <span className="hidden text-zinc-400 sm:inline">Follow cursor</span>
          <span className={sectionFollow.enabled ? 'text-indigo-600 dark:text-indigo-400' : 'text-zinc-400'}>
            {sectionFollow.label}
          </span>
        </button>
      )}

      <div className="flex items-center gap-1.5">
        <Zap className={`w-3 h-3 ${autoCompile ? 'text-amber-500' : 'text-zinc-400'}`} />
        <span className="hidden text-zinc-400 sm:inline">Auto-compile</span>
        <span className={autoCompile ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-400'}>
          {autoCompile ? 'On' : 'Off'}
        </span>
      </div>

      {repoCompilationResult && (
        <div className="flex items-center gap-1.5">
          {repoCompilationResult.success ? (
            <CheckCircle2 className="w-3 h-3 text-emerald-500" />
          ) : (
            <AlertCircle className="w-3 h-3 text-rose-500" />
          )}
          <span className="hidden text-zinc-400 sm:inline">Last build</span>
          <span className={repoCompilationResult.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
            {repoCompilationResult.success ? 'Succeeded' : 'Failed'}
          </span>
        </div>
      )}
    </div>

    {(errorCount > 0 || warningCount > 0) && (
      <button
        onClick={onOpenProblems}
        className="flex flex-shrink-0 items-center gap-2 hover:opacity-80 transition-opacity"
        title="Open Problems panel"
      >
        {errorCount > 0 && (
          <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400">
            <AlertCircle className="w-3 h-3" />
            <span>{errorCount}</span>
          </span>
        )}
        {warningCount > 0 && (
          <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-3 h-3" />
            <span>{warningCount}</span>
          </span>
        )}
      </button>
    )}

    <div className="flex flex-shrink-0 items-center gap-3 sm:gap-5">
      <div className="flex items-center gap-1.5">
        <Files className="w-3 h-3 text-zinc-400" />
        <span className="hidden text-zinc-400 sm:inline">Open tabs</span>
        <span className="text-zinc-900 dark:text-zinc-300">{openTabsCount}</span>
      </div>

      <div className="flex items-center gap-1.5">
        <div className={`w-1.5 h-1.5 rounded-full ${unsavedCount > 0 ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'}`} />
        <span className="hidden text-zinc-400 sm:inline">Unsaved changes</span>
        <span className={unsavedCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-900 dark:text-zinc-300'}>
          {unsavedCount}
        </span>
      </div>

      {userLogin && (
        <div className="flex items-center gap-1.5 pl-2 border-l border-zinc-200 dark:border-zinc-800">
          <User className="w-3 h-3 text-indigo-500" />
          <span className="text-zinc-900 dark:text-zinc-300 lowercase">{userLogin}</span>
        </div>
      )}
    </div>
  </footer>
);

export default EditorStatusBar;

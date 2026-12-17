import React, { useEffect, useRef, useState } from 'react';
import { FileCode, X, MoreHorizontal, MousePointer2 } from 'lucide-react';
import BlockInsertMenu from './BlockInsertMenu';

interface TabLike {
  id: string;
  name: string;
  /** Repository path, exposed as data-tab-path for tests. */
  path?: string;
  hasUnsavedChanges: boolean;
}

interface EditorTabBarProps {
  tabs: TabLike[];
  activeTabId: string | null;
  setActiveTabId: (id: string) => void;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  /** Inserts a PreTeXt block at the cursor. The menu shows only when this is given. */
  onInsertBlock?: (snippetId: string) => void;
}

const EditorTabBar: React.FC<EditorTabBarProps> = ({
  tabs,
  activeTabId,
  setActiveTabId,
  closeTab,
  closeOtherTabs,
  closeAllTabs,
  onInsertBlock,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // The menu stays open until the author dismisses it: a click anywhere else,
  // Escape (which returns focus to the button), or a choice from the menu.
  useEffect(() => {
    if (!menuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!menuContainerRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  // With no tabs left there is nothing to act on, so the menu cannot stay open.
  useEffect(() => {
    if (tabs.length === 0) setMenuOpen(false);
  }, [tabs.length]);

  return (
    <div className="h-10 bg-zinc-50 dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 flex items-center px-1 flex-shrink-0 z-30">
      <div className="flex-1 flex items-center gap-0.5 overflow-x-auto no-scrollbar scroll-smooth h-full pt-1">
        {tabs.length > 0 ? (
          tabs.map((tab) => {
            const isActive = activeTabId === tab.id;
            return (
              <div
                key={tab.id}
                data-tab-path={tab.path}
                data-active={isActive}
                className={`group relative flex items-center gap-2 px-3 h-full min-w-[120px] max-w-[240px] text-xs font-semibold cursor-pointer transition-all border-x border-transparent ${
                  isActive
                    ? 'bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-400 border-x-zinc-200 dark:border-x-zinc-800 rounded-t-lg shadow-[0_-2px_0_inset_#6366f1]'
                    : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900/50'
                }`}
                onClick={() => setActiveTabId(tab.id)}
              >
                <FileCode className={`w-3.5 h-3.5 ${isActive ? 'text-indigo-500' : 'text-zinc-400 opacity-60'}`} aria-hidden="true" />
                <span className="truncate flex-1">{tab.name}</span>

                <div className="flex items-center gap-1">
                  {tab.hasUnsavedChanges && (
                    <div className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-indigo-500' : 'bg-amber-500'}`} />
                  )}
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      closeTab(tab.id);
                    }}
                    aria-label={`Close ${tab.name}`}
                    className={`p-1 rounded-md transition-all ${
                      isActive
                      ? 'hover:bg-zinc-100 dark:hover:bg-zinc-800 opacity-100'
                      : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-zinc-200 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })
        ) : (
          <div className="flex items-center gap-2 px-4 text-xs text-zinc-400">
            <MousePointer2 className="w-3 h-3" aria-hidden="true" />
            <span>No files open</span>
          </div>
        )}
      </div>

      {tabs.length > 0 && (
        <div className="flex items-center gap-1 px-2 border-l border-zinc-200 dark:border-zinc-800 h-full">
          {onInsertBlock && <BlockInsertMenu onInsert={onInsertBlock} />}
          <div className="relative" ref={menuContainerRef}>
            <button
              ref={menuButtonRef}
              type="button"
              aria-label="More tab actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
              className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-300 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label="Tab actions"
                className="absolute right-0 top-full mt-1 w-40 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-lg shadow-xl overflow-hidden transition-all animate-in fade-in zoom-in-95 duration-150 origin-top-right z-50"
              >
                <div className="p-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      if (activeTabId) closeOtherTabs(activeTabId);
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-600 dark:text-zinc-400 rounded-md transition-colors outline-none focus-visible:bg-zinc-100 dark:focus-visible:bg-zinc-800"
                  >
                    Close others
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      closeAllTabs();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-rose-50 dark:hover:bg-rose-950/20 text-xs font-medium text-rose-600 dark:text-rose-400 rounded-md transition-colors outline-none focus-visible:bg-rose-50 dark:focus-visible:bg-rose-950/20"
                  >
                    Close all tabs
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default EditorTabBar;

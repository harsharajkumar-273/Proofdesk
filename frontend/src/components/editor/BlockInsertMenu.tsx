import React, { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { PTX_SNIPPETS } from '../../utils/ptxSnippets';

interface BlockInsertMenuProps {
  onInsert: (snippetId: string) => void;
}

/**
 * A visible "Insert block" menu, so an author who has never seen PreTeXt can
 * add a theorem, exercise or figure by name and get valid markup, with a fresh
 * `xml:id` and the cursor already where the text goes.
 */
const BlockInsertMenu: React.FC<BlockInsertMenuProps> = ({ onInsert }) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={containerRef}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-zinc-800 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        Insert block
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Insert a PreTeXt block"
          className="absolute right-0 top-full z-50 mt-1 max-h-80 w-72 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-1 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
        >
          {PTX_SNIPPETS.map((snippet) => (
            <button
              key={snippet.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onInsert(snippet.id);
              }}
              className="block w-full rounded-md px-3 py-2 text-left hover:bg-zinc-100 focus-visible:bg-zinc-100 dark:hover:bg-zinc-800 dark:focus-visible:bg-zinc-800 outline-none"
            >
              <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100">{snippet.title}</span>
              <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">{snippet.description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default BlockInsertMenu;

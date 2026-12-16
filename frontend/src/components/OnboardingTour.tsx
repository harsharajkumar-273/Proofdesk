import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpenText,
  Code2,
  Eye,
  FolderTree,
  GitBranch,
  RefreshCw,
  X,
} from 'lucide-react';

const TOUR_KEY = 'proofdesk_tour_v1';
/** Fired by `reopenOnboardingTour()` so an open editor replays the tour at once. */
const REOPEN_EVENT = 'proofdesk:reopen-onboarding-tour';

const STEPS = [
  {
    icon: BookOpenText,
    title: 'Welcome to Proofdesk',
    desc: "You're in your workspace. Here's a 30-second tour so you know where everything is.",
  },
  {
    icon: FolderTree,
    title: 'File Explorer',
    desc: 'Browse your repository files in the left sidebar. Click any .xml (or .ptx) file to open it in the editor.',
  },
  {
    icon: Code2,
    title: 'Source Editor',
    desc: 'Write PreTeXt XML here. Edits stay in this tab until you press Save All in the toolbar — nothing reaches your repository before that. Saved files also keep a background copy on the server, so reloading the page does not lose work you already saved.',
  },
  {
    icon: Eye,
    title: 'Live Preview',
    desc: 'The right panel shows the compiled textbook. Press Save All to keep your edits, then Build Preview in the toolbar to see them rendered.',
  },
  {
    icon: GitBranch,
    title: 'Git Built-in',
    desc: 'Use the Git panel (bottom of the sidebar) to commit and push your saved changes to GitHub — no terminal needed.',
  },
];

/**
 * Clears the "tour already seen" flag so the tour shows up again, and replays
 * it immediately when the editor is already open.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function reopenOnboardingTour(): void {
  try {
    localStorage.removeItem(TOUR_KEY);
  } catch {
    // Private mode: nothing was stored, so the tour returns on the next visit.
  }

  window.dispatchEvent(new Event(REOPEN_EVENT));
}

const OnboardingTour: React.FC = () => {
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  /** Where focus was before the tour opened, so it can go back there on close. */
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if ((window as Window & { __MRA_TEST__?: boolean }).__MRA_TEST__) {
      return;
    }
    try {
      if (localStorage.getItem(TOUR_KEY)) return;
    } catch {
      // Storage is blocked: show the tour rather than silently skipping it.
    }
    // Small delay so the editor finishes loading before the overlay appears
    const t = window.setTimeout(() => setVisible(true), 1200);
    return () => window.clearTimeout(t);
  }, []);

  // Another part of the app can ask for the tour again without a page reload.
  useEffect(() => {
    const replay = () => {
      setStep(0);
      setVisible(true);
    };
    window.addEventListener(REOPEN_EVENT, replay);
    return () => window.removeEventListener(REOPEN_EVENT, replay);
  }, []);

  const dismiss = useCallback(() => {
    try {
      localStorage.setItem(TOUR_KEY, '1');
    } catch {
      // Private mode: the tour may reappear next visit, which is harmless.
    }
    setVisible(false);
  }, []);

  // A real dialog: focus moves into the card, Escape closes it, and focus goes
  // back to whatever the author was using before the tour opened.
  useEffect(() => {
    if (!visible) return;

    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cardRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      const previous = returnFocusRef.current;
      if (previous?.isConnected) previous.focus();
    };
  }, [visible, dismiss]);

  // Keeps focus inside the card when the step (or a replay) replaces its buttons.
  useEffect(() => {
    if (!visible) return;
    const card = cardRef.current;
    if (card && !card.contains(document.activeElement)) card.focus();
  }, [visible, step]);

  if (!visible) return null;

  const current = STEPS[step];
  const Icon = current.icon;
  const isLast = step === STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-tour-title"
        aria-describedby="onboarding-tour-description"
        tabIndex={-1}
        className="relative w-full max-w-sm mx-4 bg-white dark:bg-zinc-900 rounded-2xl shadow-2xl p-7 flex flex-col gap-5 outline-none"
      >

        {/* Skip */}
        <button
          onClick={dismiss}
          className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          aria-label="Skip tour"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Icon */}
        <div className="w-14 h-14 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 flex items-center justify-center">
          <Icon className="w-7 h-7 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
        </div>

        {/* Text */}
        <div>
          <p className="text-xs font-bold text-indigo-500 dark:text-indigo-400 uppercase tracking-widest mb-1">
            {step + 1} of {STEPS.length}
          </p>
          <h2
            id="onboarding-tour-title"
            className="text-xl font-extrabold text-zinc-900 dark:text-zinc-50 mb-2 tracking-tight"
          >
            {current.title}
          </h2>
          <p
            id="onboarding-tour-description"
            className="text-sm text-zinc-500 dark:text-zinc-400 leading-relaxed"
          >
            {current.desc}
          </p>
        </div>

        {/* Progress dots */}
        <div className="flex items-center gap-1.5">
          {STEPS.map((_, i) => (
            <div
              key={i}
              className={`h-1.5 rounded-full transition-all ${
                i === step
                  ? 'w-5 bg-indigo-600'
                  : i < step
                  ? 'w-1.5 bg-indigo-300 dark:bg-indigo-700'
                  : 'w-1.5 bg-zinc-200 dark:bg-zinc-700'
              }`}
            />
          ))}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2">
          {step > 0 && (
            <button
              onClick={() => setStep(s => s - 1)}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Back
            </button>
          )}

          <div className="ml-auto flex items-center gap-2">
            {isLast && (
              <button
                onClick={() => reopenOnboardingTour()}
                title="Close the tour and start it again from the first step"
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                Show tour again
              </button>
            )}
            <button
              onClick={isLast ? dismiss : () => setStep(s => s + 1)}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
            >
              {isLast ? "Let's go!" : 'Next'}
              {!isLast && <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OnboardingTour;

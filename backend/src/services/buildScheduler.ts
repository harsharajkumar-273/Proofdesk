/**
 * Decides what to build, and in what order, as the author moves through a book.
 *
 * A section build shows the page being edited in seconds; the whole-book build
 * is what makes numbering, cross-references and navigation correct. Both write
 * to the session's one output folder, so they cannot run side by side. The
 * scheduler therefore runs them in sequence, always starting with whatever the
 * author is looking at:
 *
 *   focus on a section  →  build that section  →  then rebuild the whole book
 *
 * Moving to another section mid-build abandons the build in flight (its result
 * would describe a page the author has left) and starts over from the new
 * position. Editing anything marks the earlier builds stale.
 */

export interface BuildRunner {
  runSection(sessionId: string, xmlId: string): Promise<boolean>;
  runBook(sessionId: string): Promise<boolean>;
  /** Stops the build in flight; its pending promise should then settle. */
  cancel(sessionId: string): Promise<void>;
}

export type BuildPhase = 'idle' | 'section' | 'book';

export interface SchedulerStatus {
  phase: BuildPhase;
  /** The section being built, when `phase` is "section". */
  xmlId: string | null;
  /** True when the preview shows the whole, current book. */
  bookFresh: boolean;
  /** Sections built since the last edit. */
  freshSections: string[];
}

interface SessionState {
  running: { kind: 'section' | 'book'; xmlId: string | null } | null;
  /** Bumped whenever the plan changes; a build that finishes under an old one is ignored. */
  generation: number;
  bookFresh: boolean;
  freshSections: Set<string>;
  loop: Promise<void>;
}

export class BuildScheduler {
  private readonly states = new Map<string, SessionState>();

  constructor(private readonly runner: BuildRunner) {}

  private stateFor(sessionId: string): SessionState {
    let state = this.states.get(sessionId);
    if (!state) {
      state = { running: null, generation: 0, bookFresh: false, freshSections: new Set(), loop: Promise.resolve() };
      this.states.set(sessionId, state);
    }
    return state;
  }

  status(sessionId: string): SchedulerStatus {
    const state = this.stateFor(sessionId);
    return {
      phase: state.running?.kind ?? 'idle',
      xmlId: state.running?.kind === 'section' ? state.running.xmlId : null,
      bookFresh: state.bookFresh,
      freshSections: [...state.freshSections],
    };
  }

  /** The author edited something: every earlier build is out of date. */
  markStale(sessionId: string): void {
    const state = this.stateFor(sessionId);
    state.bookFresh = false;
    state.freshSections.clear();
  }

  /**
   * The author is now working in `xmlId` (or nowhere in particular, with null).
   * Resolves when the plan it started has finished or been superseded.
   */
  async focus(sessionId: string, xmlId: string | null): Promise<void> {
    const state = this.stateFor(sessionId);

    // Already building exactly this: nothing to change.
    if (state.running?.kind === 'section' && state.running.xmlId === xmlId) return state.loop;

    state.generation += 1;
    const generation = state.generation;

    if (state.running) {
      await this.runner.cancel(sessionId).catch(() => {});
    }

    const previous = state.loop;
    state.loop = (async () => {
      // Let an abandoned run settle before this one touches the output folder.
      await previous.catch(() => {});
      await this.run(sessionId, state, generation, xmlId);
    })();
    return state.loop;
  }

  private async run(sessionId: string, state: SessionState, generation: number, xmlId: string | null): Promise<void> {
    const current = () => state.generation === generation;

    if (xmlId && !state.freshSections.has(xmlId)) {
      state.running = { kind: 'section', xmlId };
      const ok = await this.runner.runSection(sessionId, xmlId).catch(() => false);
      if (!current()) return;
      state.running = null;
      if (ok) state.freshSections.add(xmlId);
      // The output folder now holds one section, not the book.
      state.bookFresh = false;
    }

    if (!state.bookFresh) {
      state.running = { kind: 'book', xmlId: null };
      const ok = await this.runner.runBook(sessionId).catch(() => false);
      if (!current()) return;
      state.running = null;
      state.bookFresh = ok;
    }
  }

  /** Forget a session whose workspace is gone. */
  dispose(sessionId: string): void {
    this.states.delete(sessionId);
  }
}

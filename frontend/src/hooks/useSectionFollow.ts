import { useCallback, useEffect, useRef, useState } from 'react';
import { requestJson } from '../utils/editorApi';
import { sectionAtLine, type IndexedSectionInfo } from '../utils/sectionFocus';

interface BookIndexResponse {
  sections: IndexedSectionInfo[];
  build: { phase: 'idle' | 'section' | 'book'; bookFresh: boolean };
}

export interface SectionFollow {
  sections: IndexedSectionInfo[];
  phase: 'idle' | 'section' | 'book';
  bookFresh: boolean;
  /** Section currently being built, if one is. */
  building: IndexedSectionInfo | null;
  error: string | null;
}

interface Options {
  apiUrl: string;
  sessionId: string | null;
  /** Off by default: following the cursor stops and starts builds. */
  enabled: boolean;
  /** False while another build (an edit rebuild, the first build) owns the output folder. */
  idle: boolean;
  filePath: string | null;
  line: number;
  /** How long the cursor must rest in a section before it is built. */
  debounceMs?: number;
  pollMs?: number;
}

const EMPTY: SectionFollow = { sections: [], phase: 'idle', bookFresh: false, building: null, error: null };

/**
 * Builds the section the author is working in, then the rest of the book, by
 * telling the server where the cursor is. The server decides what runs; this
 * only reports focus and mirrors progress.
 */
export const useSectionFollow = ({
  apiUrl,
  sessionId,
  enabled,
  idle,
  filePath,
  line,
  debounceMs = 1500,
  pollMs = 3000,
}: Options): SectionFollow => {
  const [state, setState] = useState<SectionFollow>(EMPTY);
  const sectionsRef = useRef<IndexedSectionInfo[]>([]);
  const lastFocused = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    try {
      const data = await requestJson<BookIndexResponse>(
        `${apiUrl}/build/index/${sessionId}`,
        { credentials: 'include' },
        'Could not read the book structure',
      );
      sectionsRef.current = data.sections;
      setState({
        sections: data.sections,
        phase: data.build.phase,
        bookFresh: data.build.bookFresh,
        building: data.sections.find((s) => s.state === 'building') ?? null,
        error: null,
      });
    } catch (error) {
      setState((previous) => ({ ...previous, error: error instanceof Error ? error.message : 'Unavailable' }));
    }
  }, [apiUrl, sessionId]);

  // Read the structure when following starts, and keep progress current while on.
  useEffect(() => {
    if (!enabled || !sessionId) {
      lastFocused.current = null;
      setState(EMPTY);
      return;
    }
    void refresh();
    const timer = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(timer);
  }, [enabled, sessionId, refresh, pollMs]);

  // Report focus once the cursor settles in a different section.
  useEffect(() => {
    if (!enabled || !sessionId || !idle || !filePath) return;
    const timer = setTimeout(() => {
      const section = sectionAtLine(sectionsRef.current, filePath, line);
      const id = section?.id ?? null;
      if (!id || id === lastFocused.current) return;
      lastFocused.current = id;
      requestJson(
        `${apiUrl}/build/focus/${sessionId}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ xmlId: id }),
        },
        'Could not start building this section',
      ).then(() => refresh(), (error: unknown) => {
        // Let a retry happen the next time the cursor settles here.
        lastFocused.current = null;
        setState((previous) => ({ ...previous, error: error instanceof Error ? error.message : 'Failed' }));
      });
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [enabled, sessionId, idle, filePath, line, debounceMs, apiUrl, refresh]);

  return state;
};

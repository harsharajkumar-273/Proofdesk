/** A section as the server's book index reports it. */
export interface IndexedSectionInfo {
  id: string | null;
  kind: string;
  number: string;
  title: string;
  file: string;
  line: number;
  parentId: string | null;
  state: 'fresh' | 'stale' | 'building';
}

/**
 * The buildable section the cursor is in: the innermost one in this file that
 * starts at or above the cursor line. A section with no `xml:id` cannot be built
 * on its own, so the nearest enclosing one that has an id is used instead.
 */
export const sectionAtLine = (
  sections: readonly IndexedSectionInfo[],
  filePath: string,
  line: number,
): IndexedSectionInfo | null => {
  const normalized = filePath.replace(/^\/+/, '');
  let best: IndexedSectionInfo | null = null;
  for (const section of sections) {
    if (section.file !== normalized || section.line > line) continue;
    if (!best || section.line >= best.line) best = section;
  }
  if (!best) return null;

  const byId = new Map(sections.filter((s) => s.id).map((s) => [s.id as string, s]));
  let current: IndexedSectionInfo | null = best;
  while (current && !current.id) {
    current = current.parentId ? byId.get(current.parentId) ?? null : null;
  }
  return current;
};

/** Short status-bar text for the follow-cursor feature. */
export const describeFollow = (
  enabled: boolean,
  phase: 'idle' | 'section' | 'book',
  building: IndexedSectionInfo | null,
  bookFresh: boolean,
): string => {
  if (!enabled) return 'Off';
  if (phase === 'section') return `Building ${building ? `${building.number ? `${building.number} ` : ''}${building.title}`.trim() : 'section'}…`;
  if (phase === 'book') return 'Building the whole book…';
  return bookFresh ? 'Book up to date' : 'Waiting';
};

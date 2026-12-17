import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

/**
 * The cheap first pass over a PreTeXt book.
 *
 * Building one section is only correct if the build already knows what the rest
 * of the book contains: section 3.2 cannot be numbered, nor an `xref` to it
 * resolved, from that section alone. This pass reads the source (following
 * `xi:include`) without rendering anything, so numbering, the table of contents
 * and cross-references are known in milliseconds, before any build runs. It is
 * also what lets the editor show which sections are current and which are stale.
 */

export type SectionKind = 'part' | 'chapter' | 'appendix' | 'section' | 'subsection' | 'subsubsection';

export interface IndexedSection {
  /** The `xml:id`, which is what a per-section build is addressed by. */
  id: string | null;
  kind: SectionKind;
  /** Hierarchical number as the book prints it, e.g. "3.2". Empty for unnumbered kinds. */
  number: string;
  title: string;
  /** Repository-relative POSIX path of the file the element starts in. */
  file: string;
  /** 1-based line the element starts on. */
  line: number;
  parentId: string | null;
  /** Position in document order, the basis for "nearest to the cursor". */
  order: number;
  /** Hash of this section's own source, including any file it includes. */
  hash: string;
  /** `xml:id`s this section cross-references. */
  refs: string[];
}

export interface UnresolvedRef {
  from: string | null;
  ref: string;
  file: string;
  line: number;
}

export interface BookIndex {
  root: string | null;
  sections: IndexedSection[];
  duplicateIds: string[];
  unresolvedRefs: UnresolvedRef[];
}

const STRUCTURAL: ReadonlySet<string> = new Set(['part', 'chapter', 'appendix', 'section', 'subsection', 'subsubsection']);
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'output', 'generated-assets', '.proofdesk-data']);
const MAX_INCLUDE_DEPTH = 12;

const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
const ATTR = /([A-Za-z_:][-\w:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const NON_MARKUP = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>/g;

const sha = (text: string): string => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

const attrsOf = (raw: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  ATTR.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR.exec(raw)) !== null) attrs[match[1]] = match[2] ?? match[3] ?? '';
  return attrs;
};

const maskNonMarkup = (text: string): string => text.replace(NON_MARKUP, (m) => m.replace(/[^\n]/g, ' '));

const lineStarts = (text: string): number[] => {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
};

const lineOf = (starts: number[], offset: number): number => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
};

const plainTitle = (raw: string): string =>
  raw
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

interface OpenSection {
  section: IndexedSection;
  /** Offset in the current file where this element's source begins. */
  from: number;
  file: string;
  parts: string[];
  childCount: number;
  refSet: Set<string>;
}

interface WalkState {
  readFile: (relPath: string) => Promise<string | null>;
  sections: IndexedSection[];
  stack: OpenSection[];
  counters: Map<string, number>;
  visited: Set<string>;
  allRefs: UnresolvedRef[];
}

const numberFor = (state: WalkState, kind: SectionKind, parent: OpenSection | undefined): string => {
  if (kind === 'part' || kind === 'appendix') {
    const key = `top:${kind}`;
    const n = (state.counters.get(key) ?? 0) + 1;
    state.counters.set(key, n);
    return kind === 'appendix' ? String.fromCharCode(64 + n) : String(n);
  }
  const scope = parent && parent.section.kind !== 'part' ? parent : undefined;
  const key = `child:${scope ? scope.section.order : 'root'}:${kind}`;
  const n = (state.counters.get(key) ?? 0) + 1;
  state.counters.set(key, n);
  return scope && scope.section.number ? `${scope.section.number}.${n}` : String(n);
};

const walkFile = async (state: WalkState, relPath: string, depth: number): Promise<string> => {
  if (depth > MAX_INCLUDE_DEPTH || state.visited.has(`${depth}:${relPath}`)) return '';
  const source = await state.readFile(relPath);
  if (source === null) return '';
  state.visited.add(`${depth}:${relPath}`);

  const masked = maskNonMarkup(source);
  const starts = lineStarts(source);
  const opened: OpenSection[] = [];
  const baseDir = path.posix.dirname(relPath);
  let includedHash = '';

  TAG.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG.exec(masked)) !== null) {
    const [whole, slash, rawName, rawAttrs, selfClose] = match;
    const name = rawName.replace(/^[^:]+:/, '') === 'include' && /:/.test(rawName) ? 'include' : rawName;
    const attrs = attrsOf(rawAttrs);

    if (name === 'include' && !slash) {
      const href = attrs.href;
      if (href && !/^[a-z]+:/i.test(href)) {
        const child = path.posix.normalize(path.posix.join(baseDir, href));
        const childHash = await walkFile(state, child, depth + 1);
        includedHash += childHash;
        for (const open of state.stack) open.parts.push(childHash);
      }
      continue;
    }

    if (name === 'xref' && attrs.ref) {
      const current = state.stack[state.stack.length - 1];
      state.allRefs.push({
        from: current?.section.id ?? null,
        ref: attrs.ref,
        file: relPath,
        line: lineOf(starts, match.index),
      });
      current?.refSet.add(attrs.ref);
      continue;
    }

    if (!STRUCTURAL.has(name)) continue;

    if (slash) {
      const open = opened.pop();
      if (!open) continue;
      state.stack.pop();
      open.parts.push(source.slice(open.from, match.index + whole.length));
      open.section.hash = sha(open.parts.join('\u0000'));
      open.section.refs = [...open.refSet];
      continue;
    }
    if (selfClose) continue;

    const parent = state.stack[state.stack.length - 1];
    const kind = name as SectionKind;
    const afterOpen = source.slice(match.index + whole.length, match.index + whole.length + 600);
    const titleMatch = afterOpen.match(/^\s*<title>([\s\S]*?)<\/title>/);
    const section: IndexedSection = {
      id: attrs['xml:id'] || null,
      kind,
      number: numberFor(state, kind, parent),
      title: titleMatch ? plainTitle(titleMatch[1]) : '',
      file: relPath,
      line: lineOf(starts, match.index),
      parentId: parent?.section.id ?? null,
      order: state.sections.length,
      hash: '',
      refs: [],
    };
    state.sections.push(section);
    const open: OpenSection = { section, from: match.index, file: relPath, parts: [], childCount: 0, refSet: new Set() };
    opened.push(open);
    state.stack.push(open);
  }

  // Elements left open by malformed source still get a hash, so they are not
  // silently treated as unchanged.
  for (const open of opened) {
    open.parts.push(source.slice(open.from));
    open.section.hash = sha(open.parts.join('\u0000'));
    open.section.refs = [...open.refSet];
    state.stack.pop();
  }

  return sha(source + includedHash);
};

const listSourceFiles = async (repoPath: string): Promise<string[]> => {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(full);
      } else if (/\.(ptx|xml)$/i.test(entry.name)) {
        found.push(path.relative(repoPath, full).split(path.sep).join('/'));
      }
    }
  };
  await walk(repoPath);
  return found.sort();
};

/**
 * The file that includes the others: the one with a `<pretext>` root that is not
 * itself included by anything. Falls back to the first such root.
 */
const findRoot = async (files: string[], read: (p: string) => Promise<string | null>): Promise<string | null> => {
  const roots: string[] = [];
  const included = new Set<string>();
  for (const file of files) {
    const text = await read(file);
    if (text === null) continue;
    if (/<pretext[\s>]/.test(text)) roots.push(file);
    for (const m of text.matchAll(/<xi:include\b[^>]*\bhref\s*=\s*["']([^"']+)["']/g)) {
      included.add(path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
    }
  }
  return roots.find((file) => !included.has(file)) ?? roots[0] ?? null;
};

/** Builds the index for the repository checked out at `repoPath`. */
export const buildBookIndex = async (repoPath: string): Promise<BookIndex> => {
  const cache = new Map<string, string | null>();
  const readFile = async (rel: string): Promise<string | null> => {
    if (cache.has(rel)) return cache.get(rel) ?? null;
    const full = path.resolve(repoPath, rel);
    // An include must stay inside the repository.
    if (full !== path.resolve(repoPath) && !full.startsWith(path.resolve(repoPath) + path.sep)) {
      cache.set(rel, null);
      return null;
    }
    try {
      const text = await fs.readFile(full, 'utf8');
      cache.set(rel, text);
      return text;
    } catch {
      cache.set(rel, null);
      return null;
    }
  };

  const files = await listSourceFiles(repoPath);
  const root = await findRoot(files, readFile);
  const state: WalkState = {
    readFile,
    sections: [],
    stack: [],
    counters: new Map(),
    visited: new Set(),
    allRefs: [],
  };

  if (root) await walkFile(state, root, 0);

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const section of state.sections) {
    if (!section.id) continue;
    if (seen.has(section.id)) duplicates.add(section.id);
    seen.add(section.id);
  }

  // A reference may point at any element, not only sections, so the check is
  // against every xml:id written anywhere in the sources.
  const everyId = new Set<string>();
  for (const file of files) {
    const text = await readFile(file);
    if (!text) continue;
    for (const m of maskNonMarkup(text).matchAll(/\bxml:id\s*=\s*["']([^"']+)["']/g)) everyId.add(m[1]);
  }

  return {
    root,
    sections: state.sections,
    duplicateIds: [...duplicates],
    unresolvedRefs: state.allRefs.filter((r) => !everyId.has(r.ref)),
  };
};

export const findSection = (index: BookIndex, xmlId: string): IndexedSection | undefined =>
  index.sections.find((section) => section.id === xmlId);

/**
 * Buildable sections in the order an author is likely to need them: the one
 * under the cursor, then its neighbours outward, nearer ones first and the
 * section after before the one before (people read forward).
 */
export const orderByDistance = (index: BookIndex, focusId: string | null): IndexedSection[] => {
  const buildable = index.sections.filter((section) => section.id);
  const focus = focusId ? findSection(index, focusId) : undefined;
  if (!focus) return buildable;
  return [...buildable].sort((a, b) => {
    const da = Math.abs(a.order - focus.order);
    const db = Math.abs(b.order - focus.order);
    if (da !== db) return da - db;
    return b.order - a.order;
  });
};

/**
 * Sections whose output is out of date, given the hash each had when last built.
 * A section is stale when its own source changed, or when a section it
 * references changed in a way that alters what it prints (a number or a title).
 */
export const staleSections = (index: BookIndex, builtHashes: ReadonlyMap<string, string>): IndexedSection[] => {
  const byId = new Map(index.sections.filter((s) => s.id).map((s) => [s.id as string, s]));
  return index.sections.filter((section) => {
    if (!section.id) return false;
    if (builtHashes.get(section.id) !== sectionFingerprint(section, byId)) return true;
    return false;
  });
};

/** What a built section depends on: its source plus the printed labels it cites. */
export const sectionFingerprint = (section: IndexedSection, byId: ReadonlyMap<string, IndexedSection>): string => {
  const cited = section.refs
    .map((ref) => byId.get(ref))
    .filter((target): target is IndexedSection => Boolean(target))
    .map((target) => `${target.id}:${target.number}:${target.title}`)
    .sort()
    .join('|');
  return sha(`${section.hash}#${section.number}#${cited}`);
};

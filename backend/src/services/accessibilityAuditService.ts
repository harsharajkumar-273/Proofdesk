import fs from 'fs/promises';
import path from 'path';

/**
 * Accessibility audit of a *built* PreTeXt book.
 *
 * pretext-tools validates the source; nothing in the usual authoring loop looks
 * at the compiled pages, which is where WCAG failures actually live: heading
 * order across the generated navigation, alt text on generated figures, table
 * headers, link text, and — for the legacy ILA toolchain — mathematics baked
 * into `img` elements with empty alt text.
 *
 * Findings are mapped back to the source file and line through the PreTeXt
 * `xml:id`s that the build carries into the output, so a report row is
 * something the author can click and fix.
 */

/** WCAG 2.1 success criteria referenced by the rules below. */
export type WcagRef =
  | '1.1.1 Non-text Content'
  | '1.3.1 Info and Relationships'
  | '2.4.2 Page Titled'
  | '2.4.4 Link Purpose (In Context)'
  | '2.4.6 Headings and Labels'
  | '3.1.1 Language of Page'
  | '4.1.1 Parsing'
  | '4.1.2 Name, Role, Value';

export interface SourceLocation {
  /** Repository-relative POSIX path, the form the editor opens files by. */
  path: string;
  /** 1-based line in that file. */
  line: number;
}

export interface AccessibilityFinding {
  /** Rule id, stable enough for a UI filter or a test to key on. */
  rule: string;
  wcag: WcagRef;
  severity: 'error' | 'warning';
  /** What is wrong, in the author's terms. */
  message: string;
  /** What to do about it. */
  hint: string;
  /** Built page the problem was found on, relative to the output root. */
  page: string;
  /** Where to fix it in the source, when the page carried an xml:id we could trace. */
  source?: SourceLocation;
  /** The xml:id the finding sits inside, useful when no source line was found. */
  sourceId?: string;
}

export interface AccessibilityReport {
  pagesAudited: number;
  /** Pages skipped because of the caps below. */
  pagesSkipped: number;
  findings: AccessibilityFinding[];
  /** Rules that were checked, for a UI that lists what was verified. */
  rulesChecked: string[];
}

/** Enough pages to cover a book's chapters without auditing thousands of knowls. */
const MAX_PAGES = 80;
/** One generated page larger than this is truncated rather than read whole. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'output', 'generated-assets', '.proofdesk-data']);

const VAGUE_LINK_TEXT = new Set([
  'click here',
  'here',
  'link',
  'more',
  'read more',
  'learn more',
  'this',
  'this page',
  'details',
]);

const MEANINGLESS_ALT = /^(?:image|figure|picture|photo|graph|graphic|diagram|chart|img)\s*\d*$/i;

/** Elements whose `id` is worth using to attribute a finding to a section. */
const ID_BEARING = new Set(['section', 'chapter', 'div', 'article', 'figure', 'table', 'aside', 'li']);

interface TagToken {
  name: string;
  attrs: Record<string, string>;
  closing: boolean;
  selfClosing: boolean;
  /** Offset of the match in the HTML, used only for stable ordering. */
  index: number;
}

const TAG_PATTERN = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
const ATTR_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const decodeEntities = (value: string): string =>
  value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");

const parseAttrs = (raw: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  ATTR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_PATTERN.exec(raw)) !== null) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
};

/** Every tag in the document, in order. Text between tags is not tokenised. */
const tokenize = (html: string): TagToken[] => {
  const tokens: TagToken[] = [];
  TAG_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_PATTERN.exec(html)) !== null) {
    tokens.push({
      name: match[2].toLowerCase(),
      attrs: parseAttrs(match[3] || ''),
      closing: match[1] === '/',
      selfClosing: match[4] === '/',
      index: match.index,
    });
  }
  return tokens;
};

/** Visible text of an element, given the position just after its start tag. */
const textAfter = (html: string, from: number, tagName: string): string => {
  const close = new RegExp(`</${tagName}\\s*>`, 'i');
  const rest = html.slice(from);
  const end = rest.search(close);
  const inner = end === -1 ? rest.slice(0, 400) : rest.slice(0, end);
  return decodeEntities(inner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
};

/** Mathematics rendered to an image, rather than as text MathML/MathJax. */
const isMathImage = (attrs: Record<string, string>): boolean => {
  const src = (attrs.src || '').toLowerCase();
  const classes = (attrs.class || '').toLowerCase();
  if (/\b(?:math|latex|tex|mjx)\b/.test(classes)) return true;
  return /\/latex\/|latex2svg|mathjax|\/math\//.test(src);
};

const headingLevel = (name: string): number | null => {
  const match = /^h([1-6])$/.exec(name);
  return match ? Number.parseInt(match[1], 10) : null;
};

export const RULES_CHECKED = [
  'html-lang',
  'page-title',
  'img-alt',
  'img-alt-meaningless',
  'math-image-alt',
  'heading-order',
  'table-headers',
  'link-text',
  'empty-link',
  'duplicate-id',
  'iframe-title',
];

/**
 * Audits one built page. Pure: no filesystem, no clock, so it is direct to test.
 */
export const auditHtmlPage = (page: string, html: string): AccessibilityFinding[] => {
  const findings: AccessibilityFinding[] = [];
  const tokens = tokenize(html);

  const push = (finding: Omit<AccessibilityFinding, 'page'>) => findings.push({ page, ...finding });

  // Walk the document once, tracking the nearest ancestor carrying an id so a
  // finding can be attributed to the section it came from.
  const idStack: Array<{ name: string; id: string }> = [];
  const seenIds = new Map<string, number>();
  const headingLevels: number[] = [];
  let htmlLang: string | null = null;
  let sawHtml = false;
  let hasTitle = false;
  let tableStack: Array<{ hasHeader: boolean; id?: string }> = [];
  let pendingTextCheck: Array<{ name: string; from: number; attrs: Record<string, string>; id?: string }> = [];

  const currentId = (): string | undefined => idStack[idStack.length - 1]?.id;

  /** Resolves text of a started element now that we know where its tag ended. */
  const flushTextChecks = (upTo: number) => {
    if (pendingTextCheck.length === 0) return;
    const pending = pendingTextCheck;
    pendingTextCheck = [];
    for (const item of pending) {
      const text = textAfter(html, item.from, item.name);
      const label = (item.attrs['aria-label'] || item.attrs.title || '').trim() || text;
      if (item.name === 'a') {
        if (!label) {
          push({
            rule: 'empty-link',
            wcag: '2.4.4 Link Purpose (In Context)',
            severity: 'error',
            sourceId: item.id,
            message: 'A link has no text, so screen readers announce it as just "link".',
            hint: 'Give the link text that says where it goes, or remove it.',
          });
        } else if (VAGUE_LINK_TEXT.has(label.toLowerCase())) {
          push({
            rule: 'link-text',
            wcag: '2.4.4 Link Purpose (In Context)',
            severity: 'warning',
            sourceId: item.id,
            message: `Link text "${label}" does not say where the link goes.`,
            hint: 'Name the destination, e.g. "Section 3.2 on determinants" instead of "here".',
          });
        }
      }
    }
    void upTo;
  };

  for (const token of tokens) {
    flushTextChecks(token.index);

    if (!token.closing && token.name === 'html') {
      sawHtml = true;
      htmlLang = (token.attrs.lang || '').trim();
    }

    if (!token.closing && token.name === 'title') hasTitle = true;

    if (!token.closing && token.name === 'img') {
      const id = currentId();
      const alt = token.attrs.alt;
      const decorative = alt === '';

      if (alt === undefined) {
        const math = isMathImage(token.attrs);
        push({
          rule: math ? 'math-image-alt' : 'img-alt',
          wcag: '1.1.1 Non-text Content',
          severity: 'error',
          sourceId: id,
          message: math
            ? 'Mathematics rendered as an image has no alt text, so it is unreadable to a screen reader.'
            : 'An image has no alt attribute at all.',
          hint: math
            ? 'Prefer native MathML/MathJax output, or supply the LaTeX source as alt text.'
            : 'Add alt text describing what the image shows, or alt="" if it is purely decorative.',
        });
      } else if (decorative && isMathImage(token.attrs)) {
        push({
          rule: 'math-image-alt',
          wcag: '1.1.1 Non-text Content',
          severity: 'error',
          sourceId: id,
          message: 'Mathematics rendered as an image is marked decorative, so its content is lost.',
          hint: 'Give the expression as alt text, or build with MathJax so the math stays text.',
        });
      } else if (!decorative && MEANINGLESS_ALT.test(alt.trim())) {
        push({
          rule: 'img-alt-meaningless',
          wcag: '1.1.1 Non-text Content',
          severity: 'warning',
          sourceId: id,
          message: `Image alt text "${alt.trim()}" does not describe the image.`,
          hint: 'Say what the figure shows, including the axis labels or the key idea.',
        });
      }
    }

    const level = headingLevel(token.name);
    if (level !== null && !token.closing) {
      headingLevels.push(level);
    }

    if (!token.closing && token.name === 'table') {
      tableStack.push({ hasHeader: false, id: currentId() });
    }
    if (!token.closing && token.name === 'th' && tableStack.length > 0) {
      tableStack[tableStack.length - 1].hasHeader = true;
    }
    if (token.closing && token.name === 'table') {
      const table = tableStack.pop();
      if (table && !table.hasHeader) {
        push({
          rule: 'table-headers',
          wcag: '1.3.1 Info and Relationships',
          severity: 'warning',
          sourceId: table.id,
          message: 'A table has no header cells, so its columns have no announced meaning.',
          hint: 'Mark the header row cells as header cells so each column is named.',
        });
      }
    }

    if (!token.closing && token.name === 'a') {
      pendingTextCheck.push({ name: 'a', from: token.index, attrs: token.attrs, id: currentId() });
    }

    if (!token.closing && token.name === 'iframe') {
      if (!(token.attrs.title || '').trim()) {
        push({
          rule: 'iframe-title',
          wcag: '4.1.2 Name, Role, Value',
          severity: 'warning',
          sourceId: currentId(),
          message: 'An embedded frame has no title, so its purpose is not announced.',
          hint: 'Give the embedded content a title that says what it contains.',
        });
      }
    }

    // Track ids for duplicate detection and section attribution.
    if (!token.closing) {
      const id = (token.attrs.id || '').trim();
      if (id) {
        const count = (seenIds.get(id) || 0) + 1;
        seenIds.set(id, count);
        if (count === 2) {
          push({
            rule: 'duplicate-id',
            wcag: '4.1.1 Parsing',
            severity: 'error',
            sourceId: id,
            message: `The id "${id}" is used more than once on this page.`,
            hint: 'Give each element a unique xml:id.',
          });
        }
      }

      if (ID_BEARING.has(token.name) && id && !token.selfClosing) {
        idStack.push({ name: token.name, id });
      }
    } else if (ID_BEARING.has(token.name) && idStack.length > 0 && idStack[idStack.length - 1].name === token.name) {
      idStack.pop();
    }
  }

  flushTextChecks(html.length);

  if (sawHtml && !htmlLang) {
    push({
      rule: 'html-lang',
      wcag: '3.1.1 Language of Page',
      severity: 'error',
      message: 'The page does not declare a language, so screen readers may use the wrong voice.',
      hint: 'Set the document language in the project configuration.',
    });
  }

  if (!hasTitle) {
    push({
      rule: 'page-title',
      wcag: '2.4.2 Page Titled',
      severity: 'error',
      sourceId: currentId(),
      message: 'The page has no title, so browser tabs and screen-reader windows are anonymous.',
      hint: 'Give the page a title in the project configuration or the section.',
    });
  }

  // Heading order: the first heading should be an h1, and levels must not skip.
  if (headingLevels.length > 0 && headingLevels[0] !== 1) {
    push({
      rule: 'heading-order',
      wcag: '1.3.1 Info and Relationships',
      severity: 'warning',
      message: `The page starts at heading level ${headingLevels[0]} instead of 1.`,
      hint: 'Use one top-level heading per page so the outline starts at the right depth.',
    });
  }
  for (let i = 1; i < headingLevels.length; i += 1) {
    if (headingLevels[i] - headingLevels[i - 1] > 1) {
      push({
        rule: 'heading-order',
        wcag: '2.4.6 Headings and Labels',
        severity: 'warning',
        message: `Headings skip from level ${headingLevels[i - 1]} to ${headingLevels[i]}, so the outline has a hole.`,
        hint: 'Step through the heading levels one at a time.',
      });
      break;
    }
  }

  return findings;
};

/**
 * Maps PreTeXt `xml:id`s to the source file and line that defines them, so each
 * finding can be opened in the editor.
 */
export const buildSourceIndex = async (repoPath: string): Promise<Map<string, SourceLocation>> => {
  const index = new Map<string, SourceLocation>();
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!/\.(?:xml|ptx)$/i.test(entry.name)) continue;

      let text: string;
      try {
        text = await fs.readFile(full, 'utf-8');
      } catch {
        continue;
      }

      const relative = path.relative(repoPath, full).split(path.sep).join('/');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const match = /xml:id\s*=\s*"([A-Za-z0-9_.:-]+)"/.exec(lines[i]);
        if (!match) continue;
        const id = match[1];
        if (!index.has(id)) index.set(id, { path: relative, line: i + 1 });
      }
    }
  };

  await walk(repoPath);
  return index;
};

const collectHtmlPages = async (root: string): Promise<string[]> => {
  const pages: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    if (pages.length >= MAX_PAGES) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // Shallow names first: chapter pages sit at the top, knowls deeper down.
    entries.sort((a, b) => Number(b.isFile()) - Number(a.isFile()));
    for (const entry of entries) {
      if (pages.length >= MAX_PAGES) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'knowl') continue;
        await walk(full);
        continue;
      }
      if (/\.html?$/i.test(entry.name)) pages.push(full);
    }
  };
  await walk(root);
  return pages;
};

/** Audits a built book: every HTML page under `outputPath`, capped. */
export const auditBuiltOutput = async ({
  outputPath,
  repoPath,
}: {
  outputPath: string;
  repoPath: string;
}): Promise<AccessibilityReport> => {
  const pages = await collectHtmlPages(outputPath);
  const sourceIndex = await buildSourceIndex(repoPath);

  const findings: AccessibilityFinding[] = [];
  let pagesAudited = 0;
  let pagesSkipped = 0;

  for (const pagePath of pages) {
    let html: string;
    try {
      const stat = await fs.stat(pagePath);
      if (stat.size > MAX_PAGE_BYTES) {
        pagesSkipped += 1;
        continue;
      }
      html = await fs.readFile(pagePath, 'utf-8');
    } catch {
      pagesSkipped += 1;
      continue;
    }

    const page = path.relative(outputPath, pagePath).split(path.sep).join('/');
    pagesAudited += 1;

    for (const finding of auditHtmlPage(page, html)) {
      const source = finding.sourceId ? sourceIndex.get(finding.sourceId) : undefined;
      findings.push(source ? { ...finding, source } : finding);
    }
  }

  // Errors first, then by page, so the pane's first rows are the worst ones.
  findings.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    return a.page.localeCompare(b.page) || a.rule.localeCompare(b.rule);
  });

  return { pagesAudited, pagesSkipped, findings, rulesChecked: RULES_CHECKED };
};

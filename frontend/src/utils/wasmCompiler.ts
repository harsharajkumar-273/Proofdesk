import { loadPyodideRuntime } from './pyodideLoader';

// Python parser script to compile PreTeXt XML structures to HTML
// Exported so the escaping invariants below can be asserted in tests. The script runs inside
// Pyodide, so a unit test cannot execute it directly; what it can do is fail the moment an
// attribute is interpolated without going through esc().
export const pythonCompilerScript = `
import xml.etree.ElementTree as ET
from xml.parsers import expat
import re

LAST_UNSUPPORTED = []

def parse_with_lines(xml_content):
    # ElementTree does not expose where an element started, and the preview needs
    # that for click-to-source. Expat does, so the tree is built from its events.
    # Namespace processing is left off: tags keep their literal names, so an
    # xmlns declaration never prefixes them and line numbers are never shifted by
    # rewriting the document.
    parser = expat.ParserCreate()
    stack = []
    holder = {'root': None}

    def start(name, attrs):
        el = ET.Element(name, dict(attrs))
        el.set('_line', str(parser.CurrentLineNumber))
        if stack:
            stack[-1].append(el)
        elif holder['root'] is None:
            holder['root'] = el
        stack.append(el)

    def end(name):
        stack.pop()

    def chars(data):
        if not stack:
            return
        parent = stack[-1]
        if len(parent):
            last = parent[-1]
            last.tail = (last.tail or '') + data
        else:
            parent.text = (parent.text or '') + data

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = chars
    try:
        parser.Parse(xml_content, True)
    except expat.ExpatError as err:
        raise ET.ParseError(str(err))
    if holder['root'] is None:
        raise ET.ParseError('no element found')
    return holder['root']

def pretext_to_html(xml_content):
    # Raises ParseError if XML is invalid
    root = parse_with_lines(xml_content)

    def clean_text(text):
        return text if text else ""

    THEOREM_LIKE = ('theorem', 'lemma', 'corollary', 'proposition', 'definition',
                    'example', 'remark', 'claim', 'conjecture', 'axiom', 'principle')

    # Elements this draft renderer draws. Anything else is passed through as plain
    # text and reported, so the author knows the real build will look different.
    SUPPORTED_TAGS = set(THEOREM_LIKE) | {
        'pretext', 'article', 'book', 'chapter', 'section', 'subsection', 'subsubsection',
        'introduction', 'paragraphs', 'title', 'p', 'statement', 'solution', 'hint', 'answer',
        'exercise', 'proof', 'ol', 'ul', 'item', 'url', 'xref', 'image', 'figure', 'caption',
        'em', 'term', 'alert', 'q', 'blockquote', 'c', 'program', 'console', 'table', 'tabular',
        'row', 'cell', 'sidebyside', 'note', 'aside', 'warning', 'm', 'me', 'md', 'mdn', 'mrow',
    }
    # Metadata that is not part of the page and so is neither drawn nor reported.
    IGNORED_TAGS = {'docinfo', 'macros', 'latex-image-preamble'}

    def esc(value):
        # Attribute values come from the document and are interpolated into raw
        # HTML, so they must be escaped or a name= can inject live markup.
        return (str(value or '')
                .replace('&', '&amp;')
                .replace('<', '&lt;')
                .replace('>', '&gt;')
                .replace('"', '&quot;')
                .replace("'", '&#39;'))

    ALLOWED_URL_SCHEMES = ('http', 'https', 'mailto')

    def safe_url(value):
        # Escaping cannot help with this one. A javascript: URL contains no &, <, >
        # or quote for esc() to touch, so it survives untouched and runs on click.
        # The scheme has to be checked separately from the characters.
        raw = str(value or '').strip()
        if not raw:
            return ''
        # Browsers strip control characters and whitespace while reading a scheme,
        # so a tab or newline spliced into the middle of one still resolves. Probe a
        # stripped copy, but return the original so legitimate URLs are unaltered.
        probe = ''.join(ch for ch in raw if ord(ch) > 0x20).lower()
        head = probe.split('/')[0].split('?')[0].split('#')[0]
        if ':' in head and head.split(':', 1)[0] not in ALLOWED_URL_SCHEMES:
            return ''
        # Relative paths and fragments have no scheme at all and are left alone.
        return raw

    def title_of(node):
        # PreTeXt puts an environment's heading in a direct <title> child.
        child = node.find('title')
        return ''.join(child.itertext()).strip() if child is not None else ''

    def render_node_inner(node, parent_tag=None):
        tag = node.tag
        
        # Render math equations
        if tag == 'm':
            content = clean_text(node.text)
            tail = clean_text(node.tail)
            return f"\\\\({content}\\\\)" + tail
        elif tag == 'me':
            content = clean_text(node.text)
            tail = clean_text(node.tail)
            return f"\\\\[{content}\\\\]" + tail
        elif tag in ('md', 'mdn'):
            rows = []
            for child in node:
                if child.tag == 'mrow':
                    mrow_content = ""
                    if child.text:
                        mrow_content += child.text
                    for subchild in child:
                        mrow_content += render_node(subchild, parent_tag='mrow')
                    mrow_content = mrow_content.replace('\\\\amp', '&').replace('\\amp', '&').replace('&amp;', '&')
                    rows.append(mrow_content)
            content = " \\\\\\\\ \\n".join(rows)
            tail = clean_text(node.tail)
            return f"\\\\[\\\\begin{{aligned}}{content}\\\\end{{aligned}}\\\\]" + tail

        inner_html = ""
        if node.text:
            inner_html += node.text

        for child in node:
            inner_html += render_node(child, parent_tag=tag)

        tail_html = clean_text(node.tail)

        # Map PreTeXt tags to responsive classes
        if tag in ('pretext', 'article', 'book'):
            return f"<article class='pretext-content p-6 max-w-4xl mx-auto bg-white dark:bg-zinc-950 text-zinc-800 dark:text-zinc-200 font-sans leading-relaxed'>{inner_html}</article>{tail_html}"
        elif tag == 'introduction':
            return f"<div class='introduction border-b border-zinc-200 dark:border-zinc-800 pb-4 mb-6 italic text-zinc-550 dark:text-zinc-400'>{inner_html}</div>{tail_html}"
        elif tag == 'section':
            return f"<section class='section my-8'>{inner_html}</section>{tail_html}"
        elif tag == 'subsection':
            return f"<div class='subsection my-6'>{inner_html}</div>{tail_html}"
        elif tag == 'chapter':
            return f"<section class='chapter my-10'>{inner_html}</section>{tail_html}"
        elif tag == 'subsubsection':
            return f"<div class='subsubsection my-4'>{inner_html}</div>{tail_html}"
        elif tag == 'paragraphs':
            return f"<div class='paragraphs my-4'>{inner_html}</div>{tail_html}"
        elif tag == 'title':
            # Already promoted into the parent's header by the branches above.
            if parent_tag in THEOREM_LIKE or parent_tag == 'exercise':
                return tail_html
            if parent_tag == 'paragraphs':
                return f"<p class='paragraphs-title font-bold text-sm text-zinc-800 dark:text-zinc-200 mt-4 mb-1'>{inner_html}</p>{tail_html}"
            if parent_tag in ('pretext', 'article', 'book'):
                return f"<h1 class='text-2xl font-extrabold text-zinc-900 dark:text-white mt-2 mb-4 tracking-tight'>{inner_html}</h1>{tail_html}"
            elif parent_tag == 'section':
                return f"<h2 class='text-xl font-bold text-indigo-650 dark:text-indigo-400 mt-6 mb-3 border-b border-zinc-150 dark:border-zinc-800 pb-2'>{inner_html}</h2>{tail_html}"
            elif parent_tag == 'chapter':
                return f"<h1 class='text-2xl font-extrabold text-zinc-900 dark:text-white mt-2 mb-4 tracking-tight'>{inner_html}</h1>{tail_html}"
            elif parent_tag == 'subsection':
                return f"<h3 class='text-md font-bold text-zinc-855 dark:text-zinc-200 mt-4 mb-2'>{inner_html}</h3>{tail_html}"
            else:
                return f"<h4 class='text-sm font-bold text-zinc-800 dark:text-zinc-350 mt-2 mb-1'>{inner_html}</h4>{tail_html}"
        elif tag == 'p':
            return f"<p class='my-3 text-sm text-zinc-600 dark:text-zinc-300 leading-relaxed'>{inner_html}</p>{tail_html}"
        elif tag in THEOREM_LIKE:
            heading = title_of(node) or node.get('name', '')
            name_span = f" <span class='italic text-zinc-500'>({esc(heading)})</span>" if heading else ""
            return f"<div class='theorem-box bg-indigo-50/40 dark:bg-indigo-950/10 border-l-4 border-indigo-500 p-4 my-4 rounded-r-xl'><h3 class='text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400 flex items-center gap-1.5'>{tag.capitalize()}{name_span}</h3>{inner_html}</div>{tail_html}"
        elif tag == 'statement':
            return f"<div class='statement'>{inner_html}</div>{tail_html}"
        elif tag in ('solution', 'hint', 'answer'):
            label = tag.capitalize()
            return f"<details class='border border-zinc-200 dark:border-zinc-800 rounded-xl my-3 bg-zinc-50/20 dark:bg-zinc-900/10'><summary class='font-bold text-xs text-emerald-600 dark:text-emerald-400 cursor-pointer p-3 select-none'>{label} (click to expand)</summary><div class='p-4 border-t border-zinc-200 dark:border-zinc-800 text-sm'>{inner_html}</div></details>{tail_html}"
        elif tag == 'exercise':
            heading = title_of(node) or node.get('name', '')
            name_span = f" <span class='italic text-zinc-500'>({esc(heading)})</span>" if heading else ""
            return f"<div class='exercise-box bg-emerald-50/40 dark:bg-emerald-950/10 border-l-4 border-emerald-500 p-4 my-4 rounded-r-xl'><h3 class='text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400'>Exercise{name_span}</h3>{inner_html}</div>{tail_html}"
        elif tag == 'proof':
            return f"<details class='proof-details border border-zinc-200 dark:border-zinc-800 rounded-xl my-4 bg-zinc-50/20 dark:bg-zinc-900/10'><summary class='font-bold text-xs text-indigo-650 dark:text-indigo-400 cursor-pointer p-3 select-none hover:bg-zinc-50/50 dark:hover:bg-zinc-800/10 rounded-t-xl'>Proof (click to expand)</summary><div class='p-4 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950/50 rounded-b-xl text-sm'>{inner_html}</div></details>{tail_html}"
        elif tag == 'ol':
            return f"<ol class='list-decimal list-inside pl-4 my-3 flex flex-col gap-1.5 text-sm'>{inner_html}</ol>{tail_html}"
        elif tag == 'ul':
            return f"<ul class='list-disc list-inside pl-4 my-3 flex flex-col gap-1.5 text-sm'>{inner_html}</ul>{tail_html}"
        elif tag == 'item':
            return f"<li class='text-zinc-650 dark:text-zinc-300'>{inner_html}</li>{tail_html}"
        elif tag == 'url':
            href = esc(safe_url(node.get('href', '')))
            text = inner_html if inner_html else href
            return f"<a href='{href}' target='_blank' class='text-indigo-650 hover:underline dark:text-indigo-400 font-semibold'>{text}</a>{tail_html}"
        elif tag == 'xref':
            ref = esc(node.get('ref', ''))
            text = inner_html if inner_html else f"[{ref}]"
            return f"<a href='#{ref}' class='text-indigo-650 hover:underline dark:text-indigo-400 font-semibold'>{text}</a>{tail_html}"
        elif tag == 'image':
            source = esc(safe_url(node.get('source', '')))
            return f"<img src='{source}' class='mx-auto my-4 max-w-full rounded-lg shadow-sm border border-zinc-150 dark:border-zinc-800' />{tail_html}"
        elif tag == 'figure':
            return f"<figure class='my-6 p-4 border border-zinc-150 dark:border-zinc-800 rounded-xl bg-zinc-50/50 dark:bg-zinc-900/5'>{inner_html}</figure>{tail_html}"
        elif tag == 'caption':
            return f"<figcaption class='text-xs text-center text-zinc-500 mt-2 font-medium'>{inner_html}</figcaption>{tail_html}"
        elif tag == 'em':
            return f"<em class='italic'>{inner_html}</em>{tail_html}"
        elif tag == 'term':
            return f"<strong class='font-semibold text-zinc-900 dark:text-white'>{inner_html}</strong>{tail_html}"
        elif tag == 'alert':
            return f"<strong class='font-bold text-pink-600 dark:text-pink-400'>{inner_html}</strong>{tail_html}"
        elif tag == 'q':
            return f"<q class='italic'>{inner_html}</q>{tail_html}"
        elif tag == 'blockquote':
            return f"<blockquote class='border-l-4 border-zinc-300 dark:border-zinc-700 pl-4 my-4 italic text-sm text-zinc-600 dark:text-zinc-300'>{inner_html}</blockquote>{tail_html}"
        elif tag == 'c':
            return f"<code class='bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded text-xs font-mono text-pink-600 dark:text-pink-400'>{inner_html}</code>{tail_html}"
        elif tag in ('program', 'console'):
            return f"<pre class='bg-zinc-900 text-zinc-100 p-4 rounded-xl font-mono text-xs overflow-x-auto my-4 border border-zinc-800'>{inner_html}</pre>{tail_html}"
        elif tag == 'table':
            return f"<div class='my-6'>{inner_html}</div>{tail_html}"
        elif tag == 'tabular':
            return f"<table class='w-full text-sm border-collapse my-3 border border-zinc-200 dark:border-zinc-800'>{inner_html}</table>{tail_html}"
        elif tag == 'row':
            return f"<tr class='border-b border-zinc-200 dark:border-zinc-800'>{inner_html}</tr>{tail_html}"
        elif tag == 'cell':
            return f"<td class='px-3 py-2 align-top'>{inner_html}</td>{tail_html}"
        elif tag == 'sidebyside':
            return f"<div class='flex flex-col md:flex-row gap-4 my-6'>{inner_html}</div>{tail_html}"
        elif tag in ('note', 'aside', 'warning'):
            border_color = 'border-amber-500' if tag == 'warning' else 'border-zinc-400'
            bg_color = 'bg-amber-50/40 dark:bg-amber-950/10' if tag == 'warning' else 'bg-zinc-50/40 dark:bg-zinc-800/10'
            title = tag.capitalize()
            return f"<div class='{bg_color} border-l-4 {border_color} p-4 my-4 rounded-r-xl'><h4 class='text-xs font-bold uppercase tracking-wider text-zinc-700 dark:text-zinc-350 mb-1'>{title}</h4>{inner_html}</div>{tail_html}"
        elif tag in IGNORED_TAGS:
            return tail_html
        else:
            return f"{inner_html}{tail_html}"

    LINE_TAGS = SUPPORTED_TAGS - {'title', 'm', 'me', 'md', 'mdn', 'mrow'}
    LINE_ATTR = re.compile(r"^<([a-zA-Z0-9]+)(?=[ >])")
    unsupported = {}

    def render_node(node, parent_tag=None):
        tag = node.tag
        if tag not in SUPPORTED_TAGS and tag not in IGNORED_TAGS:
            entry = unsupported.setdefault(tag, {'tag': tag, 'line': int(node.get('_line') or 0), 'count': 0})
            entry['count'] += 1
        html = render_node_inner(node, parent_tag)
        line = node.get('_line')
        if line and tag in LINE_TAGS:
            html = LINE_ATTR.sub(lambda m: "<" + m.group(1) + " data-src-line='" + line + "'", html, count=1)
        return html

    result = render_node(root)
    LAST_UNSUPPORTED[:] = list(unsupported.values())
    return result
`;

/**
 * A local workspace file to make available to the preview.
 *
 * Only `.css` and `.js` are used; anything else is ignored. Contents are
 * inlined rather than linked because a `srcDoc` iframe has no base URL and no
 * server behind it, so a relative `<link href="styles.css">` could never
 * resolve.
 */
export interface WorkspaceAsset {
  path: string;
  content: string;
}

const hasExtension = (path: string, ext: string): boolean =>
  path.toLowerCase().endsWith(ext);

/**
 * Escapes a closing tag sequence so file contents can't terminate the element
 * they're inlined into. A stylesheet containing the literal text "</style>", or
 * a script containing "</script>", would otherwise end the block early and
 * corrupt the rest of the document.
 */
const escapeClosingTag = (content: string, tagName: string): string =>
  content.replace(new RegExp(`</(${tagName})`, 'gi'), '<\\/$1');

/** Inlines workspace stylesheets as <style> blocks, in the order given. */
const buildAssetStyles = (assets: WorkspaceAsset[]): string =>
  assets
    .filter((asset) => hasExtension(asset.path, '.css'))
    .map(
      (asset) =>
        `  <style data-proofdesk-asset="${escapeHtmlAttribute(asset.path)}">\n${escapeClosingTag(asset.content, 'style')}\n  </style>`,
    )
    .join('\n');

/** Inlines workspace scripts as <script> blocks, in the order given. */
const buildAssetScripts = (assets: WorkspaceAsset[]): string =>
  assets
    .filter((asset) => hasExtension(asset.path, '.js'))
    .map(
      (asset) =>
        `  <script data-proofdesk-asset="${escapeHtmlAttribute(asset.path)}">\n${escapeClosingTag(asset.content, 'script')}\n  </script>`,
    )
    .join('\n');

/** Escapes a value for safe use inside a double-quoted HTML attribute. */
const escapeHtmlAttribute = (value: string): string =>
  String(value ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

/** An element the draft renderer cannot draw, found in the source. */
export interface UnsupportedElement {
  tag: string;
  /** 1-based line of the first occurrence. */
  line: number;
  count: number;
}

export interface WasmCompileResult {
  html: string;
  unsupported: UnsupportedElement[];
}

/** Message the preview posts to the editor when a rendered block is clicked. */
export const GOTO_SOURCE_MESSAGE = 'proofdesk:goto-source';
/** Message the editor posts to the preview to highlight the block at a line. */
export const HIGHLIGHT_LINE_MESSAGE = 'proofdesk:highlight-line';

const KATEX_BASE = '/vendor/katex';

/**
 * Stylesheet text of the running app.
 *
 * The draft's classes are Tailwind utilities, and Tailwind already generates
 * every class named in this file for the app itself. Reusing that stylesheet
 * means the preview needs no CDN, so it works offline and cannot be broken by a
 * blocked third party.
 */
const collectAppStyles = (): string => {
  if (typeof document === 'undefined') return '';
  const chunks: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      chunks.push(Array.from(sheet.cssRules).map((rule) => rule.cssText).join('\n'));
    } catch {
      // A cross-origin sheet cannot be read; the preview does not depend on one.
    }
  }
  return escapeClosingTag(chunks.join('\n'), 'style');
};

const pluralise = (count: number, word: string): string => (count === 1 ? word : `${word}s`);

/**
 * Banner naming the elements the draft left out, so an author does not mistake a
 * partial preview for the finished book.
 */
export const buildUnsupportedBanner = (unsupported: UnsupportedElement[]): string => {
  if (unsupported.length === 0) return '';
  const items = unsupported
    .map((item) => {
      const where = item.line > 0 ? ` (line ${item.line}${item.count > 1 ? `, ${item.count} times` : ''})` : '';
      return `<code>&lt;${escapeHtmlAttribute(item.tag)}&gt;</code>${where}`;
    })
    .join(', ');
  return `<div role="note" data-proofdesk-draft-banner style="position:sticky;top:0;z-index:50;margin:0;padding:8px 14px;background:#fef3c7;color:#78350f;border-bottom:1px solid #f59e0b;font:12px/1.5 ui-sans-serif,system-ui,sans-serif;">
  <strong>This draft can't show ${unsupported.length} ${pluralise(unsupported.length, 'element type')}:</strong> ${items}.
  They appear as plain text here. Use <em>Cloud build</em> to see how they look in the book.
</div>`;
};

/** Runs inside the preview: click-to-source and cursor highlight. */
const PREVIEW_BRIDGE_SCRIPT = `
(function () {
  var GOTO = '${GOTO_SOURCE_MESSAGE}';
  var HIGHLIGHT = '${HIGHLIGHT_LINE_MESSAGE}';
  var style = document.createElement('style');
  style.textContent = '[data-src-line]{cursor:pointer}.pd-active-block{outline:2px solid #6366f1;outline-offset:2px;border-radius:4px}';
  document.head.appendChild(style);
  document.addEventListener('click', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-src-line]') : null;
    if (!target) return;
    var line = parseInt(target.getAttribute('data-src-line'), 10);
    if (line > 0 && window.parent !== window) window.parent.postMessage({ type: GOTO, line: line }, '*');
  });
  window.addEventListener('message', function (event) {
    if (!event.data || event.data.type !== HIGHLIGHT) return;
    var wanted = event.data.line, best = null, bestLine = -1;
    document.querySelectorAll('[data-src-line]').forEach(function (el) {
      var l = parseInt(el.getAttribute('data-src-line'), 10);
      if (l <= wanted && l >= bestLine) { best = el; bestLine = l; }
    });
    document.querySelectorAll('.pd-active-block').forEach(function (el) { el.classList.remove('pd-active-block'); });
    if (best) { best.classList.add('pd-active-block'); best.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  });
})();
`;

const readUnsupported = (pyodide: { runPython: (code: string) => unknown }): UnsupportedElement[] => {
  try {
    const raw = pyodide.runPython('import json; json.dumps(LAST_UNSUPPORTED)');
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as UnsupportedElement[]) : [];
  } catch {
    return [];
  }
};

/**
 * Compiles a PreTeXt XML string into HTML client-side, and reports which
 * elements the draft renderer could not draw.
 *
 * @param xmlContent The PreTeXt XML to compile.
 * @param assets Optional local workspace CSS/JS to inline into the preview.
 */
export const compilePretextXmlWasmDetailed = async (
  xmlContent: string,
  assets: WorkspaceAsset[] = [],
): Promise<WasmCompileResult> => {
  const pyodide = await loadPyodideRuntime();

  // Load parser helper function inside pyodide environment
  pyodide.runPython(pythonCompilerScript);

  // Safely pass content via globals
  pyodide.globals.set('xml_to_compile', xmlContent);

  let compiledBody = '';
  try {
    compiledBody = pyodide.runPython('pretext_to_html(xml_to_compile)');
  } catch (pyodideErr) {
    const rawMessage = pyodideErr instanceof Error ? pyodideErr.message : String(pyodideErr);
    let cleanMessage = rawMessage;
    const match = rawMessage.match(/(?:ParseError|Exception|ValueError):\s*(.+)/i);
    if (match && match[1]) {
      cleanMessage = match[1].trim();
    } else {
      const lines = rawMessage.trim().split('\n');
      if (lines.length > 0) {
        cleanMessage = lines[lines.length - 1];
      }
    }
    throw new Error(`XML Parse Error: ${cleanMessage}`);
  }

  const unsupported = readUnsupported(pyodide);

  // Local workspace assets: stylesheets go in <head> so they cascade over the
  // defaults below, scripts go after the body content so the DOM they act on
  // already exists.
  const assetStyles = buildAssetStyles(assets);
  const assetScripts = buildAssetScripts(assets);
  const appStyles = collectAppStyles();

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="${KATEX_BASE}/katex.min.css">
  <script defer src="${KATEX_BASE}/katex.min.js"></script>
  <script defer src="${KATEX_BASE}/contrib/auto-render.min.js" onload="renderMathInElement(document.body, { delimiters: [{left: '$$', right: '$$', display: true}, {left: '\\\\[', right: '\\\\]', display: true}, {left: '\\\\(', right: '\\\\)', display: false}, {left: '$', right: '$', display: false}], ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option'], ignoredClasses: ['no-math'] });"></script>
  <style data-proofdesk-app-styles>
${appStyles}
  </style>
  <script>
    // Match dark mode class from parent window
    const checkTheme = () => {
      try {
        const dark = window.parent.document.documentElement.classList.contains('dark');
        document.documentElement.classList.toggle('dark', dark);
      } catch (e) { /* parent not readable; keep the default theme */ }
    };
    setInterval(checkTheme, 500);
    window.addEventListener('load', checkTheme);
  </script>
  <style>
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    }
  </style>
${assetStyles}
</head>
<body class="bg-white dark:bg-zinc-950 text-zinc-800 dark:text-zinc-200 transition-colors duration-200">
  ${buildUnsupportedBanner(unsupported)}
  ${compiledBody}
  <script>${PREVIEW_BRIDGE_SCRIPT}</script>
${assetScripts}
</body>
</html>`;

  return { html, unsupported };
};

/** Compiles PreTeXt XML to preview HTML. See {@link compilePretextXmlWasmDetailed}. */
export const compilePretextXmlWasm = async (
  xmlContent: string,
  assets: WorkspaceAsset[] = [],
): Promise<string> => (await compilePretextXmlWasmDetailed(xmlContent, assets)).html;

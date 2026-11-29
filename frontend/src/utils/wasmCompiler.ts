import { loadPyodideRuntime } from './pyodideLoader';

// Python parser script to compile PreTeXt XML structures to HTML
// Exported so the escaping invariants below can be asserted in tests. The script runs inside
// Pyodide, so a unit test cannot execute it directly; what it can do is fail the moment an
// attribute is interpolated without going through esc().
export const pythonCompilerScript = `
import xml.etree.ElementTree as ET
import re

def pretext_to_html(xml_content):
    # Strip xmlns prefix declaration to simplify standard parsing
    xml_content = re.sub(r'\\s+xmlns="[^"]+"', '', xml_content, count=1)
    
    # Raises ParseError if XML is invalid
    root = ET.fromstring(xml_content)

    def clean_text(text):
        return text if text else ""

    THEOREM_LIKE = ('theorem', 'lemma', 'corollary', 'proposition', 'definition',
                    'example', 'remark', 'claim', 'conjecture', 'axiom', 'principle')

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

    def render_node(node, parent_tag=None):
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
        if tag == 'pretext' and (node.find('article') is not None or node.find('book') is not None):
            # The <article> or <book> inside supplies the page wrapper; wrapping the root too would nest two.
            return f"{inner_html}{tail_html}"
        elif tag == 'docinfo':
            # Document settings and LaTeX macros, not content: printing them would show raw markup in the preview.
            return tail_html
        elif tag in ('pretext', 'article', 'book'):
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
            return f"<ol class='list-decimal list-outside pl-6 my-3 flex flex-col gap-1.5 text-sm'>{inner_html}</ol>{tail_html}"
        elif tag == 'ul':
            return f"<ul class='list-disc list-outside pl-6 my-3 flex flex-col gap-1.5 text-sm'>{inner_html}</ul>{tail_html}"
        elif tag in ('item', 'li'):
            # PreTeXt's list item is <li>; <item> is kept for older sample documents.
            # Real PreTeXt wraps an item's text in <p>; keep that block inline with the marker, with tight spacing.
            return f"<li class='text-zinc-650 dark:text-zinc-300 [&>p]:my-1'>{inner_html}</li>{tail_html}"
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
        else:
            return f"{inner_html}{tail_html}"

    return render_node(root)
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

/**
 * Compiles a PreTeXt XML string into modern interactive HTML layout client-side.
 * Runs inside browser Pyodide runtime.
 *
 * @param xmlContent The PreTeXt XML to compile.
 * @param assets Optional local workspace CSS/JS to inline into the preview so
 *   custom styles and interactive components render in WASM mode.
 */
export const compilePretextXmlWasm = async (
  xmlContent: string,
  assets: WorkspaceAsset[] = [],
): Promise<string> => {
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

  // Local workspace assets: stylesheets go in <head> so they cascade over the
  // defaults below, scripts go after the body content so the DOM they act on
  // already exists.
  const assetStyles = buildAssetStyles(assets);
  const assetScripts = buildAssetScripts(assets);

  // Wrap compiled body with Tailwind styles, KaTeX script tags, and dark-mode integration
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.css">
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.js"></script>
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/contrib/auto-render.min.js" onload="renderMathInElement(document.body, { delimiters: [{left: '$$', right: '$$', display: true}, {left: '\\\\[', right: '\\\\]', display: true}, {left: '\\\\(', right: '\\\\)', display: false}, {left: '$', right: '$', display: false}], ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option'], ignoredClasses: ['no-math'] });"></script>
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      darkMode: 'class',
    }
    // Match dark mode class from parent window
    const checkTheme = () => {
      if (document.documentElement) {
        if (window.parent.document.documentElement.classList.contains('dark')) {
          document.documentElement.classList.add('dark');
        } else {
          document.documentElement.classList.remove('dark');
        }
      }
    };
    setInterval(checkTheme, 500);
    window.onload = checkTheme;
  </script>
  <style>
    body {
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    }
  </style>
${assetStyles}
</head>
<body class="bg-white dark:bg-zinc-950 text-zinc-800 dark:text-zinc-200 transition-colors duration-200">
  ${compiledBody}
${assetScripts}
</body>
</html>`;
};

/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  compilePretextXmlWasm,
  compilePretextXmlWasmDetailed,
  buildUnsupportedBanner,
  GOTO_SOURCE_MESSAGE,
  HIGHLIGHT_LINE_MESSAGE,
  pythonCompilerScript,
  resolveIncludePath,
  findIncludeHrefs,
  collectIncludeFiles,
} from './wasmCompiler';
import { loadPyodideRuntime } from './pyodideLoader';

// Mock pyodide load runtime function
vi.mock('./pyodideLoader', () => ({
  loadPyodideRuntime: vi.fn(),
}));

describe('WebAssembly PreTeXt Compiler Runtime', () => {
  let mockGlobals: Record<string, any> = {};

  const mockPyodide = {
    runPython: vi.fn((script: string) => {
      // Intercept and mock python's pretext_to_html execution
      if (script === 'pretext_to_html(xml_to_compile)') {
        const xml = mockGlobals['xml_to_compile'] || '';
        
        if (xml.includes('<invalid>')) {
          throw new Error('Python traceback:\nxml.etree.ElementTree.ParseError: mismatched tag: line 5, column 12');
        }
        if (xml.includes('<theorem name="Pythagoras">')) {
          return "<div class='theorem-box border-indigo-500'>Theorem (Pythagoras)</div>";
        }
        if (xml.includes('<proof>')) {
          return "<details class='proof-details'>Proof</details>";
        }
        return "<article class='pretext-content'>Simple XML Content</article>";
      }
      return '';
    }),
    globals: {
      set: vi.fn((key: string, val: unknown) => {
        mockGlobals[key] = val;
      }),
      get: vi.fn((key: string) => mockGlobals[key]),
    },
  };

  beforeEach(() => {
    mockGlobals = {};
    vi.clearAllMocks();
    vi.mocked(loadPyodideRuntime).mockResolvedValue(mockPyodide);
  });

  it('compiles standard PreTeXt XML markup via mock WebAssembly runtime', async () => {
    const xml = `
      <pretext>
        <article>
          <title>Simple Book</title>
          <p>This is a paragraph.</p>
        </article>
      </pretext>
    `;

    const html = await compilePretextXmlWasm(xml);

    expect(loadPyodideRuntime).toHaveBeenCalled();
    expect(mockPyodide.runPython).toHaveBeenCalledWith('pretext_to_html(xml_to_compile)');
    expect(html).toContain('Simple XML Content');
    expect(html).toContain('/vendor/katex/katex.min.css');
    // Nothing may be fetched from a third-party CDN: the draft must work offline.
    expect(html).not.toMatch(/https?:\/\/(cdn\.|unpkg|cdnjs)/);
  });

  it('compiles theorem elements correctly', async () => {
    const xml = `
      <theorem name="Pythagoras">
        <p>a^2 + b^2 = c^2</p>
      </theorem>
    `;

    const html = await compilePretextXmlWasm(xml);

    expect(html).toContain("Theorem (Pythagoras)");
    expect(html).toContain("class='theorem-box");
  });

  it('compiles proof collapsible elements correctly', async () => {
    const xml = `
      <proof>
        <p>Simple math proof lines.</p>
      </proof>
    `;

    const html = await compilePretextXmlWasm(xml);

    expect(html).toContain("class='proof-details'");
  });

  it('throws clean XML Parse Error when XML parsing fails', async () => {
    const xml = `<invalid>bad XML`;
    await expect(compilePretextXmlWasm(xml)).rejects.toThrow('XML Parse Error: mismatched tag: line 5, column 12');
  });
});

describe('WASM preview: local workspace assets (issue #16)', () => {
  let mockGlobals: Record<string, any> = {};
  const mockPyodide = {
    runPython: vi.fn((script: string) =>
      script === 'pretext_to_html(xml_to_compile)' ? '<article>Body</article>' : '',
    ),
    globals: {
      set: vi.fn((key: string, val: unknown) => { mockGlobals[key] = val; }),
      get: vi.fn((key: string) => mockGlobals[key]),
    },
  };

  beforeEach(() => {
    mockGlobals = {};
    vi.clearAllMocks();
    vi.mocked(loadPyodideRuntime).mockResolvedValue(mockPyodide);
  });

  const XML = '<pretext><article><p>Hi</p></article></pretext>';

  it('renders unchanged when no assets are supplied (existing callers keep working)', async () => {
    const html = await compilePretextXmlWasm(XML);
    expect(html).toContain('<article>Body</article>');
    expect(html).not.toContain('data-proofdesk-asset');
  });

  it('inlines a workspace stylesheet into the head', async () => {
    const html = await compilePretextXmlWasm(XML, [
      { path: 'styles.css', content: '.badge { color: rebeccapurple; }' },
    ]);
    expect(html).toContain('.badge { color: rebeccapurple; }');
    expect(html).toContain('data-proofdesk-asset="styles.css"');
    // must land before </head> so it can cascade over the defaults
    expect(html.indexOf('rebeccapurple')).toBeLessThan(html.indexOf('</head>'));
  });

  it('inlines a workspace script after the body content', async () => {
    const html = await compilePretextXmlWasm(XML, [
      { path: 'interactive.js', content: 'window.__ready = true;' },
    ]);
    expect(html).toContain('window.__ready = true;');
    // must come after the compiled body, so the DOM it touches exists
    expect(html.indexOf('window.__ready')).toBeGreaterThan(html.indexOf('<article>Body</article>'));
  });

  it('ignores assets that are neither CSS nor JS', async () => {
    const html = await compilePretextXmlWasm(XML, [
      { path: 'notes.md', content: '# not an asset' },
      { path: 'diagram.svg', content: '<svg/>' },
    ]);
    expect(html).not.toContain('not an asset');
    expect(html).not.toContain('data-proofdesk-asset');
  });

  it('preserves the order assets are given in', async () => {
    const html = await compilePretextXmlWasm(XML, [
      { path: 'a.css', content: '.a{}' },
      { path: 'b.css', content: '.b{}' },
    ]);
    expect(html.indexOf('.a{}')).toBeLessThan(html.indexOf('.b{}'));
  });

  it('handles both CSS and JS together', async () => {
    const html = await compilePretextXmlWasm(XML, [
      { path: 'styles.css', content: '.x{}' },
      { path: 'interactive.js', content: 'const y = 1;' },
    ]);
    expect(html).toContain('.x{}');
    expect(html).toContain('const y = 1;');
    expect(html.indexOf('.x{}')).toBeLessThan(html.indexOf('const y = 1;'));
  });

  it('stops a script containing "</script>" from terminating the block early', async () => {
    // A JS file with this sequence in a template or regex would otherwise close
    // the <script> element and dump the remainder of the file as live markup.
    const html = await compilePretextXmlWasm(XML, [
      { path: 'evil.js', content: 'const t = "</script><h1>injected</h1>";' },
    ]);
    // The terminator is neutralised, so the payload stays inside the JS string
    // rather than becoming real markup.
    expect(html).toContain('<\\/script>');
    const blockStart = html.indexOf('data-proofdesk-asset="evil.js"');
    expect(html.indexOf('<h1>injected</h1>')).toBeLessThan(
      html.indexOf('</script>', blockStart),
    );
  });

  it('stops a stylesheet containing "</style>" from terminating the block early', async () => {
    const html = await compilePretextXmlWasm(XML, [
      { path: 'evil.css', content: '/* </style><h1>injected</h1> */' },
    ]);
    expect(html).toContain('<\\/style>');
    const blockStart = html.indexOf('data-proofdesk-asset="evil.css"');
    expect(html.indexOf('<h1>injected</h1>')).toBeLessThan(
      html.indexOf('</style>', blockStart),
    );
  });

  it('escapes the asset path used in the data attribute', async () => {
    // The path is attacker-shaped but must still carry a real asset extension,
    // otherwise it is filtered out before it reaches the attribute.
    const html = await compilePretextXmlWasm(XML, [
      { path: 'a" onload="alert(1).css', content: '.z{}' },
    ]);
    expect(html).not.toContain('onload="alert(1)');
    expect(html).toContain('&quot;');
  });

  it('tolerates an empty asset list and empty contents', async () => {
    const html = await compilePretextXmlWasm(XML, [{ path: 'empty.css', content: '' }]);
    expect(html).toContain('data-proofdesk-asset="empty.css"');
    expect(html).toContain('<article>Body</article>');
  });
});


/**
 * Regression tests for the stored XSS reported in issue #99.
 *
 * The vulnerable code is Python running inside Pyodide. The mock above returns canned strings
 * rather than executing it — there is no interpreter in a Vitest process to execute it with — so
 * these assert the invariants of the generated script instead. They go red the moment an attribute
 * is interpolated without being escaped, which is the shape of the original bug.
 *
 * The behaviour itself was verified by extracting the script and running it under CPython, which
 * works because it only uses `xml.etree.ElementTree` and `re` from the standard library. Before the
 * fix, `<url href="x' onclick='...">` produced `<a href='x' onclick='...' target='_blank' ...>` —
 * a live event handler. After it, the quote arrives as `&#39;` and stays inside the value.
 */
describe('PreTeXt compiler attribute escaping (issue #99)', () => {
  /** The line where an attribute is read off the XML node, ignoring indentation. */
  const assignmentFor = (attribute: string): string => {
    const line = pythonCompilerScript
      .split('\n')
      .find((candidate) => candidate.includes(`node.get('${attribute}'`));
    expect(line, `no line reads the ${attribute} attribute`).toBeDefined();
    return (line as string).trim();
  };

  describe('the escaping helpers exist', () => {
    it('defines esc()', () => {
      expect(pythonCompilerScript).toContain('def esc(value):');
    });

    it('replaces the ampersand before the other characters', () => {
      // Otherwise `&lt;` becomes a way to smuggle `<` back in after the fact.
      const escBody = pythonCompilerScript.slice(pythonCompilerScript.indexOf('def esc(value):'));
      expect(escBody.indexOf("replace('&'")).toBeGreaterThan(-1);
      expect(escBody.indexOf("replace('&'")).toBeLessThan(escBody.indexOf("replace('<'"));
    });

    it("escapes the single quote, which is what the generated attributes are quoted with", () => {
      expect(pythonCompilerScript).toContain("&#39;");
    });

    it('defines safe_url()', () => {
      expect(pythonCompilerScript).toContain('def safe_url(value):');
    });

    it('allows only http, https and mailto', () => {
      expect(pythonCompilerScript).toContain("ALLOWED_URL_SCHEMES = ('http', 'https', 'mailto')");
    });

    it('lowercases the scheme before comparing it', () => {
      // Without this, `JaVaScRiPt:` walks straight through the allow-list.
      const body = pythonCompilerScript.slice(pythonCompilerScript.indexOf('def safe_url(value):'));
      expect(body).toContain('.lower()');
    });

    it('ignores control characters while reading the scheme', () => {
      // Browsers strip them, so `java\tscript:` still resolves; the probe must strip them too.
      const body = pythonCompilerScript.slice(pythonCompilerScript.indexOf('def safe_url(value):'));
      expect(body).toContain('ord(ch) > 0x20');
    });

    it('returns an empty string for a rejected scheme rather than the original', () => {
      const body = pythonCompilerScript.slice(pythonCompilerScript.indexOf('def safe_url(value):'));
      expect(body).toContain("return ''");
    });
  });

  describe('every attribute reaching the HTML is escaped at the point it is read', () => {
    it('escapes href on <url> and checks its scheme', () => {
      expect(assignmentFor('href')).toBe("href = esc(safe_url(node.get('href', '')))");
    });

    it('escapes source on <image> and checks its scheme', () => {
      expect(assignmentFor('source')).toBe("source = esc(safe_url(node.get('source', '')))");
    });

    it('escapes ref on <xref>', () => {
      // Emitted as `#{ref}`, so it is always a fragment and cannot carry a scheme of its own.
      expect(assignmentFor('ref')).toBe("ref = esc(node.get('ref', ''))");
    });

    it('still escapes the name on theorem-like and exercise environments', () => {
      // These were already escaped before this change. Pinned so they stay that way.
      const escapedHeadings = pythonCompilerScript.match(/esc\(heading\)/g) ?? [];
      expect(escapedHeadings.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('nothing bypasses the escaping', () => {
    it('never reads an attribute straight into an f-string', () => {
      // `f"<a href='{node.get(\'href\', \'\')}'"` would sidestep every assertion above.
      expect(pythonCompilerScript).not.toMatch(/\{node\.get\(/);
    });

    it('emits the attributes from the escaped locals', () => {
      expect(pythonCompilerScript).toContain("<a href='{href}'");
      expect(pythonCompilerScript).toContain("<img src='{source}'");
      expect(pythonCompilerScript).toContain("<a href='#{ref}'");
    });
  });
});

describe('WASM preview: trust, offline and click-to-source', () => {
  let mockGlobals: Record<string, any> = {};
  const makePyodide = (unsupportedJson: string) => ({
    runPython: vi.fn((script: string) => {
      if (script === 'pretext_to_html(xml_to_compile)') return "<p data-src-line='3'>Hi</p>";
      if (script.includes('LAST_UNSUPPORTED')) return unsupportedJson;
      return '';
    }),
    globals: { set: vi.fn((k: string, v: unknown) => { mockGlobals[k] = v; }), get: vi.fn() },
  });

  beforeEach(() => { mockGlobals = {}; });

  it('puts a banner naming unsupported elements at the top of the page', async () => {
    vi.mocked(loadPyodideRuntime).mockResolvedValue(makePyodide('[{"tag":"video","line":8,"count":2}]'));
    const { html, unsupported } = await compilePretextXmlWasmDetailed('<pretext/>');
    expect(unsupported).toEqual([{ tag: 'video', line: 8, count: 2 }]);
    expect(html).toContain('data-proofdesk-draft-banner');
    expect(html).toContain('&lt;video&gt;');
    expect(html).toContain('line 8, 2 times');
    expect(html.indexOf('data-proofdesk-draft-banner')).toBeLessThan(html.indexOf("data-src-line='3'"));
  });

  it('shows no banner when everything was drawn', async () => {
    vi.mocked(loadPyodideRuntime).mockResolvedValue(makePyodide('[]'));
    const { html } = await compilePretextXmlWasmDetailed('<pretext/>');
    expect(html).not.toContain('data-proofdesk-draft-banner');
  });

  it('escapes element names in the banner', () => {
    const banner = buildUnsupportedBanner([{ tag: '<img src=x>', line: 1, count: 1 }]);
    expect(banner).not.toContain('<img src=x>');
  });

  it('wires click-to-source and cursor highlight into the page', async () => {
    vi.mocked(loadPyodideRuntime).mockResolvedValue(makePyodide('[]'));
    const html = await compilePretextXmlWasm('<pretext/>');
    expect(html).toContain(GOTO_SOURCE_MESSAGE);
    expect(html).toContain(HIGHLIGHT_LINE_MESSAGE);
  });

  it('survives a runtime that cannot report unsupported elements', async () => {
    vi.mocked(loadPyodideRuntime).mockResolvedValue(makePyodide('not json'));
    const { unsupported } = await compilePretextXmlWasmDetailed('<pretext/>');
    expect(unsupported).toEqual([]);
  });
});

describe('WASM preview: lists, alt text, includes and full-build boxes', () => {
  it('draws <li> the way it draws <item>', () => {
    expect(pythonCompilerScript).toMatch(/'item', 'li'/);
    expect(pythonCompilerScript).toContain("elif tag in ('item', 'li'):");
  });

  it("puts an image's shortdescription into its alt text, escaped", () => {
    expect(pythonCompilerScript).toContain("for name in ('shortdescription', 'description'):");
    expect(pythonCompilerScript).toContain("alt = esc(alt_text_of(node))");
    expect(pythonCompilerScript).toContain("alt='{alt}'");
  });

  it('does not print the shortdescription as body text', () => {
    expect(pythonCompilerScript).toMatch(/IGNORED_TAGS = \{[^}]*'shortdescription'/);
  });

  it('shows a needs-a-full-build box for latex-image and interactive', () => {
    expect(pythonCompilerScript).toContain("'latex-image': 'LaTeX image'");
    expect(pythonCompilerScript).toContain("'interactive': 'Interactive'");
    expect(pythonCompilerScript).toContain('needs a full build.');
    // The raw TikZ or JavaScript must never reach the page as text.
    expect(pythonCompilerScript).toContain('return needs_build_box(tag, alt_text_of(node), clean_text(node.tail))');
  });

  it('follows xi:include through the include map and guards against loops', () => {
    expect(pythonCompilerScript).toContain("if tag == 'xi:include':");
    expect(pythonCompilerScript).toContain("json.loads(globals().get('include_files_json') or '{}')");
    expect(pythonCompilerScript).toContain('if path in include_stack or len(include_stack) > MAX_INCLUDE_DEPTH:');
  });

  describe('resolveIncludePath', () => {
    it('resolves relative to the including file', () => {
      expect(resolveIncludePath('source/main.ptx', 'ch-vectors.ptx')).toBe('source/ch-vectors.ptx');
      expect(resolveIncludePath('source/ch/one.ptx', '../two.ptx')).toBe('source/two.ptx');
      expect(resolveIncludePath('main.ptx', './a/b.ptx')).toBe('a/b.ptx');
    });

    it('refuses paths that leave the workspace or name another host', () => {
      expect(resolveIncludePath('source/main.ptx', '../../etc/passwd')).toBe('');
      expect(resolveIncludePath('source/main.ptx', '/etc/passwd')).toBe('');
      expect(resolveIncludePath('source/main.ptx', 'https://example.com/a.ptx')).toBe('');
      expect(resolveIncludePath('source/main.ptx', '..\\a.ptx')).toBe('');
      expect(resolveIncludePath('source/main.ptx', '')).toBe('');
    });
  });

  it('finds include hrefs in either quote style', () => {
    const xml = `<chapter><xi:include href="a.ptx"/><p/><xi:include parse='text' href='code/b.py' /></chapter>`;
    expect(findIncludeHrefs(xml)).toEqual(['a.ptx', 'code/b.py']);
  });

  describe('collectIncludeFiles', () => {
    const tree: Record<string, string> = {
      'source/ch.ptx': '<chapter><xi:include href="sec/a.ptx"/><xi:include href="missing.ptx"/></chapter>',
      'source/sec/a.ptx': '<section><xi:include href="../ch.ptx"/><xi:include href="b.ptx"/></section>',
      'source/sec/b.ptx': '<p>leaf</p>',
    };
    const main = '<book><xi:include href="ch.ptx"/><xi:include href="../../outside.ptx"/></book>';

    it('loads nested includes once each and skips what it cannot read', async () => {
      const reads: string[] = [];
      const files = await collectIncludeFiles('source/main.ptx', main, async (path) => {
        reads.push(path);
        return tree[path] ?? null;
      });
      expect(files).toEqual(tree);
      expect(reads.sort()).toEqual(['source/ch.ptx', 'source/missing.ptx', 'source/sec/a.ptx', 'source/sec/b.ptx']);
    });

    it('stops at the depth limit', async () => {
      const files = await collectIncludeFiles('source/main.ptx', main, async (path) => tree[path] ?? null, { maxDepth: 1 });
      expect(Object.keys(files)).toEqual(['source/ch.ptx']);
    });

    it('treats a reader that throws as a missing file', async () => {
      const files = await collectIncludeFiles('source/main.ptx', main, async () => {
        throw new Error('offline');
      });
      expect(files).toEqual({});
    });
  });

  it('hands the include map and file path to the renderer on every call', async () => {
    const set = vi.fn();
    vi.mocked(loadPyodideRuntime).mockResolvedValue({
      runPython: vi.fn((script: string) => (script === 'pretext_to_html(xml_to_compile)' ? '<p>x</p>' : '[]')),
      globals: { set, get: vi.fn() },
    });
    await compilePretextXmlWasmDetailed('<book/>', [], { currentPath: 'source/main.ptx', includeFiles: { 'source/a.ptx': '<p/>' } });
    expect(set).toHaveBeenCalledWith('include_files_json', JSON.stringify({ 'source/a.ptx': '<p/>' }));
    expect(set).toHaveBeenCalledWith('current_file_path', 'source/main.ptx');
    set.mockClear();
    await compilePretextXmlWasmDetailed('<book/>');
    expect(set).toHaveBeenCalledWith('include_files_json', '{}');
    expect(set).toHaveBeenCalledWith('current_file_path', '');
  });
});

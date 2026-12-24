import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pythonCompilerScript } from '../../frontend/src/utils/wasmCompiler.ts';

// The in-browser draft compiler is plain Python that normally runs in Pyodide.
// Pyodide cannot run under a test runner, but the script is ordinary CPython, so
// the real script is executed here with the system interpreter. That is what
// proves the line numbers and the unsupported-element report are right.
const hasPython = spawnSync('python3', ['--version']).status === 0;

const run = (xml, { includeFiles, currentPath } = {}) => {
  const script = `${pythonCompilerScript}
import json, sys
payload = json.loads(sys.stdin.read())
if payload.get('includes') is not None:
    include_files_json = json.dumps(payload['includes'])
    current_file_path = payload.get('path') or ''
try:
    html = pretext_to_html(payload['xml'])
    print(json.dumps({'html': html, 'unsupported': LAST_UNSUPPORTED}))
except Exception as e:
    print(json.dumps({'error': type(e).__name__ + ': ' + str(e)}))
`;
  const input = JSON.stringify({ xml, includes: includeFiles ?? null, path: currentPath ?? '' });
  const result = spawnSync('python3', ['-I', '-c', script], { input, encoding: 'utf8' });
  return JSON.parse(result.stdout);
};

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<pretext xmlns="https://prefigure.org">
  <docinfo><macros>\\newcommand{\\R}{x}</macros></docinfo>
  <book>
    <chapter>
      <title>C</title>
      <p>Hello <em>there</em></p>
      <video source="a"/>
    </chapter>
  </book>
</pretext>`;

describe('draft compiler (real Python)', { skip: !hasPython }, () => {
  it('stamps each block with the source line it came from', () => {
    const { html } = run(XML);
    assert.match(html, /<section data-src-line='5'/);
    assert.match(html, /<p data-src-line='7'/);
  });

  it('keeps line numbers correct when xmlns spans several lines', () => {
    const { html } = run('<pretext\n xmlns="x"\n xmlns:xi="y">\n<book>\n<p>Hi</p>\n</book></pretext>');
    assert.match(html, /<p data-src-line='5'/);
  });

  it('reports elements it cannot draw, with the first line they appear on', () => {
    assert.deepEqual(run(XML).unsupported, [{ tag: 'video', line: 8, count: 1 }]);
  });

  it('does not render or report document metadata', () => {
    const { html, unsupported } = run(XML);
    assert.ok(!html.includes('newcommand'));
    assert.ok(!JSON.stringify(unsupported).includes('docinfo'));
  });

  it('reports parse failures in the form the error explainer understands', () => {
    assert.match(run('<a><b></a>').error, /ParseError: mismatched tag: line 1/);
    assert.match(run('<a>&</a>').error, /not well-formed/);
  });

  it('still escapes attribute values and filters unsafe URLs', () => {
    const { html } = run(
      `<pretext><book><p><url href="javascript:alert(1)">x</url></p><image source='a"onerror="x'/></book></pretext>`,
    );
    assert.ok(!html.includes('javascript:'));
    assert.ok(!html.includes('"onerror="'));
  });

  it('draws <li> as a list item, like <item>', () => {
    const { html, unsupported } = run('<section><ul><li>one</li><li>two</li></ul></section>');
    assert.equal((html.match(/<li /g) || []).length, 2);
    assert.deepEqual(unsupported, []);
  });

  it("uses an image's shortdescription as escaped alt text and not as body text", () => {
    const { html } = run(
      `<figure><image source="a.svg"><shortdescription>Arrow 'from' <em>origin</em></shortdescription></image></figure>`,
    );
    assert.match(html, /alt='Arrow &#39;from&#39; origin'/);
    assert.ok(!html.includes('>Arrow'));
  });

  it('shows a needs-a-full-build box for latex-image and interactive, never their source', () => {
    const { html, unsupported } = run(
      `<section><image><shortdescription>A plane</shortdescription><latex-image>\\begin{tikzpicture}TIKZ</latex-image></image>
<interactive platform="javascript">alert("x")</interactive></section>`,
    );
    assert.match(html, /data-proofdesk-needs-build='latex-image'/);
    assert.match(html, /data-proofdesk-needs-build='interactive'/);
    assert.match(html, /needs a full build/);
    assert.match(html, /A plane/);
    assert.ok(!html.includes('TIKZ'));
    assert.ok(!html.includes('alert('));
    assert.deepEqual(unsupported, []);
  });

  it('follows xi:include relative to the including file, nested', () => {
    const { html } = run('<book><xi:include href="ch.ptx"/></book>', {
      currentPath: 'source/main.ptx',
      includeFiles: {
        'source/ch.ptx': '<chapter><title>Ch</title><xi:include href="sec/a.ptx"/></chapter>',
        'source/sec/a.ptx': '<section><p>Leaf text</p></section>',
      },
    });
    assert.match(html, /Ch<\/h1>/);
    assert.match(html, /Leaf text/);
  });

  it('stamps an included block with the include line, not its own line', () => {
    const { html } = run('<book>\n<p>a</p>\n<xi:include href="b.ptx"/>\n</book>', {
      currentPath: 'main.ptx',
      includeFiles: { 'b.ptx': '<section>\n\n\n<p>deep</p></section>' },
    });
    assert.match(html, /<section data-src-line='3'/);
    assert.ok(!html.includes("data-src-line='4'"));
  });

  it('shows a box for an include it cannot load, and refuses paths outside the workspace', () => {
    const { html } = run('<book><xi:include href="missing.ptx"/><xi:include href="../../etc/passwd"/></book>', {
      currentPath: 'source/main.ptx',
      includeFiles: { 'etc/passwd': '<p>SECRET</p>' },
    });
    assert.equal((html.match(/data-proofdesk-missing-include=/g) || []).length, 2);
    assert.ok(!html.includes('SECRET'));
  });

  it('stops an include loop', () => {
    const { html } = run('<book><xi:include href="a.ptx"/></book>', {
      currentPath: 'main.ptx',
      includeFiles: { 'a.ptx': '<section><xi:include href="a.ptx"/></section>' },
    });
    assert.match(html, /data-proofdesk-include-loop='a.ptx'/);
  });

  it('shows a text include escaped in a code block', () => {
    const { html } = run('<program><xi:include parse="text" href="code.py"/></program>', {
      currentPath: 'main.ptx',
      includeFiles: { 'code.py': 'print("<b>x</b>")' },
    });
    assert.match(html, /print\(&quot;&lt;b&gt;x&lt;\/b&gt;&quot;\)/);
  });

  it('works for callers that pass no include map', () => {
    const { html, error } = run('<book><xi:include href="a.ptx"/></book>');
    assert.equal(error, undefined);
    assert.match(html, /data-proofdesk-missing-include='a.ptx'/);
  });
});

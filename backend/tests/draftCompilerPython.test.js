import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pythonCompilerScript } from '../../frontend/src/utils/wasmCompiler.ts';

// The in-browser draft compiler is plain Python that normally runs in Pyodide.
// Pyodide cannot run under a test runner, but the script is ordinary CPython, so
// the real script is executed here with the system interpreter. That is what
// proves the line numbers and the unsupported-element report are right.
const hasPython = spawnSync('python3', ['--version']).status === 0;

const run = (xml) => {
  const script = `${pythonCompilerScript}
import json, sys
payload = json.loads(sys.stdin.read())
try:
    html = pretext_to_html(payload['xml'])
    print(json.dumps({'html': html, 'unsupported': LAST_UNSUPPORTED}))
except Exception as e:
    print(json.dumps({'error': type(e).__name__ + ': ' + str(e)}))
`;
  const result = spawnSync('python3', ['-I', '-c', script], { input: JSON.stringify({ xml }), encoding: 'utf8' });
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
});

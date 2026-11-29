import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { DEMO_FILES, DEMO_MAIN_FILE, DEMO_MAIN_PTX, DEMO_README, DEMO_TREE } from './demoWorkspace';
import { validateMathInBuffer } from './mathValidator';
import { validatePtxBuffer } from './pretexValidator';
import { pythonCompilerScript } from './wasmCompiler';

// The compiler is Python that runs in the browser under Pyodide. These tests run
// the same script with the system Python (the standard library is all it needs),
// so they cover what a visitor to the demo actually sees. They are skipped on a
// machine without python3.
const hasPython = spawnSync('python3', ['--version']).status === 0;

const compile = (xml: string): string => {
  const program = `${pythonCompilerScript}\nimport sys\nsys.stdout.write(pretext_to_html(sys.stdin.read()))\n`;
  const result = spawnSync('python3', ['-I', '-c', program], { input: xml, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
};

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

describe('demo workspace files', () => {
  it('has a PreTeXt main file, a README, and a tree that matches the files', () => {
    expect(Object.keys(DEMO_FILES)).toEqual([DEMO_MAIN_FILE, 'README.md']);
    expect(DEMO_TREE.map((entry) => entry.path)).toEqual(Object.keys(DEMO_FILES));
    expect(DEMO_TREE.every((entry) => entry.type === 'file' && entry.size > 0)).toBe(true);
  });

  it('is real PreTeXt, not an invented root element', () => {
    expect(DEMO_MAIN_PTX).toMatch(/^<\?xml version="1.0" encoding="UTF-8" \?>\n<pretext xml:lang="en-US">/);
    expect(DEMO_MAIN_PTX).toContain('<article xml:id=');
    expect(DEMO_MAIN_PTX).toContain('<li><p>');
    expect(DEMO_MAIN_PTX).not.toContain('<course');
  });

  it('keeps LaTeX backslashes exactly as written', () => {
    expect(DEMO_MAIN_PTX).toContain(String.raw`\amp = (u + v) \cdot (u + v)`);
    expect(DEMO_MAIN_PTX).toContain(String.raw`\mathbb{R}^n`);
  });

  it('shows no errors or warnings in the editor, since the first thing a visitor sees is this file', () => {
    expect(validatePtxBuffer(DEMO_MAIN_PTX, DEMO_MAIN_FILE)).toEqual([]);
    expect(validateMathInBuffer(DEMO_MAIN_PTX, DEMO_MAIN_FILE)).toEqual([]);
  });

  it('is honest about what the demo leaves out', () => {
    expect(DEMO_README).toMatch(/server/i);
    expect(DEMO_README).toMatch(/GitHub/);
    expect(DEMO_README).toMatch(/local storage/i);
  });
});

describe.skipIf(!hasPython)('demo article through the in-browser compiler', () => {
  const html = hasPython ? compile(DEMO_MAIN_PTX) : '';

  it('renders the title, sections and a single page wrapper', () => {
    expect(html).toContain('When Are Two Vectors Perpendicular?');
    expect(html).toContain('The dot product');
    expect(html).toContain('Perpendicular vectors');
    expect(count(html, '<article')).toBe(1);
    expect(count(html, '<h1')).toBe(1);
  });

  it('renders the definition, example, theorem and exercise boxes with their titles', () => {
    expect(html).toContain('Definition');
    expect(html).toContain('Dot product');
    expect(html).toContain('Theorem');
    expect(html).toContain('Pythagorean theorem');
    expect(html).toContain('exercise-box');
  });

  it('puts the proof, hint and solution behind expandable sections', () => {
    expect(count(html, '<details')).toBe(3);
    expect(html).toContain('Proof (click to expand)');
    expect(html).toContain('Hint (click to expand)');
    expect(html).toContain('Solution (click to expand)');
  });

  it('turns the math into KaTeX delimiters, with aligned rows for <md>', () => {
    expect(html).toContain(String.raw`\(\mathbb{R}^n\)`);
    expect(html).toContain(String.raw`\begin{aligned}`);
    expect(html).toContain(String.raw`\|u + v\|^2 & = (u + v) \cdot (u + v)`);
  });

  it('renders the list as real list items', () => {
    expect(count(html, '<li')).toBe(3);
    expect(html).toContain('<ul');
  });

  it('leaves no raw PreTeXt markup behind', () => {
    for (const leftover of ['<pretext', '<statement', '<mrow', 'xml:id', '<?xml']) {
      expect(html, leftover).not.toContain(leftover);
    }
  });
});

describe.skipIf(!hasPython)('PreTeXt coverage the demo relies on', () => {
  it('renders <li> list items as well as the older <item>', () => {
    const html = compile('<pretext><article><title>T</title><ol><li><p>one</p></li><item>two</item></ol></article></pretext>');
    expect(count(html, '<li')).toBe(2);
    expect(html).toContain('one');
    expect(html).toContain('two');
  });

  it('does not print <docinfo> (settings and LaTeX macros) into the page', () => {
    const html = compile(
      String.raw`<pretext><docinfo><macros>\newcommand{\R}{\mathbb{R}}</macros></docinfo><article><title>T</title><p>Body</p></article></pretext>`,
    );
    expect(html).toContain('Body');
    expect(html).not.toContain('newcommand');
    expect(html).not.toContain('macros');
  });

  it('still wraps a <pretext> root that has no <article> or <book> inside', () => {
    const html = compile('<pretext><title>T</title><p>Body</p></pretext>');
    expect(count(html, '<article')).toBe(1);
  });
});

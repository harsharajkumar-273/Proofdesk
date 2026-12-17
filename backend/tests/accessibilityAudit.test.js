import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  auditHtmlPage,
  auditBuiltOutput,
  buildSourceIndex,
  RULES_CHECKED,
} from '../src/services/accessibilityAuditService.ts';

const page = (body, { lang = 'en', title = 'Determinants' } = {}) => `<!DOCTYPE html>
<html${lang === null ? '' : ` lang="${lang}"`}>
<head>${title === null ? '' : `<title>${title}</title>`}</head>
<body>${body}</body>
</html>`;

const rules = (html, name) => auditHtmlPage('index.html', html).filter((f) => f.rule === name);
const ruleNames = (html) => [...new Set(auditHtmlPage('index.html', html).map((f) => f.rule))].sort();

describe('accessibility audit of a built page', () => {
  it('passes a clean, well-formed page', () => {
    const clean = page(`
      <section id="det">
        <h1>Determinants</h1>
        <p>See <a href="ch2.html">Section 2, on inverses</a>.</p>
        <img src="images/fig1.svg" alt="Two vectors spanning a parallelogram, with area four">
        <table><tr><th scope="col">Matrix</th><th scope="col">Determinant</th></tr><tr><td>A</td><td>4</td></tr></table>
      </section>`);
    assert.deepEqual(auditHtmlPage('index.html', clean), []);
  });

  it('reports a page with no declared language', () => {
    const findings = rules(page('<h1>Determinants</h1>', { lang: null }), 'html-lang');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].wcag, '3.1.1 Language of Page');
    assert.equal(findings[0].severity, 'error');
  });

  it('reports a page with no title', () => {
    const findings = rules(page('<h1>Determinants</h1>', { title: null }), 'page-title');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].wcag, '2.4.2 Page Titled');
  });

  it('reports an image with no alt attribute', () => {
    const findings = rules(page('<h1>T</h1><img src="images/fig1.svg">'), 'img-alt');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, 'error');
    assert.match(findings[0].hint, /alt/);
  });

  it('accepts alt="" for a decorative image', () => {
    assert.deepEqual(rules(page('<h1>T</h1><img src="images/rule.svg" alt="">'), 'img-alt'), []);
  });

  it('reports alt text that does not describe anything', () => {
    const findings = rules(page('<h1>T</h1><img src="images/fig1.svg" alt="figure 1">'), 'img-alt-meaningless');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].wcag, '1.1.1 Non-text Content');
  });

  it('reports mathematics baked into an image, the legacy toolchain failure', () => {
    const withImageMath = page(`
      <section id="vectors">
        <h1>Vectors</h1>
        <img class="math" src="images/eq1.svg" alt="">
      </section>`);
    const findings = rules(withImageMath, 'math-image-alt');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, 'error');
    assert.equal(findings[0].sourceId, 'vectors');
    assert.match(findings[0].hint, /MathJax|alt text/);
  });

  it('reports heading levels that skip', () => {
    const findings = rules(page('<h1>One</h1><h3>Three</h3>'), 'heading-order');
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /skip from level 1 to 3/i);
  });

  it('reports a page that does not start at heading level 1', () => {
    const findings = rules(page('<h2>Only heading</h2>'), 'heading-order');
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /starts at heading level 2/i);
  });

  it('reports a table without header cells', () => {
    const findings = rules(page('<h1>T</h1><table><tr><td>A</td></tr></table>'), 'table-headers');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].wcag, '1.3.1 Info and Relationships');
  });

  it('reports link text that does not say where it goes', () => {
    const findings = rules(page('<h1>T</h1><p><a href="x.html">click here</a></p>'), 'link-text');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].wcag, '2.4.4 Link Purpose (In Context)');
  });

  it('reports a link with no text and no label', () => {
    const findings = rules(page('<h1>T</h1><p><a href="x.html"><span></span></a></p>'), 'empty-link');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, 'error');
  });

  it('accepts a link named only by aria-label', () => {
    assert.deepEqual(
      rules(page('<h1>T</h1><p><a href="x.html" aria-label="Contents"></a></p>'), 'empty-link'),
      [],
    );
  });

  it('reports a duplicated id once', () => {
    const findings = rules(page('<h1 id="dup">A</h1><p id="dup">B</p>'), 'duplicate-id');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].wcag, '4.1.1 Parsing');
  });

  it('reports an embed without a title', () => {
    const findings = rules(page('<h1>T</h1><iframe src="https://example.test/x"></iframe>'), 'iframe-title');
    assert.equal(findings.length, 1);
  });

  it('checks every rule it advertises', () => {
    const messy = page(
      '<img src="images/a.svg" class="math"><img src="images/plain.svg"><img src="images/b.svg" alt="image 2"><a href="#"></a><a href="#">here</a>' +
      '<table><tr><td>1</td></tr></table><h2>x</h2><h4>y</h4><iframe src="#"></iframe><i id="d"></i><i id="d"></i>',
      { lang: null, title: null },
    );
    const found = new Set(auditHtmlPage('index.html', messy).map((f) => f.rule));
    for (const rule of RULES_CHECKED) {
      assert.ok(found.has(rule), `rule ${rule} never fires`);
    }
  });
});

describe('mapping findings back to source', () => {
  let tmp;
  before(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'a11y-index-'));
  });
  after(() => fs.rm(tmp, { recursive: true, force: true }));

  it('resolves xml:id to file and line, including in subdirectories', async () => {
    await fs.mkdir(path.join(tmp, 'chapters'), { recursive: true });
    await fs.writeFile(
      path.join(tmp, 'chapters', 'vectors.xml'),
      ['<chapter xml:id="vectors">', '  <section xml:id="vector-math">', '  </section>', '</chapter>'].join('\n'),
      'utf-8',
    );

    const index = await buildSourceIndex(tmp);
    assert.deepEqual(index.get('vectors'), { path: 'chapters/vectors.xml', line: 1 });
    assert.deepEqual(index.get('vector-math'), { path: 'chapters/vectors.xml', line: 2 });
  });

  it('skips build output so a generated copy cannot shadow the source', async () => {
    await fs.mkdir(path.join(tmp, 'output'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'output', 'x.xml'), '<p xml:id="generated"/>', 'utf-8');
    const index = await buildSourceIndex(tmp);
    assert.equal(index.has('generated'), false);
  });
});

describe('auditing a built book', () => {
  let tmp;
  before(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'a11y-book-'));
  });
  after(() => fs.rm(tmp, { recursive: true, force: true }));

  it('audits each page and attaches the source location of the section', async () => {
    const output = path.join(tmp, 'output');
    const repo = path.join(tmp, 'repo');
    await fs.mkdir(output, { recursive: true });
    await fs.mkdir(path.join(output, 'knowl'), { recursive: true });
    await fs.mkdir(repo, { recursive: true });

    await fs.writeFile(
      path.join(repo, 'chapter.xml'),
      ['<chapter xml:id="det">', '  <p>text</p>', '</chapter>'].join('\n'),
      'utf-8',
    );
    await fs.writeFile(
      path.join(output, 'determinants.html'),
      page('<section id="det"><h1>Determinants</h1><img class="math" src="images/e.svg"></section>'),
      'utf-8',
    );
    // Knowls are checked for assets, not audited as book pages.
    await fs.writeFile(path.join(output, 'knowl', 'k.html'), page('<h1>knowl</h1>'), 'utf-8');

    const report = await auditBuiltOutput({ outputPath: output, repoPath: repo });

    assert.equal(report.pagesAudited, 1);
    assert.ok(report.findings.length >= 1);
    const mathFinding = report.findings.find((f) => f.rule === 'math-image-alt');
    assert.ok(mathFinding, 'the image-math finding is reported');
    assert.deepEqual(mathFinding.source, { path: 'chapter.xml', line: 1 });
    assert.equal(mathFinding.page, 'determinants.html');
  });

  it('puts errors before warnings', async () => {
    const output = path.join(tmp, 'order-output');
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(
      path.join(output, 'a.html'),
      page('<h1>T</h1><p><a href="#">here</a></p><img src="images/x.svg">'),
      'utf-8',
    );

    const report = await auditBuiltOutput({ outputPath: output, repoPath: tmp });
    assert.equal(report.findings[0].severity, 'error');
    assert.equal(report.findings.at(-1).severity, 'warning');
  });

  it('returns an empty report for a build with no pages rather than throwing', async () => {
    const empty = path.join(tmp, 'empty');
    await fs.mkdir(empty, { recursive: true });
    const report = await auditBuiltOutput({ outputPath: empty, repoPath: tmp });
    assert.equal(report.pagesAudited, 0);
    assert.deepEqual(report.findings, []);
  });
});

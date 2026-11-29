#!/usr/bin/env node
/**
 * Captures the README images from the real app: stills of the "Try Demo"
 * workspace and a GIF of typing with the live preview updating.
 *
 *   npm run build --prefix frontend
 *   npm run preview --prefix frontend -- --host 127.0.0.1 --port 4173 &
 *   node scripts/capture-screenshots.mjs
 *
 * Output goes to docs/images/. Needs ffmpeg for the GIF (skip it with --no-gif).
 *
 * Options
 *   --url <base>   where the built frontend is served (default http://127.0.0.1:4173)
 *   --out <dir>    output directory (default docs/images)
 *   --no-gif       only write the stills
 *   --offline      for machines that cannot reach the CDNs the preview loads from
 *                  (Pyodide, KaTeX, Tailwind). Nothing is faked: the same
 *                  transformer script runs under the system python3, and the same
 *                  KaTeX 0.16.8 and Tailwind v3 are served from local copies.
 *                  Needs python3 and network access to the npm registry.
 *
 * Set PLAYWRIGHT_CHROMIUM_PATH to use a specific Chromium binary.
 */
import { chromium } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const baseUrl = option('--url', 'http://127.0.0.1:4173').replace(/\/$/, '');
const outDir = path.resolve(root, option('--out', 'docs/images'));
const offline = flag('--offline');
const makeGif = !flag('--no-gif');
const VIEWPORT = { width: 1360, height: 850 };

fs.mkdirSync(outDir, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'proofdesk-shots-'));
const cleanup = [];
process.on('exit', () => {
  for (const fn of cleanup) fn();
  fs.rmSync(scratch, { recursive: true, force: true });
});

/* ── Offline stand-ins for the three CDN dependencies ───────────────────── */

/** Serves the real transformer script to the page's synchronous runPython calls. */
const startPythonServer = () =>
  new Promise((resolve) => {
    let script = '';
    const server = http.createServer((req, res) => {
      const cors = { 'Access-Control-Allow-Origin': '*' };
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const { code, globals } = JSON.parse(body || '{}');
        if (code.includes('def pretext_to_html')) {
          script = code;
          res.writeHead(200, cors).end('');
          return;
        }
        const program = `${script}\nimport sys\nsys.stdout.write(pretext_to_html(sys.stdin.read()))\n`;
        const run = spawnSync('python3', ['-I', '-c', program], { input: globals.xml_to_compile ?? '', encoding: 'utf8' });
        if (run.status !== 0) {
          res.writeHead(500, cors).end(run.stderr);
          return;
        }
        res.writeHead(200, cors).end(run.stdout);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      cleanup.push(() => server.close());
      resolve(server.address().port);
    });
  });

const pyodideShim = (port) => `
(() => {
  const state = {};
  const call = (code) => {
    const request = new XMLHttpRequest();
    request.open('POST', 'http://127.0.0.1:${port}/', false);
    request.setRequestHeader('Content-Type', 'text/plain');
    request.send(JSON.stringify({ code, globals: state }));
    if (request.status !== 200) throw new Error(request.responseText);
    return request.responseText;
  };
  window.loadPyodide = async () => ({
    runPython: call,
    globals: { get: (key) => state[key], set: (key, value) => { state[key] = value; } },
  });
})();
`;

/** KaTeX at the version the preview asks for, from the npm tarball. */
const fetchKatex = () => {
  const dir = path.join(scratch, 'katex');
  fs.mkdirSync(dir);
  const tarball = execFileSync('npm', ['pack', 'katex@0.16.8', '--silent'], { cwd: dir, encoding: 'utf8' }).trim();
  execFileSync('tar', ['-xzf', tarball], { cwd: dir });
  return path.join(dir, 'package', 'dist');
};

/** Tailwind CSS covering every class the transformer can emit, injected where the CDN script would be. */
const buildTailwindShim = () => {
  const css = path.join(scratch, 'tailwind.css');
  execFileSync(
    path.join(root, 'frontend/node_modules/.bin/tailwindcss'),
    ['-c', path.join(root, 'frontend/tailwind.config.js'), '--content', path.join(root, 'frontend/src/utils/wasmCompiler.ts'), '-o', css],
    { cwd: path.join(root, 'frontend'), stdio: 'ignore' },
  );
  return `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(fs.readFileSync(css, 'utf8'))}; document.head.appendChild(s); })();`;
};

// Built once and shared by every browser context in the run.
let offlineAssets = null;
const getOfflineAssets = async () => {
  offlineAssets ??= { port: await startPythonServer(), katexDir: fetchKatex(), tailwind: buildTailwindShim() };
  return offlineAssets;
};

const installOfflineRoutes = async (context) => {
  const { port, katexDir, tailwind } = await getOfflineAssets();

  await context.route(/\/pyodide\.js$/, (route) => route.fulfill({ contentType: 'text/javascript', body: pyodideShim(port) }));
  await context.route(/cdn\.tailwindcss\.com/, (route) => route.fulfill({ contentType: 'text/javascript', body: tailwind }));
  await context.route(/cdn\.jsdelivr\.net\/npm\/katex@0\.16\.8\/dist\//, (route) => {
    const relative = new URL(route.request().url()).pathname.split('/dist/')[1];
    const file = path.join(katexDir, relative);
    if (!fs.existsSync(file)) return route.abort();
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
    return route.fulfill({ contentType: type, body: fs.readFileSync(file) });
  });
};

/* ── Driving the demo ────────────────────────────────────────────────────── */

const newContext = async (browser, extra = {}) => {
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: 'light', ...extra });
  await context.addInitScript(() => {
    window.localStorage.setItem('proofdesk_tour_v1', '1');
    window.sessionStorage.setItem('proofdesk_intro_seen', '1');
  });
  if (offline) await installOfflineRoutes(context);
  return context;
};

const openDemo = async (page) => {
  await page.goto(`${baseUrl}/demo`);
  await page.locator('[data-tab-path="main.ptx"][data-active="true"]').waitFor({ timeout: 60_000 });
  const preview = page.frameLocator('iframe[title="Build Preview"]');
  await preview.getByRole('heading', { level: 1 }).waitFor({ timeout: 60_000 });
  await preview.locator('.katex').first().waitFor({ timeout: 60_000 });
  return preview;
};

/**
 * Types at the end of a line. Monaco wraps long lines, and End only goes to the end
 * of the visual row, so `rowText` must identify the row that holds the end of the line.
 */
const typeAtEndOfLine = async (page, rowText, text, { back = 0, delay = 90 } = {}) => {
  await page.locator('.monaco-editor .view-line', { hasText: rowText }).first().click({ position: { x: 4, y: 8 } });
  await page.keyboard.press('End');
  for (let i = 0; i < back; i += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type(text, { delay });
};

const writePng = (file) => {
  // Strip metadata and recompress; the images are shown at README width.
  spawnSync('convert', [file, '-strip', '-define', 'png:compression-level=9', file]);
};

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });

/* Stills ------------------------------------------------------------------ */
{
  const context = await newContext(browser);
  const page = await context.newPage();
  const preview = await openDemo(page);
  await page.waitForTimeout(800);

  const editor = path.join(outDir, 'editor.png');
  await page.screenshot({ path: editor });
  writePng(editor);
  console.log('wrote', path.relative(root, editor));

  // The proof and the exercise's solution open in place.
  await preview.getByText('Proof (click to expand)').click();
  await preview.getByText('Solution (click to expand)').scrollIntoViewIfNeeded();
  await preview.getByText('Solution (click to expand)').click();
  await page.waitForTimeout(500);
  const expanded = path.join(outDir, 'editor-proof.png');
  await page.screenshot({ path: expanded });
  writePng(expanded);
  console.log('wrote', path.relative(root, expanded));

  // A review comment on the line the cursor is on.
  await page.getByRole('button', { name: 'Review and comments' }).click();
  await page.getByRole('spinbutton', { name: 'Line number' }).fill('20');
  await page.getByRole('textbox', { name: 'Comment' }).fill('Have students met R^n by this point? Maybe add a sentence.');
  await page.getByRole('button', { name: /add comment/i }).click();
  await page.getByText('Have students met').waitFor();
  await page.getByRole('button', { name: 'Dismiss notice' }).click();
  // Scroll the panel so the new thread is in view.
  await page.locator('aside').first().locator('.overflow-y-auto').first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(400);
  const review = path.join(outDir, 'review.png');
  await page.screenshot({ path: review });
  writePng(review);
  console.log('wrote', path.relative(root, review));
  await context.close();
}

/* GIF --------------------------------------------------------------------- */
if (makeGif) {
  const videoDir = path.join(scratch, 'video');
  const context = await newContext(browser, { recordVideo: { dir: videoDir, size: VIEWPORT } });
  const startedAt = Date.now();
  const page = await context.newPage();
  await openDemo(page);
  // The recording starts with the page load; cut that off so the GIF begins on the finished page.
  const loadSeconds = (Date.now() - startedAt) / 1000;
  await page.waitForTimeout(1800);

  // 1. Retitle the article: the heading in the preview changes as it is typed.
  await typeAtEndOfLine(page, '</title>', ' (Part 1)', { back: '</title>'.length, delay: 120 });
  await page.waitForTimeout(1600);

  // 2. Add inline math: it renders as soon as the markup is valid.
  await typeAtEndOfLine(page, 'math included.', ' Euler: <m>e^{i\\pi} + 1 = 0</m>', { delay: 85 });
  await page.waitForTimeout(2000);

  // 3. Open the proof in the preview.
  await page.frameLocator('iframe[title="Build Preview"]').getByText('Proof (click to expand)').click();
  await page.waitForTimeout(2600);

  const video = page.video();
  await context.close();
  const webm = await video.path();

  const gif = path.join(outDir, 'demo.gif');
  const filters = 'fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4';
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', loadSeconds.toFixed(2), '-i', webm, '-vf', filters, '-loop', '0', gif]);
  const megabytes = fs.statSync(gif).size / 1024 / 1024;
  console.log(`wrote ${path.relative(root, gif)} (${megabytes.toFixed(1)} MB)`);
  if (megabytes > 5) console.warn('The GIF is over 5 MB; lower fps or the width in the ffmpeg filter.');
}

await browser.close();
// The offline helper server would otherwise keep the process alive.
process.exit(0);

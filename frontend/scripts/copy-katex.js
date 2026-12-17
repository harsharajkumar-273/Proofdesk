/**
 * Copies KaTeX's stylesheet, scripts and fonts into `public/vendor/katex/` so the
 * in-browser draft preview renders mathematics without reaching a CDN.
 *
 * The draft preview is meant to be the fast, always-available mode. Loading
 * KaTeX from jsdelivr made it fail on a flaky connection or offline, which is
 * exactly when an author is most likely to rely on it.
 *
 * Runs via the `predev` and `prebuild` npm scripts. The copied files are build
 * output, not source, and are gitignored.
 */

import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = join(frontendRoot, 'public', 'vendor', 'katex');

const main = async () => {
  let distDir;
  try {
    distDir = dirname(require.resolve('katex/dist/katex.min.js'));
  } catch {
    console.error('[copy-katex] Could not resolve "katex". Run `npm install` in frontend/ first.');
    process.exit(1);
  }

  await mkdir(join(targetDir, 'fonts'), { recursive: true });
  await mkdir(join(targetDir, 'contrib'), { recursive: true });

  const files = ['katex.min.css', 'katex.min.js', join('contrib', 'auto-render.min.js')];
  for (const file of files) {
    await stat(join(distDir, file));
    await copyFile(join(distDir, file), join(targetDir, file));
  }

  // The stylesheet references fonts by relative URL, so they must sit beside it.
  // Only woff2 is needed: every browser Proofdesk supports reads it.
  for (const font of await readdir(join(distDir, 'fonts'))) {
    if (font.endsWith('.woff2')) {
      await copyFile(join(distDir, 'fonts', font), join(targetDir, 'fonts', font));
    }
  }

  console.log('[copy-katex] Copied KaTeX -> public/vendor/katex/');
};

main().catch((error) => {
  console.error('[copy-katex] Failed:', error);
  process.exit(1);
});

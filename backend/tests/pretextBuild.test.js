import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDockerResourceLimits } from '../src/utils/dockerLimits.ts';
import { buildExecutor } from '../src/services/buildExecutor.ts';

const dockerDir = fileURLToPath(new URL('../../docker/', import.meta.url));
const helper = path.join(dockerDir, 'pretext_project.py');
const buildScript = path.join(dockerDir, 'pretext-build.sh');

const V2_MANIFEST = `<?xml version="1.0"?>
<project ptx-version="2">
  <targets>
    <target name="print" format="pdf" output-dir="book-pdf"/>
    <target name="master-web" format="html" output-dir="master-web"/>
    <target name="1553-web" format="html" output-dir="1553-web"/>
  </targets>
</project>`;

const V1_MANIFEST = `<?xml version="1.0"?>
<project>
  <targets>
    <target name="html"><format>html</format><source>source/main.ptx</source><output-dir>output/html</output-dir></target>
  </targets>
</project>`;

const tmpDirs = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};
after(() => { for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true }); });

const py = (...args) => spawnSync('python3', [helper, ...args], { encoding: 'utf-8' });

describe('pretext_project.py', () => {
  it('picks the first html target of a v2 manifest, not a guessed name', () => {
    const dir = tmp('ptx-v2-');
    fs.writeFileSync(path.join(dir, 'project.ptx'), V2_MANIFEST);
    const res = py('pick-target', path.join(dir, 'project.ptx'), 'html');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), ['master-web', 'html', path.join(dir, 'output', 'master-web')].join('\t'));
  });

  it('picks a named target and the first pdf target', () => {
    const dir = tmp('ptx-v2-');
    fs.writeFileSync(path.join(dir, 'project.ptx'), V2_MANIFEST);
    assert.match(py('pick-target', path.join(dir, 'project.ptx'), 'html', '1553-web').stdout, /^1553-web\t/);
    assert.match(py('pick-target', path.join(dir, 'project.ptx'), 'pdf').stdout, /^print\tpdf\t.*book-pdf$/m);
    assert.equal(py('pick-target', path.join(dir, 'project.ptx'), 'html', 'nope').status, 2);
  });

  it('reads v1 manifests', () => {
    const dir = tmp('ptx-v1-');
    fs.writeFileSync(path.join(dir, 'project.ptx'), V1_MANIFEST);
    assert.equal(
      py('pick-target', path.join(dir, 'project.ptx'), 'html').stdout.trim(),
      ['html', 'html', path.join(dir, 'output', 'html')].join('\t')
    );
  });

  it('reads only a plain exact 2.x pin of pretext from requirements.txt', () => {
    const dir = tmp('ptx-req-');
    const file = path.join(dir, 'requirements.txt');
    const pin = (text) => { fs.writeFileSync(file, text); return py('pinned-version', file).stdout.trim(); };
    assert.equal(pin('# generated\npretext == 2.59.0\n'), '2.59.0');
    assert.equal(pin('pretext[prefigure]==2.58.1  # pinned\n'), '2.58.1');
    assert.equal(pin('pretext>=2.0\n'), '');
    assert.equal(pin('pretext==1.8.0\n'), '');
    assert.equal(pin('pretext==2.59.0 --index-url https://evil.example\n'), '');
    assert.equal(pin('other-package==2.59.0\n'), '');
  });
});

// A stand-in for the PreTeXt CLI: records its arguments and writes the output
// a real build would, as told by FAKE_MODE.
const FAKE_PRETEXT = `#!/bin/bash
if [ "$1" = "--version" ]; then echo "\${FAKE_VERSION:-2.59.0}"; exit 0; fi
echo "$@" >> "$FAKE_CALLS"
target="$2"
case "$target" in
  print) out="output/book-pdf" ;;
  *) out="output/$target" ;;
esac
mkdir -p "$out"
case "\${FAKE_MODE:-ok}" in
  ok)      echo "<html>$target</html>" > "$out/index.html"; echo "<html/>" > "$out/sec-a.html"; echo "fake book" > "$out/book.pdf"; exit 0 ;;
  errors)  echo "<html/>" > "$out/index.html"; echo "PTX:ERROR: unknown xref target sec-missing"; echo "error: Unable to generate some latex-image assets:"; exit 1 ;;
  nothing) echo "fatal: XML syntax for source file is invalid"; exit 1 ;;
esac
`;

describe('pretext-build.sh', () => {
  let bin;
  before(() => {
    bin = tmp('fake-pretext-');
    fs.writeFileSync(path.join(bin, 'pretext'), FAKE_PRETEXT, { mode: 0o755 });
  });

  const project = (manifest = V2_MANIFEST) => {
    const root = tmp('ptx-build-');
    const repo = path.join(root, 'repo');
    const out = path.join(root, 'out');
    fs.mkdirSync(repo);
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(repo, 'project.ptx'), manifest);
    return { root, repo, out, calls: path.join(root, 'calls') };
  };

  const build = (p, env = {}) => spawnSync('bash', [buildScript, p.repo, p.out], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      PRETEXT_BIN: path.join(bin, 'pretext'),
      PROOFDESK_PRETEXT_HELPER: helper,
      PROOFDESK_PRETEXT_CACHE: path.join(p.root, 'cache'),
      FAKE_CALLS: p.calls,
      SECTION_XMLID: '',
      BUILD_PDF: '',
      PROOFDESK_PRETEXT_TARGET: '',
      ...env,
    },
  });
  const calls = (p) => fs.readFileSync(p.calls, 'utf-8').trim().split('\n');

  it('builds the first html target from project.ptx and replaces stale preview files', () => {
    const p = project();
    fs.writeFileSync(path.join(p.out, 'stale.html'), 'old');
    const res = build(p);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.deepEqual(calls(p), ['build master-web']);
    assert.equal(fs.readFileSync(path.join(p.out, 'index.html'), 'utf-8').trim(), '<html>master-web</html>');
    assert.ok(!fs.existsSync(path.join(p.out, 'stale.html')), 'stale page must not survive a full build');
    assert.match(res.stdout, /BUILD SUCCESSFUL/);
  });

  it('treats "HTML produced but PreTeXt reported errors" as a build with warnings and shows the errors', () => {
    const p = project();
    const res = build(p, { FAKE_MODE: 'errors' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /PreTeXt reported these errors/);
    assert.match(res.stdout, /unknown xref target sec-missing/);
    assert.match(res.stdout, /BUILD FINISHED WITH ERRORS/);
    assert.ok(fs.existsSync(path.join(p.out, 'index.html')));
  });

  it('fails with the real error when nothing was produced, and keeps the last good preview', () => {
    const p = project();
    fs.writeFileSync(path.join(p.out, 'index.html'), 'last good build');
    const res = build(p, { FAKE_MODE: 'nothing' });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /XML syntax for source file is invalid/);
    assert.match(res.stdout, /BUILD FAILED: pretext build master-web produced no HTML/);
    assert.equal(fs.readFileSync(path.join(p.out, 'index.html'), 'utf-8'), 'last good build');
  });

  it('builds the target named by PROOFDESK_PRETEXT_TARGET and ignores unsafe names', () => {
    const p = project();
    build(p, { PROOFDESK_PRETEXT_TARGET: '1553-web' });
    build(p, { PROOFDESK_PRETEXT_TARGET: 'web; rm -rf /' });
    assert.deepEqual(calls(p), ['build 1553-web', 'build master-web']);
  });

  it('rebuilds one section with -x only after a full build, and only for a plain xml:id', () => {
    const p = project();
    build(p, { SECTION_XMLID: 'sec-intro' });
    build(p, { SECTION_XMLID: 'sec-intro' });
    build(p, { SECTION_XMLID: '$(touch /tmp/pwned)' });
    assert.deepEqual(calls(p), ['build master-web', 'build master-web -x sec-intro', 'build master-web']);
  });

  it('builds the first pdf target into textbook.pdf when BUILD_PDF=1', () => {
    const p = project();
    const res = build(p, { BUILD_PDF: '1' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.deepEqual(calls(p), ['build print']);
    assert.equal(fs.readFileSync(path.join(p.out, 'textbook.pdf'), 'utf-8').trim(), 'fake book');
  });

  it('says which targets exist when there is no html target', () => {
    const p = project('<project ptx-version="2"><targets><target name="print" format="pdf"/></targets></project>');
    const res = build(p);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /print\tpdf/);
    assert.match(res.stdout, /no target with format="html"/);
  });

  it('uses the PreTeXt version pinned in requirements.txt when it is installed', () => {
    const p = project();
    fs.writeFileSync(path.join(p.repo, 'requirements.txt'), 'pretext == 2.58.1\n');
    const pinnedBin = path.join(p.root, 'cache', '2.58.1', 'bin');
    fs.mkdirSync(pinnedBin, { recursive: true });
    fs.writeFileSync(
      path.join(pinnedBin, 'pretext'),
      FAKE_PRETEXT.replace('echo "$@" >> "$FAKE_CALLS"', 'echo "pinned $@" >> "$FAKE_CALLS"').replace('2.59.0', '2.58.1'),
      { mode: 0o755 }
    );
    const res = build(p);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Using PreTeXt 2\.58\.1/);
    assert.deepEqual(calls(p), ['pinned build master-web']);
  });
});

describe('build.sh', () => {
  const buildSh = fs.readFileSync(path.join(dockerDir, 'build.sh'), 'utf-8');

  it('sends modern PreTeXt projects to the PreTeXt build before any legacy step', () => {
    const dispatch = buildSh.indexOf('exec /usr/local/bin/proofdesk-pretext-build /repo /output');
    assert.ok(dispatch > 0, 'modern dispatch missing');
    assert.ok(dispatch < buildSh.indexOf('=== Step 1'), 'dispatch must come before the legacy steps');
    assert.match(buildSh, /if \[ -f \/repo\/project\.ptx \] && \[ ! -f \/repo\/SConstruct \]; then\n\s+trap - EXIT/);
  });

  it('no longer guesses target names or hides pretext failures', () => {
    assert.doesNotMatch(buildSh, /for target in web html runestone print/);
    assert.doesNotMatch(buildSh, /pretext build \$target -a/);
  });

  it('installs the PreTeXt CLI and the build helpers in the image', () => {
    const dockerfile = fs.readFileSync(path.join(dockerDir, 'Dockerfile'), 'utf-8');
    assert.match(dockerfile, /pip install[^\n]*\\\n\s+"pretext\[prefigure\]==\$\{PRETEXT_VERSION\}"/);
    assert.match(dockerfile, /COPY pretext-build\.sh \/usr\/local\/bin\/proofdesk-pretext-build/);
    assert.match(dockerfile, /COPY pretext_project\.py \/usr\/local\/lib\/proofdesk\/pretext_project\.py/);
  });
});

describe('resolveDockerResourceLimits', () => {
  it('defaults to limits a real textbook build fits in', () => {
    assert.equal(resolveDockerResourceLimits({}), '--memory 2048m --pids-limit 512');
  });

  it('accepts plain Docker sizes and PID counts from the environment', () => {
    assert.equal(
      resolveDockerResourceLimits({ PROOFDESK_BUILD_MEMORY: '3g', PROOFDESK_BUILD_PIDS_LIMIT: '1024' }),
      '--memory 3g --pids-limit 1024'
    );
  });

  it('ignores anything that is not a plain size, so nothing reaches the shell as free text', () => {
    assert.equal(
      resolveDockerResourceLimits({ PROOFDESK_BUILD_MEMORY: '1g; rm -rf /', PROOFDESK_BUILD_PIDS_LIMIT: '-1' }),
      '--memory 2048m --pids-limit 512'
    );
  });
});

describe('buildExecutor._syncPatchedToolchainFiles', () => {
  const originalRoot = buildExecutor.localRepoToolchainRoot;
  after(() => { buildExecutor.localRepoToolchainRoot = originalRoot; });

  const setup = () => {
    const toolchain = tmp('toolchain-');
    fs.writeFileSync(path.join(toolchain, 'SConstruct'), '# patched');
    fs.mkdirSync(path.join(toolchain, 'pretex'));
    fs.writeFileSync(path.join(toolchain, 'pretex', 'processtex.py'), '# patched');
    buildExecutor.localRepoToolchainRoot = toolchain;
    return tmp('repo-');
  };

  it('leaves a modern PreTeXt repository alone', async () => {
    const repo = setup();
    fs.writeFileSync(path.join(repo, 'project.ptx'), V2_MANIFEST);
    await buildExecutor._syncPatchedToolchainFiles(repo);
    assert.ok(!fs.existsSync(path.join(repo, 'SConstruct')));
    assert.ok(!fs.existsSync(path.join(repo, 'pretex')));
  });

  it('still patches a legacy SCons repository', async () => {
    const repo = setup();
    fs.writeFileSync(path.join(repo, 'SConstruct'), '# original');
    await buildExecutor._syncPatchedToolchainFiles(repo);
    assert.equal(fs.readFileSync(path.join(repo, 'SConstruct'), 'utf-8'), '# patched');
    assert.equal(fs.readFileSync(path.join(repo, 'pretex', 'processtex.py'), 'utf-8'), '# patched');
  });
});

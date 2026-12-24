import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DEMO_REPO,
  parseRepoRef,
  resolveDemoRepo,
  resolvePrewarmRepos,
} from '../src/utils/demoRepo.ts';
import { buildExecutor } from '../src/services/buildExecutor.ts';
import { getDemoWorkspace } from '../src/controllers/workspace.controller.ts';

const [defaultOwner, defaultRepo] = DEFAULT_DEMO_REPO.split('/');

describe('parseRepoRef', () => {
  it('accepts owner/repo, .git and GitHub URLs', () => {
    assert.deepEqual(parseRepoRef('hunterlehmann/ILA-UE'), { owner: 'hunterlehmann', repo: 'ILA-UE' });
    assert.deepEqual(parseRepoRef(' owner/repo.git '), { owner: 'owner', repo: 'repo' });
    assert.deepEqual(parseRepoRef('https://github.com/owner/repo/'), { owner: 'owner', repo: 'repo' });
  });

  it('refuses anything that is not a plain pair', () => {
    for (const bad of ['', 'owner', 'owner/repo/extra', 'owner/repo?token=x', '../repo', 'owner/..', 'a b/c']) {
      assert.equal(parseRepoRef(bad), null, bad);
    }
  });
});

describe('resolveDemoRepo', () => {
  it('defaults to the sample book when nothing is set', () => {
    assert.deepEqual(resolveDemoRepo({}), { owner: defaultOwner, repo: defaultRepo });
  });

  it('does not let PREWARM_REPOS pick the demo, so old env files cannot keep the legacy book', () => {
    assert.deepEqual(resolveDemoRepo({ PREWARM_REPOS: 'QBobWatson/ila' }), { owner: defaultOwner, repo: defaultRepo });
  });

  it('uses PROOFDESK_DEMO_REPO when set', () => {
    assert.deepEqual(resolveDemoRepo({ PROOFDESK_DEMO_REPO: 'hunterlehmann/ILA-UE' }), {
      owner: 'hunterlehmann',
      repo: 'ILA-UE',
    });
  });

  it('refuses an invalid PROOFDESK_DEMO_REPO instead of falling back silently', () => {
    assert.equal(resolveDemoRepo({ PROOFDESK_DEMO_REPO: 'owner/repo?token=secret' }), null);
  });
});

describe('resolvePrewarmRepos', () => {
  it('prewarms the demo even when PREWARM_REPOS is empty', () => {
    assert.deepEqual(resolvePrewarmRepos({ PREWARM_REPOS: '' }), [
      { owner: defaultOwner, repo: defaultRepo, demo: true },
    ]);
  });

  it('lists the demo first, marks only it as the demo, and drops duplicates and bad entries', () => {
    const list = resolvePrewarmRepos({
      PROOFDESK_DEMO_REPO: 'Owner/Book',
      PREWARM_REPOS: 'QBobWatson/ila, owner/book, bad entry, https://github.com/a/b',
    });
    assert.deepEqual(list, [
      { owner: 'Owner', repo: 'Book', demo: true },
      { owner: 'QBobWatson', repo: 'ila', demo: false },
      { owner: 'a', repo: 'b', demo: false },
    ]);
  });
});

describe('GET /api/demo handler', () => {
  const saved = {
    getBuildCacheEntry: buildExecutor.getBuildCacheEntry,
    getDemoSessionId: buildExecutor.getDemoSessionId,
    getSession: buildExecutor.getSession,
    markAsDemoSession: buildExecutor.markAsDemoSession,
  };
  const savedEnv = process.env.PROOFDESK_DEMO_REPO;
  let tmp;

  afterEach(async () => {
    Object.assign(buildExecutor, saved);
    if (savedEnv === undefined) delete process.env.PROOFDESK_DEMO_REPO;
    else process.env.PROOFDESK_DEMO_REPO = savedEnv;
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  const call = async () => {
    const res = {
      statusCode: 200,
      body: undefined,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await getDemoWorkspace({}, res);
    return res;
  };

  it('answers 503 "building" until the demo book is built', async () => {
    delete process.env.PROOFDESK_DEMO_REPO;
    buildExecutor.getBuildCacheEntry = () => undefined;
    const res = await call();
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.building, true);
  });

  it('returns the session and the start page of a modern PreTeXt build', async () => {
    delete process.env.PROOFDESK_DEMO_REPO;
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'demo-out-'));
    await fs.writeFile(path.join(tmp, 'index.html'), '<html></html>');
    let marked = null;
    let askedFor = null;
    buildExecutor.getBuildCacheEntry = (key) => { askedFor = key; return { sessionId: 'abcdef0123456789' }; };
    buildExecutor.getDemoSessionId = () => null;
    buildExecutor.getSession = (id) => (id === 'abcdef0123456789' ? { outputPath: tmp } : undefined);
    buildExecutor.markAsDemoSession = (id) => { marked = id; };

    const res = await call();
    assert.equal(res.statusCode, 200);
    assert.equal(askedFor, DEFAULT_DEMO_REPO);
    assert.equal(marked, 'abcdef0123456789');
    assert.deepEqual(res.body, {
      sessionId: 'abcdef0123456789',
      owner: defaultOwner,
      repo: defaultRepo,
      entryFile: 'index.html',
    });
  });
});

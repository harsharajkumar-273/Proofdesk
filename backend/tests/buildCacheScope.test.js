import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldCacheWholeBuild } from '../src/services/buildExecutor.ts';

// A per-section build is far faster than the whole book, so it is tempting to
// cache it like any other build. Cache entries are keyed by repository and
// commit, so caching a section build would serve every later visitor a textbook
// containing one chapter.
describe('shouldCacheWholeBuild', () => {
  it('caches a pristine, whole-book build', () => {
    assert.equal(shouldCacheWholeBuild({ success: true, hasLocalEdits: false, xmlId: null }), true);
  });

  it('never caches a section build, however clean it is', () => {
    assert.equal(shouldCacheWholeBuild({ success: true, hasLocalEdits: false, xmlId: 'vectors' }), false);
    assert.equal(shouldCacheWholeBuild({ success: true, hasLocalEdits: true, xmlId: 'vectors' }), false);
  });

  it('never caches a build made after an edit, since it is keyed by commit', () => {
    assert.equal(shouldCacheWholeBuild({ success: true, hasLocalEdits: true, xmlId: null }), false);
  });

  it('never caches a failed build', () => {
    assert.equal(shouldCacheWholeBuild({ success: false, hasLocalEdits: false, xmlId: null }), false);
  });
});

describe('demo session marking', () => {
  it('marks an existing prewarmed session as the public demo', async () => {
    const { buildExecutor } = await import('../src/services/buildExecutor.ts');
    const sessionId = 'dddddddddddddddd';
    buildExecutor.setSession(sessionId, {
      owner: 'QBobWatson',
      repo: 'ila',
      repoPath: '/tmp/demo-repo',
      outputPath: '/tmp/demo-output',
    });

    assert.equal(buildExecutor.markAsDemoSession(sessionId), true);
    assert.equal(buildExecutor.getSession(sessionId).isDemo, true);
    buildExecutor.deleteSession(sessionId);
  });

  it('refuses to mark a session it does not know', async () => {
    const { buildExecutor } = await import('../src/services/buildExecutor.ts');
    assert.equal(buildExecutor.markAsDemoSession('eeeeeeeeeeeeeeee'), false);
  });
});

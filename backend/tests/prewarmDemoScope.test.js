import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildExecutor } from '../src/services/buildExecutor.ts';

describe('buildExecutor.prewarm demo scope', () => {
  const originalPrepare = buildExecutor.prepareRepository;
  const originalBuild = buildExecutor.build;
  const created = [];

  afterEach(() => {
    buildExecutor.prepareRepository = originalPrepare;
    buildExecutor.build = originalBuild;
    for (const id of created.splice(0)) buildExecutor.sessions.delete(id);
  });

  const stub = (sessionId) => {
    buildExecutor.sessions.set(sessionId, { id: sessionId });
    created.push(sessionId);
    buildExecutor.prepareRepository = async () => ({ sessionId, fromCache: false });
    buildExecutor.build = async () => ({ success: true });
  };

  it('does not make a user-triggered prewarm publicly readable', async () => {
    stub('cccccccccccccc01');
    await buildExecutor.prewarm('someone', 'private-book', 'user-token');
    assert.notEqual(buildExecutor.getSession('cccccccccccccc01').isDemo, true);
  });

  it('does not treat a null token alone as the demo', async () => {
    stub('cccccccccccccc02');
    await buildExecutor.prewarm('someone', 'book', null);
    assert.notEqual(buildExecutor.getSession('cccccccccccccc02').isDemo, true);
  });

  it('marks the operator startup prewarm as the demo', async () => {
    stub('cccccccccccccc03');
    await buildExecutor.prewarm('operator', 'demo-book', null, { demo: true });
    assert.equal(buildExecutor.getSession('cccccccccccccc03').isDemo, true);
  });
});

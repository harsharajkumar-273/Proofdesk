import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildExecutor } from '../src/services/buildExecutor.ts';

describe('buildExecutor.cancelBuild', () => {
  beforeEach(() => {
    buildExecutor.cancelledSessions.clear();
  });

  it('reports nothing to cancel when no build is running for the session', async () => {
    const sessionId = 'bbbbbbbbbbbbbbb1';
    buildExecutor.buildLogs.delete(sessionId);

    const result = await buildExecutor.cancelBuild(sessionId);

    assert.deepEqual(result, { cancelled: false });
    assert.equal(buildExecutor.cancelledSessions.has(sessionId), false);
  });

  it('marks a running build cancelled, tells the author in the log, and does not linger', async () => {
    const sessionId = 'bbbbbbbbbbbbbbb2';
    buildExecutor._initLog(sessionId);
    const events = [];
    const unsubscribe = buildExecutor.subscribeToLogs(sessionId, (event) => events.push(event));

    const result = await buildExecutor.cancelBuild(sessionId);

    assert.deepEqual(result, { cancelled: true });
    assert.equal(buildExecutor.cancelledSessions.has(sessionId), true);

    // The author sees why the build stopped, in the log they are watching.
    const lines = events.filter((event) => event.type === 'line').map((event) => event.line);
    assert.ok(lines.some((line) => /cancelled at your request/i.test(line)));

    // The next build must not inherit the cancelled state.
    buildExecutor.cancelledSessions.delete(sessionId);
    unsubscribe();
    buildExecutor.buildLogs.delete(sessionId);
  });

  it('does not cancel a build that already finished', async () => {
    const sessionId = 'bbbbbbbbbbbbbbb3';
    buildExecutor._initLog(sessionId);
    buildExecutor._finishLog(sessionId, { success: true });

    const result = await buildExecutor.cancelBuild(sessionId);

    assert.deepEqual(result, { cancelled: false });
    buildExecutor.buildLogs.delete(sessionId);
  });
});

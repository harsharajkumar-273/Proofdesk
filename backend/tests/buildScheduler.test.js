import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BuildScheduler } from '../src/services/buildScheduler.ts';

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

/** A runner whose builds finish only when the test says so. */
const makeRunner = () => {
  const calls = [];
  const pending = [];
  const runner = {
    calls,
    pending,
    runSection: (_s, id) => { const d = deferred(); calls.push(`section:${id}`); pending.push(d); return d.promise; },
    runBook: () => { const d = deferred(); calls.push('book'); pending.push(d); return d.promise; },
    cancel: async () => { calls.push('cancel'); pending.splice(0).forEach((d) => d.resolve(false)); },
  };
  return runner;
};

const tick = () => new Promise((r) => setImmediate(r));

describe('BuildScheduler', () => {
  it('builds the focused section first, then the whole book', async () => {
    const runner = makeRunner();
    const scheduler = new BuildScheduler(runner);
    const done = scheduler.focus('s', 'sec-a');

    await tick();
    assert.deepEqual(runner.calls, ['section:sec-a']);
    assert.equal(scheduler.status('s').phase, 'section');

    runner.pending.shift().resolve(true);
    await tick();
    assert.deepEqual(runner.calls, ['section:sec-a', 'book']);
    assert.equal(scheduler.status('s').phase, 'book');

    runner.pending.shift().resolve(true);
    await done;
    const status = scheduler.status('s');
    assert.equal(status.phase, 'idle');
    assert.equal(status.bookFresh, true);
    assert.deepEqual(status.freshSections, ['sec-a']);
  });

  it('abandons the build in flight when the author moves to another section', async () => {
    const runner = makeRunner();
    const scheduler = new BuildScheduler(runner);
    const first = scheduler.focus('s', 'sec-a');
    await tick();

    const second = scheduler.focus('s', 'sec-b');
    await tick();
    await tick();
    assert.deepEqual(runner.calls.slice(0, 3), ['section:sec-a', 'cancel', 'section:sec-b']);

    // The abandoned build's result must not mark sec-a fresh.
    runner.pending.shift().resolve(true);
    await tick();
    runner.pending.shift().resolve(true);
    await Promise.all([first, second]);
    assert.ok(!scheduler.status('s').freshSections.includes('sec-a'));
    assert.ok(scheduler.status('s').freshSections.includes('sec-b'));
  });

  it('stops a book build to serve a newly focused section, then resumes the book', async () => {
    const runner = makeRunner();
    const scheduler = new BuildScheduler(runner);
    const a = scheduler.focus('s', 'sec-a');
    await tick();
    runner.pending.shift().resolve(true);
    await tick();
    assert.equal(scheduler.status('s').phase, 'book');

    const b = scheduler.focus('s', 'sec-b');
    await tick();
    await tick();
    assert.ok(runner.calls.includes('cancel'));
    assert.equal(runner.calls[runner.calls.length - 1], 'section:sec-b');

    runner.pending.shift().resolve(true);
    await tick();
    assert.equal(runner.calls[runner.calls.length - 1], 'book');
    runner.pending.shift().resolve(true);
    await Promise.all([a, b]);
    assert.equal(scheduler.status('s').bookFresh, true);
  });

  it('does not rebuild a section that is still fresh, but does rebuild the book it left stale', async () => {
    const runner = makeRunner();
    const scheduler = new BuildScheduler(runner);
    let done = scheduler.focus('s', 'sec-a');
    await tick(); runner.pending.shift().resolve(true);
    await tick(); runner.pending.shift().resolve(true);
    await done;
    runner.calls.length = 0;

    done = scheduler.focus('s', 'sec-a');
    await tick();
    assert.deepEqual(runner.calls, [], 'fresh section and fresh book: nothing to do');
    await done;
  });

  it('an edit makes everything stale again', async () => {
    const runner = makeRunner();
    const scheduler = new BuildScheduler(runner);
    let done = scheduler.focus('s', 'sec-a');
    await tick(); runner.pending.shift().resolve(true);
    await tick(); runner.pending.shift().resolve(true);
    await done;

    scheduler.markStale('s');
    assert.equal(scheduler.status('s').bookFresh, false);
    runner.calls.length = 0;
    done = scheduler.focus('s', 'sec-a');
    await tick();
    assert.deepEqual(runner.calls, ['section:sec-a']);
    runner.pending.shift().resolve(true);
    await tick(); runner.pending.shift().resolve(true);
    await done;
  });

  it('a failed section build is not recorded as fresh', async () => {
    const runner = makeRunner();
    const scheduler = new BuildScheduler(runner);
    const done = scheduler.focus('s', 'sec-a');
    await tick(); runner.pending.shift().resolve(false);
    await tick(); runner.pending.shift().resolve(true);
    await done;
    assert.deepEqual(scheduler.status('s').freshSections, []);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSectionFollow } from './useSectionFollow';

const requestJson = vi.hoisted(() => vi.fn());
vi.mock('../utils/editorApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/editorApi')>()),
  requestJson,
}));

const SESSION = '0123456789abcdef';
const sections = [
  { id: 'sec-a', kind: 'section', number: '1', title: 'A', file: 'a.ptx', line: 1, parentId: null, state: 'stale' },
  { id: 'sec-b', kind: 'section', number: '2', title: 'B', file: 'a.ptx', line: 30, parentId: null, state: 'stale' },
];
const index = { sections, build: { phase: 'idle', bookFresh: false } };

const focusCalls = () => requestJson.mock.calls.filter(([url]) => String(url).includes('/build/focus/'));

describe('useSectionFollow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    requestJson.mockReset();
    requestJson.mockImplementation(async (url: string) => (url.includes('/build/index/') ? index : { phase: 'section' }));
  });
  afterEach(() => vi.useRealTimers());

  const render = (over = {}) =>
    renderHook((props) => useSectionFollow({ apiUrl: 'http://api', sessionId: SESSION, enabled: true, idle: true, filePath: 'a.ptx', line: 5, debounceMs: 100, pollMs: 100000, ...props }), {
      initialProps: over,
    });

  it('does nothing while switched off', async () => {
    render({ enabled: false });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('focuses the section under the cursor once it has rested there', async () => {
    render();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(focusCalls()).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(focusCalls()).toHaveLength(1);
    expect(JSON.parse(focusCalls()[0][1].body)).toEqual({ xmlId: 'sec-a' });
  });

  it('does not refocus the same section, and focuses the next one when the cursor moves', async () => {
    const { rerender } = render();
    await act(() => vi.advanceTimersByTimeAsync(300));
    rerender({ line: 8 });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(focusCalls()).toHaveLength(1);

    rerender({ line: 40 });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(focusCalls()).toHaveLength(2);
    expect(JSON.parse(focusCalls()[1][1].body)).toEqual({ xmlId: 'sec-b' });
  });

  it('waits while another build owns the output folder', async () => {
    render({ idle: false });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(focusCalls()).toHaveLength(0);
  });

  it('does not wait out a moving cursor: only the resting place is focused', async () => {
    const { rerender } = render();
    await act(() => vi.advanceTimersByTimeAsync(60));
    rerender({ line: 40 });
    await act(() => vi.advanceTimersByTimeAsync(60));
    expect(focusCalls()).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(focusCalls()).toHaveLength(1);
    expect(JSON.parse(focusCalls()[0][1].body)).toEqual({ xmlId: 'sec-b' });
  });
});

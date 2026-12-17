import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type React from 'react';
import {
  clampEditorWidthPercent,
  clampSidebarWidth,
  useEditorLayout,
} from './useEditorLayout';

const setViewportWidth = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
};

const pointerDown = (clientX: number) =>
  ({ clientX, preventDefault: () => undefined }) as unknown as React.PointerEvent;

// Pointer events, so a finger and a pen drag the handles as well as a mouse.
const movePointer = (clientX: number) => window.dispatchEvent(new PointerEvent('pointermove', { clientX }));
const releasePointer = () => window.dispatchEvent(new PointerEvent('pointerup'));
const cancelPointer = () => window.dispatchEvent(new PointerEvent('pointercancel'));

describe('clamping helpers', () => {
  it('keeps the sidebar between 200px and 500px', () => {
    expect(clampSidebarWidth(280, 40)).toBe(320);
    expect(clampSidebarWidth(280, -500)).toBe(200);
    expect(clampSidebarWidth(280, 500)).toBe(500);
  });

  it('keeps the editor split between 30% and 70%', () => {
    expect(clampEditorWidthPercent(60, 100, 1000)).toBe(70);
    expect(clampEditorWidthPercent(60, -900, 1000)).toBe(30);
    expect(clampEditorWidthPercent(50, 50, 1000)).toBeCloseTo(55);
  });
});

describe('useEditorLayout', () => {
  beforeEach(() => {
    localStorage.clear();
    setViewportWidth(1280);
  });
  afterEach(() => releasePointer());

  it('opens the sidebar on desktop and closes it on compact viewports', () => {
    const desktop = renderHook(() => useEditorLayout());
    expect(desktop.result.current.isCompactViewport).toBe(false);
    expect(desktop.result.current.sidebarOpen).toBe(true);

    setViewportWidth(500);
    const compact = renderHook(() => useEditorLayout());
    expect(compact.result.current.isCompactViewport).toBe(true);
    expect(compact.result.current.sidebarOpen).toBe(false);
  });

  it('collapses the sidebar when the window shrinks to compact', () => {
    const { result } = renderHook(() => useEditorLayout());
    act(() => {
      setViewportWidth(500);
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.isCompactViewport).toBe(true);
    expect(result.current.sidebarOpen).toBe(false);
  });

  it('toggles and persists the split view preference', () => {
    const { result } = renderHook(() => useEditorLayout());
    expect(result.current.splitView).toBe(true);
    act(() => result.current.toggleSplitView());
    expect(result.current.splitView).toBe(false);
    expect(localStorage.getItem('proofdesk_split_view')).toBe('false');
    expect(renderHook(() => useEditorLayout()).result.current.splitView).toBe(false);
  });

  it('resizes the sidebar by dragging and stops when the pointer is released', () => {
    const { result } = renderHook(() => useEditorLayout());
    act(() => result.current.handleSidebarResizeStart(pointerDown(100)));
    act(() => movePointer(160));
    expect(result.current.sidebarWidth).toBe(340);
    act(() => releasePointer());
    act(() => movePointer(400));
    expect(result.current.sidebarWidth).toBe(340);
  });

  it('stops dragging when the pointer is cancelled, as a lost touch is reported', () => {
    const { result } = renderHook(() => useEditorLayout());
    act(() => result.current.handleSidebarResizeStart(pointerDown(100)));
    act(() => movePointer(140));
    expect(result.current.sidebarWidth).toBe(320);
    act(() => cancelPointer());
    act(() => movePointer(500));
    expect(result.current.sidebarWidth).toBe(320);
  });

  it('resizes the editor/preview split relative to the available width', () => {
    const { result } = renderHook(() => useEditorLayout());
    // container = 1280 - (280 + 12) = 988px; a 98.8px drag is +10%
    act(() => result.current.handleEditorResizeStart(pointerDown(500)));
    act(() => movePointer(598.8));
    expect(result.current.editorWidth).toBeCloseTo(70, 1);
  });

  it('resizes both panes from the keyboard, so the split works without a mouse', () => {
    const { result } = renderHook(() => useEditorLayout());
    const right = { key: 'ArrowRight', preventDefault: () => undefined } as unknown as React.KeyboardEvent;

    act(() => result.current.handleSidebarResizeKeyDown(right));
    expect(result.current.sidebarWidth).toBe(296);

    act(() => result.current.handleEditorResizeKeyDown(right));
    expect(result.current.editorWidth).toBeGreaterThan(60);
  });
});

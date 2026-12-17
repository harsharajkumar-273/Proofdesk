import { describe, expect, it } from 'vitest';
import { formatPreviewSnapshotLabel, type PreviewSnapshotEntry } from './previewDiff';

const snapshotAt = (createdAt: string, label = 'Snapshot'): PreviewSnapshotEntry => ({
  snapshotId: 'abc',
  entryFile: 'index.html',
  label,
  createdAt,
  excerpt: '',
  textLength: 0,
});

const timeOf = (date: Date) => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

describe('formatPreviewSnapshotLabel', () => {
  it('keeps time only for a build from today', () => {
    const now = new Date(2026, 7, 3, 18, 0, 0);
    const today = new Date(2026, 7, 3, 15, 42, 0);
    expect(formatPreviewSnapshotLabel(snapshotAt(today.toISOString()), now)).toBe(
      `Snapshot • ${timeOf(today)}`,
    );
  });

  it('adds the date for a build from an earlier day, so two days are distinguishable', () => {
    const now = new Date(2026, 7, 5, 9, 0, 0);
    const earlier = new Date(2026, 7, 3, 15, 42, 0);
    const earlierDate = earlier.toLocaleDateString([], { month: 'short', day: 'numeric' });
    expect(formatPreviewSnapshotLabel(snapshotAt(earlier.toISOString()), now)).toBe(
      `Snapshot • ${earlierDate}, ${timeOf(earlier)}`,
    );
    expect(formatPreviewSnapshotLabel(snapshotAt(earlier.toISOString()), now)).toContain('Aug 3');
  });

  it('adds the date for a build from a later day (a clock that is behind)', () => {
    const now = new Date(2026, 7, 1, 9, 0, 0);
    const later = new Date(2026, 7, 3, 15, 42, 0);
    expect(formatPreviewSnapshotLabel(snapshotAt(later.toISOString()), now)).toContain('Aug 3');
  });

  it('keeps the snapshot label the server sent, and falls back to the raw value when it is unreadable', () => {
    expect(formatPreviewSnapshotLabel(snapshotAt(new Date(2026, 7, 3, 15, 42).toISOString(), 'Earlier'), new Date(2026, 7, 3, 18, 0))).toBe(
      `Earlier • ${timeOf(new Date(2026, 7, 3, 15, 42))}`,
    );
    expect(formatPreviewSnapshotLabel(snapshotAt('not a date'), new Date(2026, 7, 3))).toBe('Snapshot • not a date');
  });
});

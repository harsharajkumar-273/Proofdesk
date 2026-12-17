export interface PreviewSnapshotEntry {
  snapshotId: string;
  entryFile: string;
  label: string;
  createdAt: string;
  excerpt: string;
  textLength: number;
  changeSummary?: {
    changedLines: number;
    addedLines: number;
    removedLines: number;
    preview: string;
  };
}

const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear()
  && a.getMonth() === b.getMonth()
  && a.getDate() === b.getDate();

/**
 * Names a snapshot by time today, and by date and time on any other day, so two
 * builds from different days can be told apart: "Snapshot • 3:42 PM" vs
 * "Snapshot • Aug 3, 3:42 PM".
 */
export const formatPreviewSnapshotLabel = (snapshot: PreviewSnapshotEntry, now: Date = new Date()) => {
  const date = new Date(snapshot.createdAt);
  if (Number.isNaN(date.getTime())) return `${snapshot.label} • ${snapshot.createdAt}`;
  const timeLabel = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (isSameDay(date, now)) return `${snapshot.label} • ${timeLabel}`;
  const dateLabel = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${snapshot.label} • ${dateLabel}, ${timeLabel}`;
};

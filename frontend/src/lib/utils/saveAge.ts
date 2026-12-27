// How long ago something was saved, in words, as the Queue is divided by it. The
// iPhone app's rule (`SaveAge.swift`), so both say the same of a save.

const DAY_MS = 24 * 60 * 60 * 1000;

function ago(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** Counted in whole days where the reader is, so "1 day ago" is any time yesterday. */
export function saveAge(savedAt: number, now: number): string {
  const from = new Date(savedAt);
  const to = new Date(now);
  // The dates alone, as UTC, so a day the clocks change on is still one day.
  const days = Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
      Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
      DAY_MS
  );
  const months =
    (to.getFullYear() - from.getFullYear()) * 12 +
    (to.getMonth() - from.getMonth()) -
    (to.getDate() < from.getDate() ? 1 : 0);

  if (days <= 0) return 'Today';
  if (months >= 12) return 'More than a year ago';
  if (months > 0) return ago(months, 'month');
  if (days >= 7) return ago(Math.floor(days / 7), 'week');
  return ago(days, 'day');
}

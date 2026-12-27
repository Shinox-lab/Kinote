// The one way the console says when something was.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const midnight = (at: number): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** "Just now", "5 min ago", "3 h ago" (today), "Yesterday", "12 Dec", or "12 Dec 2025". A time ahead is its day. */
export function when(iso: string, now = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const ago = now - then;
  // Two clocks never agree to the second.
  if (Math.abs(ago) < MINUTE) return 'Just now';
  if (ago > 0 && ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  const days = Math.round((midnight(now) - midnight(then)) / (24 * HOUR));
  if (days === 0) return ago > 0 ? `${Math.floor(ago / HOUR)} h ago` : 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(then).getFullYear() === new Date(now).getFullYear();
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The same inside a sentence: "deleted yesterday". */
export const whenInText = (iso: string, now = Date.now()): string => when(iso, now).replace(/^(Just now|Today|Yesterday)$/, (w) => w.toLowerCase());

/** The date and the time, for whoever points at it. */
export function exactly(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The day a group of things happened on: "Today", "Yesterday", "12 Dec". */
export function dayName(iso: string, now = Date.now()): string {
  const then = new Date(iso).getTime();
  return midnight(then) === midnight(now) ? 'Today' : when(new Date(midnight(then)).toISOString(), now);
}

/** The plain day, for what ends or began on one: "12 Dec 2026". */
export function day(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

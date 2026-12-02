// Times in words, as the frames write them. Both take `now` so tests fix the clock; the absolute date goes in a tooltip.

const DAY = 86_400_000;
const clock = (date: Date) =>
  date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

// "just now", "12 min ago", "3 h ago", "2 days ago", then the date (S03 sessions).
export const ago = (iso: string, now: number = Date.now()): string => {
  const at = Date.parse(iso);
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  const days = Math.round(seconds / 86_400);
  if (days < 30) return days === 1 ? "1 day ago" : `${days} days ago`;
  return new Date(at).toLocaleDateString();
};

// "today 14:02", "yesterday 09:10", or the date and time (S08 release meta).
export const dayTime = (iso: string, now: number = Date.now()): string => {
  const at = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(at.getTime())) / DAY);
  if (days === 0) return `today ${clock(at)}`;
  if (days === 1) return `yesterday ${clock(at)}`;
  return `${at.toLocaleDateString([], { month: "short", day: "numeric" })} ${clock(at)}`;
};

// "Feb 27, 2027": an absolute date as the frames write it (S18 token expiry).
export const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

// The absolute time, for a title attribute.
export const exactTime = (iso: string): string => new Date(iso).toLocaleString();

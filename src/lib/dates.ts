/** Dates as the dashboard shows them: "14 Mar 2024", in UTC so server and browser agree. Pure; client components use it too. */
// Built on first use, not at import: creating a formatter costs ~100 ms of main thread on a slow phone, and pages
// that import this module (the claim form, via its done panel) must not pay for it on load.
let day: Intl.DateTimeFormat | undefined;

/** "14 Mar 2024", or "" for an unreadable value. */
export function dayText(when: string | Date): string {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return '';
  day ??= new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return day.format(d);
}

/** Whole years and months between two times, in words: "2 years", "1 year, 3 months", "5 months", "less than a month". */
export function ageText(from: string | Date, now: Date): string {
  const a = new Date(from);
  if (Number.isNaN(a.getTime()) || a > now) return 'less than a month';
  let months = (now.getUTCFullYear() - a.getUTCFullYear()) * 12 + (now.getUTCMonth() - a.getUTCMonth());
  if (now.getUTCDate() < a.getUTCDate()) months -= 1;
  if (months < 1) return 'less than a month';
  const y = Math.floor(months / 12);
  const m = months % 12;
  const ys = y === 0 ? '' : y === 1 ? '1 year' : `${y} years`;
  const ms = m === 0 ? '' : m === 1 ? '1 month' : `${m} months`;
  return [ys, ms].filter(Boolean).join(', ');
}

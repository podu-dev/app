let day: Intl.DateTimeFormat | undefined;

export function dayText(when: string | Date): string {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return '';
  day ??= new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return day.format(d);
}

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

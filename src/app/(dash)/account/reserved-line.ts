import { dayText } from '@/lib/dates';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import type { MyPod } from '@/lib/pods/queries';

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** A reserved pod's clock in one line: "13 days left · Point it by 6 Dec 2026". Null otherwise. */
export function reservedLine(pod: Pick<MyPod, 'state' | 'reservedUntil'>): string | null {
  if (pod.state.key !== 'reserved' || !pod.reservedUntil) return null;
  return `${cap(daysLeftShort(pod.state.daysLeft ?? 0))} · Point it by ${dayText(pod.reservedUntil)}`;
}

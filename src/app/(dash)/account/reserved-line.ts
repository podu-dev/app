import { dayText } from '@/lib/dates';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import type { MyPod } from '@/lib/pods/queries';

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function reservedLine(pod: Pick<MyPod, 'state' | 'reservedUntil'>): string | null {
  if (pod.state.key !== 'reserved' || !pod.reservedUntil) return null;
  return `${cap(daysLeftShort(pod.state.daysLeft ?? 0))} · Point it by ${dayText(pod.reservedUntil)}`;
}

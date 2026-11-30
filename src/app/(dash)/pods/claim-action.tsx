import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Icon } from '@/components/ui/icon';
import type { ClaimAvailability } from '@/lib/pods/claim-availability';
import s from './my-pods.module.css';

export function ClaimAction({ availability, label }: { availability: ClaimAvailability; label: string }) {
  if (availability.kind === 'full') return <p className={s.reason}>{availability.reason}</p>;
  return (
    <Link href="/claim" className={btn.primary}>
      <Icon name="plus" small />
      {label}
    </Link>
  );
}

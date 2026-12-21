import { KvList, type KvItem } from '@/components/ui/kv-list';
import { loginText } from '@/lib/account/provider-login';
import type { LinkedLogin } from '@/lib/account/sign-ins';
import type { PublicPod } from '@/lib/pods/queries';
import { claimedOn } from './pod-view';
import s from './pod.module.css';

const STATUS: Record<PublicPod['status'], string> = {
  reserved: 'Reserved (not pointed yet)',
  live: 'Live',
  'setting-up': 'Setting up',
  'not-reaching': 'Not reaching site',
  'taken-down': 'Taken down',
};

function target(pod: PublicPod): string {
  const at = pod.records['@'] ?? {};
  if (at.CNAME) return `CNAME → ${at.CNAME}`;
  if (at.A?.length) return `A → ${at.A.join(', ')}`;
  if (at.NS?.length) return `NS → ${at.NS.join(', ')}`;
  return 'Nothing';
}

/**
 * Public record: what Look up on www shows for this pod (getPublicPod), and the same record as data (publicRecord),
 * so the owner sees exactly what is public.
 */
export function PublicRecord({ pod, record, owner }: { pod: PublicPod | null; record: Record<string, unknown> | null; owner: LinkedLogin }) {
  const items: KvItem[] = pod
    ? [
        { key: 'owner', label: 'Owner', value: loginText(owner) },
        { key: 'status', label: 'Status', value: STATUS[pod.status] },
        { key: 'to', label: 'Points to', value: <span className={s.mono}>{target(pod)}</span> },
        { key: 'claimed', label: 'Claimed', value: claimedOn(pod.claimedAt) },
        { key: 'scan', label: 'Safety scan', value: pod.lastScan ? `${pod.lastScan.clean ? 'Clean' : 'Flagged'} · ${claimedOn(pod.lastScan.at)}` : 'Not scanned yet' },
        ...(pod.verification.length > 0
          ? [{ key: 'verify', label: 'Verification', value: <span className={s.mono}>{pod.verification.map((v) => `${v.name}: ${v.value}`).join(' · ')}</span> }]
          : []),
      ]
    : [];
  return (
    <>
      <p className={s.small}>
        <b className={s.ink}>This is public.</b> Look up on www.podu.dev shows it to anyone.
      </p>
      {pod ? <KvList items={items} /> : <p className={s.small}>Look up shows nothing for it while it&apos;s being released.</p>}
      {record ? (
        <details className={s.details}>
          <summary>As data</summary>
          <pre className={s.pre}>{JSON.stringify(record, null, 2)}</pre>
        </details>
      ) : null}
    </>
  );
}

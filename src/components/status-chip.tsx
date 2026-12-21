import { STATUS_LABELS as LABEL, type PodStatus } from './status-labels';

export type { PodStatus } from './status-labels';

const DOT: Record<PodStatus, string> = {
  reserved: 'var(--bridge)',
  live: 'var(--pea)',
  'setting-up': 'var(--bridge)',
  updating: 'var(--bridge)',
  broken: 'var(--danger)',
  'taken-down': 'var(--danger)',
  deleting: 'var(--muted)',
};

const TEXT: Record<PodStatus, string> = {
  reserved: 'var(--ink)',
  live: 'var(--pea-text)',
  'setting-up': 'var(--ink)',
  updating: 'var(--ink)',
  broken: 'var(--danger)',
  'taken-down': 'var(--danger)',
  deleting: 'var(--muted)',
};

// The word is always visible; the dot colour is never the only cue.
export function StatusChip({ status }: { status: PodStatus }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '2px 12px',
        border: '1px solid var(--line)',
        borderRadius: 999,
        background: 'var(--surface)',
        font: '600 14px/21px var(--body)',
        color: TEXT[status],
        whiteSpace: 'nowrap',
      }}
    >
      <i aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: DOT[status] }} />
      {LABEL[status]}
    </span>
  );
}

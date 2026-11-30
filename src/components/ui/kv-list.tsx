import s from './kv-list.module.css';

export type KvItem = { key: string; label: React.ReactNode; value: React.ReactNode };

export function KvList({ items, className }: { items: readonly KvItem[]; className?: string }) {
  return (
    <dl className={className ? `${s.kv} ${className}` : s.kv}>
      {items.map((i) => (
        <div key={i.key} className={s.item}>
          <dt className={s.k}>{i.label}</dt>
          <dd className={s.v}>{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

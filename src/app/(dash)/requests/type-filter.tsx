'use client';

import { useRouter } from 'next/navigation';
import { SelectField } from '@/components/ui/toolbar';
import { KIND_LABEL, requestsHref, type KindFilter, type StatusFilter } from './request-rows';

const OPTIONS = [{ value: 'all', label: 'All types' }, ...(['mx', 'ns', 'name'] as const).map((k) => ({ value: k, label: KIND_LABEL[k] }))];

export function TypeFilter({ status, kind }: { status: StatusFilter; kind: KindFilter }) {
  const router = useRouter();
  return (
    <SelectField
      label="Request type"
      options={OPTIONS}
      value={kind}
      onChange={(e) => router.push(requestsHref({ status, kind: e.target.value as KindFilter }), { scroll: false })}
    />
  );
}

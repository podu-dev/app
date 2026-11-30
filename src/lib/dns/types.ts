import type { RecordSet } from '@/lib/pods/records';

export type ManagedSet = RecordSet & { podId: number };

export type SharedValue = { value: string; podId: number };
export type SharedFence = () => boolean;
export const SHARED_FENCE_LOST = 'Shared set lease ran out before the write; not applied';
export function assertFence(stillMine: SharedFence): void {
  if (!stillMine()) throw new DnsError(SHARED_FENCE_LOST, true);
}

export interface DnsProvider {
  applyPod(podId: number, podName: string, sets: RecordSet[]): Promise<void>;
  deletePod(podId: number): Promise<void>;
  listManaged(): Promise<ManagedSet[]>;
  applyShared(label: string, values: SharedValue[], stillMine: SharedFence): Promise<void>;
}

export class DnsError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'DnsError';
  }
}

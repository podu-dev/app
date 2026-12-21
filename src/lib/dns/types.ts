import type { RecordSet } from '@/lib/pods/records';

export type ManagedSet = RecordSet & { podId: number };

/** One value of a shared verification TXT set and the pod it belongs to. */
export type SharedValue = { value: string; podId: number };
/**
 * True while the caller still holds the label's lease with margin to spare. Providers call it immediately before every
 * PUT and DELETE (each retry too) and throw SHARED_FENCE_LOST without writing once it is false, so a writer whose
 * lease ran out can never write its stale snapshot over a newer writer's set.
 */
export type SharedFence = () => boolean;
export const SHARED_FENCE_LOST = 'Shared set lease ran out before the write; not applied';
/** Throws the retryable "lease ran out" error unless the fence still holds. */
export function assertFence(stillMine: SharedFence): void {
  if (!stillMine()) throw new DnsError(SHARED_FENCE_LOST, true);
}

export interface DnsProvider {
  /** Upsert the given sets for a pod and delete that pod's other in-scope managed sets. Idempotent. */
  applyPod(podId: number, podName: string, sets: RecordSet[]): Promise<void>;
  /** Delete every managed set tagged with this pod id. Idempotent. */
  deletePod(podId: number): Promise<void>;
  /** List every managed (tagged) set in the zone. */
  listManaged(): Promise<ManagedSet[]>;
  /**
   * Make Podu's values in the shared TXT set at `label` (a preset label only, e.g. `_vercel`) exactly `values`: add the
   * missing ones, remove the ones Podu wrote that are no longer wanted, never touch a value or set Podu did not write.
   * Idempotent. The caller serialises calls per label (a lease, see src/lib/pods/shared-sync.ts) and must not hold a
   * database transaction: Spaceship writes its journal rows through its own connection, each committed on its own,
   * so a row that proves Podu wrote a value is durable before the PUT that publishes it.
   */
  applyShared(label: string, values: SharedValue[], stillMine: SharedFence): Promise<void>;
}

export class DnsError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'DnsError';
  }
}

import type { RecordSet } from '@/lib/pods/records';
import { planApply, planDelete, type ExistingSet } from './plan';
import { assertSharedLabel } from './protected';
import { assertFence, DnsError, type DnsProvider, type ManagedSet, type SharedFence, type SharedValue } from './types';

/** In-memory provider for tests. Enforces the same ownership and ordering rules as the Azure one. */
export class FakeDnsProvider implements DnsProvider {
  sets: ManagedSet[] = [];
  /** Platform records Podu does not manage (apex, www, the zone's own MX...). Never touched. */
  untagged: { relativeName: string; type: string }[] = [];
  calls: string[] = [];
  /** Values Podu wrote to each shared TXT set (label → value → pod id). */
  shared = new Map<string, Map<string, number>>();
  /** Hand-made values in shared TXT sets (label → values), as Spaceship holds them. Never touched. */
  handmade = new Map<string, string[]>();
  private failures = 0;
  private partial: { writes: number; retryable: boolean } | null = null;

  failNext(n: number) {
    this.failures = n;
  }

  /**
   * The next applyPod/deletePod performs `writes` set writes (deletes first, then puts, like Azure), then throws
   * a DnsError (non-retryable by default), leaving the zone half-changed. One-shot.
   */
  failAfterWrites(writes: number, retryable = false) {
    this.partial = { writes, retryable };
  }

  // Runs the writes in order, stopping with the partial failure when one is armed.
  private write(steps: (() => void)[]) {
    const p = this.partial;
    this.partial = null;
    for (const [i, step] of steps.entries()) {
      if (p && i >= p.writes) break;
      step();
    }
    if (p) throw new DnsError('Simulated partial DNS failure', p.retryable);
  }

  private maybeFail(call: string) {
    this.calls.push(call);
    if (this.failures > 0) {
      this.failures--;
      throw new DnsError('Simulated DNS failure', true);
    }
  }

  private existing(): ExistingSet[] {
    return [
      ...this.sets.map((s) => ({ relativeName: s.relativeName, type: s.type, managed: true, podId: s.podId })),
      ...this.untagged.map((s) => ({ ...s, managed: false, podId: null })),
    ];
  }

  async applyPod(podId: number, podName: string, sets: RecordSet[]): Promise<void> {
    this.maybeFail(`applyPod:${podId}`);
    const plan = planApply(podId, podName, sets, this.existing());
    this.write([
      ...plan.deletes.map((d) => () => this.remove(d)),
      ...plan.puts.map((s) => () => {
        this.remove(s);
        this.sets.push({ ...s, relativeName: s.relativeName.toLowerCase(), values: [...s.values], podId });
      }),
    ]);
  }

  private remove(k: { type: string; relativeName: string }) {
    const name = k.relativeName.toLowerCase();
    this.sets = this.sets.filter((x) => !(x.type === k.type && x.relativeName.toLowerCase() === name));
  }

  async deletePod(podId: number): Promise<void> {
    this.maybeFail(`deletePod:${podId}`);
    this.write(planDelete(podId, this.existing()).map((d) => () => this.remove(d)));
  }

  async listManaged(): Promise<ManagedSet[]> {
    return this.sets.map((s) => ({ ...s, values: [...s.values] }));
  }

  /** Every value published at a shared label: Podu's and hand-made ones. */
  sharedValues(label: string): string[] {
    return [...(this.handmade.get(label) ?? []), ...(this.shared.get(label)?.keys() ?? [])].sort();
  }

  async applyShared(label: string, values: SharedValue[], stillMine: SharedFence): Promise<void> {
    assertSharedLabel(label);
    this.maybeFail(`applyShared:${label}`);
    const owned = this.shared.get(label) ?? new Map<string, number>();
    const handmade = new Set(this.handmade.get(label) ?? []);
    const wanted = new Map(values.map((v) => [v.value, v.podId] as const));
    // Value-level ownership, as on Spaceship: remove only Podu's values, add only what no record holds yet.
    const deletes = [...owned.keys()].filter((v) => !wanted.has(v));
    const puts = [...wanted].filter(([v]) => !owned.has(v) && !handmade.has(v));
    if (deletes.length + puts.length > 0) assertFence(stillMine);
    for (const [v, podId] of wanted) if (owned.has(v)) owned.set(v, podId);
    this.shared.set(label, owned);
    this.write([...deletes.map((v) => () => owned.delete(v)), ...puts.map(([v, podId]) => () => owned.set(v, podId))]);
  }
}

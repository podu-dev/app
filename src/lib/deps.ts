import { getDb } from '@/db/client';
import { backupStoreFromEnv, type BackupStore } from '@/lib/backup/store';
import { dnsProviderFromEnv } from '@/lib/dns/select';
import type { DnsProvider } from '@/lib/dns/types';
import { mailerFromEnv } from '@/lib/mail/graph';
import type { Mailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import { isUnsafeUrl } from '@/lib/security/safe-browsing';

let provider: DnsProvider | undefined;
const lazyDns = (): DnsProvider => (provider ??= dnsProviderFromEnv(getDb()));
const dns: DnsProvider = {
  applyPod: (...a) => lazyDns().applyPod(...a),
  deletePod: (...a) => lazyDns().deletePod(...a),
  listManaged: () => lazyDns().listManaged(),
  applyShared: (...a) => lazyDns().applyShared(...a),
};

export function dnsProvider(): DnsProvider {
  return lazyDns();
}

let graph: Mailer | undefined;
const mailer: Mailer = { send: (m) => (graph ??= mailerFromEnv(getDb())).send(m) };

export function getDeps(): Deps {
  return { db: getDb(), dns, isUnsafeTarget: (t) => isUnsafeUrl(t), mailer };
}

export function backupStore(): BackupStore | null {
  return backupStoreFromEnv(process.env);
}

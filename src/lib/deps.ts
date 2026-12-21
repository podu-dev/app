import { getDb } from '@/db/client';
import { backupStoreFromEnv, type BackupStore } from '@/lib/backup/store';
import { dnsProviderFromEnv } from '@/lib/dns/select';
import type { DnsProvider } from '@/lib/dns/types';
import { mailerFromEnv } from '@/lib/mail/graph';
import type { Mailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import { isUnsafeUrl } from '@/lib/security/safe-browsing';

let provider: DnsProvider | undefined;
// Built on first DNS call (DNS_PROVIDER) so routes that never touch DNS (name check) need no DNS variables.
const lazyDns = (): DnsProvider => (provider ??= dnsProviderFromEnv(getDb()));
const dns: DnsProvider = {
  applyPod: (...a) => lazyDns().applyPod(...a),
  deletePod: (...a) => lazyDns().deletePod(...a),
  listManaged: () => lazyDns().listManaged(),
  applyShared: (...a) => lazyDns().applyShared(...a),
};

/**
 * The configured provider itself (built now if needed), for the cron sync: it needs the concrete class (Spaceship's
 * request counter, zone listing and sync plan). The same instance backs getDeps().dns.
 */
export function dnsProvider(): DnsProvider {
  return lazyDns();
}

let graph: Mailer | undefined;
// The delegated Graph mailer (Admin › Email), built on first send, so the environment is read then and the "not
// configured" notice is logged once per instance.
const mailer: Mailer = { send: (m) => (graph ??= mailerFromEnv(getDb())).send(m) };

/** Production dependencies. Reads the environment only when called. */
export function getDeps(): Deps {
  return { db: getDb(), dns, isUnsafeTarget: (t) => isUnsafeUrl(t), mailer };
}

/**
 * The off-site backup store (TURSO_DATABASE_URL, TURSO_AUTH_TOKEN), or null when it is not configured. A new HTTPS
 * client per call (the backup job closes it). The two values are never logged.
 */
export function backupStore(): BackupStore | null {
  return backupStoreFromEnv(process.env);
}

import type { Db } from '@/db/client';
import { abuseReports, adminSessions, announcements, auditLog, dnsRecords, mxRequests, nameRequests, nsRequests, providerAccounts, rateLimits, reservedNames, sharedTxt, transparencyCounts } from '@/db/schema';
import { addAdminRow } from '../helpers/admins';
import { CNAME_RECORDS, daysAgo, mkPod, mkUser, NOW } from '../cron/helpers';

/**
 * A database with every kind of row the backup copies, plus rows it must leave out (rejected requests, audit log,
 * rate limits, abuse reports, scan results, the admins' logins on announcements, the admins table and admin sessions).
 * Returns the ids a test needs.
 * The migration's two announcement seed rows are there already; one more is added here.
 */
export async function seedBackupSource(db: Db) {
  const alice = await mkUser(db, { login: 'alice', lastLoginAt: daysAgo(3), emailVerified: true });
  const bob = await mkUser(db, { login: 'bob', bannedAt: daysAgo(10), banReason: 'phishing' });
  const carol = await mkUser(db, { login: 'carol', podLimit: 10, podLimitReason: 'school club', isAdmin: true });

  // Sign-in accounts: each user's GitHub account, and a GitLab account linked to alice.
  await db.insert(providerAccounts).values([
    ...[alice, bob, carol].map((u) => ({ userId: u.id, provider: 'github' as const, providerAccountId: String(u.id), login: u.login, accountCreatedAt: u.ghCreatedAt, lastLoginAt: u.lastLoginAt })),
    { userId: alice.id, provider: 'gitlab' as const, providerAccountId: '7654321', login: 'alice-gl', accountCreatedAt: daysAgo(400), lastLoginAt: daysAgo(1) },
  ]);

  const web = await mkPod(db, alice.id, { description: 'my site ✓ "quoted"', lastScan: { at: NOW.toISOString(), safe_browsing: false, resolves: true } });
  const mail = await mkPod(db, alice.id, {
    host: 'server',
    records: { '@': { A: ['203.0.113.10'], MX: [{ priority: 10, host: 'mx.example.net' }], TXT: ['v=spf1 -all'] }, _x: { TXT: ['token'] } },
    brokenSince: daysAgo(2),
  });
  const taken = await mkPod(db, bob.id, { status: 'suspended', dnsError: 'gone' });
  const going = await mkPod(db, carol.id, { status: 'deleting', unresolvedSince: daysAgo(4), inactiveWarnedAt: daysAgo(1) });
  const delegated = await mkPod(db, carol.id, { host: 'ns', records: { '@': { NS: ['ns1.example.net', 'ns2.example.net'] } } });
  // Reserved (claimed, not pointed): no host, no records, the pointing clock and a sent reminder.
  await mkPod(db, alice.id, { name: 'alice-res', status: 'reserved', host: null, records: {}, reservedUntil: daysAgo(-5), reminder7At: daysAgo(2) });

  await db.insert(nameRequests).values([
    { name: 'open-name', userId: alice.id, reason: 'mine', host: 'vercel', records: CNAME_RECORDS, status: 'open' },
    { name: 'new-name', userId: bob.id, reason: 'name and reason only', status: 'open' },
    { name: 'ok-name', userId: carol.id, reason: 'club', host: 'vercel', records: CNAME_RECORDS, status: 'approved', decidedBy: '@owner', decidedAt: daysAgo(1) },
    { name: 'no-name', userId: bob.id, reason: 'brand', host: 'vercel', records: CNAME_RECORDS, status: 'rejected', decidedAt: daysAgo(1) },
  ]);
  await db.insert(nsRequests).values([
    { podId: delegated.id, nameservers: ['ns1.example.net', 'ns2.example.net'], reason: 'own dns', status: 'approved', decidedAt: daysAgo(5) },
    { podId: web.id, nameservers: ['ns1.example.org'], reason: 'try', status: 'rejected', decidedAt: daysAgo(5) },
    { podId: web.id, nameservers: ['ns1.example.org', 'ns2.example.org'], reason: 'again', status: 'open' },
  ]);
  await db.insert(mxRequests).values([
    { podId: mail.id, mailServers: [{ priority: 10, host: 'mx.example.net' }], provider: 'Example Mail', reason: 'email', status: 'approved', decidedAt: daysAgo(6) },
    { podId: mail.id, mailServers: [{ priority: 20, host: 'mx2.example.net' }], provider: 'Other', reason: 'more', status: 'rejected', decidedAt: daysAgo(6) },
  ]);
  await db.insert(sharedTxt).values({ podId: web.id, label: '_vercel', value: `vc-domain-verify=${web.name}.podu.dev,abc123`, expiresAt: daysAgo(-10) });
  await db.insert(dnsRecords).values([
    { podId: web.id, type: 'CNAME', name: web.name, value: 'cname.vercel-dns.com' },
    { podId: mail.id, type: 'A', name: mail.name, value: '203.0.113.10' },
    { podId: 999_999, type: 'TXT', name: 'left-over', value: 'still in dns' },
  ]);
  await db.insert(reservedNames).values([{ name: 'bigbrand', reason: 'trademark', match: 'substring' }]);
  await db.insert(announcements).values({
    kind: 'bar',
    tone: 'warning',
    title: 'Maintenance on Sunday',
    body: 'Short pause.',
    linkText: 'Details',
    linkUrl: 'https://www.podu.dev/status',
    where: 'dash',
    audience: 'signed_in',
    enabled: false,
    startsAt: daysAgo(-2),
    endsAt: daysAgo(-3),
    showOnce: false,
    createdBy: 'admin-login-x',
    updatedBy: 'admin-login-x',
  });
  await db.insert(transparencyCounts).values([
    { month: '2026-12', action: 'takedown', reason: 'report', count: 2 },
    { month: '2026-12', action: 'release', reason: 'unpointed', count: 5 },
  ]);

  // Never backed up.
  await addAdminRow(db, carol.id);
  await db.insert(adminSessions).values({ tokenHash: 'e'.repeat(64), provider: 'github', providerAccountId: String(carol.id), expiresAt: daysAgo(-1) });
  await db.insert(auditLog).values({ actor: '@alice', action: 'claim', podName: web.name, after: { ip: '203.0.113.99' } });
  await db.insert(rateLimits).values({ bucket: 'claim', key: 'hmac-of-ip', windowStart: NOW, hits: 3 });
  await db.insert(abuseReports).values({ podName: taken.name, reason: 'phishing', details: 'bad', reporterEmail: 'reporter@example.com' });

  return { alice, bob, carol, web, mail, taken, going, delegated };
}

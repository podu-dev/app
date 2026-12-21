import { eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { abuseReports, auditLog, pods, users } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import type { PodRecords } from '@/lib/pods/records';

export const NOW = new Date('2027-03-01T12:00:00Z');
export const DAY = 86_400_000;
export const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
export const ADMIN = { id: 1, login: 'boss' };
export const CNAME: PodRecords = { '@': { CNAME: 'cname.vercel-dns.com' } };

let uid = 20_000;
let seq = 0;
export const nm = (p = 'adm') => `${p}${++seq}x`;

export function makeDeps(db: Db): Deps & { dns: FakeDnsProvider; mailer: RecordingMailer } {
  return { db, dns: new FakeDnsProvider(), mailer: new RecordingMailer(), now: () => NOW, reservedCacheMs: 0 };
}

export async function mkUser(db: Db, over: Partial<typeof users.$inferInsert> = {}) {
  const id = ++uid;
  const [u] = await db.insert(users).values({ id, login: `u${id}`, email: `u${id}@example.com`, ghCreatedAt: daysAgo(900), ...over }).returning();
  return u;
}

export async function mkPod(db: Db, userId: number, over: Partial<typeof pods.$inferInsert> = {}) {
  const [p] = await db
    .insert(pods)
    .values({ name: nm(), userId, host: 'vercel', records: CNAME, status: 'active', createdAt: daysAgo(10), updatedAt: daysAgo(10), ...over })
    .returning();
  return p;
}

/** A pod whose DNS is really in the fake provider. */
export async function mkLivePod(deps: ReturnType<typeof makeDeps>, userId: number, over: Partial<typeof pods.$inferInsert> = {}) {
  const p = await mkPod(deps.db, userId, over);
  await deps.dns.applyPod(p.id, p.name, [{ relativeName: p.name, type: 'CNAME', values: ['cname.vercel-dns.com'] }]);
  return p;
}

export async function mkReport(db: Db, podName: string, over: Partial<typeof abuseReports.$inferInsert> = {}) {
  const [r] = await db.insert(abuseReports).values({ podName, reason: 'phishing', details: 'Looks like a bank login page', createdAt: daysAgo(1), ...over }).returning();
  return r;
}

export const podByName = async (db: Db, name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];
export const auditOf = (db: Db, podName: string) => db.select().from(auditLog).where(eq(auditLog.podName, podName)).orderBy(auditLog.id);
export const auditActions = async (db: Db, action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(auditLog.id);

/** Makes every UPDATE of `table` whose new row matches `when` fail, to prove a transaction rolls back. */
export async function failOnUpdate(db: Db, table: string, when: string): Promise<() => Promise<void>> {
  const fn = `fail_${table}_${++seq}`;
  await db.execute(sql.raw(`create function ${fn}() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`));
  await db.execute(sql.raw(`create trigger ${fn} before update on ${table} for each row when (${when}) execute function ${fn}()`));
  return async () => {
    await db.execute(sql.raw(`drop trigger ${fn} on ${table}`));
    await db.execute(sql.raw(`drop function ${fn}()`));
  };
}

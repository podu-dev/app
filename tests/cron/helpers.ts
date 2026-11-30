import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, pods, users } from '@/db/schema';
import type { PodRecords } from '@/lib/pods/records';

export const NOW = new Date('2027-03-01T12:00:00Z');
export const DAY = 86_400_000;
export const daysAgo = (n: number, from = NOW) => new Date(from.getTime() - n * DAY);

let uid = 5000;
let seq = 0;
export const nm = (p = 'pod') => `${p}${++seq}x`;

export async function mkUser(db: Db, over: Partial<typeof users.$inferInsert> = {}) {
  const id = ++uid;
  const [u] = await db
    .insert(users)
    .values({ id, login: `user${id}`, email: `user${id}@example.com`, ghCreatedAt: daysAgo(900), ...over })
    .returning();
  return u;
}

export const CNAME_RECORDS: PodRecords = { '@': { CNAME: 'cname.vercel-dns.com' } };

export async function mkPod(db: Db, userId: number, over: Partial<typeof pods.$inferInsert> = {}) {
  const [p] = await db
    .insert(pods)
    .values({ name: nm(), userId, host: 'vercel', records: CNAME_RECORDS, status: 'active', createdAt: daysAgo(200), updatedAt: daysAgo(200), ...over })
    .returning();
  return p;
}

export const podById = async (db: Db, id: number) => (await db.select().from(pods).where(eq(pods.id, id)))[0];
export const auditFor = (db: Db, podName: string) => db.select().from(auditLog).where(eq(auditLog.podName, podName));

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, mailConnection } from '@/db/schema';
import { disconnectMailbox, readConnection, saveConnection } from '@/lib/mail/connection';
import { DelegatedMailer } from '@/lib/mail/graph';
import { MAIL_SCOPE } from '@/lib/mail/scopes';
import { createTestDb } from '../helpers/db';
import { CONFIG, fakeMicrosoft, json, newKey, seedConnected, TOKEN_URL } from './fake-microsoft';

const NOW = new Date('2027-03-01T12:00:00Z');
const MIN = 60_000;
const G = 'https://graph.microsoft.com/';
const msg = { to: 'alice@example.com', subject: 'Your pod is live', text: 'Hello Alice' };
const { key } = newKey();
const ADMIN = { id: 1, login: 'boss', isAdmin: true } as never;

let db: Db;
const row = async () => (await readConnection(db))!;
const setScopes = (grantedScopes: string | null) => db.update(mailConnection).set({ grantedScopes }).where(eq(mailConnection.id, 1));
const mailer = (fm: ReturnType<typeof fakeMicrosoft>) => new DelegatedMailer({ db, config: CONFIG, key, fetchImpl: fm.impl, now: () => NOW });
const refreshScope = (fm: ReturnType<typeof fakeMicrosoft>) => new URLSearchParams(fm.tokenCalls()[0].body).get('scope');
/** A token answer that names its scopes the way Microsoft does (short names). */
const tokenWith = (scope?: string) => (c: { url: string }) =>
  c.url === TOKEN_URL ? json({ token_type: 'Bearer', access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3599, ...(scope === undefined ? {} : { scope }) }) : undefined;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await db.delete(mailConnection);
  await db.delete(auditLog);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a refresh asks only for the granted scopes', () => {
  it('a connection made before the files permission (no stored scopes): exactly the old mail scopes, never Files', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + MIN) });
    const fm = fakeMicrosoft();
    expect(await mailer(fm).sendChecked(msg)).toBe('sent');
    expect(refreshScope(fm)).toBe(MAIL_SCOPE);
    expect(refreshScope(fm)).not.toContain('Files');
    expect((await row()).status).toBe('connected');
  });

  it('a connection granted files: the stored short names asked for as full Graph URIs plus openid offline_access', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + MIN) });
    await setScopes('Files.ReadWrite Mail.Send User.Read openid profile');
    const fm = fakeMicrosoft();
    expect(await mailer(fm).sendChecked(msg)).toBe('sent');
    expect(refreshScope(fm)).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send ${G}Files.ReadWrite`);
  });

  it('a mail-only grant stored as short names: no Files in the refresh', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + MIN) });
    await setScopes('Mail.Send User.Read openid profile');
    const fm = fakeMicrosoft();
    expect(await mailer(fm).sendChecked(msg)).toBe('sent');
    expect(refreshScope(fm)).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send`);
  });

  it("the refresh answer's scopes are stored in the same write (sanitised); an answer without scopes keeps the stored ones", async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + MIN), version: 4 });
    let fm = fakeMicrosoft({ respond: tokenWith('Mail.Send User.Read openid profile <bad>') });
    expect(await mailer(fm).sendChecked(msg)).toBe('sent');
    let r = await row();
    expect(r.grantedScopes).toBe('Mail.Send User.Read openid profile');
    expect(r.version).toBe(5);

    await db.update(mailConnection).set({ accessExpiresAt: new Date(NOW.getTime() + MIN) }).where(eq(mailConnection.id, 1));
    fm = fakeMicrosoft({ respond: tokenWith() });
    expect(await mailer(fm).sendChecked(msg)).toBe('sent');
    r = await row();
    expect(r.grantedScopes).toBe('Mail.Send User.Read openid profile');
    expect(r.version).toBe(6);
  });
});

describe('sign-in stores the granted scopes', () => {
  const sealed = { refreshEnc: 'v1.x', accessEnc: 'v1.y', accessExpiresAt: NOW };

  it('saveConnection stores them on insert and on a reconnect; none → null', async () => {
    expect(await saveConnection(db, ADMIN, 'hello@podu.dev', { ...sealed, grantedScopes: 'Files.ReadWrite Mail.Send User.Read openid profile' }, NOW, { connectedAtMs: 0, updatedAtMs: 0 })).toBe(true);
    let r = await row();
    expect(r.grantedScopes).toBe('Files.ReadWrite Mail.Send User.Read openid profile');
    const later = new Date(NOW.getTime() + MIN);
    expect(await saveConnection(db, ADMIN, 'hello@podu.dev', sealed, later, { connectedAtMs: NOW.getTime(), updatedAtMs: NOW.getTime() })).toBe(true);
    r = await row();
    expect(r.grantedScopes).toBeNull();
  });

  it('disconnect forgets them with the tokens', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    await setScopes('Files.ReadWrite Mail.Send');
    expect(await disconnectMailbox(db, ADMIN, NOW)).toBe(true);
    expect((await row()).grantedScopes).toBeNull();
  });
});

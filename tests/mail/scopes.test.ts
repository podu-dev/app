import { describe, expect, it } from 'vitest';
import { FILES_SCOPE, hasFilesScope, MAIL_SCOPE, sanitizeScopes, scopeForRefresh, SIGN_IN_SCOPE } from '@/lib/mail/scopes';

const G = 'https://graph.microsoft.com/';

describe('mail sign-in scopes', () => {
  it('sign-in asks for mail and OneDrive files', () => {
    expect(MAIL_SCOPE).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send`);
    expect(SIGN_IN_SCOPE).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send ${G}Files.ReadWrite`);
    expect(FILES_SCOPE).toBe(`${G}Files.ReadWrite`);
  });

  it('sanitizeScopes keeps only plain tokens, drops duplicates, null for nothing usable', () => {
    expect(sanitizeScopes('Files.ReadWrite Mail.Send User.Read openid profile')).toBe('Files.ReadWrite Mail.Send User.Read openid profile');
    expect(sanitizeScopes('  Mail.Send\tMail.Send  <script> a"b User.Read ')).toBe('Mail.Send User.Read');
    expect(sanitizeScopes(`${G}Mail.Send`)).toBe(`${G}Mail.Send`);
    for (const bad of [undefined, null, 42, '', '   ', '<x> "y"', { scope: 'x' }]) expect(sanitizeScopes(bad)).toBeNull();
    expect(sanitizeScopes(Array.from({ length: 60 }, (_, i) => `S${i}`).join(' '))!.split(' ')).toHaveLength(40);
  });

  it('a row without stored scopes refreshes with exactly the old mail scopes', () => {
    expect(scopeForRefresh(null)).toBe(MAIL_SCOPE);
    expect(scopeForRefresh('')).toBe(MAIL_SCOPE);
    expect(scopeForRefresh('openid profile email offline_access')).toBe(MAIL_SCOPE);
  });

  it('short names from Microsoft become full Graph URIs plus openid offline_access; only granted permissions', () => {
    expect(scopeForRefresh('Files.ReadWrite Mail.Send User.Read openid profile')).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send ${G}Files.ReadWrite`);
    expect(scopeForRefresh('Mail.Send User.Read openid profile email')).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send`);
    expect(scopeForRefresh(`${G}Mail.Send ${G}User.Read Mail.Send`)).toBe(`openid offline_access ${G}User.Read ${G}Mail.Send`);
    // Another API's scope is never asked for; an unknown Graph permission that was granted stays.
    expect(scopeForRefresh('Mail.Send https://outlook.office.com/SMTP.Send api://x/y Calendars.Read')).toBe(`openid offline_access ${G}Mail.Send ${G}Calendars.Read`);
    expect(scopeForRefresh('Mail.Send User.Read')).not.toContain('Files');
  });

  it('hasFilesScope: Files.ReadWrite (short or full, any case) or Files.ReadWrite.All; null and others are not', () => {
    expect(hasFilesScope('Files.ReadWrite Mail.Send')).toBe(true);
    expect(hasFilesScope(`openid ${G}Files.ReadWrite`)).toBe(true);
    expect(hasFilesScope('files.readwrite')).toBe(true);
    expect(hasFilesScope('Files.ReadWrite.All')).toBe(true);
    for (const no of [null, '', 'Mail.Send User.Read openid', 'Files.Read', 'Files.ReadWriteX', 'https://outlook.office.com/Files.ReadWrite'])
      expect(hasFilesScope(no), String(no)).toBe(false);
  });
});

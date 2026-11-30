import { describe, it, expect, afterEach } from 'vitest';
import * as t from '@/lib/mail/templates';

const d = new Date('2026-11-18T12:00:00Z');
const all = () => [
  t.podLive('alice'),
  t.podNotReaching('alice', d),
  t.inactiveWarning('alice', d),
  t.podReleased('alice', 'dangling'),
  t.adminNsRequest('alice', 'octo', ['ns1.example.net'], 'why'),
  t.adminMxRequest('alice', 'octo', 'Mail Co', [{ priority: 10, host: 'mx.example.net' }], 'why'),
  t.adminNameRequest('alice', 'octo', 'why'),
  t.nameDecision('alice', false),
];

afterEach(() => {
  delete process.env.PUBLIC_SITE_URL;
  delete process.env.AUTH_URL;
});

describe('mail links: the dashboard (AUTH_URL) and the public site', () => {
  it('without AUTH_URL (local runs): dashboard links use the local dashboard, the footer the public site', () => {
    expect(t.podLive('alice').text).toContain('Open My Pods: http://localhost:3000/pods');
    for (const m of all()) expect(m.text).toContain('\nPrivacy: https://www.podu.dev/privacy\nTerms: https://www.podu.dev/terms');
  });

  it('My Pods, claim and Admin links use the dashboard (AUTH_URL), with or without PUBLIC_SITE_URL; the footer the public site', () => {
    process.env.AUTH_URL = 'https://dash.podu.dev';
    for (const site of [undefined, 'https://www.podu.dev']) {
      if (site) process.env.PUBLIC_SITE_URL = site;
      expect(t.podLive('alice').text).toContain('Open My Pods: https://dash.podu.dev/pods\n');
      expect(t.podNotReaching('alice', d).text).toContain('Open My Pods: https://dash.podu.dev/pods\n');
      expect(t.podReleased('alice', 'inactive').text).toContain('Claim a pod: https://dash.podu.dev/claim\n');
      expect(t.adminMxRequest('alice', 'octo', 'Mail Co', [{ priority: 10, host: 'mx.example.net' }], 'why').text).toContain('Review in Admin: https://dash.podu.dev/admin/queue?type=mx\n');
      expect(t.adminNsRequest('alice', 'octo', ['ns1.example.net'], 'why').text).toContain('Review in Admin: https://dash.podu.dev/admin/queue?type=ns\n');
      expect(t.adminNameRequest('alice', 'octo', 'why').text).toContain('Review in Admin: https://dash.podu.dev/admin/queue?type=name\n');
      for (const m of all()) {
        expect(m.text).toContain('\nPrivacy: https://www.podu.dev/privacy\n');
        expect(m.html).toContain('href="https://www.podu.dev/privacy"');
        expect(m.html).not.toContain('localhost');
        expect(m.text).not.toContain('www.podu.dev/pods');
        expect(m.text).not.toContain('www.podu.dev/admin');
        expect(m.text).not.toContain('www.podu.dev/claim');
      }
    }
  });
});

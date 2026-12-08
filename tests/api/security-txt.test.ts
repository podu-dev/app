import { describe, expect, it } from 'vitest';
import { GET as securityTxt } from '@/app/.well-known/security.txt/route';

describe('/.well-known/security.txt (public on the dashboard)', () => {
  it('is plain text with the RFC 9116 fields', async () => {
    const res = securityTxt();
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await res.text()).toBe(
      [
        '# To report a pod for phishing, malware or other abuse: https://www.podu.dev/abuse',
        'Contact: mailto:security@podu.dev',
        'Expires: 2027-11-01T00:00:00.000Z',
        'Preferred-Languages: en',
        'Canonical: https://www.podu.dev/.well-known/security.txt',
        'Policy: https://www.podu.dev/security',
        '',
      ].join('\n'),
    );
  });

  it('expires within a year of 2026-11-18', async () => {
    const body = await securityTxt().text();
    const expires = Date.parse(/^Expires: (.+)$/m.exec(body)![1]);
    const from = Date.parse('2026-11-18T00:00:00Z');
    expect(expires).toBeGreaterThan(from);
    expect(expires - from).toBeLessThanOrEqual(365 * 24 * 3600 * 1000);
  });
});

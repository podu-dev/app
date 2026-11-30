import { describe, expect, it } from 'vitest';
import { announcementLink } from '@/lib/announcements/public';

describe('announcementLink', () => {
  it('draws an https link; off-site links get rel="noopener"', () => {
    expect(announcementLink({ linkText: 'Status', linkUrl: 'https://www.podu.dev/status' })).toEqual({ text: 'Status', href: 'https://www.podu.dev/status', rel: undefined });
    expect(announcementLink({ linkText: 'Docs', linkUrl: 'https://example.com/' })).toEqual({ text: 'Docs', href: 'https://example.com/', rel: 'noopener' });
  });

  it('nothing without both the text and the address', () => {
    expect(announcementLink({ linkText: null, linkUrl: 'https://www.podu.dev/' })).toBeNull();
    expect(announcementLink({ linkText: 'Go', linkUrl: null })).toBeNull();
    expect(announcementLink({ linkText: '', linkUrl: '' })).toBeNull();
  });

  it('never draws an address that is not https, even if one got stored', () => {
    for (const linkUrl of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'http://www.podu.dev/', 'data:text/html,hi', 'vbscript:x', '/relative', 'not a url', 'ftp://x.example/']) {
      expect(announcementLink({ linkText: 'Go', linkUrl }), linkUrl).toBeNull();
    }
  });
});

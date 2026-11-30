import { describe, expect, it } from 'vitest';
import { crumbsFor } from '@/components/dash/crumbs';

describe('crumbsFor', () => {
  it.each([
    ['/pods', [{ label: 'My Pods' }]],
    ['/pods/alice', [{ label: 'My Pods', href: '/pods' }, { label: 'alice' }]],
    ['/claim', [{ label: 'Claim a pod' }]],
    ['/requests', [{ label: 'Requests' }]],
    ['/requests/new', [{ label: 'Requests', href: '/requests' }, { label: 'New request' }]],
    ['/account', [{ label: 'Account and data' }]],
    ['/admin', [{ label: 'Admin' }]],
    ['/admin/users', [{ label: 'Admin', href: '/admin' }, { label: 'Users' }]],
    ['/admin/queue', [{ label: 'Admin', href: '/admin' }, { label: 'Requests' }]],
    ['/admin/mail', [{ label: 'Admin', href: '/admin' }, { label: 'Email' }]],
    ['/admin/system', [{ label: 'Admin', href: '/admin' }, { label: 'System' }]],
    ['/admin/dns', [{ label: 'Admin', href: '/admin' }, { label: 'System', href: '/admin/system' }, { label: 'DNS and journal' }]],
    ['/admin/ns', [{ label: 'Admin', href: '/admin' }, { label: 'Requests', href: '/admin/queue' }, { label: 'Nameserver requests' }]],
    ['/admin/announcements', [{ label: 'Admin', href: '/admin' }, { label: 'Announcements' }]],
    ['/admin/announcements/new', [{ label: 'Admin', href: '/admin' }, { label: 'Announcements', href: '/admin/announcements' }, { label: 'New announcement' }]],
    ['/admin/announcements/7', [{ label: 'Admin', href: '/admin' }, { label: 'Announcements', href: '/admin/announcements' }, { label: '7' }]],
    ['/admin/pods/alice', [{ label: 'Admin', href: '/admin' }, { label: 'Pods', href: '/admin/pods' }, { label: 'alice' }]],
  ])('%s', (path, want) => {
    expect(crumbsFor(path)).toEqual(want);
  });

  it('decodes segments and survives a broken escape', () => {
    expect(crumbsFor('/pods/a%20b').at(-1)).toEqual({ label: 'a b' });
    expect(crumbsFor('/pods/%E0%A4%A').at(-1)).toEqual({ label: '%E0%A4%A' });
  });

  it('a trailing slash or an unknown section still gives a trail', () => {
    expect(crumbsFor('/pods/')).toEqual([{ label: 'My Pods' }]);
    expect(crumbsFor('/elsewhere')).toEqual([{ label: 'elsewhere' }]);
    expect(crumbsFor('/')).toEqual([{ label: 'My Pods' }]);
  });
});

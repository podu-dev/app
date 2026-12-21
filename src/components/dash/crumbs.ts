/** One breadcrumb: a link, except the last (the current page). */
export type Crumb = { label: string; href?: string };

const ADMIN_SECTIONS: Record<string, string> = {
  reports: 'Reports',
  queue: 'Requests',
  pods: 'Pods',
  users: 'Users',
  reserved: 'Reserved names',
  announcements: 'Announcements',
  mail: 'Email',
  system: 'System',
  audit: 'Audit log',
};
/** Pages that sit under another section: the old request pages under Requests, DNS and journal under System. */
const ADMIN_NESTED: Record<string, { label: string; parent: Crumb }> = {
  ns: { label: 'Nameserver requests', parent: { label: 'Requests', href: '/admin/queue' } },
  mx: { label: 'Email requests', parent: { label: 'Requests', href: '/admin/queue' } },
  names: { label: 'Name requests', parent: { label: 'Requests', href: '/admin/queue' } },
  dns: { label: 'DNS and journal', parent: { label: 'System', href: '/admin/system' } },
};

const TOP: Record<string, string> = { pods: 'My Pods', claim: 'Claim a pod', requests: 'Requests', account: 'Account and data' };

const decode = (seg: string): string => {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
};

/**
 * The breadcrumb trail for a dashboard path ("My Pods / alice-blog", "Admin / Users"). The last crumb is
 * the current page and has no link. Pages can rename the last crumb with <PageCrumb>.
 */
export function crumbsFor(pathname: string): Crumb[] {
  const segs = pathname.split('/').filter(Boolean).map(decode);
  const [top, sub, rest] = segs;
  const trail: Crumb[] = [];
  if (top === 'admin') {
    trail.push({ label: 'Admin', href: '/admin' });
    const nested = sub ? ADMIN_NESTED[sub] : undefined;
    if (nested) trail.push(nested.parent, { label: nested.label, href: `/admin/${sub}` });
    else if (sub) trail.push({ label: ADMIN_SECTIONS[sub] ?? sub, href: `/admin/${segs[1]}` });
    if (sub === 'announcements' && rest === 'new') trail.push({ label: 'New announcement' });
    else if (rest) trail.push({ label: rest });
  } else if (top && TOP[top]) {
    trail.push({ label: TOP[top], href: `/${top}` });
    if (top === 'requests' && sub === 'new') trail.push({ label: 'New request' });
    else if (sub) trail.push({ label: sub });
  } else {
    trail.push({ label: top ?? 'My Pods' });
  }
  const last = trail[trail.length - 1];
  trail[trail.length - 1] = { label: last.label };
  return trail;
}

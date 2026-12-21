import type { ProviderLogin } from '@/lib/account/provider-login';
import type { AnyIcon } from '@/components/ui/icon';
import type { DashCounts } from '@/lib/dash/counts';

/**
 * Who the dashboard chrome is drawn for. `admin` comes from the admins table (isAdminUser), never users.is_admin.
 * `signIn`: the account signed in with ("GitLab @alice"); without it the menu shows the account login alone.
 */
export type DashViewer = { id: number; login: string; admin: boolean; signIn?: ProviderLogin };

/** True when `pathname` is `href` or a page below it (/pods/alice is in My Pods). */
export const isWithin = (pathname: string, href: string): boolean => pathname === href || pathname.startsWith(`${href}/`);

/** The account badge: the login's first character, upper case ("?" for an empty login). No image, no request. */
export const initial = (login: string): string => (login.charAt(0) || '?').toUpperCase();

/** The account menu's Help item: the support inbox. The host guides have their own link in the sidebar. */
export const HELP_MAILTO = 'mailto:support@podu.dev';

export type NavItem = {
  href: string;
  label: string;
  icon: AnyIcon;
  /** Other paths that count as this item (the old NS/MX/name request pages are part of the Requests queue). */
  also?: readonly string[];
  /** Exact match only (Admin Overview must not light up on every admin page). */
  exact?: boolean;
};

/** The user's sections, in the design's order. Claim a pod is the green button above them, not a list item. */
export const USER_NAV = [
  { href: '/pods', label: 'My Pods', icon: 'box' },
  { href: '/requests', label: 'Requests', icon: 'inbox' },
  { href: '/account', label: 'Account', icon: 'user' },
] as const satisfies readonly NavItem[];

/** The sidebar's Claim a pod button. */
export const CLAIM_NAV = { href: '/claim', label: 'Claim a pod', icon: 'plus' } as const satisfies NavItem;

/**
 * The Admin group of the sidebar, admins only. DNS and journal isn't in the sidebar: it is part of System, so System is
 * current on it too.
 */
export const ADMIN_NAV = [
  { href: '/admin', label: 'Overview', icon: 'gauge', exact: true },
  { href: '/admin/reports', label: 'Reports', icon: 'flag' },
  { href: '/admin/queue', label: 'Request queue', icon: 'inbox', also: ['/admin/ns', '/admin/mx', '/admin/names'] },
  { href: '/admin/pods', label: 'Pods', icon: 'globe' },
  { href: '/admin/users', label: 'Users', icon: 'users' },
  { href: '/admin/reserved', label: 'Reserved names', icon: 'lock' },
  { href: '/admin/announcements', label: 'Announcements', icon: 'megaphone' },
  { href: '/admin/mail', label: 'Email', icon: 'mail' },
  { href: '/admin/system', label: 'System', icon: 'server', also: ['/admin/dns'] },
  { href: '/admin/audit', label: 'Audit log', icon: 'history' },
] as const satisfies readonly NavItem[];

/**
 * The Admin links in the sidebar, in two labelled groups: the daily moderation work first, then the site's own settings
 * and records. Same links and order as ADMIN_NAV.
 */
export const ADMIN_GROUPS = [
  { id: 'admin', label: 'Admin', items: ADMIN_NAV.slice(0, 6) },
  { id: 'site', label: 'Site', items: ADMIN_NAV.slice(6) },
] as const;

/** Whether `item` is the current section for `pathname`. */
export function isCurrent(pathname: string, item: NavItem): boolean {
  const own = item.exact ? pathname === item.href : isWithin(pathname, item.href);
  return own || (item.also ?? []).some((h) => isWithin(pathname, h));
}

/** The admin count for a section, if it has one. */
export function adminCount(href: string, counts: DashCounts | null): { count?: number; hot?: boolean } {
  const a = counts?.admin;
  if (!a) return {};
  if (href === '/admin/reports') return a.openReports > 0 ? { count: a.openReports, hot: true } : {};
  if (href === '/admin/queue') return a.openQueue > 0 ? { count: a.openQueue } : {};
  return {};
}

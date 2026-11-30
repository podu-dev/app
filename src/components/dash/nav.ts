import type { ProviderLogin } from '@/lib/account/provider-login';
import type { AnyIcon } from '@/components/ui/icon';
import type { DashCounts } from '@/lib/dash/counts';

export type DashViewer = { id: number; login: string; admin: boolean; signIn?: ProviderLogin };

export const isWithin = (pathname: string, href: string): boolean => pathname === href || pathname.startsWith(`${href}/`);

export const initial = (login: string): string => (login.charAt(0) || '?').toUpperCase();

export const HELP_MAILTO = 'mailto:support@podu.dev';

export type NavItem = {
  href: string;
  label: string;
  icon: AnyIcon;
  also?: readonly string[];
  exact?: boolean;
};

export const USER_NAV = [
  { href: '/pods', label: 'My Pods', icon: 'pods' },
  { href: '/claim', label: 'Claim a pod', icon: 'plus' },
  { href: '/requests', label: 'Requests', icon: 'inbox' },
] as const satisfies readonly NavItem[];

export const ADMIN_NAV = [
  { href: '/admin', label: 'Overview', icon: 'gauge', exact: true },
  { href: '/admin/reports', label: 'Reports', icon: 'flag' },
  { href: '/admin/queue', label: 'Requests', icon: 'inbox', also: ['/admin/ns', '/admin/mx', '/admin/names'] },
  { href: '/admin/pods', label: 'Pods', icon: 'globe' },
  { href: '/admin/users', label: 'Users', icon: 'users' },
  { href: '/admin/reserved', label: 'Reserved names', icon: 'lock' },
  { href: '/admin/announcements', label: 'Announcements', icon: 'megaphone' },
  { href: '/admin/mail', label: 'Email', icon: 'mail' },
  { href: '/admin/system', label: 'System', icon: 'server', also: ['/admin/dns'] },
  { href: '/admin/audit', label: 'Audit log', icon: 'history' },
] as const satisfies readonly NavItem[];

export const TAB_NAV = [
  { href: '/pods', label: 'My Pods', icon: 'pods' },
  { href: '/claim', label: 'Claim', icon: 'plus' },
  { href: '/requests', label: 'Requests', icon: 'inbox' },
  { href: '/account', label: 'Account', icon: 'user' },
] as const satisfies readonly NavItem[];

export function isCurrent(pathname: string, item: NavItem): boolean {
  const own = item.exact ? pathname === item.href : isWithin(pathname, item.href);
  return own || (item.also ?? []).some((h) => isWithin(pathname, h));
}

export function adminCount(href: string, counts: DashCounts | null): { count?: number; hot?: boolean } {
  const a = counts?.admin;
  if (!a) return {};
  if (href === '/admin/reports') return a.openReports > 0 ? { count: a.openReports, hot: true } : {};
  if (href === '/admin/queue') return a.openQueue > 0 ? { count: a.openQueue } : {};
  return {};
}

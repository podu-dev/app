import { redirect } from 'next/navigation';
import { requireAdminPage } from '@/lib/auth/require';
import { adminMetadata } from '../shell';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Nameserver requests');

/** Folded into the one Requests queue: admins go to its ns tab (307); everyone else gets the admin 404 first. */
export default async function AdminNsRequestsPage() {
  await requireAdminPage('/admin/ns');
  redirect('/admin/queue?type=ns');
}

import { redirect } from 'next/navigation';
import { requireAdminPage } from '@/lib/auth/require';
import { adminMetadata } from '../shell';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Name requests');

/** Folded into the one Requests queue: admins go to its name tab (307); everyone else gets the admin 404 first. */
export default async function AdminNamesRequestsPage() {
  await requireAdminPage('/admin/names');
  redirect('/admin/queue?type=name');
}

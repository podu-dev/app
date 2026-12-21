import { redirect } from 'next/navigation';
import { requireAdminPage } from '@/lib/auth/require';
import { adminMetadata } from '../shell';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Email (MX) requests');

/** Folded into the one Requests queue: admins go to its mx tab (307); everyone else gets the admin 404 first. */
export default async function AdminMxRequestsPage() {
  await requireAdminPage('/admin/mx');
  redirect('/admin/queue?type=mx');
}

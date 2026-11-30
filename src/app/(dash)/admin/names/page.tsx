import { redirect } from 'next/navigation';
import { requireAdminPage } from '@/lib/auth/require';
import { adminMetadata } from '../shell';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Name requests');

export default async function AdminNamesRequestsPage() {
  await requireAdminPage('/admin/names');
  redirect('/admin/queue?type=name');
}

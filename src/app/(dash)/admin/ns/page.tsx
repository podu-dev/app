import { redirect } from 'next/navigation';
import { requireAdminPage } from '@/lib/auth/require';
import { adminMetadata } from '../shell';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Nameserver requests');

export default async function AdminNsRequestsPage() {
  await requireAdminPage('/admin/ns');
  redirect('/admin/queue?type=ns');
}

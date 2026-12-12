import { nicUpdate } from '@/lib/api/ddns';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export const GET = (req: Request) => nicUpdate(req);
export const POST = (req: Request) => nicUpdate(req);

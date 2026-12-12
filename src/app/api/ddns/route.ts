import { simpleUpdate } from '@/lib/api/ddns';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export const GET = (req: Request) => simpleUpdate(req);
export const POST = (req: Request) => simpleUpdate(req);

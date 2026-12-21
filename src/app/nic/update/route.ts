import { nicUpdate } from '@/lib/api/ddns';

// A DNS write (list + a PUT, 8 s timeout each) can outlast the default function limit.
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * Automatic IP update, DynDNS2 form for routers: GET /nic/update?hostname=<pod>.podu.dev[&myip=<IPv4>] with Basic auth
 * (user = pod name, password = token). No session and no same-origin check: the token is the credential.
 */
export const GET = (req: Request) => nicUpdate(req);
export const POST = (req: Request) => nicUpdate(req);

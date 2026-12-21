import { simpleUpdate } from '@/lib/api/ddns';

// A DNS write (list + a PUT, 8 s timeout each) can outlast the default function limit.
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * Automatic IP update, simple form: GET or POST /api/ddns[?ip=<IPv4>] with `Authorization: Bearer <token>`, or the
 * token in ?token=. No session and no same-origin check: the token is the credential. Plain text DynDNS2 answers
 * (src/lib/api/ddns.ts).
 */
export const GET = (req: Request) => simpleUpdate(req);
export const POST = (req: Request) => simpleUpdate(req);

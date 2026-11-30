import type { NextRequest } from 'next/server';
import { handlers } from '@/auth';
import { guarded } from '@/lib/api/http';
import { limitByIp, SIGN_IN_LIMIT } from '@/lib/api/limit';
import { getDeps } from '@/lib/deps';

const OAUTH_PATH = /^\/api\/auth\/+(signin|callback)(\/|$)/;

type Handler = (req: NextRequest) => Promise<Response>;

function limited(handler: Handler): Handler {
  return (req) => {
    if (!OAUTH_PATH.test(req.nextUrl.pathname)) return handler(req);
    return guarded(async () => (await limitByIp(getDeps(), req, SIGN_IN_LIMIT)) ?? handler(req));
  };
}

export const GET = limited(handlers.GET);
export const POST = limited(handlers.POST);

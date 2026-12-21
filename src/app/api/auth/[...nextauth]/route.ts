import type { NextRequest } from 'next/server';
import { handlers } from '@/auth';
import { guarded } from '@/lib/api/http';
import { limitByIp, SIGN_IN_LIMIT } from '@/lib/api/limit';
import { getDeps } from '@/lib/deps';

/**
 * Only the requests that start or finish a GitHub sign-in (signin/*: the redirect to GitHub; callback/*: the code
 * exchange with GitHub and the user upsert) are limited, per client address (SIGN_IN_LIMIT, shared with the /signin
 * server action). session, csrf, providers and signout pass straight through.
 */
// Auth.js drops empty segments (`/api/auth//callback/github` is still a callback), so extra slashes are matched too.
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

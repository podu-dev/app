import { checkName } from '@/lib/pods/service';
import type { Limit } from '@/lib/api/limit';
import { wwwApi } from '@/lib/api/www';

export const dynamic = 'force-dynamic';

// 60 per minute and 600 per hour per IP, plus a 10-second burst window.
const CHECK_LIMIT: Limit = {
  bucket: 'check',
  windows: [
    { seconds: 10, max: 20 },
    { seconds: 60, max: 60 },
    { seconds: 3600, max: 600 },
  ],
  error: 'Too many checks. Wait a minute and try again.',
};

/**
 * POST /api/check { name, token }: the www name checker (www only; the dashboard's Claim form uses /api/claim/check).
 * Origin, limits, Turnstile and errors: src/lib/api/www.ts. The name is cut to 100 characters as before; the answer
 * is the NameCheck: 200 { status: 'free' } or { status: 'taken' | 'request' | 'reserved' | 'invalid', message }.
 */
const api = wwwApi<string>({
  action: 'check',
  limit: CHECK_LIMIT,
  prepare: (name) => ({ value: name.slice(0, 100) }),
  answer: (deps, name) => checkName(deps, name),
});

export const POST = api.POST;
export const OPTIONS = api.OPTIONS;
export const GET = api.GET;
export const PUT = api.PUT;
export const PATCH = api.PATCH;
export const DELETE = api.DELETE;

import { checkName } from '@/lib/pods/service';
import type { Limit } from '@/lib/api/limit';
import { wwwApi } from '@/lib/api/www';

export const dynamic = 'force-dynamic';

const CHECK_LIMIT: Limit = {
  bucket: 'check',
  windows: [
    { seconds: 10, max: 20 },
    { seconds: 60, max: 60 },
    { seconds: 3600, max: 600 },
  ],
  error: 'Too many checks. Wait a minute and try again.',
};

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

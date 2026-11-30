import { z } from 'zod';
import { adminAction, adminOnlyMethod } from '@/lib/admin/route';
import { addOverride, OVERRIDE_ACTIONS, OVERRIDE_CATEGORIES, OVERRIDE_MATCHES } from '@/lib/admin/reserved';

const body = z.object({
  name: z.string().max(100),
  action: z.enum(OVERRIDE_ACTIONS),
  reason: z.string().max(2000),
  match: z.enum(OVERRIDE_MATCHES),
  category: z.enum(OVERRIDE_CATEGORIES).optional(),
});

export const POST = adminAction<typeof body, Record<string, never>>(body, (deps, admin, b) => addOverride(deps, admin, b));

export const GET = adminOnlyMethod;
export const PUT = adminOnlyMethod;
export const PATCH = adminOnlyMethod;
export const DELETE = adminOnlyMethod;
export const OPTIONS = adminOnlyMethod;

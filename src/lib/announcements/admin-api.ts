import { z } from 'zod';
import type { AdminError } from '@/lib/admin/common';
import { announcementErrors } from './rules';

export const announcementBody = z.looseObject({});

export const toggleBody = z.object({ enabled: z.boolean() });

export function formRefusal(raw: unknown): AdminError | null {
  const fields = announcementErrors(raw);
  const messages = Object.values(fields);
  if (messages.length === 0) return null;
  return { ok: false, status: 400, error: messages[0] ?? 'Check the form.', fields: fields as Record<string, string> };
}

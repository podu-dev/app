import { z } from 'zod';
import type { AdminError } from '@/lib/admin/common';
import { announcementErrors } from './rules';

/**
 * The admin announcement routes' body: any JSON object. The form rules (announcementInput) own the fields and their
 * messages, so the route only makes sure an object arrived.
 */
export const announcementBody = z.looseObject({});

/** The on/off switch's body. */
export const toggleBody = z.object({ enabled: z.boolean() });

/** A 400 with one message per wrong field (the first one is also the error), or null when the form is valid. */
export function formRefusal(raw: unknown): AdminError | null {
  const fields = announcementErrors(raw);
  const messages = Object.values(fields);
  if (messages.length === 0) return null;
  return { ok: false, status: 400, error: messages[0] ?? 'Check the form.', fields: fields as Record<string, string> };
}

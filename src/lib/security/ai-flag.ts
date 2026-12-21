import type { AiCheck } from '@/db/schema';

/** A flagged result: the model said phishing or suspicious. */
export const flaggedVerdict = (c: AiCheck | null | undefined): boolean => c?.verdict === 'phishing' || c?.verdict === 'suspicious';

/**
 * The pod is still flagged for review: the latest result is flagged, or a flag is on record (flaggedAt) because a later
 * result could not read the page. Only a clean result clears it.
 */
export const aiFlagged = (c: AiCheck | null | undefined): boolean => flaggedVerdict(c) || Boolean(c?.flaggedAt);

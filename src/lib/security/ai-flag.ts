import type { AiCheck } from '@/db/schema';

export const flaggedVerdict = (c: AiCheck | null | undefined): boolean => c?.verdict === 'phishing' || c?.verdict === 'suspicious';

export const aiFlagged = (c: AiCheck | null | undefined): boolean => flaggedVerdict(c) || Boolean(c?.flaggedAt);

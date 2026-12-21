/**
 * The sign-in providers a Podu account can be linked to, and their display names. Plain constants with no server
 * imports, so pages and client components can use them. The database accepts the same ids (provider_accounts and
 * admins check constraints); Google is listed there already and is added here when it is turned on.
 */
export const PROVIDER_IDS = ['github', 'gitlab'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Record<ProviderId, string> = { github: 'GitHub', gitlab: 'GitLab' };

export const isProviderId = (v: unknown): v is ProviderId => typeof v === 'string' && (PROVIDER_IDS as readonly string[]).includes(v);

/** A provider's numeric account id as text: digits only, no leading zero, at most 32 digits (the database's limit). */
export const isProviderAccountId = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,31}$/.test(v);

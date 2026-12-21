import { PROVIDER_LABELS } from '@/lib/auth/provider-ids';

/**
 * A login shown with the provider it belongs to ("GitHub @alice"). Plain constants with no server imports, so pages,
 * client components and mail templates can all use them. The providers are the ones the database accepts; Google is
 * named here already so turning it on needs only its icon.
 */
export type KnownProvider = 'github' | 'gitlab' | 'google';

export const PROVIDER_NAMES: Record<KnownProvider, string> = { ...PROVIDER_LABELS, google: 'Google' };

/** A login and the provider it belongs to; `provider` is null when it isn't known (shown as "@alice"). */
export type ProviderLogin = { provider: KnownProvider | null; login: string };

/** "GitHub @alice", or "@alice" without a provider. */
export const loginText = (who: ProviderLogin): string => (who.provider ? `${PROVIDER_NAMES[who.provider]} @${who.login}` : `@${who.login}`);

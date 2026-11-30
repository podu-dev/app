import { PROVIDER_LABELS } from '@/lib/auth/provider-ids';

export type KnownProvider = 'github' | 'gitlab' | 'google';

export const PROVIDER_NAMES: Record<KnownProvider, string> = { ...PROVIDER_LABELS, google: 'Google' };

export type ProviderLogin = { provider: KnownProvider | null; login: string };

export const loginText = (who: ProviderLogin): string => (who.provider ? `${PROVIDER_NAMES[who.provider]} @${who.login}` : `@${who.login}`);

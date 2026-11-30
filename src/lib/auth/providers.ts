import type { Provider } from 'next-auth/providers';
import GitHub from 'next-auth/providers/github';
import GitLab from 'next-auth/providers/gitlab';
import { isProviderAccountId, PROVIDER_LABELS, type ProviderId } from './provider-ids';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type VerifiedAccount = {
  providerAccountId: string;
  login: string;
  accountCreatedAt: Date;
  verifiedEmail: string | null;
  emailUnknown: boolean;
  extra: { twoFactor?: boolean };
};

export type SignInInput = { accessToken?: string; profile: unknown };

export type ProviderDef = {
  id: ProviderId;
  label: string;
  env: { id: string; secret: string };
  authjs: () => Provider;
  fetchVerified: (input: SignInInput, fetchFn?: FetchFn) => Promise<VerifiedAccount | null>;
};

const TIMEOUT_MS = 5000;
const EMAIL_MAX = 254;

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);

function accountId(v: unknown): string | null {
  const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : typeof v === 'string' ? v : null;
  return isProviderAccountId(s) ? s : null;
}

function dateOf(v: unknown): Date | null {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function emailOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length > 0 && s.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+$/.test(s) ? s : null;
}

const loginOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

async function githubVerifiedEmail(accessToken: string | undefined, fetchFn: FetchFn): Promise<{ email: string | null; unknown: boolean }> {
  if (!accessToken) return { email: null, unknown: true };
  try {
    const res = await fetchFn('https://api.github.com/user/emails', {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'podu' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { email: null, unknown: true };
    const list: unknown = await res.json();
    if (!Array.isArray(list)) return { email: null, unknown: true };
    const entry = list.map(asObj).find((e) => e && e.primary === true && e.verified === true);
    return { email: entry ? emailOf(entry.email) : null, unknown: false };
  } catch (e) {
    console.error('GitHub email lookup failed', e instanceof Error ? e.name : 'unknown error');
    return { email: null, unknown: true };
  }
}

async function githubVerified(input: SignInInput, fetchFn: FetchFn = fetch): Promise<VerifiedAccount | null> {
  const p = asObj(input.profile);
  if (!p) return null;
  const id = accountId(p.id);
  const login = loginOf(p.login);
  const createdAt = dateOf(p.created_at);
  if (!id || !Number.isSafeInteger(Number(id)) || !login || !createdAt) return null;
  const { email, unknown } = await githubVerifiedEmail(input.accessToken, fetchFn);
  const twoFactor = typeof p.two_factor_authentication === 'boolean' ? p.two_factor_authentication : undefined;
  return { providerAccountId: id, login, accountCreatedAt: createdAt, verifiedEmail: email, emailUnknown: unknown, extra: { twoFactor } };
}

async function gitlabVerified(input: SignInInput): Promise<VerifiedAccount | null> {
  const p = asObj(input.profile);
  if (!p) return null;
  const id = accountId(p.id);
  const login = loginOf(p.username);
  const createdAt = dateOf(p.created_at);
  if (!id || !login || !createdAt) return null;
  const confirmed = dateOf(p.confirmed_at) !== null;
  return {
    providerAccountId: id,
    login,
    accountCreatedAt: createdAt,
    verifiedEmail: confirmed ? emailOf(p.email) : null,
    emailUnknown: false,
    extra: { twoFactor: typeof p.two_factor_enabled === 'boolean' ? p.two_factor_enabled : undefined },
  };
}

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  github: {
    id: 'github',
    label: PROVIDER_LABELS.github,
    env: { id: 'AUTH_GITHUB_ID', secret: 'AUTH_GITHUB_SECRET' },
    authjs: () => GitHub,
    fetchVerified: githubVerified,
  },
  gitlab: {
    id: 'gitlab',
    label: PROVIDER_LABELS.gitlab,
    env: { id: 'AUTH_GITLAB_ID', secret: 'AUTH_GITLAB_SECRET' },
    authjs: () => GitLab,
    fetchVerified: (input) => gitlabVerified(input),
  },
};

type Env = Record<string, string | undefined>;
const isSet = (v: string | undefined) => typeof v === 'string' && v.trim() !== '';

export function enabledProviders(env: Env = process.env): ProviderDef[] {
  return Object.values(PROVIDERS).filter((p) => p.id === 'github' || (isSet(env[p.env.id]) && isSet(env[p.env.secret])));
}

export function enabledProvider(id: unknown, env: Env = process.env): ProviderDef | null {
  return enabledProviders(env).find((p) => p.id === id) ?? null;
}

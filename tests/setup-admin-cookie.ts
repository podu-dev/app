import { vi } from 'vitest';

delete process.env.ANTHROPIC_API_KEY;

vi.mock('@/lib/admin/session-cookie', async (orig) => {
  const real = await orig<typeof import('@/lib/admin/session-cookie')>();
  const { jar } = await import('./helpers/admin-cookie');
  return {
    ...real,
    readAdminCookie: async () => jar.session,
    writeAdminCookie: async (token: string) => {
      jar.session = token;
    },
    clearAdminCookie: async () => {
      jar.session = null;
    },
    readHintCookie: async () => jar.hint,
    writeHintCookie: async (value: string) => {
      jar.hint = value;
    },
    clearHintCookie: async () => {
      jar.hint = null;
    },
  };
});

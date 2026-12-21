import { vi } from 'vitest';

// No test may reach the real AI page check: a key in the shell running the tests is dropped here, so code that builds
// its client from the environment finds none. Tests that need the check inject a fake client.
delete process.env.ANTHROPIC_API_KEY;

// Next's request cookies exist only inside a request: every test file reads and writes the admin cookies through the
// jar in tests/helpers/admin-cookie.ts instead. The names, attributes and pure helpers stay the real ones.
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

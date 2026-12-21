import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const alias = { '@': fileURLToPath(new URL('./src', import.meta.url)) };

// Every test reads the admin cookies from a jar (tests/setup-admin-cookie.ts).
// Two projects: node tests (PGlite setup hooks get 30 s, as they can be slow under load); component tests run in jsdom.
export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        // tests/url-map.test.ts renders server components (TSX) in node.
        oxc: { jsx: { runtime: 'automatic' } },
        test: { name: 'node', environment: 'node', include: ['tests/**/*.test.ts'], setupFiles: ['tests/setup-admin-cookie.ts'], testTimeout: 20000, hookTimeout: 30000 },
      },
      {
        resolve: { alias },
        oxc: { jsx: { runtime: 'automatic' } },
        test: {
          name: 'ui',
          environment: 'jsdom',
          include: ['tests/ui/**/*.test.tsx'],
          setupFiles: ['tests/ui/setup.ts', 'tests/setup-admin-cookie.ts'],
        },
      },
    ],
  },
});

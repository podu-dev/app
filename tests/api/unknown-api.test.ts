import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as route from '@/app/api/[...rest]/route';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

describe('unknown /api/* paths', () => {
  it('answer a JSON 404 for every method, never cached', async () => {
    for (const m of METHODS) {
      const res = await route[m]();
      expect(res.status, m).toBe(404);
      expect(res.headers.get('content-type'), m).toMatch(/^application\/json/);
      expect(res.headers.get('cache-control'), m).toBe('no-store');
      if (m !== 'HEAD') expect(await res.json(), m).toEqual({ error: 'Not found.' });
    }
  });

  it('the catch-all sits beside the real routes, which Next.js matches first (static segments win)', () => {
    const api = 'src/app/api';
    const dirs = readdirSync(api).filter((d) => statSync(join(api, d)).isDirectory());
    expect(dirs).toContain('[...rest]');
    // Every real API area is a static folder name, so a request for it never reaches the catch-all.
    for (const d of dirs.filter((x) => x !== '[...rest]')) expect(d, d).toMatch(/^[a-z-]+$/);
    for (const real of ['auth', 'health', 'check', 'lookup', 'cron', 'pods', 'reports', 'admin']) expect(dirs).toContain(real);
  });

  it('/api/cron/export is gone: no route or dynamic segment matches it, so it gets the catch-all JSON 404', async () => {
    const cron = 'src/app/api/cron';
    const jobs = readdirSync(cron).filter((d) => statSync(join(cron, d)).isDirectory());
    expect(jobs).not.toContain('export');
    // Only static job folders: nothing under /api/cron can match "export" except the /api catch-all.
    for (const d of jobs) expect(d, d).toMatch(/^[a-z-]+$/);
    for (const m of ['GET', 'POST'] as const) {
      const res = await route[m]();
      expect(res.status, m).toBe(404);
      expect(await res.json(), m).toEqual({ error: 'Not found.' });
    }
  });
});

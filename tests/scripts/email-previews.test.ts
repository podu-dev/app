import { describe, expect, it } from 'vitest';
import * as templates from '@/lib/mail/templates';
import { previewFiles, renderAppPreviews } from '../../scripts/lib/email-previews';

describe('email previews', () => {
  const previews = renderAppPreviews();

  it('renders every exported template at least once, without throwing', () => {
    const exported = Object.entries(templates)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k)
      .sort();
    expect([...new Set(previews.map((p) => p.template))].sort()).toEqual(exported);
  });

  it('gives one html and one txt file per preview, with unique names and the subject first in the txt', () => {
    const names = previews.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    for (const p of previews) {
      expect(p.name).toMatch(/^app-[A-Za-z]+(-[a-z0-9-]+)?$/);
      const files = previewFiles(p);
      expect(files.map(([f]) => f)).toEqual([`${p.name}.html`, `${p.name}.txt`]);
      expect(files[0][1]).toMatch(/^<!doctype html>/);
      expect(files[1][1].split('\n')[0]).toBe(p.subject);
    }
  });

  it('links to the production origins and leaves the environment as it was', () => {
    const before = process.env.AUTH_URL;
    const again = renderAppPreviews();
    expect(process.env.AUTH_URL).toBe(before);
    const live = again.find((p) => p.name === 'app-podLive');
    expect(live?.html).toContain('href="https://dash.podu.dev/pods"');
    expect(live?.html).toContain('href="https://www.podu.dev/privacy"');
  });
});

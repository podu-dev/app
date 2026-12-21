import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Mod = typeof import('@/lib/recaptcha-client');
type Grecaptcha = { ready: (cb: () => void) => void; execute: ReturnType<typeof vi.fn>; render: ReturnType<typeof vi.fn> };

const scripts = () => Array.from(document.querySelectorAll<HTMLScriptElement>('script[src*="recaptcha"]'));
const win = window as unknown as { grecaptcha?: Grecaptcha };

async function fresh(): Promise<Mod> {
  vi.resetModules();
  return import('@/lib/recaptcha-client');
}

/** Pretends Google's script arrived: defines grecaptcha and fires the load event. */
function loadScript(): Grecaptcha {
  const g: Grecaptcha = { ready: (cb) => cb(), execute: vi.fn(async () => 'v3-token'), render: vi.fn(() => 0) };
  win.grecaptcha = g;
  scripts()[0].dispatchEvent(new Event('load'));
  return g;
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_RECAPTCHA_SITE_KEY', 'site-v3');
  vi.stubEnv('NEXT_PUBLIC_RECAPTCHA_V2_SITE_KEY', 'site-v2');
});

afterEach(() => {
  scripts().forEach((s) => s.remove());
  delete win.grecaptcha;
  vi.unstubAllEnvs();
});

describe('recaptcha-client', () => {
  it('adds no script on import; preload adds exactly one Google script, once', async () => {
    const m = await fresh();
    expect(scripts()).toHaveLength(0);
    m.preloadRecaptcha();
    m.preloadRecaptcha();
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0].src).toBe('https://www.google.com/recaptcha/api.js?render=site-v3');
    expect(scripts()[0].async).toBe(true);
  });

  it('getV3Token waits for the script and executes the action with the v3 site key', async () => {
    const m = await fresh();
    const p = m.getV3Token('claim');
    const g = loadScript();
    await expect(p).resolves.toBe('v3-token');
    expect(g.execute).toHaveBeenCalledWith('site-v3', { action: 'claim' });
  });

  it('renderV2 renders the checkbox with the v2 site key and resolves with the solved token', async () => {
    const m = await fresh();
    const el = document.createElement('div');
    const p = m.renderV2(el);
    const g = loadScript();
    await vi.waitFor(() => expect(g.render).toHaveBeenCalled());
    const [target, opts] = g.render.mock.calls[0] as [HTMLElement, { sitekey: string; callback: (t: string) => void }];
    expect(target).toBe(el);
    expect(opts.sitekey).toBe('site-v2');
    opts.callback('v2-token');
    await expect(p).resolves.toBe('v2-token');
  });

  it('rejects without a site key and adds no script', async () => {
    vi.stubEnv('NEXT_PUBLIC_RECAPTCHA_SITE_KEY', '');
    const m = await fresh();
    await expect(m.getV3Token('claim')).rejects.toThrow();
    m.preloadRecaptcha();
    expect(scripts()).toHaveLength(0);
  });

  it('a failed script load rejects, and the next call tries again', async () => {
    const m = await fresh();
    const p = m.getV3Token('claim');
    scripts()[0].dispatchEvent(new Event('error'));
    await expect(p).rejects.toThrow();
    expect(scripts()).toHaveLength(0);
    const again = m.getV3Token('claim');
    expect(scripts()).toHaveLength(1);
    loadScript();
    await expect(again).resolves.toBe('v3-token');
  });
});

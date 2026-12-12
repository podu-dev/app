type Grecaptcha = {
  ready: (cb: () => void) => void;
  execute: (siteKey: string, opts: { action: string }) => Promise<string>;
  render: (el: HTMLElement, opts: { sitekey: string; callback: (token: string) => void; 'expired-callback'?: () => void }) => number;
};

declare global {
  interface Window {
    grecaptcha?: Grecaptcha;
  }
}

const SCRIPT_ORIGIN = 'https://www.google.com/recaptcha/api.js';

const v3Key = () => process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY ?? '';
const v2Key = () => process.env.NEXT_PUBLIC_RECAPTCHA_V2_SITE_KEY ?? '';

let loading: Promise<Grecaptcha> | null = null;

function load(): Promise<Grecaptcha> {
  if (loading) return loading;
  const key = v3Key();
  if (!key) return Promise.reject(new Error('reCAPTCHA site key is not configured'));
  const script = document.createElement('script');
  script.src = `${SCRIPT_ORIGIN}?render=${encodeURIComponent(key)}`;
  script.async = true;
  script.defer = true;
  const p = new Promise<Grecaptcha>((resolve, reject) => {
    script.addEventListener('load', () => {
      const g = window.grecaptcha;
      if (g) g.ready(() => resolve(g));
      else reject(new Error('reCAPTCHA did not start'));
    });
    script.addEventListener('error', () => reject(new Error('reCAPTCHA failed to load')));
  });
  p.catch(() => {
    script.remove();
    if (loading === p) loading = null;
  });
  loading = p;
  document.head.appendChild(script);
  return p;
}

export function preloadRecaptcha(): void {
  load().catch(() => {
  });
}

export async function getV3Token(action: 'claim' | 'report' | 'name_request' | 'ddns_token'): Promise<string> {
  const g = await load();
  return g.execute(v3Key(), { action });
}

export async function renderV2(el: HTMLElement): Promise<string> {
  const key = v2Key();
  if (!key) throw new Error('reCAPTCHA v2 site key is not configured');
  const g = await load();
  return new Promise<string>((resolve) => {
    g.render(el, { sitekey: key, callback: resolve });
  });
}

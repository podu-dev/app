import localFont from 'next/font/local';

// Self-hosted: no Google Fonts requests. All three faces are preloaded so first paint
// uses the real metrics (no fallback-to-webfont reflow on the body text).
export const display = localFont({
  src: '../fonts/space-grotesk-500.woff2',
  weight: '500',
  display: 'swap',
  preload: true,
  variable: '--font-display',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

export const body = localFont({
  src: '../fonts/instrument-sans.woff2',
  weight: '400 600',
  display: 'swap',
  preload: true,
  variable: '--font-body',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

export const mono = localFont({
  src: '../fonts/jetbrains-mono-500.woff2',
  weight: '500',
  display: 'swap',
  preload: true,
  variable: '--font-mono',
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
});

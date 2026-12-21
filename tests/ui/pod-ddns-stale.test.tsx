/** An off state set here gives way to the server status once it reports off, so updates turned on elsewhere show as on. */
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }), usePathname: () => '/pods/alice' }));
vi.mock('@/lib/recaptcha-client', () => ({ getV3Token: vi.fn(async () => 'v3'), preloadRecaptcha: vi.fn(), renderV2: vi.fn(() => new Promise(() => {})) }));
const { DdnsSection } = await import('@/app/(dash)/pods/[name]/_components/ddns-section');

it('turnedOff goes stale when the server later says enabled again (e.g. turned on in another tab)', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  const on = { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null };
  const off = { enabled: false, createdAt: null, lastUsedAt: null };
  const { rerender } = render(<DdnsSection name="alice" aCount={1} status={on} dashHost="dash.podu.dev" />);
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
  await screen.findByRole('button', { name: 'Turn on' });
  rerender(<DdnsSection name="alice" aCount={1} status={off} dashHost="dash.podu.dev" />);
  rerender(<DdnsSection name="alice" aCount={1} status={{ ...on, createdAt: '2026-12-11T10:00:00.000Z' }} dashHost="dash.podu.dev" />);
  expect(screen.getByRole('button', { name: 'Regenerate token' })).toBeInTheDocument();
});

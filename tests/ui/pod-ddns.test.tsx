/**
 * Automatic IP updates on the pod page (under Point it): shown for A-record pods, explained for two A records, absent
 * for CNAME pods; Turn on asks reCAPTCHA and shows the token once with the router settings; Turn off deletes it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, replace: vi.fn() }), usePathname: () => '/pods/alice' }));
vi.mock('@/lib/recaptcha-client', () => ({ getV3Token: vi.fn(async () => 'v3-token'), preloadRecaptcha: vi.fn(), renderV2: vi.fn(() => new Promise(() => {})) }));

const { pod, reply, renderPod, section } = await import('./pod-page-helpers');
const { getV3Token } = await import('@/lib/recaptcha-client');

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const TOKEN = 'podu_ddns_abcdefghijklmnopqrstuvwxyzABCDEF';
const oneA = () => pod({ host: 'server', records: { '@': { A: ['8.8.8.8'] } } });
const group = () => within(section('point')).getByRole('group', { name: 'Automatic IP updates' });

describe('Automatic IP updates', () => {
  it('a CNAME pod has no such section', () => {
    renderPod(pod());
    expect(within(section('point')).queryByText('Automatic IP updates')).toBeNull();
  });

  it('two A records: says it needs one, no button', () => {
    renderPod(pod({ host: 'server', records: { '@': { A: ['8.8.8.8', '9.9.9.9'] } } }));
    expect(group()).toHaveTextContent('It works with one A record; this pod has 2.');
    expect(within(group()).queryByRole('button')).toBeNull();
  });

  it('Turn on: reCAPTCHA v3, POST, then the token once with the router settings and a curl line', async () => {
    fetchMock.mockReturnValue(reply({ token: TOKEN }, 201));
    renderPod(oneA());
    expect(group()).toHaveTextContent('Like any DNS record, it shows that address to anyone who looks it up.');
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn on' }));
    expect(await within(group()).findByTestId('ddns-token')).toHaveTextContent(TOKEN);
    expect(getV3Token).toHaveBeenCalledWith('ddns_token');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/pods/alice/ddns');
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(init.body)).toEqual({ recaptchaToken: 'v3-token' });
    expect(group()).toHaveTextContent('DynDNS2');
    expect(group()).toHaveTextContent('dash.podu.dev');
    expect(group()).toHaveTextContent(`curl -H "Authorization: Bearer ${TOKEN}" "https://dash.podu.dev/api/ddns"`);
    expect(group()).toHaveTextContent('Always use https://');
    expect(group()).toHaveTextContent("You won't see it again.");
    expect(refresh).toHaveBeenCalled();
  });

  it('on: shows since when and the last use, Regenerate and Turn off; Turn off sends DELETE', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }));
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    expect(group()).toHaveTextContent('Not used yet.');
    expect(within(group()).getByRole('button', { name: 'Regenerate token' })).toBeInTheDocument();
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn off' }));
    const ask = within(group()).getByRole('alertdialog');
    expect(ask).toHaveTextContent('Automatic updates stop until you turn them on again.');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: 'Turn off' }));
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });
  });

  it('Regenerate asks first; Cancel sends nothing and returns focus', async () => {
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    fireEvent.click(within(group()).getByRole('button', { name: 'Regenerate token' }));
    const ask = within(group()).getByRole('alertdialog');
    expect(ask).toHaveTextContent("Your router's current token stops working at once.");
    expect(within(ask).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(within(group()).queryByRole('alertdialog')).toBeNull();
    expect(within(group()).getByRole('button', { name: 'Regenerate token' })).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Regenerate confirmed: reCAPTCHA, POST, the new token shown', async () => {
    fetchMock.mockReturnValue(reply({ token: TOKEN }, 201));
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    fireEvent.click(within(group()).getByRole('button', { name: 'Regenerate token' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(within(group()).getByRole('alertdialog')).getByRole('button', { name: 'Regenerate' }));
    expect(await within(group()).findByTestId('ddns-token')).toHaveTextContent(TOKEN);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    expect(within(group()).queryByRole('alertdialog')).toBeNull();
  });

  it('Escape closes the confirm like Cancel and returns focus to the button that opened it', () => {
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn off' }));
    const ask = within(group()).getByRole('alertdialog');
    fireEvent.keyDown(within(ask).getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(within(group()).queryByRole('alertdialog')).toBeNull();
    expect(within(group()).getByRole('button', { name: 'Turn off' })).toHaveFocus();
    // The Point it panel around it stays as it was.
    expect(within(section('point')).getByRole('group', { name: 'Automatic IP updates' })).toBeInTheDocument();
    fireEvent.click(within(group()).getByRole('button', { name: 'Regenerate token' }));
    fireEvent.keyDown(within(group()).getByRole('alertdialog'), { key: 'Escape' });
    expect(within(group()).queryByRole('alertdialog')).toBeNull();
    expect(within(group()).getByRole('button', { name: 'Regenerate token' })).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('after a confirmed Regenerate, focus lands on the new token block', async () => {
    fetchMock.mockReturnValue(reply({ token: TOKEN }, 201));
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    fireEvent.click(within(group()).getByRole('button', { name: 'Regenerate token' }));
    fireEvent.click(within(within(group()).getByRole('alertdialog')).getByRole('button', { name: 'Regenerate' }));
    const block = await within(group()).findByTestId('ddns-token');
    await vi.waitFor(() => expect(block).toHaveFocus());
    expect(block).toHaveTextContent("Copy the token now. You won't see it again.");
  });

  it('after a confirmed Turn off, focus lands on Turn on', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }));
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn off' }));
    fireEvent.click(within(within(group()).getByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    const turnOn = await within(group()).findByRole('button', { name: 'Turn on' });
    await vi.waitFor(() => expect(turnOn).toHaveFocus());
    expect(within(group()).queryByRole('button', { name: 'Turn off' })).toBeNull();
  });

  it('a failed Turn off shows the error and returns focus to Turn off', async () => {
    fetchMock.mockReturnValue(reply({ error: 'Something went wrong.' }, 500));
    renderPod(oneA(), { ddns: { enabled: true, createdAt: '2026-11-20T10:00:00.000Z', lastUsedAt: null } });
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn off' }));
    fireEvent.click(within(within(group()).getByRole('alertdialog')).getByRole('button', { name: 'Turn off' }));
    expect(await within(group()).findByRole('alert')).toBeInTheDocument();
    await vi.waitFor(() => expect(within(group()).getByRole('button', { name: 'Turn off' })).toHaveFocus());
  });

  it('copy failures name the token and the command, not an address', async () => {
    fetchMock.mockReturnValue(reply({ token: TOKEN }, 201));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) } });
    renderPod(oneA());
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn on' }));
    await within(group()).findByTestId('ddns-token');
    fireEvent.click(within(group()).getByRole('button', { name: 'Copy token' }));
    expect(await within(group()).findByText("Couldn't copy. Select the token and copy it instead.")).toBeInTheDocument();
    fireEvent.click(within(group()).getByRole('button', { name: 'Copy command' }));
    expect(await within(group()).findByText("Couldn't copy. Select the command and copy it instead.")).toBeInTheDocument();
    expect(group()).not.toHaveTextContent('Select the address');
  });

  it('an API refusal is shown', async () => {
    fetchMock.mockReturnValue(reply({ error: 'Automatic updates need exactly one A record.' }, 409));
    renderPod(oneA());
    fireEvent.click(within(group()).getByRole('button', { name: 'Turn on' }));
    expect(await within(group()).findByRole('alert')).toHaveTextContent('Automatic updates need exactly one A record.');
    expect(screen.queryByTestId('ddns-token')).toBeNull();
  });
});

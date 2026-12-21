import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import type { MyPod } from '@/lib/pods/queries';
import { txtRows } from '@/lib/pods/txt-presets';

// Removing a live DNS record (a TXT row, a shared _vercel value) asks first, in the shared
// ConfirmDialog (destructive, no typed confirmation). Cancel sends nothing and puts focus back on the Remove button.

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), usePathname: () => '/pods/alice' }));

const { pod: basePod, renderPod, section, reply } = await import('./pod-page-helpers');

const server = (txt: string[]): MyPod => {
  const records = { '@': { A: ['8.8.8.8'], TXT: txt } };
  return basePod({ host: 'server', records, txt: txtRows(records, 'alice') });
};
const shared = { id: 7, preset: 'vercel', name: '_vercel.podu.dev', value: 'vc-domain-verify=www.alice.podu.dev,9f9f', expiresAt: '2026-12-03T10:00:00.000Z' };
const vercel = (): MyPod => basePod({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, sharedTxt: [shared] });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(() => reply({ status: 'active' }, 200));
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const button = (name: string) => screen.getByRole('button', { name });
/** Click like a browser: the button takes focus first (the dialog returns focus to whatever had it). */
const press = (name: string) => {
  const b = button(name);
  b.focus();
  fireEvent.click(b);
};

describe('Removing a TXT row asks first', () => {
  it('opens a destructive confirm naming the record and its value; Cancel sends nothing and returns focus', () => {
    renderPod(server(['a=1', 'b=2']), {}, '');
    press('Remove TXT alice: a=1');
    const dialog = screen.getByRole('alertdialog', { name: 'Remove the TXT record alice.podu.dev?' });
    expect(dialog).toHaveTextContent('a=1');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(button('Remove TXT alice: a=1')).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Escape cancels too', () => {
    renderPod(server(['a=1']), {}, '');
    press('Remove TXT alice: a=1');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('confirmed: sends the rest of the list, closes, says Removed. and moves focus to that line', async () => {
    renderPod(server(['a=1', 'b=2']), {}, '');
    press('Remove TXT alice: a=1');
    fireEvent.click(button('Remove record'));
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ host: 'server', target: '8.8.8.8', txt: [{ preset: 'at-other', value: 'b=2' }] });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const status = within(section('records')).getByText('Removed.');
    await vi.waitFor(() => expect(status).toHaveFocus());
  });

  it('a refused removal keeps the dialog open with the API message', async () => {
    fetchMock.mockReturnValue(reply({ error: 'DNS is busy. Try again in a minute.' }, 503));
    renderPod(server(['a=1']), {}, '');
    press('Remove TXT alice: a=1');
    fireEvent.click(button('Remove record'));
    const dialog = screen.getByRole('alertdialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('DNS is busy. Try again in a minute.');
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('Removing a shared _vercel value asks first', () => {
  it('opens a destructive confirm with the value; Cancel sends nothing and returns focus', () => {
    renderPod(vercel(), {}, '');
    press(`Remove ${shared.value}`);
    const dialog = screen.getByRole('alertdialog', { name: 'Remove this Vercel verification value?' });
    expect(dialog).toHaveTextContent(shared.value);
    expect(dialog).toHaveTextContent('_vercel.podu.dev');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(button(`Remove ${shared.value}`)).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('confirmed: DELETE, closes, and focus moves to the status line', async () => {
    renderPod(vercel(), {}, '');
    press(`Remove ${shared.value}`);
    fireEvent.click(button('Remove value'));
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/pods/alice/shared-txt/7');
    expect(init.method).toBe('DELETE');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const status = screen.getByText('Removed.');
    await vi.waitFor(() => expect(status).toHaveFocus());
  });

  it('a failed removal keeps the dialog open with the API message', async () => {
    fetchMock.mockReturnValue(reply({ error: 'That verification value was not found.' }, 404));
    renderPod(vercel(), {}, '');
    press(`Remove ${shared.value}`);
    fireEvent.click(button('Remove value'));
    expect(await within(screen.getByRole('alertdialog')).findByRole('alert')).toHaveTextContent('That verification value was not found.');
  });
});

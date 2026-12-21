import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { pod, renderPod, section } from './pod-page-helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), usePathname: () => '/pods/alice' }));

const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const REASON = 'Email and sub-names for my project';

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const ns = (i: number) => screen.getByLabelText(`Nameserver ${i}`) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const sentBody = () => JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;

function openForm(p = pod()) {
  renderPod(p);
  click('Request own nameservers');
}
function fillValid() {
  type(ns(1), 'ns1.example.com');
  type(ns(2), 'ns2.example.com');
  type(screen.getByLabelText('What do you need it for?'), REASON);
}

describe('NS request form', () => {
  it('starts with two labelled nameserver inputs and a reason textarea; focus lands on the first', () => {
    openForm();
    expect(screen.getByRole('group', { name: 'Your nameservers (2 to 6)' })).toBeInTheDocument();
    expect(ns(1)).toHaveFocus();
    expect(ns(2)).toBeInTheDocument();
    expect(screen.queryByLabelText('Nameserver 3')).toBeNull();
    expect(screen.getByLabelText('What do you need it for?').tagName).toBe('TEXTAREA');
    // Two is the minimum: nothing to remove yet.
    expect(screen.queryByRole('button', { name: /^Remove nameserver/ })).toBeNull();
  });

  it('adds nameservers up to 6 and removes them back down to 2', () => {
    openForm();
    for (let i = 3; i <= 6; i++) {
      click('Add nameserver');
      expect(ns(i)).toHaveFocus();
    }
    expect(screen.queryByRole('button', { name: 'Add nameserver' })).toBeNull();
    type(ns(3), 'ns3.example.com');
    click('Remove nameserver 2');
    expect(screen.queryByLabelText('Nameserver 6')).toBeNull();
    // The rows below moved up: what was the third is now the second.
    expect(ns(2).value).toBe('ns3.example.com');
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getAllByRole('button', { name: /^Remove nameserver/ })[0]);
    expect(screen.queryByLabelText('Nameserver 3')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove nameserver/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add nameserver' })).toBeInTheDocument();
  });

  it('sends POST /api/ns-requests with normalised nameservers, then shows the success state and refreshes', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }, 201));
    openForm();
    type(ns(1), ' NS1.Example.com. ');
    type(ns(2), 'ns2.example.com');
    type(screen.getByLabelText('What do you need it for?'), `  ${REASON} `);
    click('Send request');
    expect(await screen.findByText("Request sent. We'll email you when it's decided.")).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/ns-requests');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(sentBody()).toEqual({ podName: 'alice', nameservers: ['ns1.example.com', 'ns2.example.com'], reason: REASON });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByLabelText('Nameserver 1')).toBeNull();
    // The confirmation stays (the refresh brings the open request in; pod-page-8b.test.tsx covers that), with no form.
    expect(screen.queryByRole('button', { name: 'Request own nameservers' })).toBeNull();
  });

  it('shows the API error inline and keeps the form', async () => {
    fetchMock.mockReturnValue(reply({ error: "We couldn't find ns2.example.com. Check the spelling." }, 400));
    openForm();
    fillValid();
    click('Send request');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("We couldn't find ns2.example.com. Check the spelling.");
    expect(ns(1)).toHaveAttribute('aria-invalid', 'true');
    expect(ns(1).getAttribute('aria-describedby')).toContain(alert.id);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('checks the shared rules before sending: duplicates, podu.dev, the reason length', () => {
    openForm();
    type(ns(1), 'ns1.example.com');
    type(ns(2), 'NS1.example.com.');
    type(screen.getByLabelText('What do you need it for?'), REASON);
    click('Send request');
    expect(screen.getByRole('alert')).toHaveTextContent('Each nameserver must be different.');
    type(ns(2), 'ns.podu.dev');
    click('Send request');
    expect(screen.getByRole('alert')).toHaveTextContent("Nameservers can't be under podu.dev.");
    type(ns(2), 'ns2.example.com');
    type(screen.getByLabelText('What do you need it for?'), 'short');
    click('Send request');
    expect(screen.getByRole('alert')).toHaveTextContent('Tell us why in 10 to 500 characters.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('empty extra rows are ignored, so 2 filled of 3 is fine', async () => {
    fetchMock.mockReturnValue(reply({ ok: true }, 201));
    openForm();
    click('Add nameserver');
    fillValid();
    click('Send request');
    await screen.findByText("Request sent. We'll email you when it's decided.");
    expect(sentBody().nameservers).toEqual(['ns1.example.com', 'ns2.example.com']);
  });

  it('a network failure shows the retry message', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    openForm();
    fillValid();
    click('Send request');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
  });

  it('a delegated pod can ask for different nameservers', () => {
    renderPod(pod({ host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } }));
    click('Request new nameservers');
    expect(ns(1)).toBeInTheDocument();
  });

  it('an open request shows in the section and replaces the request button', () => {
    renderPod(pod(), { ns: [{ podName: 'alice', nameservers: ['ns1.example.com', 'ns2.example.com'], status: 'open', decisionNote: null, createdAt: '2026-11-18T09:00:00.000Z', decidedAt: null }] });
    expect(section('nameservers')).toHaveTextContent('Your nameserver request is open.');
    expect(section('nameservers')).toHaveTextContent('ns1.example.com, ns2.example.com');
    expect(section('nameservers')).toHaveTextContent("we'll email you when it's decided");
    expect(screen.queryByRole('button', { name: /nameservers$/ })).toBeNull();
  });

  it('suspended and deleting pods offer no request', () => {
    for (const status of ['suspended', 'deleting'] as const) {
      const r = renderPod(pod({ status }));
      expect(screen.queryByRole('button', { name: /nameservers$/ })).toBeNull();
      r.unmount();
    }
  });
});

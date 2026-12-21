import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';

const rc = vi.hoisted(() => ({
  preloadRecaptcha: vi.fn(),
  getV3Token: vi.fn(async () => 'v3tok'),
  renderV2: vi.fn(async () => 'v2tok'),
}));
vi.mock('@/lib/recaptcha-client', () => rc);

import { ReportForm, ReportFormFromUrl } from '@/app/(slim)/report/report-form';
import { POD_NAME_RE } from '@/app/(slim)/report/report-check';
import { NAME_RE } from '@/lib/pods/policy';

const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

let fetchMock: ReturnType<typeof vi.fn>;
let next: () => Promise<Response>;

beforeEach(() => {
  next = () => reply({ ok: true }, 201);
  fetchMock = vi.fn((url: string) => {
    if (url === '/api/reports') return next();
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  rc.preloadRecaptcha.mockClear();
  rc.getV3Token.mockReset().mockResolvedValue('v3tok');
  window.history.replaceState(null, '', '/abuse');
});

afterEach(() => vi.unstubAllGlobals());

const podInput = () => screen.getByLabelText('Pod address') as HTMLInputElement;
const details = () => screen.getByLabelText(/^Details/) as HTMLTextAreaElement;
const email = () => screen.getByLabelText(/^Your email/) as HTMLInputElement;
const send = () => screen.getByRole('button', { name: 'Send report' });
const alertText = () => screen.getByRole('alert').textContent;

function fill({ pod = 'secure-login', reason = 'Phishing', text = 'Fake bank login page asking for card numbers.', mail = '' } = {}) {
  fireEvent.change(podInput(), { target: { value: pod } });
  if (reason) fireEvent.click(screen.getByRole('radio', { name: reason }));
  fireEvent.change(details(), { target: { value: text } });
  if (mail) fireEvent.change(email(), { target: { value: mail } });
}

/** Types one key at a time onto whatever the field currently holds, the way a browser does. */
function typeKeyByKey(field: () => HTMLInputElement, text: string) {
  for (const key of text) fireEvent.change(field(), { target: { value: field().value + key } });
}

describe('ReportForm: fields', () => {
  it('has the pod field with its .podu.dev suffix, a labelled radio group of 5 reasons, details and optional email', () => {
    render(<ReportForm initialPod="" />);
    expect(podInput()).toHaveValue('');
    const group = screen.getByRole('group', { name: "What's wrong?" });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('value'))).toEqual(['phishing', 'malware', 'impersonation', 'spam', 'other']);
    expect(within(group).getByRole('radio', { name: 'Spam or scam' })).not.toBeChecked();
    expect(within(group).getByRole('radio', { name: 'Something else' })).toBeInTheDocument();
    expect(email()).toHaveAttribute('type', 'email');
    expect(details()).toHaveAttribute('maxlength', '2000');
    expect(screen.getByText(/Protected by reCAPTCHA/)).toBeInTheDocument();
  });

  it('keeps the pod name to what a pod can hold and strips a pasted .podu.dev on blur', () => {
    render(<ReportForm initialPod="" />);
    fireEvent.change(podInput(), { target: { value: 'Secure_Login!' } });
    expect(podInput()).toHaveValue('securelogin');
    fireEvent.change(podInput(), { target: { value: 'Alice.podu.dev' } });
    fireEvent.blur(podInput());
    expect(podInput()).toHaveValue('alice');
  });

  it('keeps the dots while a full address is typed key by key, then drops .podu.dev on blur', () => {
    render(<ReportForm initialPod="" />);
    typeKeyByKey(podInput, 'alice.podu.dev');
    expect(podInput()).toHaveValue('alice.podu.dev');
    fireEvent.blur(podInput());
    expect(podInput()).toHaveValue('alice');
  });

  it('reports the typed address against the right pod when sent without leaving the field', async () => {
    render(<ReportForm initialPod="" />);
    fill({ pod: '' });
    typeKeyByKey(podInput, 'alice.podu.dev');
    fireEvent.click(send());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).podName).toBe('alice');
  });

  it('rejects a pod with any other dot instead of silently removing it', () => {
    render(<ReportForm initialPod="" />);
    fill({ pod: 'alice.example' });
    fireEvent.blur(podInput());
    expect(podInput()).toHaveValue('alice.example');
    fireEvent.click(send());
    expect(alertText()).toBe('Enter the pod name as it appears, like myapp.');
    expect(podInput()).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ReportForm: client validation (mirrors the server rules)', () => {
  it('asks for the pod first, without calling reCAPTCHA or the API', async () => {
    render(<ReportForm initialPod="" />);
    fireEvent.click(send());
    expect(alertText()).toBe('Enter the pod you are reporting.');
    expect(podInput()).toHaveAttribute('aria-invalid', 'true');
    expect(podInput()).toHaveFocus();
    expect(rc.getV3Token).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a malformed pod name with the server message', () => {
    render(<ReportForm initialPod="" />);
    fill({ pod: '-bad' });
    fireEvent.click(send());
    expect(alertText()).toBe('Enter the pod name as it appears, like myapp.');
  });

  it('needs a reason', () => {
    render(<ReportForm initialPod="" />);
    fill({ reason: '' });
    fireEvent.click(send());
    expect(alertText()).toBe('Choose a reason from the list.');
  });

  it('needs at least 10 characters of details (trimmed)', () => {
    render(<ReportForm initialPod="" />);
    fill({ text: '   short   ' });
    fireEvent.click(send());
    expect(alertText()).toBe('Add a few words about what you saw.');
    expect(details()).toHaveAttribute('aria-invalid', 'true');
  });

  it('rejects an email that does not look right, and one over 254 characters', () => {
    render(<ReportForm initialPod="" />);
    fill({ mail: 'not-an-email' });
    fireEvent.click(send());
    expect(alertText()).toBe('That email address does not look right.');
    fireEvent.change(email(), { target: { value: `${'a'.repeat(250)}@x.io` } });
    fireEvent.click(send());
    expect(alertText()).toBe('That email address does not look right.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clears the details error and its invalid state as soon as the details are edited', () => {
    render(<ReportForm initialPod="" />);
    fill({ text: 'short' });
    fireEvent.click(send());
    expect(details()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(details(), { target: { value: 'short but now' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(details()).not.toHaveAttribute('aria-invalid');
    expect(details()).toHaveAttribute('aria-describedby', 'r-details-hint'); // the hint only, no longer the error
  });

  it('clears the email error and its invalid state as soon as the email is edited', () => {
    render(<ReportForm initialPod="" />);
    fill({ mail: 'not-an-email' });
    fireEvent.click(send());
    expect(email()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(email(), { target: { value: 'not-an-email@' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(email()).not.toHaveAttribute('aria-invalid');
    expect(email()).toHaveAttribute('aria-describedby', 'r-email-hint'); // the hint only, no longer the error
  });

  it('uses the same pod-name pattern as the server policy', () => {
    expect(POD_NAME_RE.source).toBe(NAME_RE.source);
  });
});

describe('ReportForm: sending', () => {
  it('gets a v3 token for "report", then POSTs JSON same-origin with the exact body shape', async () => {
    render(<ReportForm initialPod="" />);
    fill({ mail: '  me@example.com ' });
    fireEvent.click(send());
    await screen.findByText(/Report received for/);
    expect(rc.getV3Token).toHaveBeenCalledWith('report');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/reports');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({
      podName: 'secure-login',
      reason: 'phishing',
      details: 'Fake bank login page asking for card numbers.',
      reporterEmail: 'me@example.com',
      recaptchaToken: 'v3tok',
    });
  });

  it('leaves reporterEmail out when no email is given', async () => {
    render(<ReportForm initialPod="" />);
    fill({ reason: 'Something else' });
    fireEvent.click(send());
    await screen.findByText(/Report received for/);
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body).not.toHaveProperty('reporterEmail');
    expect(body.reason).toBe('other');
  });

  it('shows the Report received panel on 201, and "Report another pod" brings back an empty form', async () => {
    render(<ReportForm initialPod="" />);
    fill();
    fireEvent.click(send());
    const panel = await screen.findByRole('status');
    expect(panel.textContent).toContain('Report received for secure-login.podu.dev.');
    expect(panel.textContent).toContain("We aim to act on clear phishing within 24 hours. If you left an email, we'll tell you what we did.");
    expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Report another pod' }));
    expect(podInput()).toHaveValue('');
    expect(details()).toHaveValue('');
    expect(screen.getAllByRole('radio').some((r) => (r as HTMLInputElement).checked)).toBe(false);
    expect(podInput()).toHaveFocus();
  });

  it('shows the 429 message inline and keeps what was typed', async () => {
    next = () => reply({ error: "Too many reports for this pod. We've got them." }, 429);
    render(<ReportForm initialPod="" />);
    fill();
    fireEvent.click(send());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Too many reports for this pod. We've got them."));
    expect(podInput()).toHaveValue('secure-login');
    expect(details()).toHaveValue('Fake bank login page asking for card numbers.');
    expect(screen.getByRole('radio', { name: 'Phishing' })).toBeChecked();
    expect(send()).toBeEnabled();
  });

  it('shows a 400 message as-is, including a v2 challenge reply', async () => {
    next = () => reply({ error: "Please confirm you're human.", challenge: 'v2' }, 400);
    render(<ReportForm initialPod="" />);
    fill();
    fireEvent.click(send());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Please confirm you're human."));
    expect(rc.renderV2).not.toHaveBeenCalled();
  });

  it('says so when reCAPTCHA cannot load, without calling the API', async () => {
    rc.getV3Token.mockRejectedValue(new Error('nope'));
    render(<ReportForm initialPod="" />);
    fill();
    fireEvent.click(send());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("We couldn't load the human check. Reload the page and try again."));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so when the network fails', async () => {
    next = () => Promise.reject(new TypeError('offline'));
    render(<ReportForm initialPod="" />);
    fill();
    fireEvent.click(send());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("We couldn't reach Podu. Check your connection and try again."));
  });

  it('disables the button while sending', async () => {
    let release: (r: Response) => void = () => {};
    next = () => new Promise<Response>((r) => (release = r));
    render(<ReportForm initialPod="" />);
    fill();
    fireEvent.click(send());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled());
    release(new Response(JSON.stringify({ ok: true }), { status: 201 }));
    await screen.findByText(/Report received for/);
  });
});

describe('ReportForm: reCAPTCHA loading', () => {
  it('loads nothing until a field is focused', () => {
    render(<ReportForm initialPod="" />);
    expect(rc.preloadRecaptcha).not.toHaveBeenCalled();
    fireEvent.focus(podInput());
    expect(rc.preloadRecaptcha).toHaveBeenCalled();
  });

  it('also preloads when the details box is focused first', () => {
    render(<ReportForm initialPod="" />);
    fireEvent.focus(details());
    expect(rc.preloadRecaptcha).toHaveBeenCalled();
  });
});

describe('ReportFormFromUrl: prefill from ?pod=', () => {
  it('fills the pod from the query string, normalised', async () => {
    window.history.replaceState(null, '', '/abuse?pod=Secure-Login');
    render(<ReportFormFromUrl />);
    await waitFor(() => expect(podInput()).toHaveValue('secure-login'));
  });

  it('server-renders the empty form (no client-only bailout), so the static HTML carries it', () => {
    const d = new DOMParser().parseFromString(renderToString(<ReportFormFromUrl />), 'text/html');
    expect((d.getElementById('r-pod') as HTMLInputElement | null)?.value).toBe('');
  });

  it('starts empty without ?pod=', () => {
    render(<ReportFormFromUrl />);
    expect(podInput()).toHaveValue('');
  });
});

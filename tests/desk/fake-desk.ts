import { signBody } from '@/lib/desk/sign';

export const DESK_URL = 'https://desk.test.invalid/api/intake/podu-report';
export const DESK_SECRET = 'test-desk-secret-0123456789abcdef-xyz';

export type DeskCall = { url: string; ts: string; sig: string; body: string; json: Record<string, unknown>; signedOk: boolean; redirect?: RequestRedirect };
/** What the fake answers: a status (+ headers), a thrown error, or a hang until the request is aborted. */
export type DeskReply = { status: number; headers?: Record<string, string> } | { throws: Error } | { hang: true; ignoreAbort?: boolean };

/**
 * A fake Podu Desk: records every call, checks the signature the way the desk does, and answers from a queue of
 * replies (the last one repeats). Never touches the network.
 */
export class FakeDesk {
  calls: DeskCall[] = [];
  private replies: DeskReply[];
  constructor(...replies: DeskReply[]) {
    this.replies = replies.length ? replies : [{ status: 201 }];
  }
  reply(...replies: DeskReply[]) {
    this.replies = replies;
  }
  private next(): DeskReply {
    return this.replies.length > 1 ? this.replies.shift()! : this.replies[0];
  }

  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? '');
    const ts = headers.get('x-podu-timestamp') ?? '';
    const sig = headers.get('x-podu-signature') ?? '';
    const signedOk = headers.get('content-type') === 'application/json' && /^\d+$/.test(ts) && sig === signBody(DESK_SECRET, Number(ts), body);
    this.calls.push({ url, ts, sig, body, json: JSON.parse(body) as Record<string, unknown>, signedOk, redirect: init?.redirect });
    const r = this.next();
    if ('throws' in r) throw r.throws;
    if ('hang' in r) {
      return new Promise<Response>((_, reject) => {
        if (r.ignoreAbort) return;
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError')));
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: r.status, headers: r.headers });
  };
}

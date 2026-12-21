import { vi } from 'vitest';
import { json, TOKEN_URL, type Call } from '../mail/fake-microsoft';

/** A fake Microsoft token endpoint plus a fake OneDrive (`/me/drive`) for the OneDrive backup tests. No network. */

export const DRIVE = 'https://graph.microsoft.com/v1.0/me/drive';
export const FOLDER_URL = `${DRIVE}/root:/Podu%20backups`;
export const UPLOAD_URL = 'https://upload.example.test/session/1?tempauth=UPLOAD-SECRET-xyz';
export const SEND_URL = 'https://graph.microsoft.com/v1.0/me/sendMail';

export type DriveEntry = { id: string; name: string; folder?: boolean; body?: Buffer };

type Opts = {
  /** Return a Response (or throw) to override a call. */
  respond?: (c: Call) => Response | undefined | Promise<Response | undefined>;
  /** Children per list page (the rest via @odata.nextLink). */
  pageSize?: number;
  /** What the token endpoint names as granted. */
  scope?: string;
};

const PAGE_RE = /\$skiptoken=(\d+)/;

export function fakeDrive(opts: Opts = {}) {
  const calls: (Call & { bytes?: Buffer })[] = [];
  const entries = new Map<string, DriveEntry>();
  let folderExists = false;
  let nextId = 1;
  let tokens = 0;
  let session: { name: string; total: number; parts: Buffer[] } | null = null;

  const put = (name: string, body: Buffer) => {
    folderExists = true;
    const old = entries.get(name);
    entries.set(name, { id: old?.id ?? `item${nextId++}`, name, body });
  };

  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = init?.body;
    const bytes = raw instanceof Uint8Array ? Buffer.from(raw) : undefined;
    const c = { method: init?.method ?? 'GET', url: String(input), body: typeof raw === 'string' ? raw : undefined, bytes, headers: (init?.headers ?? {}) as Record<string, string>, signal: init?.signal };
    calls.push(c);
    const custom = await opts.respond?.(c);
    if (custom) return custom;
    if (c.url === TOKEN_URL) {
      const i = ++tokens;
      return json({ token_type: 'Bearer', access_token: `at-${i}`, refresh_token: `rt-${i}`, expires_in: 3599, ...(opts.scope ? { scope: opts.scope } : {}) });
    }
    if (c.url === SEND_URL) return new Response(null, { status: 202 });
    const simple = c.url.match(/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/drive\/root:\/Podu%20backups\/([^/:?]+):\/content\?@microsoft\.graph\.conflictBehavior=replace$/);
    if (simple && c.method === 'PUT') {
      put(decodeURIComponent(simple[1]), bytes ?? Buffer.alloc(0));
      return json({ id: entries.get(decodeURIComponent(simple[1]))!.id }, 201);
    }
    if (c.url === `${DRIVE}/root/children` && c.method === 'POST') {
      if (folderExists) return json({ error: { code: 'nameAlreadyExists' } }, 409);
      folderExists = true;
      return json({ id: 'folder' }, 201);
    }
    const sess = c.url.match(/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/drive\/root:\/Podu%20backups\/([^/:?]+):\/createUploadSession$/);
    if (sess && c.method === 'POST') {
      session = { name: decodeURIComponent(sess[1]), total: -1, parts: [] };
      return json({ uploadUrl: UPLOAD_URL, expirationDateTime: '2027-03-02T00:00:00Z' });
    }
    if (c.url === UPLOAD_URL && c.method === 'PUT' && session) {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(c.headers['Content-Range'] ?? '');
      if (!m || !bytes) return json({ error: { code: 'invalidRange' } }, 416);
      const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const have = session.parts.reduce((n, p) => n + p.length, 0);
      if (start !== have || end - start + 1 !== bytes.length) return json({ error: { code: 'invalidRange' } }, 416);
      session.total = total;
      session.parts.push(bytes);
      if (end + 1 < total) return json({ nextExpectedRanges: [`${end + 1}-`] }, 202);
      put(session.name, Buffer.concat(session.parts));
      session = null;
      return json({ id: 'done' }, 201);
    }
    if (c.url.startsWith(`${FOLDER_URL}:/children?`) && c.method === 'GET') {
      if (!folderExists) return json({ error: { code: 'itemNotFound' } }, 404);
      const all = [...entries.values()];
      const size = opts.pageSize ?? 200;
      const from = Number(PAGE_RE.exec(c.url)?.[1] ?? 0);
      const page = all.slice(from, from + size).map((e) => ({ id: e.id, name: e.name, ...(e.folder ? { folder: { childCount: 0 } } : { file: { mimeType: 'application/gzip' } }) }));
      const more = from + size < all.length;
      return json({ value: page, ...(more ? { '@odata.nextLink': `${FOLDER_URL}:/children?$select=id,name,file,folder&$top=${size}&$skiptoken=${from + size}` } : {}) });
    }
    const del = c.url.match(/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/drive\/items\/([^/?]+)$/);
    if (del && c.method === 'DELETE') {
      const id = decodeURIComponent(del[1]);
      const e = [...entries.values()].find((x) => x.id === id);
      if (!e) return json({ error: { code: 'itemNotFound' } }, 404);
      entries.delete(e.name);
      return new Response(null, { status: 204 });
    }
    return new Response('unexpected', { status: 599 });
  });

  return {
    impl: impl as unknown as typeof fetch,
    calls,
    entries,
    /** Adds an existing file or folder to `Podu backups/`. */
    seed(name: string, o: { folder?: boolean } = {}) {
      folderExists = true;
      entries.set(name, { id: `old${nextId++}`, name, folder: o.folder });
    },
    tokenCalls: () => calls.filter((c) => c.url === TOKEN_URL),
    driveCalls: () => calls.filter((c) => c.url.startsWith(DRIVE) || c.url === UPLOAD_URL),
    names: () => [...entries.keys()].sort(),
  };
}

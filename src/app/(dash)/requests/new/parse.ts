import { canonicalHost, validateMx, validateNameservers } from '@/lib/pods/validate';
import { parseMxPriority, type MxEntry } from '@/lib/pods/records';

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** A line with a priority and a host ("10 mx.example.com"); just a host is priority 10. */
const MX_LINE = /^(\S+)(?:\s+(\S+))?$/;

/**
 * The MX box: one record per line, priority first. Normalised as the API does (lower case, no trailing dot), then the
 * shared rules (1–5 records, priority 0–65535, a host name) with the API's own messages.
 */
export function parseMxLines(text: string): Parsed<MxEntry[]> {
  const out: MxEntry[] = [];
  for (const l of lines(text)) {
    const m = MX_LINE.exec(l);
    if (!m) return { ok: false, error: `Write each MX record as a priority and a host, like "10 mx.example.com".` };
    const [prio, host] = m[2] === undefined ? ['10', m[1]] : [m[1], m[2]];
    out.push({ priority: parseMxPriority(prio), host: canonicalHost(host) });
  }
  const v = validateMx(out);
  return v.ok ? { ok: true, value: out } : { ok: false, error: v.error };
}

/** The NS box: one nameserver per line, normalised, then the shared rules (2–6, different, host names). */
export function parseNsLines(text: string): Parsed<string[]> {
  const out = lines(text).map(canonicalHost);
  const v = validateNameservers(out);
  return v.ok ? { ok: true, value: out } : { ok: false, error: v.error };
}

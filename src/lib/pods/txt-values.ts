/**
 * TXT value and name shapes shared by the record rules (records.ts) and the TXT presets (txt-presets.ts). Pure, no
 * imports, so both and the client forms can use them without an import cycle.
 */

/** A TXT sub-name is one DNS label, so at most 63 characters, the underscore included. */
export const TXT_LABEL_MAX = 63;
/** A TXT sub-name: one label that starts with an underscore (underscore + first + middle + last character). */
export const TXT_LABEL_RE = new RegExp(`^_[a-z0-9]([a-z0-9-]{0,${TXT_LABEL_MAX - 3}}[a-z0-9])?$`);

/** SPF, DMARC and DKIM (and the mail-policy names) only while the pod has approved MX records. */
export const EMAIL_AUTH_NEEDS_MX = 'SPF, DMARC and DKIM records need approved email (MX) records on this pod.';

/**
 * Mail-policy TXT names: only while the pod has approved MX records, and removed with them. They count as ordinary
 * `_x` names.
 * - `_mta-sts`: MTA-STS policy record (RFC 8461 §3.1, https://www.rfc-editor.org/rfc/rfc8461.txt).
 * - `_smtp`, `_tls`: SMTP TLS reporting lives at `_smtp._tls` (RFC 8460 §3, https://www.rfc-editor.org/rfc/rfc8460.txt);
 *   a pod name holds one label, so both labels are listed.
 * - `_bimi`: BIMI assertion records at `<selector>._bimi`
 *   (https://datatracker.ietf.org/doc/draft-brand-indicators-for-message-identification/).
 */
export const MAIL_POLICY_LABELS: ReadonlySet<string> = new Set(['_mta-sts', '_smtp', '_tls', '_bimi']);

/**
 * An SPF record: version section exactly "v=spf1" ended by a space or the end of the value, so "v=spf10" is not one
 * (RFC 7208 §4.5, https://www.rfc-editor.org/rfc/rfc7208.txt). Case-insensitive (RFC 5234 quoted strings).
 */
const SPF_RE = /^v=spf1( |$)/i;
/** DMARC: `v=DMARC1` must be the first tag, and "DMARC1" is case-sensitive (RFC 9989, https://www.rfc-editor.org/rfc/rfc9989.txt). */
const DMARC_RE = /^v=DMARC1\s*(;|$)/;
/** One DKIM tag-spec: a tag name, "=", a value (RFC 6376 §3.2, https://www.rfc-editor.org/rfc/rfc6376.txt). */
const DKIM_TAG_RE = /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/;

export const SPF_MSG = 'An SPF record starts with v=spf1.';
export const DMARC_MSG = '_dmarc has one TXT value that starts with v=DMARC1.';
export const DKIM_MSG = 'A DKIM record is one TXT value with a p= key (v=DKIM1 first, if there is a v= tag), or one CNAME.';

/** True for an SPF value (checked after trimming). */
export const isSpf = (v: string): boolean => SPF_RE.test(v.trim());

/** True for a DMARC value: `v=DMARC1` first. */
export const isDmarc = (v: string): boolean => DMARC_RE.test(v);

/**
 * A DKIM key record (RFC 6376 §3.6.1, https://www.rfc-editor.org/rfc/rfc6376.txt): a tag-list with a `p=` tag; if a
 * `v=` tag is present it is the first one and equals "DKIM1". Other tags may come in any order (`k=rsa; t=s; p=...`).
 * Tag names are unique; one trailing ";" is allowed.
 */
export function isDkimKey(v: string): boolean {
  const parts = v.split(';').map((p) => p.trim());
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  const tags: [string, string][] = [];
  for (const p of parts) {
    const m = DKIM_TAG_RE.exec(p);
    if (!m) return false;
    tags.push([m[1], m[2].trim()]);
  }
  const names = tags.map(([n]) => n);
  if (new Set(names).size !== names.length) return false;
  const v1 = names.indexOf('v');
  if (v1 > 0 || (v1 === 0 && tags[0][1] !== 'DKIM1')) return false;
  return names.includes('p');
}

/** True for an email-authentication value: SPF, DMARC or a DKIM key. These live only at their own names, beside MX. */
export const isEmailTxtValue = (v: string): boolean => isSpf(v) || isDmarc(v.trim()) || isDkimKey(v);

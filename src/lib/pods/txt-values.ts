export const TXT_LABEL_MAX = 63;
export const TXT_LABEL_RE = new RegExp(`^_[a-z0-9]([a-z0-9-]{0,${TXT_LABEL_MAX - 3}}[a-z0-9])?$`);

export const EMAIL_AUTH_NEEDS_MX = 'SPF, DMARC and DKIM records need approved email (MX) records on this pod.';

export const MAIL_POLICY_LABELS: ReadonlySet<string> = new Set(['_mta-sts', '_smtp', '_tls', '_bimi']);

const SPF_RE = /^v=spf1( |$)/i;
const DMARC_RE = /^v=DMARC1\s*(;|$)/;
const DKIM_TAG_RE = /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/;

export const SPF_MSG = 'An SPF record starts with v=spf1.';
export const DMARC_MSG = '_dmarc has one TXT value that starts with v=DMARC1.';
export const DKIM_MSG = 'A DKIM record is one TXT value with a p= key (v=DKIM1 first, if there is a v= tag), or one CNAME.';

export const isSpf = (v: string): boolean => SPF_RE.test(v.trim());

export const isDmarc = (v: string): boolean => DMARC_RE.test(v);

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

export const isEmailTxtValue = (v: string): boolean => isSpf(v) || isDmarc(v.trim()) || isDkimKey(v);

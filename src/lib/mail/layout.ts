import { publicOrigin } from '@/lib/origins';

/**
 * The one mail layout: a branded HTML document that is safe for mail clients (tables, inline CSS only, system fonts,
 * no scripts, styles, forms or images other than the logo) and a complete plain-text version of the same mail.
 * Pure: depends only on its input and the configured public origin.
 *
 * Above the card: a small dark logo pill. In the card: a status line, a head (pod address, code or nothing), a
 * hairline, the heading, body paragraphs, a facts table, an optional quote, at most one button and optional lines
 * after it. Below the card: two footer lines (why the mail was sent; support, Privacy, Terms).
 */

export type Tone = 'pea' | 'bridge' | 'danger' | 'muted';
export type Status = { word: string; tone: Tone };
export type Head = { kind: 'address'; value: string } | { kind: 'code'; value: string } | { kind: 'none' };
/** One row of the facts table. `mono` sets the value in the mono stack; `url` links the label (HTML) and follows the value (text). */
export type Fact = { label: string; value: string; mono?: boolean; url?: string };
export type Quote = { label: string; text: string };
export type Button = { label: string; url: string };
export type MailLayout = {
  subject: string;
  status: Status;
  head: Head;
  heading: string;
  body: string[];
  facts?: Fact[];
  quote?: Quote;
  button?: Button;
  after?: string[];
  /** Lines after the button in the smaller, muted style. */
  small?: boolean;
  why: string;
  /** Hidden preview line; defaults to the heading, else the first body paragraph (code mails: "Your code is ..."). */
  preheader?: string;
};
export type RenderedMail = { subject: string; text: string; html: string };

export const LOGO_URL = 'https://www.podu.dev/podu-email-wordmark.png';
export const SUPPORT_ADDRESS = 'support@podu.dev';

const C = {
  paper: '#F6F8F4',
  surface: '#FFFFFF',
  line: '#DCE3DC',
  ink: '#0F1B16',
  muted: '#55635B',
  pea: '#34C46A',
  onPea: '#0F1B16',
  peaText: '#167A3E',
  bridge: '#6B4FD8',
  danger: '#B93A0B',
  tint: '#F1F4EF',
  night: '#0F1B16',
} as const;
const TONE: Record<Tone, string> = { pea: C.peaText, bridge: C.bridge, danger: C.danger, muted: C.muted };
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'Courier New', monospace";
const POD_SUFFIX = '.podu.dev';

// Drop control characters (CR included) except newline and tab, and format characters (bidi controls such as U+202E,
// zero-width spaces, soft hyphens), so supplied text can't break the layout or disguise itself. The joiners U+200C and
// U+200D stay: Bengali, Persian and emoji sequences need them.
export const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]|[^\P{Cf}\u200C\u200D]/gu, '');
// Subjects and headings are one line.
export const line = (s: string) => clean(s).replace(/\s+/g, ' ').trim();

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

/** Escaped multi-line text: line breaks kept. */
const rich = (s: string) => escapeHtml(clean(s)).replace(/\n/g, '<br>');
const href = (url: string) => escapeHtml(clean(url));

// Long unbroken words (a setting name, a long address) wrap rather than widen the mail on a narrow screen.
const WRAP = 'overflow-wrap:break-word;word-break:break-word;';
const TEXT = `color:${C.ink};font-family:${SANS};font-size:16px;line-height:24px;${WRAP}`;
const SMALL = `color:${C.muted};font-family:${SANS};font-size:14px;line-height:21px;${WRAP}`;
const FOOT = `color:${C.muted};font-family:${SANS};font-size:13px;line-height:20px;`;
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

function statusHtml(s: Status): string {
  const colour = TONE[s.tone];
  // A muted status is drawn as a ring (2px border around a 6px box = 10px), every other tone as a filled dot.
  const dot =
    s.tone === 'muted'
      ? `width:6px;height:6px;border:2px solid ${colour};background-color:transparent;`
      : `width:10px;height:10px;background-color:${colour};`;
  return (
    `<p style="margin:0 0 6px;color:${colour};font-family:${SANS};font-size:13px;line-height:18px;font-weight:600;">` +
    `<span style="display:inline-block;${dot}border-radius:50%;margin-right:8px;vertical-align:-1px;"></span>${escapeHtml(line(s.word))}</p>`
  );
}

/** A 6-digit code reads in two groups of three ("482 913"); any other code is shown as given. */
const codeText = (value: string) => {
  const v = line(value);
  return /^\d{6}$/.test(v) ? `${v.slice(0, 3)} ${v.slice(3)}` : v;
};

const HAIRLINE = `<div style="margin:0 0 18px;border-top:1px solid ${C.line};height:0;line-height:0;font-size:0;">&nbsp;</div>`;

function headHtml(h: Head): string {
  if (h.kind === 'none') return '<div style="height:8px;line-height:8px;font-size:0;">&nbsp;</div>';
  const value = h.kind === 'code' ? codeText(h.value) : line(h.value);
  if (h.kind === 'code')
    return `<p style="margin:0 0 18px;color:${C.ink};font-family:${MONO};font-size:34px;line-height:40px;font-weight:600;letter-spacing:6px;${WRAP}">${escapeHtml(value)}</p>${HAIRLINE}`;
  const name = value.endsWith(POD_SUFFIX) && value.length > POD_SUFFIX.length ? value.slice(0, -POD_SUFFIX.length) : null;
  const inner =
    name === null
      ? escapeHtml(value)
      : `<span style="color:${C.peaText};">${escapeHtml(name)}</span><span style="color:${C.muted};">${POD_SUFFIX}</span>`;
  return `<p style="margin:0 0 18px;color:${C.ink};font-family:${MONO};font-size:23px;line-height:30px;font-weight:500;letter-spacing:-0.3px;${WRAP}">${inner}</p>${HAIRLINE}`;
}

function factsHtml(facts: Fact[]): string {
  const rows = facts.map((f, i) => {
    const last = i === facts.length - 1 ? `border-bottom:1px solid ${C.line};` : '';
    const cell = `padding:9px 0;border-top:1px solid ${C.line};${last}vertical-align:top;`;
    const label = escapeHtml(line(f.label));
    const labelHtml = f.url ? `<a href="${href(f.url)}" style="color:${C.muted};text-decoration:underline;">${label}</a>` : label;
    const font = f.mono ? `font-family:${MONO};font-size:14px;` : '';
    return (
      `<tr><td width="34%" style="${cell}width:34%;padding-right:12px;color:${C.muted};">${labelHtml}</td>` +
      `<td style="${cell}color:${C.ink};${font}${WRAP}">${rich(f.value)}</td></tr>`
    );
  });
  return (
    `<table ${TABLE} width="100%" style="width:100%;border-collapse:collapse;margin:4px 0 18px;font-family:${SANS};font-size:15px;line-height:21px;">` +
    `${rows.join('')}</table>`
  );
}

function quoteHtml(q: Quote): string {
  return (
    `<table ${TABLE} width="100%" style="width:100%;margin:0 0 16px;">` +
    `<tr><td bgcolor="${C.tint}" style="padding:12px 14px;background-color:${C.tint};border-radius:8px;color:${C.ink};font-family:${SANS};font-size:15px;line-height:22px;${WRAP}">` +
    `<div style="margin:0 0 2px;color:${C.muted};font-size:13px;line-height:18px;font-weight:600;">${escapeHtml(line(q.label))}</div>${rich(q.text)}</td></tr></table>`
  );
}

function buttonHtml(b: Button): string {
  return (
    `<table ${TABLE} style="margin:8px 0 5px;"><tr>` +
    // Outlook desktop ignores padding on <a>: it takes the td's mso-padding-alt; every other client pads the link, so
    // the whole 44px button is clickable there.
    `<td bgcolor="${C.pea}" style="border-radius:999px;background-color:${C.pea};mso-padding-alt:12px 24px;">` +
    `<a href="${href(b.url)}" style="display:inline-block;padding:12px 24px;min-height:20px;border-radius:999px;color:${C.onPea};font-family:${SANS};font-size:16px;line-height:20px;font-weight:600;text-decoration:none;">${escapeHtml(line(b.label))}</a>` +
    `</td></tr></table>`
  );
}

const preheaderOf = (m: MailLayout) => {
  if (m.preheader !== undefined) return line(m.preheader);
  if (m.head.kind === 'code') return `Your code is ${codeText(m.head.value)}`;
  return line(m.heading) || line(m.body[0] ?? '');
};

export function renderMail(m: MailLayout): RenderedMail {
  const subject = line(m.subject);
  const heading = line(m.heading);
  const why = line(m.why);
  const site = publicOrigin();
  const privacy = `${site}/privacy`;
  const terms = `${site}/terms`;
  const after = m.after ?? [];

  // Plain text: paragraphs separated by a blank line, then the footer block after "--".
  const headText =
    m.head.kind === 'none' ? [] : [`${line(m.status.word)}: ${m.head.kind === 'code' ? `code ${codeText(m.head.value)}` : line(m.head.value)}`];
  const factText = (f: Fact) => {
    const value = clean(f.value).replace(/\n/g, ', ');
    return `${line(f.label)}${value ? `: ${value}` : ''}${f.url ? ` (${clean(f.url)})` : ''}`;
  };
  const text = [
    ...headText,
    ...(heading ? [heading] : []),
    ...m.body.map(clean),
    ...(m.facts?.length ? [m.facts.map(factText).join('\n')] : []),
    ...(m.quote ? [`${line(m.quote.label)}: ${clean(m.quote.text)}`] : []),
    ...(m.button ? [`${line(m.button.label)}: ${clean(m.button.url)}`] : []),
    ...after.map(clean),
    `--\n${why}\nSupport: ${SUPPORT_ADDRESS}\nPrivacy: ${privacy}\nTerms: ${terms}`,
  ].join('\n\n');

  const footLink = (url: string, label: string, gap: boolean) =>
    `<a href="${escapeHtml(url)}" style="color:${C.muted};text-decoration:underline;${gap ? 'margin-right:14px;' : ''}">${escapeHtml(label)}</a>`;
  const afterStyle = m.small ? SMALL : TEXT;

  const card =
    statusHtml(m.status) +
    headHtml(m.head) +
    (heading ? `<h1 style="margin:0 0 10px;color:${C.ink};font-family:${SANS};font-size:20px;line-height:26px;font-weight:700;">${escapeHtml(heading)}</h1>` : '') +
    m.body.map((p) => `<p style="margin:0 0 14px;${TEXT}">${rich(p)}</p>`).join('') +
    (m.facts?.length ? factsHtml(m.facts) : '') +
    (m.quote ? quoteHtml(m.quote) : '') +
    (m.button ? buttonHtml(m.button) : '') +
    after.map((p) => `<p style="margin:14px 0 0;${afterStyle}">${rich(p)}</p>`).join('');

  const html =
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(subject)}</title>\n</head>\n` +
    `<body style="margin:0;padding:0;background-color:${C.paper};">\n` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.paper};font-size:1px;line-height:1px;mso-hide:all;">${escapeHtml(preheaderOf(m))}</div>\n` +
    `<table ${TABLE} width="100%" bgcolor="${C.paper}" style="width:100%;background-color:${C.paper};">\n` +
    `<tr><td align="center" style="padding:28px 12px 20px;background-color:${C.paper};">\n` +
    `<table ${TABLE} width="560" style="width:100%;max-width:560px;">\n` +
    `<tr><td align="left" style="padding:0 0 14px 4px;">` +
    // At least 65px wide: auto dark modes invert a smaller logo, which turns the wordmark into a light box.
    `<table ${TABLE} align="left"><tr><td bgcolor="${C.night}" style="padding:9px 16px;background-color:${C.night};border-radius:999px;">` +
    `<img src="${LOGO_URL}" width="65" height="31" alt="Podu" style="display:block;width:65px;height:31px;border:0;outline:none;text-decoration:none;color:#FFFFFF;font-family:${SANS};font-size:14px;font-weight:700;">` +
    `</td></tr></table></td></tr>\n` +
    `<tr><td bgcolor="${C.surface}" style="padding:26px 26px 24px;background-color:${C.surface};border:1px solid ${C.line};border-radius:14px;${TEXT}">\n` +
    card +
    `\n</td></tr>\n` +
    `<tr><td style="padding:16px 30px 0;${FOOT}">` +
    `<p style="margin:0 0 4px;${FOOT}">${escapeHtml(why)}</p>` +
    `<p style="margin:0 0 4px;${FOOT}">${footLink(`mailto:${SUPPORT_ADDRESS}`, SUPPORT_ADDRESS, true)}${footLink(privacy, 'Privacy', true)}${footLink(terms, 'Terms', false)}</p>` +
    `</td></tr>\n` +
    `</table>\n</td></tr>\n</table>\n</body>\n</html>\n`;

  return { subject, text, html };
}

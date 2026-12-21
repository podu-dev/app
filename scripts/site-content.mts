/**
 * Writes the app's public texts as data files for the static website (podu-dev/website), so both render the same words:
 *   npm run site:content -- --out <dir>          (e.g. --out ../website/content)
 * Runs on plain Node; ./ts-hooks.mts lets it load the app's TypeScript. The files are built by buildSiteContent() in
 * src/content/site-export.ts. Output is deterministic: no timestamps, object keys sorted, two-space JSON with a trailing
 * newline, so running it twice gives no diff. Only these files are written; nothing else in <dir> is touched.
 *
 * RICH TEXT. Any field documented as "parts" is an array of parts, to be rendered in order:
 *   { kind: 'text', text }            plain text
 *   { kind: 'code', text }            inline code
 *   { kind: 'pod',  name, text }      the example pod address (text is `alice.podu.dev`; the app shows name + .podu.dev)
 *   { kind: 'link', text, href }      a link. href is one of: a site path (`/rules`, `/abuse#report`), an anchor on the
 *                                     same page (`#email`), `mailto:...`, or an absolute https URL. Site paths are
 *                                     www pages; dashboard pages are written in full (https://dash.podu.dev/...).
 * A "LinkLine" is { before, link: { text, href }, after }: render `before`, a space, the link, then `after`.
 * Strings not described as parts are plain text.
 * PLACEHOLDERS. `{name}` in a string stands for the pod name being shown (lower case, as checked), so `{name}.podu.dev`
 * is the pod address: render it as one (monospace, name and suffix styled as usual). `{query}` (faq noMatch) is the
 * text typed in the search field. No other `{...}` tokens are used.
 *
 * FILES (schema version 1):
 *   manifest.json  { schemaVersion, generator, files: [{ name, bytes, sha256 }] } for every other file, sorted by name.
 *   site.json      Site-wide data: name, origin, locale, title, description, shareDescription, twitterDescription,
 *                  ogImage { url, width, height, alt }, operator { name, place, address }, contacts { legal, privacy,
 *                  abuse, security, support }, urls { appRepo, ccBy, githubOrg }, policiesUpdated (ISO date),
 *                  launchDate (text), earlyAccessNote (the early-access pod limit line, until launchDate),
 *                  limits { podsPerUser, earlyAccessPods, minAccountAgeDays, changesPerHour },
 *                  officialNames [], securityTxtExpires, nav [{ href, label }], claim { href, label, short },
 *                  signIn { href, label } (the static site's header link to the dashboard's sign-in),
 *                  chrome { skipLink, home (the wordmark link's label), mainNav, footerNav, menu, breadcrumb,
 *                  launchNotice } (labels for landmarks, the skip link and the phone menu button),
 *                  footer { links [{ href, label }], github { href, label }, note, description (the one line under
 *                  the wordmark), groups [{ title, links [{ href, label }] }] (the footer's link columns, in order;
 *                  `links`/`github` stay for the older one-row footer) }, notFound { title (the browser tab), heading,
 *                  text, lookup { text, href }, home { text, href } } (the 404 page).
 *   home.json      The home page: path, title, description, hero { eyebrow, title, lead }, how { id, eyebrow, title,
 *                  steps [{ tag, title, body: parts }] }, hosts { eyebrow, title, more { text, href }, items [{ guide,
 *                  name, record, example }], chips { label, all { text, href } } (the row under the hero: label, a
 *                  link per item to `/guides/<guide>`, then `all`) }, deal { eyebrow, title, text, more, items [{ term, desc: parts }] },
 *                  questions { title, more, items [{ q, a: parts }] } (the first is shown open), closing { title, sub,
 *                  cta { text, href } }, example { label, pod, status, from, arrow, to, recordsLabel, records [{ name,
 *                  type, value }], caption }.
 *   guides.json    index { path, title, description, lead, callout: parts, troubleTitle, trouble: parts[], stillStuck:
 *                  LinkLine }; page { allGuides, inPodu, httpsTitle, moreHttps: parts, troubleTitle, stillStuck: LinkLine,
 *                  claim { text, href }, onThisPage (table of contents title), pager { label (the nav's accessible
 *                  name), previous, next }, copy { idle, done, failed } (the record block's copy button) } (the words on every
 *                  guide page); groups [{ id, title, intro }]; oldHashes { <old
 *                  `/guides#<id>` id>: <guide slug> } (send an old hash to `/guides/<slug>`); guides [{ slug,
 *                  path, label, group, title, description (plain), summary: parts, recordTypes [], intro: parts,
 *                  setupTitle, setup: parts[], podu: parts[], records [{ name, type, value, optional? }], recordBlock (the
 *                  code block text), https: parts, troubleshooting: parts[] }] in page order; https (the /guides/https page)
 *                  { path, title, description, intro: parts, hostsTitle, hostsIntro: parts, hosts [{ label, guide, text:
 *                  parts }], hostsOutro: parts, ownServer { title, intro: parts, steps [{ title, body: parts[], records?,
 *                  recordBlock? }] }, keysTitle, keys [] (plain), troubleshooting: parts[] }.
 *   faq.json       path, title, description, lead: parts, more: LinkLine, topics [{ id, title }] (in page order),
 *                  topicsLabel (the topic filter's accessible name), allTopics (the filter's "all" choice), search
 *                  { label, placeholder }, noMatch: LinkLine (`{query}` in `before`), linkToAnswer (the link to an
 *                  answer's own `#id`), items [{ id, topic (a topics id), q, a: parts[] }] (every topic has at least
 *                  one), jsonLd (the schema.org FAQPage object the app embeds; it has no topics).
 *   rules.json     path, title, description, lead: parts (its code part is shown in the monospace font), tocTitle,
 *                  sections [{ id, title }] (the "On this page" links and the section headings, in order), notAllowed
 *                  [{ title, text }], acceptableUseLink { text, href }, limitsIntro, limitsTable { caption, what, limit },
 *                  limits [{ what, limit: parts }], requestsIntro, requestReview (shown after requestsIntro), acceptedTitle,
 *                  refusedTitle, checklists [{ id, title, accepted: parts[], refused: parts[], after: parts }],
 *                  officialNamesLabel, officialNames { names [], text: parts }, policySummaries [{ id, title, href, text }],
 *                  openIntro, open [], openCode: LinkLine, openPolicies: LinkLine, lookupLink { text, href },
 *                  reportMoved, reportLink { text, href }.
 *   policies.json  updated (ISO date); tocTitle (the "On this page" title, as on /rules); updatedLabel (shown before a policy's date); policies [{ slug, path, title, page { title, description } (the page's title and
 *                  meta description), updated, updatedText, summary: parts, sections [{ id, heading, blocks: [{ type:
 *                  'paragraph', parts } | { type: 'list', items: parts[] }] }], licence: parts }] in site order (terms,
 *                  privacy, acceptable-use, abuse, security); abuseReport { id, title, note, formLink (label of a link
 *                  to the form, for an /abuse page without the form), page { description } (the /report page), email
 *                  { before, address, middle, after, link { text, href } } } (the report section on /abuse).
 *   lookup.json    The /lookup page: path, title, description, eyebrow, heading, lede, inputLabel, placeholder, suffix,
 *                  submit, noScript (text shown when JavaScript is off), help { before, example, after } (the line under
 *                  the field before a search: render `before`, a space, `example` in monospace, then `after`, which
 *                  starts with its own space), maxInput; result (the words of a result) { regionLabel, unreachable { title, text, retry } (no usable answer: network failure, 5xx, unreadable), free { text, action, href, empty,
 *                  claim } (`empty` and `claim` use `{name}`; the claim link is href + name), takenDown, takenDownLink
 *                  { text, href },
 *                  settingUp, report { text, href, hash }, owner, pointsAt, otherRecords, verification,
 *                  verificationNote, lastScan, notScanned, clean, flagged, records (section title), history,
 *                  historyColumns { change, by, when }, copy { idle, done, failed } (a record's copy button; `failed` is announced when the clipboard refuses and the value is selected instead),
 *                  actions { claimed, changed, taken-down }, chip { <public status>: <chip
 *                  status> } }; statusLabels { live, setting-up, updating, broken, taken-down, deleting } (the chip words).
 *                  An `href` gets the URL-encoded pod name appended (then `hash`). Dates show like `15 Nov 2026` (en-GB, UTC). Records are listed as
 *                  in src/content/site/lookup/record-rows.ts: one row per value in JSON order, name `@` → the pod, `x` → `x.<pod>`,
 *                  an MX value as "priority host"; the redesigned site lists every row under `records` (so `otherRecords` is unused there); "Points at" = rows on the pod name that are not TXT, "Other records" =
 *                  the rest, "Host verification" = the pod's shared values as TXT rows. History is shown newest first.
 *   checker.json   The home page name checker: formLabel, label, placeholder, suffix, maxLength, submit, hint, debounceMs,
 *                  networkError, checking (`{name}`), unreachable { title, text, retry }, free { after, action, href,
 *                  sub, claim (`{name}`), record { label, type, value } (a preview of the usual record) }, taken { strong,
 *                  after, action, href, hint (`{name}`; show it only when the name has at most 59 characters, so both suggestions stay within 63), lookup (the "see who owns it" link text; its href is taken.href
 *                  + name) }, request { action, href, title, text }, reserved { title, why { text, href } }, invalid
 *                  { short { title, text }, hyphen { title, text } }.
 *                  The redesign reads: checking while a check runs; free = sub, the record preview and a free.claim
 *                  button to free.href + name; taken = taken.hint and a taken.lookup link; request = request.title and
 *                  request.text (the API's `message` says why), then request.action; reserved = reserved.title above the
 *                  API's message, then the why link; invalid = invalid.short for a one-character name, invalid.hyphen
 *                  for a name starting or ending with `-`, otherwise the API's message; unreachable (a failed fetch, a
 *                  500, or an answer the checker doesn't understand) = title, text and a retry button that runs the
 *                  check again. A 429 shows its `error`. The older reading follows. Results read: free = [pod address] + free.after, then a free.action link to free.href + name;
 *                  taken = <strong>taken.strong</strong> + space + [pod address] + taken.after, then taken.action;
 *                  request = the API's `message`, then request.action; reserved / invalid / error = the message alone.
 *                  The input is lower-cased and stripped to [a-z0-9-] as it is typed; the check runs debounceMs after the
 *                  last keystroke, or on submit. An empty input shows `hint`.
 *
 * GET /api/check?name=<name> (what the checker reads). The name is cut to 100 characters. Responses are `no-store`.
 *   200 { status: 'free' }                         nobody has it and it can be claimed
 *   200 { status: 'taken', message: 'Taken.' }     someone has it (the checker shows its own taken text)
 *   200 { status: 'request', message }             available only on request (a person checks it)
 *   200 { status: 'reserved' | 'invalid', message } refused; show `message`
 *   429 { error } with a Retry-After header (seconds): too many checks from this address
 *   500 { error }                                  something went wrong
 * Any non-2xx: show `error`, or networkError when there is none. A 200 with an unknown status, or 'request' /
 * 'reserved' / 'invalid' without a message, counts as an error (networkError). A failed fetch shows networkError.
 *   security.txt   The exact body of /.well-known/security.txt (RFC 9116).
 *
 * GET /api/lookup?name=<raw> (what the lookup page reads). `name` is normalised like the app's /lookup (trim, lower-case,
 * a scheme, path, trailing dot and trailing .podu.dev removed).
 *   200 { name, pod: PublicPod }                  the pod's public record (`Cache-Control: public, max-age=30`)
 *   200 { name, check: { status, message? } }      nobody has it: the checker's answer (as /api/check; `message` is
 *                                                  always there unless status is 'free'), also max-age=30
 *   400 { error }                                  empty, or longer than maxInput (100) characters
 *   429 { error } with Retry-After (seconds)       too many lookups from this address
 *   500 { error }                                  something went wrong
 * Errors are `no-store`. PublicPod: { name, owner, status ('live' | 'setting-up' | 'not-reaching' | 'taken-down'),
 * records, claimedAt (ISO), lastScan { at, clean } | null, history [{ action, at, by }], verification [{ name, value }] }.
 *
 * CORS (both APIs): `Access-Control-Allow-Origin` only for the dashboard's PUBLIC_SITE_URL (exactly), plus
 * http://localhost:<port> when the dashboard isn't in production; `Vary: Origin`; no credentials (send none);
 * `Retry-After` is exposed; OPTIONS answers 204 for GET.
 */
import './ts-hooks.mts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
if (!values.out) {
  console.error('Usage: npm run site:content -- --out <dir>');
  process.exit(1);
}

const { buildSiteContent } = await import('../src/content/site-export.ts');

const outDir = resolvePath(values.out);
mkdirSync(outDir, { recursive: true });
for (const [name, content] of buildSiteContent()) {
  writeFileSync(resolvePath(outDir, name), content);
  console.log(`Wrote ${name}`);
}

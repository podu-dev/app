import type { ClaimTarget } from './records';

/** A host a CNAME pod can be stored with: one of the known hosts, or `other`. */
export type CnameHost = Exclude<ClaimTarget['host'], 'server'>;

/**
 * Which host a CNAME target belongs to, by its ending. Each pattern matches whole labels only: `x.netlify.app` is
 * Netlify, `netlify.app.evil.com` and `evilnetlify.app` are not. The endings are the values each host's guide tells
 * people to copy (src/content/site/guides/hosts.ts), plus the host's own project address where it is the same host.
 * Plain data and no server imports: the pod page runs it while the user types, the API runs it again on save.
 */
const RULES: readonly { host: Exclude<CnameHost, 'other'>; re: RegExp }[] = [
  // `<id>.vercel-dns-017.com` (each project has its own), `cname.vercel-dns.com` (older projects), `<project>.vercel.app`.
  { host: 'vercel', re: /(^|\.)(vercel-dns(-\d+)?\.com|vercel\.app)$/ },
  { host: 'netlify', re: /(^|\.)netlify\.app$/ },
  { host: 'ghpages', re: /(^|\.)github\.io$/ },
  { host: 'render', re: /(^|\.)onrender\.com$/ },
  { host: 'cfpages', re: /(^|\.)pages\.dev$/ },
  { host: 'railway', re: /(^|\.)up\.railway\.app$/ },
  { host: 'flyio', re: /(^|\.)fly\.dev$/ },
  { host: 'codeberg', re: /(^|\.)codeberg\.page$/ },
  { host: 'hashnode', re: /(^|\.)hashnode\.network$/ },
  // `geo.surge.world` (the guide's value); `<name>.surge.sh` is Surge's own address.
  { host: 'surge', re: /(^|\.)(surge\.world|surge\.sh)$/ },
  // The generated URL on the app's Overview page, like `<name>.<n>.azurestaticapps.net`.
  { host: 'azureswa', re: /(^|\.)azurestaticapps\.net$/ },
  // The DNS target `heroku domains` shows (`herokuapp.com` is not one, so it stays `other`).
  { host: 'heroku', re: /(^|\.)herokudns\.com$/ },
  { host: 'digitalocean', re: /(^|\.)ondigitalocean\.app$/ },
  { host: 'gitlab', re: /(^|\.)gitlab\.io$/ },
];

/** The host a CNAME target belongs to, or `other`. Case and one trailing dot don't matter. */
export function recogniseHost(target: string): CnameHost {
  const t = target.trim().toLowerCase().replace(/\.$/, '');
  return RULES.find((r) => r.re.test(t))?.host ?? 'other';
}

/**
 * The host stored on a pod for a pointing edit: `server` for A records, otherwise the host recognised from the CNAME
 * target. The host the client sends only says A or CNAME, so an old page that still sends a card id works the same.
 */
export const pointHost = (input: Pick<ClaimTarget, 'host' | 'target'>): ClaimTarget['host'] => (input.host === 'server' ? 'server' : recogniseHost(input.target));

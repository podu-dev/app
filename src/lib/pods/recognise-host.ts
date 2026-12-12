import type { ClaimTarget } from './records';

export type CnameHost = Exclude<ClaimTarget['host'], 'server'>;

const RULES: readonly { host: Exclude<CnameHost, 'other'>; re: RegExp }[] = [
  { host: 'vercel', re: /(^|\.)(vercel-dns(-\d+)?\.com|vercel\.app)$/ },
  { host: 'netlify', re: /(^|\.)netlify\.app$/ },
  { host: 'ghpages', re: /(^|\.)github\.io$/ },
  { host: 'render', re: /(^|\.)onrender\.com$/ },
  { host: 'cfpages', re: /(^|\.)pages\.dev$/ },
  { host: 'railway', re: /(^|\.)up\.railway\.app$/ },
  { host: 'flyio', re: /(^|\.)fly\.dev$/ },
  { host: 'codeberg', re: /(^|\.)codeberg\.page$/ },
  { host: 'hashnode', re: /(^|\.)hashnode\.network$/ },
  { host: 'surge', re: /(^|\.)(surge\.world|surge\.sh)$/ },
  { host: 'azureswa', re: /(^|\.)azurestaticapps\.net$/ },
  { host: 'heroku', re: /(^|\.)herokudns\.com$/ },
  { host: 'digitalocean', re: /(^|\.)ondigitalocean\.app$/ },
  { host: 'gitlab', re: /(^|\.)gitlab\.io$/ },
];

export function recogniseHost(target: string): CnameHost {
  const t = target.trim().toLowerCase().replace(/\.$/, '');
  return RULES.find((r) => r.re.test(t))?.host ?? 'other';
}

export const pointHost = (input: Pick<ClaimTarget, 'host' | 'target'>): ClaimTarget['host'] => (input.host === 'server' ? 'server' : recogniseHost(input.target));

import type { GuideSlug } from './hosts';

export const OLD_GUIDE_HASHES: Readonly<Record<string, GuideSlug>> = {
  vercel: 'vercel',
  netlify: 'netlify',
  'github-pages': 'github-pages',
  render: 'render',
  'cloudflare-pages': 'cloudflare-pages',
  server: 'own-server',
  nameservers: 'nameservers',
};

export function oldHashTarget(hash: string): string | null {
  const id = hash.replace(/^#/, '');
  return Object.hasOwn(OLD_GUIDE_HASHES, id) ? `/guides/${OLD_GUIDE_HASHES[id]}` : null;
}

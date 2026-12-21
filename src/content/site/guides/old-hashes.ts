import type { GuideSlug } from './hosts';

/**
 * The guides used to be one page with a section per host (`/guides#<id>`). Each old id maps to the guide's own page,
 * so shared links keep working. Kept apart from ./hosts so the redirect script doesn't carry the guide text.
 */
export const OLD_GUIDE_HASHES: Readonly<Record<string, GuideSlug>> = {
  vercel: 'vercel',
  netlify: 'netlify',
  'github-pages': 'github-pages',
  render: 'render',
  'cloudflare-pages': 'cloudflare-pages',
  server: 'own-server',
  nameservers: 'nameservers',
};

/** The guide URL an old `#<id>` hash should go to, or null for any other hash. */
export function oldHashTarget(hash: string): string | null {
  const id = hash.replace(/^#/, '');
  return Object.hasOwn(OLD_GUIDE_HASHES, id) ? `/guides/${OLD_GUIDE_HASHES[id]}` : null;
}

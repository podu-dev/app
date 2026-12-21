import type { GuideSlug } from '@/content/site/guides/hosts';

/** The 6 hosts on the home page ("One name, any host"). */
export type HomeHost = {
  /** The host's guide page (`/guides/<guide>`). */
  guide: GuideSlug;
  name: string;
  record: string;
  example: string;
};

export const HOSTS: readonly HomeHost[] = [
  // Vercel gives every project its own CNAME value, so the card names no fixed one.
  { guide: 'vercel', name: 'Vercel', record: 'CNAME', example: 'value Vercel shows' },
  { guide: 'netlify', name: 'Netlify', record: 'CNAME', example: 'yoursite.netlify.app' },
  { guide: 'github-pages', name: 'GitHub Pages', record: 'CNAME', example: 'username.github.io' },
  { guide: 'render', name: 'Render', record: 'CNAME', example: 'yourservice.onrender.com' },
  { guide: 'cloudflare-pages', name: 'Cloudflare Pages', record: 'CNAME', example: 'yourproject.pages.dev' },
  // 203.0.113.0/24 is the documentation range (RFC 5737), never a real server.
  { guide: 'own-server', name: 'Your own server', record: 'A', example: '203.0.113.10' },
];

import type { GuideSlug } from '@/content/site/guides/hosts';

export type HomeHost = {
  guide: GuideSlug;
  name: string;
  record: string;
  example: string;
};

export const HOSTS: readonly HomeHost[] = [
  { guide: 'vercel', name: 'Vercel', record: 'CNAME', example: 'value Vercel shows' },
  { guide: 'netlify', name: 'Netlify', record: 'CNAME', example: 'yoursite.netlify.app' },
  { guide: 'github-pages', name: 'GitHub Pages', record: 'CNAME', example: 'username.github.io' },
  { guide: 'render', name: 'Render', record: 'CNAME', example: 'yourservice.onrender.com' },
  { guide: 'cloudflare-pages', name: 'Cloudflare Pages', record: 'CNAME', example: 'yourproject.pages.dev' },
  { guide: 'own-server', name: 'Your own server', record: 'A', example: '203.0.113.10' },
];

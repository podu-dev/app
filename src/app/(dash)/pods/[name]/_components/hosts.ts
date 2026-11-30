import type { GuideSlug } from '@/content/site/guides/hosts';
import type { ClaimTarget } from '@/lib/pods/records';
import type { TxtPresetId } from '@/lib/pods/txt-presets';

export type ClaimHost = {
  id: ClaimTarget['host'];
  guide: GuideSlug;
  label: string;
  type: string;
  placeholder: string;
  targetLabel: string;
  hint: string;
  next: string;
  verify?: TxtPresetId;
};

const VERCEL_TXT = 'If Vercel asks for a TXT record on _vercel.podu.dev, add the value it shows under Verification on this page.';

export const CLAIM_HOSTS: readonly ClaimHost[] = [
  {
    id: 'vercel',
    guide: 'vercel',
    label: 'Vercel',
    type: 'CNAME',
    placeholder: 'd1d4fc829fe7bc7c.vercel-dns-017.com',
    targetLabel: 'Vercel target',
    hint: `Copy the value Vercel shows under Settings › Domains. Each project has its own; older projects use cname.vercel-dns.com. ${VERCEL_TXT}`,
    next: 'Open your project, go to Settings › Domains and add this address. Vercel issues HTTPS on its own.',
  },
  {
    id: 'netlify',
    guide: 'netlify',
    label: 'Netlify',
    type: 'CNAME',
    placeholder: 'yoursite.netlify.app',
    targetLabel: 'Your Netlify site address',
    hint: 'Your site’s .netlify.app address.',
    next: 'In Domain management, add this address as a custom domain, then provision HTTPS.',
  },
  {
    id: 'ghpages',
    guide: 'github-pages',
    label: 'GitHub Pages',
    type: 'CNAME',
    placeholder: 'username.github.io',
    targetLabel: 'Your GitHub Pages address',
    hint: 'Use username.github.io.',
    next: 'In your repo, open Settings › Pages, enter this address as the custom domain, then tick Enforce HTTPS.',
    verify: 'ghpages',
  },
  {
    id: 'render',
    guide: 'render',
    label: 'Render',
    type: 'CNAME',
    placeholder: 'yourservice.onrender.com',
    targetLabel: 'Your Render address',
    hint: 'The .onrender.com address of your service.',
    next: 'In Settings › Custom Domains, add this address and press Verify.',
  },
  {
    id: 'cfpages',
    guide: 'cloudflare-pages',
    label: 'Cloudflare Pages',
    type: 'CNAME',
    placeholder: 'yourproject.pages.dev',
    targetLabel: 'Your Pages address',
    hint: 'Your project’s .pages.dev address.',
    next: 'In Custom domains, set up this address. Pages activates it once it sees the record.',
  },
  {
    id: 'railway',
    guide: 'railway',
    label: 'Railway',
    type: 'CNAME',
    placeholder: 'g05ns7.up.railway.app',
    targetLabel: 'Your Railway CNAME value',
    hint: 'Copy the CNAME value Railway shows under Settings › Public Networking. Railway also needs its TXT record, usually _railway-verify: add it under Verification.',
    next: 'Railway checks the CNAME and the _railway-verify TXT record, then issues HTTPS. Without the TXT record the domain won’t verify.',
    verify: 'railway',
  },
  {
    id: 'flyio',
    guide: 'fly-io',
    label: 'Fly.io',
    type: 'CNAME',
    placeholder: 'target-fly-shows.example',
    targetLabel: 'Your Fly.io CNAME target',
    hint: 'Each app has its own target. Copy the one fly certs setup or the Certificates page shows.',
    next: 'Run fly certs check with this address to see when Fly has issued the certificate.',
  },
  {
    id: 'codeberg',
    guide: 'codeberg-pages',
    label: 'Codeberg Pages',
    type: 'CNAME',
    placeholder: 'codeberg.page',
    targetLabel: 'Your Codeberg Pages target',
    hint: 'Use codeberg.page. Codeberg also needs a TXT record, _git-pages-repository, with your repository’s HTTPS clone address: add it under Verification.',
    next: 'Add the Pages webhook with this address in your repository’s Settings › Webhooks. Codeberg issues HTTPS on its own.',
    verify: 'codeberg',
  },
  {
    id: 'hashnode',
    guide: 'hashnode',
    label: 'Hashnode',
    type: 'CNAME',
    placeholder: 'hashnode.network',
    targetLabel: 'Your Hashnode CNAME value',
    hint: 'Copy the CNAME value your blog’s Domain tab shows, usually hashnode.network.',
    next: 'In your blog dashboard, open the Domain tab and enter this address without https://. HTTPS follows on its own.',
  },
  {
    id: 'surge',
    guide: 'surge',
    label: 'Surge',
    type: 'CNAME',
    placeholder: 'geo.surge.world',
    targetLabel: 'Surge target',
    hint: 'Use geo.surge.world.',
    next: 'Publish your site to this address, for example surge ./dist followed by your pod address. Surge issues HTTPS on its own.',
  },
  {
    id: 'server',
    guide: 'own-server',
    label: 'Own server',
    type: 'A',
    placeholder: '203.0.113.10',
    targetLabel: "Your server's public IPv4 address",
    hint: 'One public IPv4 address, or two separated by a comma. Install a certificate yourself: .dev only works over HTTPS.',
    next: 'Add this address to your web server and get a certificate, for example with sudo certbot --nginx.',
  },
];

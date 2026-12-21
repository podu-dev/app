import type { GuideSlug } from '@/content/site/guides/hosts';
import type { HttpsProblem } from '@/lib/net/reach';
import type { ClaimTarget } from '@/lib/pods/records';
import type { TxtPresetId } from '@/lib/pods/txt-presets';

/**
 * One host the pod page's Point it section knows (the hosts of the www guides, plus `other`). The host is recognised
 * from the value typed (src/lib/pods/recognise-host.ts); its hint and guide then show under the field.
 */
export type ClaimHost = {
  id: ClaimTarget['host'];
  /** The host's guide page (`/guides/<guide>`), the same as the home page's HOSTS. None for `other`: it links to /guides. */
  guide?: GuideSlug;
  label: string;
  /** The record it creates. */
  type: 'CNAME' | 'A';
  /** An example value: what the host's guide shows (the field's placeholder for `other` and `server`). */
  placeholder: string;
  hint: string;
  /** The "Next step" text on the live panel. */
  next: string;
  /** The verification TXT preset this host asks for, if any: the TXT picker starts on it. */
  verify?: TxtPresetId;
};

/** Vercel checks its TXT value at _vercel.podu.dev, which no pod owns: the pod page adds it to the shared set. */
const VERCEL_TXT = 'If Vercel asks for a TXT record on _vercel.podu.dev, add the value it shows under Verification on this page.';

export const CLAIM_HOSTS: readonly ClaimHost[] = [
  {
    id: 'vercel',
    guide: 'vercel',
    label: 'Vercel',
    type: 'CNAME',
    // Each project has its own value; this is the example from Vercel's docs.
    placeholder: 'd1d4fc829fe7bc7c.vercel-dns-017.com',
    // A `_vercel` TXT would land on _vercel.<pod>, but Vercel checks _vercel.podu.dev: the pod page adds it to that shared set.
    hint: `Copy the value Vercel shows under Settings › Domains. Each project has its own; older projects use cname.vercel-dns.com. ${VERCEL_TXT}`,
    next: 'Open your project, go to Settings › Domains and add this address. Vercel issues HTTPS on its own.',
  },
  {
    id: 'netlify',
    guide: 'netlify',
    label: 'Netlify',
    type: 'CNAME',
    placeholder: 'yoursite.netlify.app',
    hint: 'Your site’s .netlify.app address.',
    next: 'In Domain management, add this address as a custom domain, then provision HTTPS.',
  },
  {
    id: 'ghpages',
    guide: 'github-pages',
    label: 'GitHub Pages',
    type: 'CNAME',
    placeholder: 'username.github.io',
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
    hint: 'The .onrender.com address of your service.',
    next: 'In Settings › Custom Domains, add this address and press Verify.',
  },
  {
    id: 'cfpages',
    guide: 'cloudflare-pages',
    label: 'Cloudflare Pages',
    type: 'CNAME',
    placeholder: 'yourproject.pages.dev',
    hint: 'Your project’s .pages.dev address.',
    next: 'In Custom domains, set up this address. Pages activates it once it sees the record.',
  },
  {
    id: 'railway',
    guide: 'railway',
    label: 'Railway',
    type: 'CNAME',
    placeholder: 'g05ns7.up.railway.app',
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
    hint: 'Each app has its own target. Copy the one fly certs setup or the Certificates page shows.',
    next: 'Run fly certs check with this address to see when Fly has issued the certificate.',
  },
  {
    id: 'codeberg',
    guide: 'codeberg-pages',
    label: 'Codeberg Pages',
    type: 'CNAME',
    placeholder: 'codeberg.page',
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
    hint: 'Copy the CNAME value your blog’s Domain tab shows, usually hashnode.network.',
    next: 'In your blog dashboard, open the Domain tab and enter this address without https://. HTTPS follows on its own.',
  },
  {
    id: 'surge',
    guide: 'surge',
    label: 'Surge',
    type: 'CNAME',
    placeholder: 'geo.surge.world',
    hint: 'Use geo.surge.world.',
    next: 'Publish your site to this address, for example surge ./dist followed by your pod address. Surge issues HTTPS on its own.',
  },
  {
    id: 'azureswa',
    guide: 'azure-static-web-apps',
    label: 'Azure Static Web Apps',
    type: 'CNAME',
    placeholder: 'yourapp.azurestaticapps.net',
    hint: 'Copy the generated URL from your static web app’s Overview page, without https://. It ends in .azurestaticapps.net.',
    next: 'In Settings › Custom domains, choose + Add, then Custom domain on other DNS. Enter this address and choose CNAME. HTTPS follows on its own.',
  },
  {
    id: 'heroku',
    guide: 'heroku',
    label: 'Heroku',
    type: 'CNAME',
    placeholder: 'target-heroku-shows.herokudns.com',
    hint: 'Run heroku domains:add with this address, then copy the DNS target heroku domains shows. It ends in .herokudns.com, not .herokuapp.com.',
    next: 'Run heroku certs:auto:enable for your app. Heroku takes 45 to 60 minutes to issue the certificate.',
  },
  {
    id: 'digitalocean',
    guide: 'digitalocean',
    label: 'DigitalOcean App Platform',
    type: 'CNAME',
    placeholder: 'yourapp.ondigitalocean.app',
    hint: 'Copy the CNAME alias App Platform shows under Networking › Domains. It ends in ondigitalocean.app.',
    next: 'In your app’s Networking tab, add this address under Domains and choose You manage your domain. App Platform sets up HTTPS once the domain checks out.',
  },
  {
    id: 'gitlab',
    guide: 'gitlab-pages',
    label: 'GitLab Pages',
    type: 'CNAME',
    placeholder: 'namespace.gitlab.io',
    hint: 'Use namespace.gitlab.io, with your user or group name and no path. GitLab also needs a TXT record, _gitlab-pages-verification-code: add it under Verification.',
    next: 'In Deploy › Pages, add this address and keep the verification TXT record. Then turn on Let’s Encrypt for the domain.',
    verify: 'gitlab',
  },
  {
    id: 'other',
    label: 'Other host',
    type: 'CNAME',
    placeholder: 'yourapp.example.com',
    hint: 'Add this pod as a custom domain at your host first, then paste the address it gives you for a CNAME.',
    next: 'Add this address as a custom domain at your host. Your host provides the certificate.',
  },
  {
    id: 'server',
    guide: 'own-server',
    label: 'Own server',
    type: 'A',
    // 203.0.113.0/24 is the documentation range (RFC 5737), never a real server.
    placeholder: '203.0.113.10',
    hint: 'One public IPv4 address, or two separated by a comma. Install a certificate yourself: .dev only works over HTTPS.',
    next: 'Add this address to your web server and get a certificate, for example with sudo certbot --nginx.',
  },
];

/** Check now: why HTTPS failed, one plain sentence per reason (src/lib/net/reach.ts). */
export const HTTPS_PROBLEM_TEXT: Record<HttpsProblem, string> = {
  'name-mismatch': 'The HTTPS certificate is for another name. Usually your host hasn’t added this address yet.',
  expired: 'The HTTPS certificate has expired. Your host needs to renew it.',
  untrusted: 'There’s no valid HTTPS certificate for this address yet.',
  timeout: 'HTTPS took too long to answer.',
  refused: 'Nothing answers for HTTPS on port 443.',
  other: 'HTTPS didn’t work, and we couldn’t tell why.',
};

/** Said while the certificate is still missing or for another name, within this long of pointing the pod. */
export const HTTPS_SETTLING = 'Your host may need a few minutes to set up HTTPS.';
export const HTTPS_SETTLING_MS = 30 * 60_000;

const hostNext = (id: ClaimHost['id']): string => CLAIM_HOSTS.find((h) => h.id === id)!.next;

/**
 * Check now: the next step at the host for each HTTPS reason it can help with. Every host has a row, so the pod page
 * and the guides (src/content/site/guides/hosts.ts, whose menu names these use) say the same thing. Where the Point it
 * "Next step" already says what to do, it is reused as is.
 */
export const HTTPS_STEPS: Record<ClaimHost['id'], Partial<Record<HttpsProblem, string>>> = {
  vercel: { 'name-mismatch': hostNext('vercel'), untrusted: 'Vercel issues the certificate once the domain shows as valid in Settings › Domains.' },
  netlify: { 'name-mismatch': hostNext('netlify'), untrusted: 'Check the certificate under Domain management › HTTPS.' },
  ghpages: {
    'name-mismatch': hostNext('ghpages'),
    untrusted: 'GitHub can take up to 24 hours to issue the certificate. Then tick Enforce HTTPS in Settings › Pages.',
  },
  render: { 'name-mismatch': hostNext('render'), untrusted: 'Render issues the certificate after you press Verify in Settings › Custom Domains.' },
  cfpages: { 'name-mismatch': hostNext('cfpages'), untrusted: 'HTTPS works once Pages shows the domain as active under Custom domains.' },
  railway: {
    'name-mismatch': 'In Settings › Public Networking, choose Custom Domain and enter this address. Railway also needs the _railway-verify TXT record.',
    untrusted: hostNext('railway'),
  },
  flyio: { 'name-mismatch': 'Run fly certs add with this address, or add it under your app › Certificates.', untrusted: hostNext('flyio') },
  codeberg: {
    'name-mismatch': hostNext('codeberg'),
    untrusted: 'Check the _git-pages-repository TXT record under Verification: its value must be your repository’s HTTPS clone address ending in .git.',
  },
  hashnode: { 'name-mismatch': hostNext('hashnode'), untrusted: 'Hashnode issues the certificate once it sees the record.' },
  surge: { 'name-mismatch': hostNext('surge'), untrusted: hostNext('surge') },
  azureswa: {
    'name-mismatch': hostNext('azureswa'),
    untrusted: 'Static Web Apps creates the certificate once the domain validates under Settings › Custom domains.',
  },
  heroku: {
    'name-mismatch': 'Run heroku domains:add with this address, then point the pod at the .herokudns.com target heroku domains shows.',
    untrusted: 'Run heroku certs:auto to check. Heroku issues the certificate 45 to 60 minutes after heroku certs:auto:enable.',
  },
  digitalocean: {
    'name-mismatch': hostNext('digitalocean'),
    untrusted: 'DNS changes can take up to 72 hours to reach App Platform. HTTPS follows once the domain checks out.',
  },
  gitlab: {
    'name-mismatch': 'In Deploy › Pages, add this address and check that its verification TXT record is in place under Verification.',
    untrusted: 'In Deploy › Pages, edit the domain and turn on Automatic certificate management using Let’s Encrypt. It can take up to an hour.',
  },
  other: { 'name-mismatch': hostNext('other'), untrusted: hostNext('other') },
  server: {
    'name-mismatch': hostNext('server'),
    untrusted: hostNext('server'),
    expired: 'Renew the certificate on your server.',
    refused: 'Check that ports 80 and 443 are open on the server’s firewall.',
    timeout: 'Check that ports 80 and 443 are open on the server’s firewall.',
  },
};

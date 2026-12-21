import { CONTACTS } from '@/content/policies/contacts';
import { SHARED_TXT_TTL_DAYS } from '@/lib/pods/shared-presets';
import { RESERVE_DAYS } from '@/lib/pods/constants';

/**
 * Every public guide: one static page each at `/guides/<slug>`, listed as cards on `/guides`.
 *
 * Text conventions (parsed by ./rich-text.ts, rendered by the static site): `backticks` render as code, `alice.podu.dev` renders as a pod address,
 * and `[text](/path)` links to another Podu page (never in a summary: a card is already one link). Example values are documentation-safe: IPv4 only from 203.0.113.0/24 (RFC 5737), never a real server.
 *
 * Every host instruction was checked against the host's own documentation on 2026-11-19 (later guides give their own
 * date). The source URLs sit in a comment above each guide and are never rendered.
 */

export type GuideGroup = 'hosting' | 'verification' | 'email' | 'advanced';

export const GUIDE_GROUPS: readonly { id: GuideGroup; title: string; intro: string }[] = [
  { id: 'hosting', title: 'Hosting', intro: 'Point your pod at the place your site or app runs.' },
  { id: 'verification', title: 'Verification', intro: 'Prove to a service that the pod is yours, with a TXT record or a file.' },
  { id: 'email', title: 'Email', intro: 'Mail at your pod. Email (MX) records are added on request, checked by a person.' },
  { id: 'advanced', title: 'Advanced', intro: 'Run the DNS for your pod yourself. On request, checked by a person.' },
];

export type GuideSlug =
  | 'vercel'
  | 'netlify'
  | 'github-pages'
  | 'render'
  | 'cloudflare-pages'
  | 'railway'
  | 'fly-io'
  | 'codeberg-pages'
  | 'hashnode'
  | 'surge'
  | 'azure-static-web-apps'
  | 'heroku'
  | 'digitalocean'
  | 'gitlab-pages'
  | 'replit'
  | 'own-server'
  | 'homelab'
  | 'google-search-console'
  | 'search-console-domain'
  | 'bluesky'
  | 'discord'
  | 'github-org-domain'
  | 'improvmx'
  | 'zoho-mail'
  | 'nameservers';

/**
 * One record line in a guide's code block. `name` is `@` for the pod name itself, a single `_label` for a TXT record
 * under it (`_dmarc` included), or `<selector>._domainkey` for a DKIM key. `optional` records are shown after a
 * comment line.
 */
export type GuideRecord = {
  name: '@' | `_${string}` | `${string}._domainkey`;
  type: 'CNAME' | 'A' | 'TXT' | 'MX' | 'NS';
  value: string;
  optional?: boolean;
};

export type Guide = {
  slug: GuideSlug;
  /** Short name on cards, e.g. `Vercel`. */
  label: string;
  group: GuideGroup;
  /** The page's h1 and title. */
  title: string;
  /** One or two sentences on the card and in the page description. */
  summary: string;
  /** The lead paragraph on the page. */
  intro: string;
  /** What to do at the host or service before (or while) the pod is set up. */
  setup: readonly string[];
  /** What to do in Podu. The record block follows these steps. */
  podu: readonly string[];
  records: readonly GuideRecord[];
  /** True when the guide adds no record of its own: `records` only shows an example of what the pod already has. */
  exampleRecordsOnly?: boolean;
  https: string;
  /** The "it doesn't work" checklist: 2 to 4 items. */
  troubleshooting: readonly string[];
};

const SUPPORT = CONTACTS.support;

/**
 * A claim takes only the name; the pod is pointed afterwards in the Point it section of its page, which asks for the
 * record type (CNAME or A) and one value. Podu tells the host from a CNAME value.
 */
const point = (type: 'CNAME' | 'A', what: string) => `Claim the pod, then open it in My Pods. Under Point it, choose ${type} and ${what}.`;

/**
 * How to add a TXT record: pick what it is for, and Podu sets the name. `preset` is the title in the
 * "What is it for?" picker (TXT_PRESETS in src/lib/pods/txt-presets.ts; tests/content/guides.test.ts checks it).
 */
export const addTxt = (preset: string) =>
  `Open the pod in My Pods. Under Verification, choose Add a verification record, pick ${preset} and paste the value. Podu sets the name for you.`;

/** The note every request carries: it helps the person who checks it, it is not a test. */
const REQUEST_NOTE = 'add a short note for the person who checks it, like what you will use it for';

/** Email authentication records are added in the pod page's Email section once MX is approved. */
const EMAIL_AUTH_PANEL = 'Once email is approved, open the pod in My Pods and, under Email, choose Add SPF, DMARC and DKIM.';

/** How to ask for email (MX) records: the pod page's Email section. */
const REQUEST_MX = 'Open the pod in My Pods and, under Email, choose Request email (MX).';

export const GUIDES: readonly Guide[] = [
  // Source: https://vercel.com/docs/domains/working-with-domains/add-a-domain
  {
    slug: 'vercel',
    label: 'Vercel',
    group: 'hosting',
    title: 'Point your pod at Vercel',
    summary: 'A CNAME to the value Vercel shows for your project. HTTPS is automatic.',
    intro:
      'Give your Vercel project a free custom domain like alice.podu.dev instead of its `.vercel.app` address. Add the domain in Vercel first so it can show you the right value, then point your pod at it.',
    setup: [
      'Open your project and go to Settings › Domains. Choose Add Existing and enter alice.podu.dev.',
      'Vercel shows a CNAME value. Each project has its own, like `d1d4fc829fe7bc7c.vercel-dns-017.com`. Copy the value Vercel shows you.',
    ],
    podu: [`${point('CNAME', 'paste the value')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'd1d4fc829fe7bc7c.vercel-dns-017.com' }],
    https: 'Automatic. Vercel issues the certificate once the domain shows as valid.',
    troubleshooting: [
      'Invalid configuration: compare the record with the value in Settings › Domains of this project, not another one.',
      `Vercel asks for a TXT record on \`_vercel.podu.dev\`: open the pod in My Pods and, under Verification, tick “Vercel asks for a TXT record on _vercel.podu.dev” and paste the value Vercel shows. It must name your pod, like \`vc-domain-verify=alice.podu.dev,…\`. We keep it for ${SHARED_TXT_TTL_DAYS} days, long enough for Vercel to check it.`,
      'Your plan limits how many domains a project can have.',
    ],
  },
  // Sources: https://docs.netlify.com/manage/domains/configure-domains/configure-external-dns/
  //          https://docs.netlify.com/manage/domains/secure-domains-with-https/https-ssl/
  {
    slug: 'netlify',
    label: 'Netlify',
    group: 'hosting',
    title: 'Point your pod at Netlify',
    summary: 'A CNAME to your site’s `.netlify.app` address. HTTPS is automatic.',
    intro: 'Netlify serves your pod as soon as the CNAME points at your site.',
    setup: [
      'Open Domain management › Production domains and add alice.podu.dev.',
      'Select Pending DNS verification next to it to see the exact record Netlify expects.',
    ],
    podu: [`${point('CNAME', 'use your site’s `.netlify.app` address')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'yoursite.netlify.app' }],
    https: 'Automatic. Netlify issues the certificate once DNS resolves; check its status under Domain management › HTTPS.',
    troubleshooting: [
      'The target must be your own site’s `.netlify.app` address.',
      'Changes can take up to 24 hours to show at Netlify.',
      'Certificate still pending: check that `dig CNAME alice.podu.dev` shows your site.',
      `Netlify asks for a verification record we can’t create: write to ${SUPPORT} with your pod name and what Netlify shows.`,
    ],
  },
  // Sources: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site
  //          https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages
  {
    slug: 'github-pages',
    label: 'GitHub Pages',
    group: 'hosting',
    title: 'Point your pod at GitHub Pages',
    summary: 'A CNAME to `username.github.io`, with an optional TXT record to verify the domain.',
    intro: 'GitHub Pages needs the custom domain set in your repo and a CNAME pointing at your Pages address.',
    setup: [
      'In your repo, open Settings › Pages, enter alice.podu.dev under Custom domain and save.',
      'Optional, protects against takeover: in your profile Settings › Pages, choose Add a domain. GitHub shows a TXT record named like `_github-pages-challenge-alice`.',
    ],
    podu: [
      point('CNAME', 'use `username.github.io`, without the repository name'),
      `If you started verification, add the TXT record too. ${addTxt('GitHub Pages')} The name ends in the username of the GitHub account linked to your Podu account, so verify with that account. If you only sign in with GitLab, link a GitHub account first by signing in with GitHub using the same verified email address. We create:`,
    ],
    records: [
      { name: '@', type: 'CNAME', value: 'alice.github.io' },
      { name: '_github-pages-challenge-alice', type: 'TXT', value: 'abc123example', optional: true },
    ],
    https: 'Tick Enforce HTTPS in Settings › Pages. It can take up to 24 hours before the option is available.',
    troubleshooting: [
      'The CNAME points at `alice.github.io/repo`: drop the repository part.',
      'Enforce HTTPS is greyed out: wait for GitHub to issue the certificate.',
      'The custom domain field is empty after a deploy from a workflow: set it again in Settings › Pages.',
    ],
  },
  // Sources: https://render.com/docs/custom-domains ; https://render.com/docs/free
  {
    slug: 'render',
    label: 'Render',
    group: 'hosting',
    title: 'Point your pod at Render',
    summary: 'A CNAME to your service’s `.onrender.com` address. HTTPS is automatic.',
    intro: 'Render verifies the domain and issues a certificate once your pod points at the service.',
    setup: ['Open your service, go to Settings › Custom Domains, choose Add Custom Domain, enter alice.podu.dev and save.'],
    podu: [
      `${point('CNAME', 'use the service’s `.onrender.com` address')} We create this record:`,
      'Once the pod is live, press Verify in Render.',
    ],
    records: [{ name: '@', type: 'CNAME', value: 'yourservice.onrender.com' }],
    https: 'Automatic after Verify. Render redirects HTTP to HTTPS.',
    troubleshooting: [
      'Verify fails: the record may not have reached Render yet. Try again in a few minutes.',
      'A 502 error right after Verify: routing is still updating, wait a little.',
      'Your workspace plan limits how many custom domains you can add.',
    ],
  },
  // Source: https://developers.cloudflare.com/pages/configuration/custom-domains/
  {
    slug: 'cloudflare-pages',
    label: 'Cloudflare Pages',
    group: 'hosting',
    title: 'Point your pod at Cloudflare Pages',
    summary: 'A CNAME to your project’s `.pages.dev` address. Add the domain in Pages first.',
    intro: 'Add the domain in your Pages project before pointing your pod at it, or the pod won’t resolve.',
    setup: ['Open Workers & Pages › your project › Custom domains › Set up a domain, enter alice.podu.dev and continue.'],
    podu: [`${point('CNAME', 'use the project’s `.pages.dev` address')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'yourproject.pages.dev' }],
    https: 'Automatic once Pages shows the domain as active.',
    troubleshooting: [
      'Error 522: the domain wasn’t added in Pages before the record. Add it there now.',
      'You pointed the pod elsewhere and back: the domain goes inactive. Activate it again in Pages.',
    ],
  },
  // Sources: https://docs.railway.com/networking/domains/working-with-domains
  //          https://station.railway.com/questions/the-txt-verification-is-stuck-with-a-yel-070fabda (TXT name)
  {
    slug: 'railway',
    label: 'Railway',
    group: 'hosting',
    title: 'Point your pod at Railway',
    summary: 'A CNAME to your `.up.railway.app` address plus a TXT record Railway needs. HTTPS is automatic.',
    intro: 'Railway needs two records: the CNAME and a TXT record. With only the CNAME, the domain won’t verify.',
    setup: [
      'Open your service, go to Settings › Public Networking and choose Custom Domain. Enter alice.podu.dev.',
      'Railway shows a CNAME value and a TXT record, usually named `_railway-verify`. Use the copy buttons for both.',
    ],
    podu: [point('CNAME', 'paste the CNAME value'), addTxt('Railway'), 'Together they look like this:'],
    records: [
      { name: '@', type: 'CNAME', value: 'g05ns7.up.railway.app' },
      { name: '_railway-verify', type: 'TXT', value: 'railway-verify=abc123example' },
    ],
    https: 'Automatic, usually within an hour of the domain verifying.',
    troubleshooting: [
      'A 404 page: the TXT record is missing or mistyped. Copy it again with the copy button.',
      'The TXT value got cut short when pasting.',
      'Still pending while `dig` shows both records: remove the domain in Railway and add it again.',
      'The Trial plan allows one custom domain.',
    ],
  },
  // Source: https://docs.fly.io/networking/custom-domain
  {
    slug: 'fly-io',
    label: 'Fly.io',
    group: 'hosting',
    title: 'Point your pod at Fly.io',
    summary: 'A CNAME to the target Fly shows for your app. HTTPS is automatic.',
    intro: 'Each Fly app has its own CNAME target. Ask Fly for it, then point your pod at it.',
    setup: [
      'Run `fly certs add alice.podu.dev`, then `fly certs setup alice.podu.dev`. Or use the dashboard: your app › Certificates.',
      'Copy the CNAME target Fly shows. Use exactly that value.',
    ],
    podu: [`${point('CNAME', 'paste that target')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'target-fly-shows.example' }],
    https: 'Automatic. Fly issues the certificate once the record resolves.',
    troubleshooting: [
      'Run `fly certs check alice.podu.dev` to see what Fly is waiting for.',
      'On a pod with A records, Fly also needs a TXT record named `_fly-ownership` with the value it shows, or follow Fly’s own instructions. Add it under Verification: pick Fly.io. See [the HTTPS guide](/guides/https).',
      'Fly can’t use an `_acme-challenge` CNAME on a pod. Use the CNAME or the `_fly-ownership` TXT record instead.',
    ],
  },
  // Source: https://docs.codeberg.org/codeberg-pages/using-custom-domain/
  {
    slug: 'codeberg-pages',
    label: 'Codeberg Pages',
    group: 'hosting',
    title: 'Point your pod at Codeberg Pages',
    summary: 'A CNAME to `codeberg.page` plus a TXT record naming your repository. HTTPS is automatic.',
    intro: 'Codeberg Pages needs a CNAME and a TXT record that says which repository may publish to your pod.',
    setup: [
      'In your repository, open Settings › Webhooks and add the Pages webhook with alice.podu.dev as the site address.',
      'Note your repository’s HTTPS clone address, ending in `.git`.',
    ],
    podu: [point('CNAME', 'use `codeberg.page` as the target'), addTxt('Codeberg Pages'), 'Together they look like this:'],
    records: [
      { name: '@', type: 'CNAME', value: 'codeberg.page' },
      { name: '_git-pages-repository', type: 'TXT', value: 'https://codeberg.org/alice/pages.git' },
    ],
    https: 'Automatic.',
    troubleshooting: [
      'The TXT value must be the HTTPS clone address ending in `.git`.',
      'Each pod needs its own webhook.',
      'Podu names the TXT record `_git-pages-repository`, the name this way of publishing uses.',
    ],
  },
  // Sources: https://docs.hashnode.com/help-center/blog-domain (unreachable on 2026-11-19; read from search snippets)
  //          https://docs.is-a.dev/guides/hashnode.md
  {
    slug: 'hashnode',
    label: 'Hashnode',
    group: 'hosting',
    title: 'Point your pod at Hashnode',
    summary: 'A CNAME to the value your Hashnode dashboard shows. HTTPS is automatic.',
    intro: 'Put your Hashnode blog on your pod with one CNAME record.',
    setup: [
      'In your blog dashboard, open the Domain tab and enter alice.podu.dev, without `https://`. Save it.',
      'Copy the CNAME value the dashboard shows, usually `hashnode.network`.',
    ],
    podu: [`${point('CNAME', 'paste that value')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'hashnode.network' }],
    https: 'Automatic once Hashnode sees the record.',
    troubleshooting: [
      'You entered the domain with `https://` or `www`: enter just alice.podu.dev.',
      'It can take up to 48 hours to show at Hashnode.',
    ],
  },
  // Source: https://surge.sh/docs/platform/custom-domains
  {
    slug: 'surge',
    label: 'Surge',
    group: 'hosting',
    title: 'Point your pod at Surge',
    summary: 'A CNAME to `geo.surge.world`, then publish to your pod name. HTTPS is automatic.',
    intro: 'Surge publishes a folder straight to your pod name from the command line.',
    setup: ['Publish your site to the pod name: `surge ./dist alice.podu.dev`. Surge saves it in a `CNAME` file for next time.'],
    podu: [`${point('CNAME', 'use `geo.surge.world`')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'geo.surge.world' }],
    https: 'Automatic. Surge issues a free certificate.',
    troubleshooting: [
      'You published to a different name than your pod.',
      'The pod still points somewhere else: the name must point only at Surge.',
    ],
  },
  // Source: https://learn.microsoft.com/en-us/azure/static-web-apps/custom-domain-external (checked 2026-12-11)
  //   CNAME to the generated *.azurestaticapps.net host from the Overview page; Settings › Custom domains › + Add › Custom
  //   domain on other DNS, then Hostname record type CNAME on Validate + add. A subdomain validates by its CNAME, no TXT.
  //   Free certificates are created automatically; DNS changes may take several days.
  {
    slug: 'azure-static-web-apps',
    label: 'Azure Static Web Apps',
    group: 'hosting',
    title: 'Point your pod at Azure Static Web Apps',
    summary: 'A CNAME to your app’s `.azurestaticapps.net` address. HTTPS is automatic.',
    intro: 'Azure Static Web Apps checks your pod through its CNAME record, so you don’t need a TXT record.',
    setup: [
      'In the Azure portal, open your static web app. On the Overview page, copy its generated URL. It ends in `.azurestaticapps.net`.',
      'Go to Settings › Custom domains, choose + Add, then Custom domain on other DNS. Enter alice.podu.dev and choose Next.',
    ],
    podu: [
      `${point('CNAME', 'paste that address without `https://`')} We create this record:`,
      'Back in the portal, under Validate + add, choose CNAME as the Hostname record type and select Add.',
    ],
    records: [{ name: '@', type: 'CNAME', value: 'yourapp.azurestaticapps.net' }],
    https: 'Automatic. Static Web Apps creates a free certificate for the domain.',
    troubleshooting: [
      'Use the generated URL from the Overview page, without `https://` and without a path.',
      'DNS changes can take a while to reach the portal, sometimes several days. Check that `dig CNAME alice.podu.dev` shows your app.',
    ],
  },
  // Sources: https://devcenter.heroku.com/articles/custom-domains
  //          https://devcenter.heroku.com/articles/automated-certificate-management (checked 2026-12-11)
  //   Only verified accounts can add domains. `heroku domains` shows the DNS target `<words>.herokudns.com` (not
  //   herokuapp.com); no TXT. ACM: `heroku certs:auto:enable`, `heroku certs:auto` to check, 45 to 60 minutes until
  //   "Cert Issued", once DNS points at the target.
  {
    slug: 'heroku',
    label: 'Heroku',
    group: 'hosting',
    title: 'Point your pod at Heroku',
    summary: 'A CNAME to the `.herokudns.com` target Heroku shows for your domain. HTTPS through Automated Certificate Management.',
    intro: 'Heroku gives each custom domain its own DNS target. Add the domain to your app first, then point your pod at that target.',
    setup: [
      'Heroku only lets a verified account add domains. Verify your account first if you haven’t yet.',
      'Run `heroku domains:add alice.podu.dev -a yourapp`, with your app’s name.',
      'Run `heroku domains -a yourapp` and copy the DNS target next to alice.podu.dev. It ends in `.herokudns.com`.',
    ],
    podu: [`${point('CNAME', 'paste that DNS target')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'target-heroku-shows.herokudns.com' }],
    https:
      'Once the pod points at the target, run `heroku certs:auto:enable` for your app. The certificate takes 45 to 60 minutes. `heroku certs:auto` shows Cert Issued when it is ready.',
    troubleshooting: [
      'The pod points at your `.herokuapp.com` address: use the `.herokudns.com` target from `heroku domains` instead.',
      'Each domain gets its own target. Copy the one next to alice.podu.dev.',
      'No certificate yet: run `heroku certs:auto` to see the status. Heroku only issues it after the pod points at the target.',
    ],
  },
  // Source: https://docs.digitalocean.com/products/app-platform/how-to/manage-domains/ (checked 2026-12-11)
  //   Networking tab › Domains › Add domain, "You manage your domain", copy the CNAME alias ending in ondigitalocean.app.
  //   A TXT record is only for names with a `*`, which pods never have. Up to 72 hours. The page says nothing specific
  //   about certificates, so the guide only says HTTPS follows once the domain is active.
  {
    slug: 'digitalocean',
    label: 'DigitalOcean App Platform',
    group: 'hosting',
    title: 'Point your pod at DigitalOcean App Platform',
    summary: 'A CNAME to the alias App Platform shows, ending in `ondigitalocean.app`.',
    intro: 'App Platform gives your custom domain a CNAME alias. Add the domain in your app, then point your pod at that alias.',
    setup: [
      'Open Apps, then your app, then its Networking tab. Under Domains, choose Add domain and enter alice.podu.dev in the Domain field.',
      'Choose You manage your domain. Copy the CNAME alias it shows, ending in `ondigitalocean.app`, then choose Add domain.',
    ],
    podu: [`${point('CNAME', 'paste the alias')} We create this record:`],
    records: [{ name: '@', type: 'CNAME', value: 'yourapp.ondigitalocean.app' }],
    https: 'App Platform sets up HTTPS once the domain checks out.',
    troubleshooting: [
      'DNS changes can take up to 72 hours to reach App Platform.',
      'Use the alias App Platform shows for this app, not another app’s address.',
    ],
  },
  // Sources: https://docs.gitlab.com/user/project/pages/custom_domains_ssl_tls_certification/
  //          https://docs.gitlab.com/user/project/pages/custom_domains_ssl_tls_certification/lets_encrypt_integration/
  //          (checked 2026-12-11)
  //   Deploy › Pages › Add domain › Create new domain. CNAME to `<namespace>.gitlab.io` (no path). TXT on
  //   `_gitlab-pages-verification-code.<domain>` = `gitlab-pages-verification-code=<code>`, kept (checked again from time
  //   to time); Retry verification under Verification status. Let's Encrypt: edit the domain, turn on "Automatic
  //   certificate management using Let's Encrypt", Save changes; up to an hour; renewed automatically.
  {
    slug: 'gitlab-pages',
    label: 'GitLab Pages',
    group: 'hosting',
    title: 'Point your pod at GitLab Pages',
    summary: 'A CNAME to `namespace.gitlab.io` plus a TXT record that verifies the domain. HTTPS through Let’s Encrypt.',
    intro: 'GitLab Pages needs two records: a CNAME to your Pages address and a TXT record GitLab uses to verify the domain.',
    setup: [
      'In your project, open Deploy › Pages and choose Add domain. Enter alice.podu.dev in the Domain field and choose Create new domain.',
      'GitLab shows a verification value that starts with `gitlab-pages-verification-code=`. Copy it.',
    ],
    podu: [
      point('CNAME', 'use `namespace.gitlab.io`, with your user or group name and no path'),
      addTxt('GitLab Pages'),
      'Together they look like this:',
    ],
    records: [
      { name: '@', type: 'CNAME', value: 'alice.gitlab.io' },
      { name: '_gitlab-pages-verification-code', type: 'TXT', value: 'gitlab-pages-verification-code=abc123example' },
    ],
    https:
      'In Deploy › Pages, edit the domain, turn on Automatic certificate management using Let’s Encrypt and save. It can take up to an hour. GitLab renews the certificate on its own.',
    troubleshooting: [
      'Still unverified: in Deploy › Pages, edit the domain and choose Retry verification under Verification status.',
      'Keep the TXT record for as long as you use the domain. GitLab checks it again from time to time.',
      'The CNAME points at `namespace.gitlab.io/project`: drop the path.',
    ],
  },
  // Source: https://docs.replit.com/cloud-services/deployments/custom-domains
  //   A + `replit-verify=` TXT on the same hostname; the TXT must stay for the domain's lifetime (renewals fail
  //   without it); keep only one A record. Replit issues Let's Encrypt certificates.
  {
    slug: 'replit',
    label: 'Replit',
    group: 'hosting',
    title: 'Point your pod at Replit',
    summary: 'One A record and a `replit-verify` TXT record on the pod name, so the pod uses A records. HTTPS is automatic.',
    intro:
      'Replit needs an A record and a TXT record on the same name. Both sit on the pod name itself, so the pod points at Replit with an A record, not a CNAME.',
    setup: [
      'In your Replit app, open Tools › Domains and choose Use a domain you already own. Enter alice.podu.dev. If Replit offers to set up DNS for you, choose to add the records yourself.',
      'Replit shows an A record and a TXT record that starts with `replit-verify=`. Copy both values.',
    ],
    podu: [
      point('A', 'enter the one address Replit shows'),
      `Then add the \`replit-verify=\` value. ${addTxt('Replit')} It sits on the pod name itself (TXT on the pod name), which needs A records. We create:`,
    ],
    records: [
      { name: '@', type: 'A', value: '203.0.113.20' },
      { name: '@', type: 'TXT', value: 'replit-verify=abc123example' },
    ],
    https: 'Automatic. Replit issues the certificate once it sees both records.',
    troubleshooting: [
      'Keep only one A record on the pod, the one pointing at Replit. A second address makes verification fail.',
      'Keep the TXT record for as long as you use the domain. Without it, the next certificate renewal fails.',
      'Your pod uses a CNAME: TXT on the pod name needs A records. Under Point it, choose Change where it points and switch to A first.',
      'A certificate error about too many certificates: see [the HTTPS guide](/guides/https).',
    ],
  },
  // No host docs: a generic A record. HTTPS by Let's Encrypt (Certbot).
  {
    slug: 'own-server',
    label: 'Your own server',
    group: 'hosting',
    title: 'Point your pod at your own server',
    summary: 'One or two A records to your server’s public IPv4 address. You install HTTPS.',
    intro: 'Point your pod at a public IPv4 address, then serve it over HTTPS with a free Let’s Encrypt certificate.',
    setup: [
      'Add alice.podu.dev as a server name in nginx, Caddy or Apache.',
      'Note your server’s public IPv4 address. Private ranges are refused.',
    ],
    podu: [`${point('A', 'enter the address (or two, separated by a comma)')} We create:`],
    records: [{ name: '@', type: 'A', value: '203.0.113.10' }],
    https: 'You install it. Once the pod is live, request a certificate, for example `sudo certbot --nginx -d alice.podu.dev`.',
    troubleshooting: [
      '`.dev` only loads over HTTPS. Plain `http://` links won’t open at all.',
      'Check that ports 80 and 443 are open on the server’s firewall.',
      'Podu supports IPv4 only. Use an A record, not an IPv6 address.',
      'Port 80 closed? Get the certificate through DNS instead: see [the HTTPS guide](/guides/https).',
    ],
  },
  // No host docs: a server at home behind a router. HTTPS sources: https://caddyserver.com/docs/automatic-https
  //          https://letsencrypt.org/docs/challenge-types/ (HTTP-01 needs port 80)
  {
    slug: 'homelab',
    label: 'Homelab',
    group: 'hosting',
    title: 'Point your pod at your homelab',
    summary: 'An A record to your home’s public IPv4 address, with ports 80 and 443 forwarded to your server.',
    intro:
      'Give a home server, Raspberry Pi or NAS a free address like alice.podu.dev. Your router passes web traffic to the server, and the server gets its own HTTPS certificate.',
    setup: [
      'Find your home’s public IPv4 address on your router’s status page. It is often called WAN or Internet address.',
      'In the router, forward TCP ports 80 and 443 to the server on your network.',
      'Run a web server that handles HTTPS. Caddy gets a certificate by itself once alice.podu.dev is in its config. With nginx, use Certbot.',
      'Automatic updates: once the pod points at your home, open Point it, turn on Automatic IP updates and copy the token. In your router’s DDNS settings choose DynDNS2 (sometimes called Custom), server `dash.podu.dev`, user name `alice`, the token as password and hostname alice.podu.dev. No DDNS setting? Run `curl -H "Authorization: Bearer TOKEN" "https://dash.podu.dev/api/ddns"` every 5 minutes. The update URL must use HTTPS, so the token is never sent in plain text.',
    ],
    podu: [`${point('A', 'enter your home’s public address')} We create:`],
    records: [{ name: '@', type: 'A', value: '203.0.113.10' }],
    https:
      'Your server gets it. Caddy does this on its own; with nginx run `sudo certbot --nginx -d alice.podu.dev`. Port 80 must reach the server for that check.',
    troubleshooting: [
      'The WAN address on your router is different from the one websites see? Your provider shares one address between many homes (CGNAT), so forwarded ports never reach you. Ask the provider for a public IPv4 address, or run the site on a small cloud server.',
      'Home addresses change from time to time. Turn on automatic updates (see above), or enter the new address under Point it.',
      'Some home providers block port 80. Get the certificate through DNS instead: see [the HTTPS guide](/guides/https).',
      'It works from outside but not from home? Some routers can’t reach their own public address from inside. Test from a phone on mobile data.',
    ],
  },
  // Source: https://support.google.com/webmasters/answer/9008080
  {
    slug: 'google-search-console',
    label: 'Google Search Console',
    group: 'verification',
    title: 'Verify your pod in Google Search Console',
    summary: 'Use a URL-prefix property and verify with an HTML file or meta tag. Works on any pod, no extra record.',
    intro:
      'Search Console can verify your pod without any DNS change. Choose a URL-prefix property and put Google’s file or tag on your site.',
    setup: [
      'In Search Console, add a property and choose URL prefix. Enter `https://alice.podu.dev/`.',
      'Choose HTML file or HTML tag. Upload the file to the root of your site, or add the tag to your home page’s `<head>`.',
      'Deploy your site, then press Verify.',
    ],
    podu: [
      'Nothing new to add. Your pod keeps pointing at your site, for example:',
      'Want the whole pod as a Domain property instead? That needs a TXT record on the pod name, so the pod must point at your own server with A records: see the [Domain property guide](/guides/search-console-domain).',
    ],
    records: [{ name: '@', type: 'CNAME', value: 'alice.github.io' }],
    exampleRecordsOnly: true,
    https: 'The file or tag must load over HTTPS, so your site’s certificate must already work.',
    troubleshooting: [
      'You chose the Domain property on a pod with a CNAME: add a URL-prefix property instead.',
      'The file must load at `https://alice.podu.dev/` plus its file name.',
      'Keep the file or tag in place, or you lose verification.',
    ],
  },
  // Sources: https://support.google.com/webmasters/answer/9008080?hl=en (DNS record verification: TXT with Host "@"
  //            or blank; "the only way to verify a Domain property"; a subdomain property covers names under it)
  //          https://support.google.com/webmasters/answer/34592?hl=en ("A Domain property requires you to verify
  //            ownership using DNS record verification")
  //   The CNAME method uses a sub-name CNAME, which Podu refuses, so this guide uses the TXT method only.
  {
    slug: 'search-console-domain',
    label: 'Search Console Domain property',
    group: 'verification',
    title: 'Verify your pod as a Search Console Domain property',
    summary: 'A `google-site-verification` TXT record on the pod name verifies the whole pod. For pods on A records.',
    intro:
      'A Domain property covers every address on your pod, over http and https. Google verifies it only through DNS, with a TXT record on the pod name itself, so your pod must point at your own server with A records.',
    setup: [
      'In Search Console, add a property and choose Domain. Enter alice.podu.dev, without `https://`.',
      'Google shows a TXT record that starts with `google-site-verification=`. Copy the value.',
    ],
    podu: [
      'Your pod must use A records: a CNAME can’t have other records beside it.',
      `${addTxt('Google Search Console (Domain)')} It sits on the pod name itself. We create:`,
      'Back in Search Console, press Verify.',
    ],
    records: [
      { name: '@', type: 'A', value: '203.0.113.10' },
      { name: '@', type: 'TXT', value: 'google-site-verification=abc123example' },
    ],
    https: 'Not affected. Verification only needs the TXT record.',
    troubleshooting: [
      'Your pod uses a CNAME: use a [URL-prefix property](/guides/google-search-console) instead, verified with a file or tag.',
      'Google can take a while to see the record. Wait a few minutes, then press Verify again.',
      'Keep the TXT record in place, or you lose verification.',
    ],
  },
  // Sources: https://atproto.com/specs/handle ; https://bsky.social/about/blog/4-28-2023-domain-handle-tutorial
  {
    slug: 'bluesky',
    label: 'Bluesky',
    group: 'verification',
    title: 'Use your pod as a Bluesky handle',
    summary: 'A TXT record on `_atproto` makes `@alice.podu.dev` your Bluesky handle.',
    intro: 'Turn your pod into your Bluesky handle with one TXT record.',
    setup: [
      'In Bluesky, open Settings › Account › Handle and choose I have my own domain. Enter alice.podu.dev.',
      'Copy the value Bluesky shows. It starts with `did=`.',
    ],
    podu: ['Claim the pod and point it at your site, if you haven’t yet.', addTxt('Bluesky handle'), 'We create:', 'Then press Verify DNS Record in Bluesky.'],
    records: [{ name: '_atproto', type: 'TXT', value: 'did=did:plc:abc123example' }],
    https: 'Not affected. The handle only needs the TXT record.',
    troubleshooting: [
      'The value must start with `did=`.',
      'Keep one `_atproto` value only. Two different values fail.',
      'Removing the record later turns your handle back to the old one.',
    ],
  },
  // Sources: https://docs.is-a.dev/guides/discord-verification.md (no Discord help page found for domain connections)
  {
    slug: 'discord',
    label: 'Discord',
    group: 'verification',
    title: 'Connect your pod to Discord',
    summary: 'A TXT record on `_discord` shows your pod as a verified domain on your profile.',
    intro: 'Show your pod as a connected domain on your Discord profile with one TXT record.',
    setup: [
      'In Discord, open User Settings › Connections, choose the domain option and enter alice.podu.dev.',
      'Copy the whole value Discord shows. It starts with `dh=`.',
    ],
    podu: ['Claim the pod and point it at your site, if you haven’t yet.', addTxt('Discord'), 'We create:', 'Once the record is live, press Verify in Discord.'],
    records: [{ name: '_discord', type: 'TXT', value: 'dh=0123456789abcdef' }],
    https: 'Not affected. The connection only needs the TXT record.',
    troubleshooting: [
      'Wait a few minutes and press Verify again.',
      'Copy the whole value, including `dh=`.',
    ],
  },
  // Sources: https://docs.github.com/en/organizations/managing-organization-settings/verifying-or-approving-a-domain-for-your-organization
  //            (Settings › Verified and approved domains, Add a domain, Continue verifying › Verify; GitHub shows the
  //            TXT name and value; DNS changes can take a while. The page doesn't give the name's format, so the guide
  //            only shows an example.)
  //          https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages
  //            (a Pages site on a personal account is verified in the profile: the github-pages guide)
  {
    slug: 'github-org-domain',
    label: 'GitHub organisation',
    group: 'verification',
    title: 'GitHub organisation domains',
    summary: 'Verify your pod for a GitHub organisation with a Custom TXT record. You type the name GitHub shows and paste the value.',
    intro:
      'GitHub verifies a domain for an organisation with a TXT record. GitHub shows the name, like `_github-challenge-yourorg`, and the value. In Podu you add it as a Custom TXT record.',
    setup: [
      'In GitHub, open your organisation’s Settings. Under Security, open Verified and approved domains and choose Add a domain.',
      'Enter alice.podu.dev and continue. GitHub shows a TXT record name and value. Keep the page open.',
    ],
    podu: [
      'Open the pod in My Pods. Under Verification, choose Add a verification record and pick Custom TXT record.',
      'For TXT name, type only the first part of the name GitHub shows: the part that starts with an underscore, like `_github-challenge-yourorg`. If GitHub shows the full name ending in .alice.podu.dev, leave that ending out.',
      'Paste the value GitHub shows into TXT value and add the record. We create:',
      'Back in GitHub, choose Continue verifying, then Verify. DNS changes can take a while, so try again later if it fails at first.',
    ],
    records: [{ name: '_github-challenge-yourorg', type: 'TXT', value: 'abc123example' }],
    https: 'Not affected. Verification only needs the TXT record.',
    troubleshooting: [
      'Verify fails: check that the TXT name is only the first part, without .alice.podu.dev, and that the value has no extra spaces. Then wait a few minutes and try again.',
      'Podu says the name must start with an underscore: copy the name exactly as GitHub shows it, including the underscore.',
      'For a GitHub Pages site on your own account, verify the pod in your profile instead. See the [GitHub Pages guide](/guides/github-pages).',
    ],
  },
  // Sources: https://improvmx.com/guides/generic-dns-configuration/ ; https://improvmx.com/guides/why-does-improvmx-need-spf/
  //          https://improvmx.com/pricing/
  //   SPF `v=spf1 include:spf.improvmx.com ~all` on the domain itself; ImprovMX uses it mainly to handle bounces.
  {
    slug: 'improvmx',
    label: 'ImprovMX',
    group: 'email',
    title: 'Forward email from your pod with ImprovMX',
    summary: 'Receive mail at your pod and forward it to your inbox. MX records on request, on a pod using A records.',
    intro:
      'ImprovMX forwards mail sent to your pod to an inbox you already have. Email (MX) records are added on request and checked by a person.',
    setup: [
      'Point your pod at your own server with A records. MX records can only sit next to A records, not a CNAME.',
      'In ImprovMX, add alice.podu.dev as a domain and set up an alias to your inbox.',
    ],
    podu: [
      `${REQUEST_MX} Enter \`mx1.improvmx.com\` (priority 10) and \`mx2.improvmx.com\` (priority 20), name ImprovMX as the provider and ${REQUEST_NOTE}.`,
      'A person checks each request. Once it is approved, the pod has the MX records below.',
      `ImprovMX also suggests an SPF record, which helps with bounced mail. ${EMAIL_AUTH_PANEL} Paste \`v=spf1 include:spf.improvmx.com ~all\` into SPF on alice.podu.dev and save. Together:`,
    ],
    records: [
      { name: '@', type: 'A', value: '203.0.113.10' },
      { name: '@', type: 'MX', value: '10 mx1.improvmx.com' },
      { name: '@', type: 'MX', value: '20 mx2.improvmx.com' },
      { name: '@', type: 'TXT', value: 'v=spf1 include:spf.improvmx.com ~all', optional: true },
    ],
    https: 'Not needed for forwarding. Your site on the same pod still needs its own certificate.',
    troubleshooting: [
      'This covers receiving only. Sending through ImprovMX is a paid feature and isn’t covered here.',
      'Check your setup with ImprovMX’s inspector at `inspector.improvmx.com`.',
      'Your pod uses a CNAME: point it at A records first, then send the request.',
    ],
  },
  // Sources (pages were served in Dutch on 2026-11-19; English URLs):
  //   https://www.zoho.com/mail/help/adminconsole/domain-verification.html (TXT on @ or blank, zoho-verification=…;
  //     the CNAME method uses a sub-name CNAME, which Podu refuses)
  //   https://www.zoho.com/mail/help/adminconsole/configure-email-delivery.html (mx.zoho.com 10, mx2.zoho.com 20,
  //     mx3.zoho.com 50; values differ per data centre)
  //   https://www.zoho.com/mail/help/adminconsole/spf-configuration.html (Host @, v=spf1 include:zoho.com ~all)
  //   https://www.zoho.com/mail/help/adminconsole/dkim-configuration.html (public key as TXT on
  //     <selector>._domainkey; example selector "zoho")
  {
    slug: 'zoho-mail',
    label: 'Zoho Mail',
    group: 'email',
    title: 'Send and receive email at your pod with Zoho Mail',
    summary: 'A verification TXT, MX records on request, then SPF and DKIM. On a pod using A records.',
    intro:
      'Zoho Mail gives your pod real mailboxes. Email (MX) records are added on request and checked by a person; SPF and DKIM follow once email is approved.',
    setup: [
      'Point your pod at your own server with A records. MX and TXT on the pod name can only sit next to A records, not a CNAME.',
      'In Zoho Mail, add alice.podu.dev as your domain and choose the TXT method to verify it. Zoho shows a value that starts with `zoho-verification=`.',
      'Note the MX records Zoho shows for your account. They depend on the data centre your account is in; the ones below are an example.',
    ],
    podu: [
      `Verify first. ${addTxt('Zoho Mail (domain check)')} Then press Verify in Zoho.`,
      `Ask for email. ${REQUEST_MX} Enter the mail servers Zoho shows with their priorities (10, 20 and 50), name Zoho Mail as the provider and ${REQUEST_NOTE}. A person checks each request.`,
      `${EMAIL_AUTH_PANEL} Paste \`v=spf1 include:zoho.com ~all\` into SPF on alice.podu.dev. In Zoho, add a DKIM selector named \`zoho\`. In Podu, add a DKIM key, pick \`zoho\` as the selector and TXT key as the type, and paste the key. A DMARC value is optional. Then verify DKIM in Zoho. Together:`,
    ],
    records: [
      { name: '@', type: 'A', value: '203.0.113.10' },
      { name: '@', type: 'TXT', value: 'zoho-verification=zb12345678.zmverify.zoho.com' },
      { name: '@', type: 'MX', value: '10 mx.zoho.com' },
      { name: '@', type: 'MX', value: '20 mx2.zoho.com' },
      { name: '@', type: 'MX', value: '50 mx3.zoho.com' },
      { name: '@', type: 'TXT', value: 'v=spf1 include:zoho.com ~all' },
      { name: 'zoho._domainkey', type: 'TXT', value: 'v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAexample' },
      { name: '_dmarc', type: 'TXT', value: 'v=DMARC1; p=none', optional: true },
    ],
    https: 'Not needed for mail. Your site on the same pod still needs its own certificate.',
    troubleshooting: [
      'Verification fails: the `zoho-verification=` value must sit on the pod name itself (TXT on the pod name), so pick Zoho Mail (domain check). Your pod needs A records for that.',
      'Use the MX values Zoho shows for your account. They differ between data centres.',
      'Only one SPF record is allowed on the pod name. If you use another mail service too, combine them into one value.',
      'DKIM keys are long. Paste the whole key as one value, without quotes or line breaks.',
    ],
  },
  // No host docs: Podu's own delegation rules (NS only on request; NS replaces all other records).
  {
    slug: 'nameservers',
    label: 'Own nameservers',
    group: 'advanced',
    title: 'Use your own nameservers',
    summary: 'Delegate your pod to your own DNS provider. On request, checked by a person.',
    intro:
      'Own nameservers are available on request. Claim your pod first, then ask for delegation from its page in My Pods. A person checks each request.',
    setup: [
      'Add alice.podu.dev as a zone. The provider shows you 2 or more nameservers.',
    ],
    podu: [
      `Claim alice.podu.dev. You don’t need to point it at a host first, but send the request soon: a pod must be pointed, or have its nameservers approved, within ${RESERVE_DAYS} days of the claim.`,
      `Open the pod in My Pods and, under Nameservers, choose Request own nameservers. Paste them and ${REQUEST_NOTE}.`,
      'Once approved, NS replaces all other records on the pod:',
    ],
    records: [
      { name: '@', type: 'NS', value: 'ns1.example.com' },
      { name: '@', type: 'NS', value: 'ns2.example.com' },
    ],
    https: 'Up to you. Your provider now answers for the pod and everything under it.',
    troubleshooting: [
      'Add the zone at your provider before you send the request.',
      'The rules still apply to everything you publish under the pod.',
      'Want normal records again? Under Point it, choose Point it at a host instead. Different nameservers need a new request.',
    ],
  },
];

/** Looks a guide up by its URL slug. */
export const guideBySlug = (slug: string): Guide | undefined => GUIDES.find((g) => g.slug === slug);

/** The record types a guide shows, in order, without repeats (for cards). */
const TYPE_ORDER = ['A', 'CNAME', 'MX', 'TXT', 'NS'];
/** The record types a guide adds, in one fixed order (none when its records are only an example). */
export const recordTypes = (g: Guide): string[] =>
  g.exampleRecordsOnly
    ? []
    : [...new Set(g.records.map((r) => r.type))].sort((a, b) => TYPE_ORDER.indexOf(a) - TYPE_ORDER.indexOf(b));

/** The pod-relative name of a record as a full name: `@` → `alice.podu.dev`, `_x` → `_x.alice.podu.dev`. */
const fullName = (name: GuideRecord['name']) => (name === '@' ? 'alice.podu.dev' : `${name}.alice.podu.dev`);

/** The code block for a guide's records: one zone-file-like line each, optional ones after a comment line. */
export function recordBlock(records: readonly GuideRecord[]): string {
  const line = (r: GuideRecord) => {
    const value = r.type === 'TXT' ? `"${r.value}"` : r.value;
    return `${fullName(r.name)}   ${r.type}   ${value}`;
  };
  const required = records.filter((r) => !r.optional).map(line);
  const optional = records.filter((r) => r.optional).map(line);
  return [...required, ...(optional.length ? ['; optional', ...optional] : [])].join('\n');
}

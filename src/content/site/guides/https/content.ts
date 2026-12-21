import { addTxt, type GuideRecord, type GuideSlug } from '../hosts';

/** The DNS-01 preset's title in the "What is it for?" picker (TXT_PRESETS `acme`; tests check they match). */
export const ACME_PRESET_TITLE = 'Let’s Encrypt DNS-01 (_acme-challenge)';

/**
 * The text of /guides/https, "HTTPS for your pod". Same conventions as ../hosts.ts (parsed by ../rich-text.ts):
 * `backticks` are code, `alice.podu.dev` is a pod address, `[text](/path)` links to another Podu page.
 *
 * Every host claim was checked against the host's own documentation on 2026-11-19; the source URL sits in a comment
 * above each one and is never rendered. Podu never issues, stores or sees certificates or private keys, so the
 * page only says who does.
 */

export type HttpsHost = { label: string; guide: GuideSlug; text: string };
export type HttpsStep = { title: string; body: readonly string[]; records?: readonly GuideRecord[] };
export type HttpsGuide = {
  title: string;
  description: string;
  intro: string;
  hostsTitle: string;
  hostsIntro: string;
  hosts: readonly HttpsHost[];
  hostsOutro: string;
  ownServer: { title: string; intro: string; steps: readonly HttpsStep[] };
  keysTitle: string;
  keys: readonly string[];
  troubleshooting: readonly string[];
};

export const HTTPS_GUIDE: HttpsGuide = {
  title: 'HTTPS for your pod',
  description:
    'Who issues the certificate for your podu.dev pod: your host does it for you, or you get one on your own server with certbot. Podu never holds certificates or keys.',
  intro:
    '`.dev` names only load over HTTPS, so every pod needs a certificate. Podu doesn’t issue one: your host does, or you do on your own server.',

  hostsTitle: 'Your host issues it',
  hostsIntro: 'These hosts issue and renew a certificate for alice.podu.dev on their own, once your pod points at them:',
  hosts: [
    // Source: https://vercel.com/docs/domains/set-up-custom-domain
    //   "Vercel automatically provisions an SSL certificate after DNS verification succeeds."
    { label: 'Vercel', guide: 'vercel', text: 'Issues the certificate automatically once it has verified the domain.' },
    // Source: https://docs.netlify.com/manage/domains/secure-domains-with-https/https-ssl/
    //   "we will automatically provision a certificate with Let's Encrypt … generated and renewed automatically"
    {
      label: 'Netlify',
      guide: 'netlify',
      text: 'Issues a Let’s Encrypt certificate automatically and renews it. Check its status under Domain management › HTTPS.',
    },
    // Sources: https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https
    //          https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site
    //   GitHub requests a Let's Encrypt certificate after the DNS check; Enforce HTTPS "can take up to 24 hours" to be available.
    {
      label: 'GitHub Pages',
      guide: 'github-pages',
      text: 'Requests a Let’s Encrypt certificate once its DNS check passes. Then tick Enforce HTTPS in Settings › Pages; the option can take up to 24 hours to appear.',
    },
    // Source: https://render.com/docs/custom-domains
    //   "Render automatically creates and renews TLS certificates for all custom domains … HTTP traffic … redirected to HTTPS."
    { label: 'Render', guide: 'render', text: 'Creates and renews the certificate automatically, and redirects HTTP to HTTPS.' },
    // Source: https://developers.cloudflare.com/pages/configuration/custom-domains/
    //   No single sentence; the CAA section describes Cloudflare issuing the certificate for the custom domain.
    { label: 'Cloudflare Pages', guide: 'cloudflare-pages', text: 'Cloudflare issues the certificate once the domain shows as active in your Pages project.' },
    // Source: https://docs.railway.com/networking/domains/working-with-domains
    //   "Railway will automatically generate and apply a Let's Encrypt certificate" … "automatically renewed when 30 days of validity remain"
    { label: 'Railway', guide: 'railway', text: 'Generates a Let’s Encrypt certificate once the domain is set up, and renews it before it runs out.' },
    // Source: https://fly.io/docs/networking/custom-domain/
    //   Automatic Let's Encrypt certificates; to issue or renew, Fly needs an AAAA record, an `_acme-challenge` CNAME or
    //   a `_fly-ownership` TXT. Podu has no AAAA and no sub-name CNAME, so A pods use `_fly-ownership`.
    {
      label: 'Fly.io',
      guide: 'fly-io',
      text: 'Issues a Let’s Encrypt certificate once the record resolves. On a pod with A records, Fly also needs the `_fly-ownership` TXT record it shows, or follow Fly’s own instructions.',
    },
  ],
  hostsOutro: 'Every [host guide](/guides) has an HTTPS note for its host.',

  ownServer: {
    title: 'On your own server',
    intro:
      'When your pod points at your own server with A records, the certificate is yours to get. Let’s Encrypt issues free ones, and certbot is the usual tool. The private key stays on your server.',
    // Source: https://letsencrypt.org/docs/challenge-types/
    //   HTTP-01: a file at http://<domain>/.well-known/acme-challenge/<token>, port 80 only.
    //   DNS-01: a TXT record at _acme-challenge.<domain>; useful when port 80 is closed (the `acme` TXT preset).
    //   TLS-ALPN-01: over TLS on port 443; "It works if port 80 is unavailable"; "ACME client support is limited".
    // Source: https://caddyserver.com/docs/automatic-https (TLS-ALPN challenge: "requires port 443 to be externally
    //   accessible … enabled by default").
    steps: [
      {
        title: 'HTTP-01, the usual way',
        body: [
          'Open port 80. Certbot puts a file on your web server, Let’s Encrypt fetches it, and the certificate is issued.',
          'For nginx: `sudo certbot --nginx -d alice.podu.dev`. Most certbot installs renew the certificate on their own.',
        ],
      },
      {
        title: 'DNS-01, when port 80 is closed',
        body: [
          'Run your ACME client with the DNS challenge, for example `sudo certbot certonly --manual --preferred-challenges dns -d alice.podu.dev`. It shows a value for a TXT record named `_acme-challenge`.',
          `${addTxt(ACME_PRESET_TITLE)} It is live in about a minute; check with \`dig +short TXT _acme-challenge.alice.podu.dev\`, then let the client continue.`,
          'Each renewal asks for a new value: remove the old one and add the new one.',
        ],
        records: [{ name: '_acme-challenge', type: 'TXT', value: 'qLmV0dA1Pz3kX7rT2bN8yW5cH4eJ6sG9uF1oI0vK-_Q' }],
      },
      {
        title: 'TLS-ALPN-01, on port 443',
        body: ['Let’s Encrypt can also check your server over port 443. Few ACME clients support this; Caddy uses it by default, next to HTTP-01.'],
      },
    ],
  },

  keysTitle: 'Podu and your keys',
  keys: [
    'Podu never issues, stores or sees certificates or private keys.',
    'Podu only publishes the DNS records you set. The certificate and its key stay with your host or on your server.',
  ],

  troubleshooting: [
    'A certificate error right after you claim: your host issues the certificate once it sees the record. That usually takes a few minutes.',
    // Source: https://letsencrypt.org/docs/rate-limits/ ("50 certificates … per registered domain … every 7 days";
    //   registered domains come from the Public Suffix List, so today all pods count towards podu.dev).
    'An error about too many certificates: Let’s Encrypt limits how many new certificates can be issued for one registered domain each week, and all pods share the limit for podu.dev. Wait a day or two and try again.',
    `DNS-01 fails: check that you picked ${ACME_PRESET_TITLE} and pasted the value exactly as the client shows it, without quotes.`,
    '`.dev` only loads over HTTPS. A plain `http://` link won’t open, even before the certificate is ready.',
  ],
};

/** Every piece of text on the page, for content checks. */
export function httpsGuideText(): string {
  const g = HTTPS_GUIDE;
  return [
    g.title,
    g.description,
    g.intro,
    g.hostsTitle,
    g.hostsIntro,
    ...g.hosts.flatMap((h) => [h.label, h.text]),
    g.hostsOutro,
    g.ownServer.title,
    g.ownServer.intro,
    ...g.ownServer.steps.flatMap((s) => [s.title, ...s.body]),
    g.keysTitle,
    ...g.keys,
    ...g.troubleshooting,
  ].join('\n');
}

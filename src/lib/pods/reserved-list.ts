/**
 * Reviewed 2026-11-18. Brand "-clone" names, login-form / signin-demo, glued trust pairs
 * (banklogin), seed-recovery, outlookweb, chanel-official, glued brand+online and the split-join and update-rule
 * collateral stay blocked; an admin lifts single exceptions with an 'allow' override. parcel stays as-is. robux is
 * a substring entry so free-rob-ux is caught. Profanity split stems, glued trust pairs, seed phrases and Outlook Web
 * are rules in policy.ts; 'official' is a combo trust word in reserved.ts.
 *
 * The curated reserved-name list. Code is the source of truth: this file is read in memory, with
 * indexes built once at module load, and a name check makes no database read for it. After launch, change the
 * list by pull request. For quick changes use owner overrides (the reserved_names table, edited in Admin):
 * 'add' reserves one more name, 'allow' lifts a block for one name.
 *
 * Offensive words are NOT listed here. They come from the MIT-licensed `obscenity` package (see policy.ts).
 * TECHNICAL names (the TECHNICAL_NAMES set and every entry with reason 'technical') can never be allowed or replaced by an override.
 *
 * Each entry has a match mode (default token): exact = the whole name equals it; token = also any hyphen token;
 * substring = also anywhere inside the name. Look-alike folding (0/o, 1/i/l, rn/m, repeated letters, trailing
 * digits) applies to every mode. Substring is used only for top phishing targets.
 *
 *   platform, technical, trust, brand, country   never claimable
 *   generic                                      request-only (an admin approves a request)
 *
 * Brands marked dev (software people install, run or build plugins for) combine with fewer trust words, so
 * python-update and linux-support stay free while docker-login and python-billing are blocked.
 */
import type { ReservedMatch, ReservedReason } from './reserved';

export type ReservedListEntry = { name: string; reason: ReservedReason; match: ReservedMatch; dev?: true };

const words = (text: string) => text.split(/\s+/).filter(Boolean);
const group = (reason: ReservedReason, text: string): Array<{ name: string; reason: ReservedReason }> =>
  words(text).map((name) => ({ name, reason }));

// Top phishing-target brands (none is a common English word). tiktok is token, not substring: tiktoken is a library.
const SUBSTRING = new Set(words(`paypal microsoft coinbase binance metamask netflix facebook instagram whatsapp appleid
  linkedin dropbox docusign wellsfargo chasebank bankofamerica americanexpress mastercard steamcommunity roblox
  twitter trustwallet ledgerlive trezor onedrive office365 walletconnect discordnitro steamgift google tiktokshop
  robux`));

// Whole-name only: developer/OSS brands, dev-ish trust words, and brands that are given names or English words.
// github is exact so github-stats and my-github-portfolio stay free; github + a trust word is caught by the combo rule.
const EXACT = new Set(words(`linux docker postgres postgresql mysql mongodb nginx ubuntu debian npm redis terraform
  kubernetes node nodejs python rust password passwords reset security invoice invoices crypto bitcoin ethereum
  authentication authenticate otp mfa 2fa credential credentials pay payment payments banking wallet support official
  refund refunds billing recovery recover logout bank account secure claude travis mercedes ford tesla apple meta zoom
  visa booking oracle railway sketch cohere crates opensea affirm intercom hermes outlook stripe notion square sentry
  chrome safari domino target kraken phantom github jenkins ansible firebase vercel render canonical netlify heroku
  supabase gitlab mozilla firefox fedora chromium elasticsearch wordpress jetpack discord slack aws azure uber sony
  intel nike bloomberg forbes lloyds chanel dell chase gcp ibm sap cnn edx bbc dhl asus acer figma shopify cloudflare
  twilio jira telegram twitch reddit desk`));

// Developer software people install, run or build for: only login, signin, verify, billing, wallet, account and bank
// combine with these (see DEV_COMBO_TRUST_WORDS). Hosted-account platforms (github, aws, azure, gcp, ibm, vercel,
// cloudflare, twilio, jira, figma...) and consumer apps (telegram, discord, slack...) are NOT dev: github-update,
// aws-support and cloudflare-support read as phishing.
const DEV = new Set(words(`linux docker postgres postgresql mysql mongodb nginx ubuntu debian fedora npm npmjs redis
  terraform kubernetes ansible jenkins elasticsearch node nodejs python rust chrome chromium firefox safari mozilla
  wordpress jetpack`));

const PLATFORM = `
  admin administrator api root dashboard console portal auth oauth sso signup register account accounts billing
  status docs documentation help abuse cdn static assets media img images files download downloads staging
  preview alpha beta podu podudev desk team official about legal terms privacy noreply no-reply hello contact
  press jobs careers git pricing plans explore search settings user users pods pod domains domain
  dns-admin webhook webhooks callback health healthz ping grafana prometheus owner owners moderator
  moderators postmaster webmaster hostmaster abuse-report takedown unsubscribe subscribe newsletter
  well-known acme-challenge mcp graphql rest v1 v2 v3 api-docs jobs-api root-servers null undefined void nil`;

const TECHNICAL = `localhost local localdomain broadcasthost wpad isatap autodiscover autoconfig lyncdiscover sip
  enterpriseregistration enterpriseenrollment msoid mta-sts openpgpkey mail smtp imap pop pop3 mx ns dns
  www ww wwww ftp ssh ns1 ns2 ns3 ns4 ns5 ns6 ns7 ns8 ns9 www1 www2 www3 www4 www5 www6 www7 www8 www9
  sftp telnet ntp ldap radius kerberos webdisk cpanel whm plesk webmail owa mailserver mailer bounces dkim dmarc spf domainkey selector1 selector2 dnsbl rbl whois rdap ptr arpa
  caldav carddav calendar-sync xmpp jabber stun vpn gateway-dns dnssec`;

const TRUST = `
  login signin sign-in signon logon logout signout verify verification verified secure security bank banking
  pay payment payments wallet support helpdesk help-desk official recovery reset password passwords
  credential credentials authenticate authentication 2fa mfa otp crypto bitcoin ethereum invoice invoices
  refund refunds billing-support airdrop giveaway`;

// Reviewed 2026-11-18: popular "-clone" portfolio names stay blocked (netflix-clone, spotify-clone, youtube-clone,
// airbnb-clone, chatgpt-clone) because clone pages often copy login screens. Lift one with an 'allow' override.
const BRAND = `
  apple google microsoft amazon facebook meta instagram whatsapp twitter tiktok youtube linkedin snapchat
  pinterest reddit tumblr twitch discord telegram skype zoom slack outlook office365 gmail hotmail yahoo
  protonmail icloud dropbox onedrive gdrive notion airtable asana trello jira atlassian salesforce hubspot
  zendesk intercom mailchimp sendgrid twilio stripe paypal venmo cashapp square shopify woocommerce
  wordpress webflow godaddy namecheap cloudflare akamai fastly vercel netlify render heroku railway flyio
  digitalocean linode vultr hetzner ovh aws azure gcp ibm oracle sap vmware redhat ubuntu canonical debian
  fedora linux mozilla firefox chrome chromium safari github gitlab bitbucket sourcehut codeberg npm npmjs
  yarnpkg pypi rubygems crates docker dockerhub kubernetes terraform hashicorp ansible jenkins circleci
  travis supabase firebase mongodb postgres postgresql mysql redis elasticsearch datadog sentry newrelic
  grafana-labs pagerduty cloudinary imgur unsplash figma adobe autodesk unrealengine epicgames playstation
  xbox roblox minecraft netflix spotify disney primevideo applemusic soundcloud uber lyft airbnb booking
  expedia tripadvisor doordash grubhub deliveroo ebay etsy alibaba aliexpress walmart costco samsung huawei
  xiaomi oneplus sony panasonic dell lenovo asus acer intel nvidia qualcomm cisco netgear tplink
  tesla toyota bmw mercedes volkswagen hyundai nissan visa mastercard amex americanexpress wellsfargo
  citibank hsbc barclays santander lloyds natwest jpmorgan bankofamerica capitalone revolut monzo
  transferwise klarna affirm robinhood coinbase binance bybit metamask uniswap opensea pancakeswap chainlink
  solana dogecoin cardano openai anthropic claude chatgpt huggingface nvidia-ai wikipedia wikimedia
  archive-org stackoverflow stackexchange substack patreon kickstarter indiegogo gofundme coursera udemy edx
  khanacademy duolingo fedex dhl usps royalmail paypal-me cocacola mcdonalds starbucks dominos rolex nytimes
  washingtonpost vercel-app githubusercontent herokuapp azurewebsites cloudfront amazonaws googleapis
  gstatic gravatar akismet jetpack elementor yoast`;

const BRAND_MORE = `
  chase robux discordnitro steamgift tiktokshop walletconnect chasebank steamcommunity ledgerlive office365 appleid docusign hotmail node python rust nodejs nginx wix squarespace nike adidas ikea ford honda volvo ferrari lamborghini porsche boeing airbus bloomberg reuters bbc cnn nintendo blizzard goldmansachs morganstanley mistral midjourney perplexity cohere deepmind trezor trustwallet kucoin canva sketch unilever loreal gucci prada chanel hermes cartier forbes quora pepsi nestle weebly`;

const COUNTRY = `
  gov edu mil int com org net info biz govuk usa america unitedstates unitedkingdom england britain scotland
  wales ireland france germany deutschland spain italy portugal netherlands belgium switzerland austria
  sweden norway denmark finland poland russia ukraine turkey greece china japan korea india pakistan
  bangladesh indonesia philippines vietnam thailand malaysia singapore australia canada mexico brazil
  argentina chile colombia peru venezuela cuba egypt nigeria kenya ethiopia ghana morocco algeria tunisia
  israel palestine iran iraq saudiarabia emirates qatar kuwait lebanon syria afghanistan nepal srilanka
  taiwan hongkong newzealand`;

const GENERIC = `
  me my cv portfolio resume projects personal homepage profile links bio
  cloud server servers host hosting web website site sites dev developer developers code coding data
  database shop store blog app apps application software tech technology digital online demo test testing
  tests sandbox playground hub platform tools tool service services solutions systems system engine
  framework library lib sdk cli bot bots game games play music video videos photo photos news media social
  community forum stats statistics`;

// Ordinary words that are kept off-limits for DNS/mail reasons.
const TECHNICAL_REVIEW = `exchange turn relay bounce`;

const ORDER: Array<[ReservedReason, string]> = [
  ['technical', TECHNICAL],
  ['technical', TECHNICAL_REVIEW],
  ['platform', PLATFORM],
  ['trust', TRUST],
  ['brand', BRAND],
  ['brand', BRAND_MORE],
  ['country', COUNTRY],
  ['generic', GENERIC],
];

// The first group that lists a name wins, so a name is never duplicated across reasons.
export const RESERVED_LIST: ReadonlyArray<ReservedListEntry> = (() => {
  const seen = new Set<string>();
  const out: ReservedListEntry[] = [];
  for (const [reason, words] of ORDER) {
    for (const e of group(reason, words)) {
      if (seen.has(e.name)) continue;
      seen.add(e.name);
      const match = SUBSTRING.has(e.name) ? 'substring' : EXACT.has(e.name) ? 'exact' : 'token';
      out.push(e.reason === 'brand' && DEV.has(e.name) ? { ...e, match, dev: true } : { ...e, match });
    }
  }
  return out;
})();

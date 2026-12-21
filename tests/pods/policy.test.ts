import { describe, it, expect } from 'vitest';
import { classifyName, buildOverrides } from '@/lib/pods/policy';
import { takenMessage } from '@/lib/pods/taken';
import { normaliseLookalike } from '@/lib/pods/lookalike';
import { RESERVED_LIST } from '@/lib/pods/reserved-list';
import { REASONS } from '@/lib/pods/reserved';

const map = buildOverrides([]);
const kind = (n: string) => classifyName(n, map).kind;
const msg = (n: string) => {
  const v = classifyName(n, map);
  return 'message' in v ? v.message : undefined;
};
const FORMAT = 'Use 2–63 lowercase letters, numbers or hyphens, with no hyphen at the start or end.';
const NOT_ALLOWED = "That name isn't allowed.";
const RESERVED = 'Reserved. Names like admin and api are kept for the platform.';
const BRAND = "That name isn't allowed. Pick something that doesn't look like another brand or a login page.";
const TWO = 'Two-letter names are available on request. Ask for it on the claim page.';
const GENERIC = 'That name is available on request. Ask for it on the claim page.';

const same = (a: string, b: string) => expect(normaliseLookalike(a)).toBe(normaliseLookalike(b));
describe('normaliseLookalike', () => {
  it('folds digits, i/l/1, digraphs and repeated letters', () => {
    same('paypa1', 'paypal');
    same('paypai', 'paypal');
    same('g00gle', 'google');
    same('gooogle', 'google');
    same('googie', 'google');
    same('rnicrosoft', 'microsoft');
    same('vvikipedia', 'wikipedia');
    same('g1thub', 'github');
    expect(normaliseLookalike('l3t-5')).toBe(normaliseLookalike('lets'));
  });
});

describe('rule 1: format', () => {
  it.each(['a', '', '-ab', 'ab-', 'Ab', 'a_b', 'x'.repeat(64)])('invalid %s', (n) => {
    expect(classifyName(n, map)).toEqual({ kind: 'invalid', message: FORMAT });
  });
});

describe('rule 2: IDN / punycode', () => {
  it.each(['xn--pple-43d', 'ab--cd', 'xn--a'])('blocked %s', (n) => expect(classifyName(n, map)).toEqual({ kind: 'blocked', message: NOT_ALLOWED }));
  it('a double hyphen elsewhere is not an IDN trick', () => expect(kind('abc--de')).toBe('ok'));
});

describe('rule 3: technical and reserved-never', () => {
  it.each(['wpad', 'isatap', 'localhost', 'mta-sts', 'www3', 'ns7', 'autodiscover', 'openpgpkey', 'pop3', 'wwww', 'ww'])('technical %s', (n) =>
    expect(classifyName(n, map)).toEqual({ kind: 'blocked', message: RESERVED }));
  it.each(['admin', 'api', 'abuse', 'podu', 'v1', 'v2'])('platform %s', (n) => expect(classifyName(n, map)).toEqual({ kind: 'blocked', message: RESERVED }));
  it('desk is reserved for Podu Desk (platform, exact); desks, mydesk, my-desk and desk-app stay free', () => {
    expect(classifyName('desk', map)).toEqual({ kind: 'blocked', message: RESERVED });
    const entry = RESERVED_LIST.find((e) => e.name === 'desk');
    expect(entry?.reason).toBe('platform');
    expect(entry?.match).toBe('exact');
    for (const n of ['desks', 'mydesk', 'my-desk', 'desk-app']) expect(kind(n), n).toBe('ok');
  });
  it('trust and brand use the brand message', () => {
    expect(msg('login')).toBe(BRAND);
    expect(msg('github')).toBe(BRAND);
  });
  it('country and offensive use the plain message', () => {
    expect(classifyName('gov', map)).toEqual({ kind: 'blocked', message: NOT_ALLOWED });
    expect(classifyName('fuckyou', map)).toEqual({ kind: 'blocked', message: NOT_ALLOWED });
  });
  it('technical names stay blocked even if an override says generic or allow', () => {
    expect(kind('wpad')).toBe('blocked');
    expect(classifyName('wpad', buildOverrides([{ name: 'wpad', reason: 'x', category: 'generic' }])).kind).toBe('blocked');
    expect(classifyName('wpad', buildOverrides([{ name: 'wpad', action: 'allow', reason: 'x' }])).kind).toBe('blocked');
  });
  it('an add override replaces the code list entry', () => {
    expect(classifyName('cloud', buildOverrides([{ name: 'cloud', reason: 'x', category: 'platform' }])).kind).toBe('blocked');
    expect(classifyName('cloud', buildOverrides([{ name: 'cloud', reason: 'x', category: 'weird-unknown' }])).kind).toBe('blocked');
  });
});

const BLOCKED = [
  'paypa1', 'g00gle', 'rnicrosoft', 'my-paypal-login', 'apple-login', 'paypa1login', 'pay-pal', 'micr0soft-help',
  'applelogin', 'applesupport', 'apple1', 'ebaylogin', 'zoomlogin', 'yahoologin', 'metaverify', 'login1', 'login2', 'bank1',
  'secure1', 'verify1', 'wallet2', 'signin0', 'g1thub', 'paypai', 'gooogle', 'googie', 'fuck-you', 'fuckyou', 'shitsite',
  'niggerz', 'goog1e', 'micr0soft-login', 'secure-github', 'githubsupport', 'appleid-verify', 'arnazon', 'amaz0n', 'faceb00k',
  'netf1ix', 'vvhatsapp', 'coinbase-help', 'amazon-store', 'secure-bank',
  'apple-support', 'apple-billing', 'apple-wallet', 'apple-update', 'apple-refund', 'meta-support', 'zoom-support',
  'zoom-update', 'zoom-billing', 'stripe-billing', 'visa-refund', 'tesla-support', 'outlook-support', 'chase-support', 'chase',
  'robux', 'free-robux', 'discordnitro', 'steamgift', 'p4ypal', 'f-u-c-k', 'sh-i-t', 'b-i-t-c-h', 'c-u-n-t', 'n-i-g-g-e-r',
  'phuck', 'phuk', 'fcuk', 'phuck-you',
];
const OK = [
  'philanthropic', 'misanthropic', 'socrates', 'opensearch', 'coherent', 'coherence', 'affirmations', 'sketchbook', 'sketches',
  'nestled', 'discordant', 'twitchy', 'blizzards', 'intercompany', 'openair', 'amazonia', 'market-outlook', 'weather-outlook',
  'jeanclaude', 'claudette', 'hermesjs', 'bookings', 'oracles', 'railways', 'dockerfiles', 'password-generator',
  'invoice-generator', 'css-reset', 'security-blog', 'crypto-tracker', 'bitcoin-price', 'linux-notes', 'docker-lab',
  'postgres-tutorial', 'ubuntu-setup', 'meta-blog', 'zoom-clone', 'apple-pie', 'ford-family', 'visa-guide', 'booking-app',
  'tesla-coil', 'pay-calculator', 'npm-mirror', 'support-group', 'my-wallet-app', 'travis-smith', 'mercedes-lopez', 'juniper',
  'jihad', 'pineapple', 'applesauce', 'renderfarm', 'rendering-tips', 'bankside-cafe', 'weather', 'chess-club', 'alice',
  'revolution', 'revolutionary', 'goggles', 'ski-goggles', 'ai-cloud', 'multi-cloud', 'multicloud', 'pixel-cloud', 'school-cloud',
  'digit-hub', 'legit-hub', 'big-mall', 'shotmall', 'my-channel', 'tech-channel', 'deli', 'corner-deli', 'canonical-tags',
  'bob-jenkins', 'firebase-demo', 'vercel-demo', 'render-engine', 'discord-bot', 'slack-bot', 'aws-notes', 'azure-sky',
  'uber-cool', 'sony-fan', 'intel-notes', 'nike-run', 'blomberg', 'food-bank', 'bank-holiday', 'river-bank', 'addiction-recovery',
  'recovery-journal', 'secure-notes', 'my-account', 'github-stats', 'github-readme', 'my-github-portfolio', 'my-bank-notes',
  'push-it', 'a-b-c', 'x-y-z',
  // obscenity allowlist
  'cockpit', 'cockpit-project', 'shiitake-recipes', 'cumin', 'cumin-spice', 'rapeseed', 'shiite', 'dickinson', 'dickson',
  'penistone', 'fagin', 'magna-cum-laude', 'summa-cum-laude', 'cum-laude', 'fire-retardant', 'retardant', 'wankel-engine',
  'pussywillow', 'cock-a-doodle', 'tit-for-tat', 'sex-ed', 'sex-pistols', 'moby-dick', 'dyke-march', 'the-rapist',
];


// Trust pairs, phishing sets, profanity spellings and the token-bound allowlist (cases A-F).
const OK_R4 = [
  // A: two-trust rule uses only the phishing set
  'bitcoin-ethereum-tracker', 'crypto-bitcoin-news', 'invoice-payment', 'payment-security', 'crypto-payments', 'bitcoin-wallet',
  'password-reset', 'mfa-reset', 'reset-password', 'crypto-wallet',
  // C: dev brands combine only with login/signin/verify/billing/wallet/account/security/bank
  'python-update', 'node-update', 'docker-update', 'linux-support', 'python-support', 'nodesupport', 'ubuntu-update',
  'chrome-update', 'firefox-update',
  // D: substring checks per hyphen token, not across hyphens
  'apple-ideas', 'pineapple-id', 'zone-drive', 'tiktoken-demo', 'scrum-master-cards', 'bitcoin-base',
  'purchase-bank',
  // f: exact brands
  'gcp-notes', 'ibm-notes', 'cnn-classifier', 'maple-sap', 'dhl-tracker', 'figma-plugin', 'shopify-app', 'cloudflare-worker',
  'telegram-bot', 'twitch-bot', 'reddit-bot',
  // F: token-bound allowlist still lets the real phrases through
  'cockpit', 'dickinson', 'magna-cum-laude',
];
const BLOCKED_R4 = [
  // B: phishing
  'account-recovery', 'account-security', 'update-billing', 'lloyds-bank', 'aws-support', 'aws-billing', 'ibm-login',
  'github-security', 'chaseonline', 'chase-online', 'docker-login', 'python-billing',
  // E: hyphen-split and extra spellings
  'ni-gg-er', 'fa-gg-ot', 'cu-nt', 'bi-tch', 'f-uck', 'fuc-k', 'shi-t', 'b-i-a-t-c-h', 'phuq', 'sheeit', 'biatch',
  // F: allowlist is token-bound; semen removed from it
  'drink-semen', 'semen', 'bigdickinson', 'suckmydickson', 'moby-dick-sucker',
];
describe('trust pairs, phishing sets, profanity and the allowlist', () => {
  it.each(OK_R4)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  it.each(BLOCKED_R4)('blocked %s', (n) => expect(kind(n)).toBe('blocked'));
  it('dev brands are tagged in the list', () => {
    const dev = (n: string) => RESERVED_LIST.find((e) => e.name === n)?.dev === true;
    expect(['python', 'docker', 'node', 'linux', 'chrome', 'firefox'].every(dev)).toBe(true);
    expect(['aws', 'github', 'apple', 'chase', 'telegram'].some(dev)).toBe(false);
  });
});

// Names a later pass over the list blocked or freed.
const BLOCKED_R5 = [
  // (1) a substring brand also matches a run of whole tokens joined. master-card-trick flipped from ok.
  'discord-nitro-free', 'free-discord-nitro', 'steam-gift-card', 'steam-community-trade', 'wells-fargo-alerts',
  'bank-of-america-alerts', 'american-express-rewards', 'master-card-rewards', 'trust-wallet-app', 'ledger-live-app',
  'wallet-connect-app', 'micro-soft-office', 'goo-gle-docs', 'face-book-photos', 'net-flix-free', 'insta-gram-likes',
  'whats-app-web', 'link-edin-jobs', 'coin-base-app', 'one-drive-share', 'drop-box-files', 'office-365-mail', 'master-card-trick',
  // (2) offensive words split next to a 1-2 character token
  'nigg-er', 'nigge-r', 'n-igger', 'ni-gger', 'ni-ggers', 'nigg-a', 'bitc-h', 'b-itch', 'whor-e', 'retar-d',
  // (3) 'online' as a hyphen token only after a finance brand
  'chaseonline', 'chase-online', 'paypalonline', 'lloyds-online', 'barclays-online', 'hsbc-online', 'revolut-online',
  // (4) delivery and parcel
  'dhl-delivery', 'dhl-parcel', 'usps-delivery', 'fedex-delivery', 'fedex-parcel', 'usps-parcel',
  // (5) cloudflare, twilio, jira, figma are not dev; dev brands still block login/billing
  'cloudflare-support', 'jira-support', 'figma-support', 'twilio-support', 'docker-login', 'python-billing',
  // (6) brand + update still blocked
  'apple-update', 'zoom-update', 'update-billing',
  // (7) tiktokshop
  'tiktokshop', 'tik-tok-shop', 'my-tiktokshop',
];
const OK_R5 = [
  'zone-drive', 'apple-ideas', 'pineapple-id', 'bitcoin-base', 'purchase-bank', 'scrum-master-cards', 'tiktoken-demo',
  'cu-min', 'push-it', 'a-b-c', 'boo-bot', 'boo-box', 'ana-lab', 'can-use',
  'online-booking', 'booking-online', 'online-sketch', 'sketch-online', 'square-online', 'online-notion', 'online-railway',
  'railway-online', 'zoom-online', 'hermes-online', 'visa-online', 'online-store',
  'dhl-tracker', 'ups-delivery',
  'cloudflare-worker', 'figma-plugin', 'jira-clone', 'docker-security', 'wordpress-security', 'linux-security', 'python-security',
  'security-update', 'update-security', 'bank-update', 'update-bank', 'food-bank-update',
];
describe('brand and trust words next to ordinary words', () => {
  it.each(BLOCKED_R5)('blocked %s', (n) => expect(kind(n)).toBe('blocked'));
  it.each(OK_R5)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  it('dev tags and the tiktokshop entry', () => {
    const e = (n: string) => RESERVED_LIST.find((x) => x.name === n);
    expect(['cloudflare', 'twilio', 'jira', 'figma'].some((n) => e(n)?.dev)).toBe(false);
    expect(e('tiktokshop')?.match).toBe('substring');
  });
});

// The pair join stoplist (A) and slur stems (B).
const OK_FINAL = [
  // A: common 2-letter words and v+digit pieces no longer join with a neighbour
  'ai-analytics', 'ai-analyst', 'ml-analysis', 'my-analytics', 'js-analyzer', 'ui-analytics', 'ux-analyst', 'bash-it',
  'publish-it', 'finish-it', 'crush-it', 'stash-it', 'hash-it', 'squash-it', 'smash-it', 'fish-it', 'plan-us', 'clean-us',
  'analytics-v2', 'v2-analytics', 'by-analyst',
  // B stays narrow: pairs that only contain the letters of a stem are not split slurs
  'orbit-chat', 'habit-change', 'bit-chain', 'bit-chat', 'rabbit-chase', 'debit-charge', 'bit-chess', 'deaf-aging',
  'sp-ice', 'spi-cy', 'auspi-cious', 'welfare-tardy', 'staff-agency',
];
const BLOCKED_FINAL = [
  // B: neighbouring pairs of any length joined against the slur-stem list
  'nigg-ers', 'bitc-hes', 'retar-ded', 'bit-ches', 'sp-ic', 'fagg-ots', 'whor-es', 'cun-ts', 'nig-gers', 'fuc-king',
  'big-bitc-hes', 'sp-ics',
];
describe('pair join stoplist (A) and slur stems (B)', () => {
  it.each(OK_FINAL)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  it.each(BLOCKED_FINAL)('blocked %s', (n) => expect(kind(n)).toBe('blocked'));
  it('single letters and non-word fragments still join', () => {
    expect(['nigg-a', 'b-itch', 'whor-e', 'retar-d', 'nigg-er', 'ni-gger'].map(kind)).toEqual(Array(6).fill('blocked'));
  });
  it('the innocent-phrase allowlist still wins over a slur stem', () => {
    expect(['fire-retardant', 'retardant', 'cu-min'].map(kind)).toEqual(['ok', 'ok', 'ok']);
  });
});

// robux is a substring entry; profanity split stems.
const BLOCKED_REVIEW = [
  'free-rob-ux', 'robux', 'freerobux', 'rob-ux', 'robu-x-lab',
  'as-shole', 'bullsh-it', 'dipsh-it', 'be-stiality', 'in-cest', 'hent-ai', 'as-sholes', 'my-in-cest', 'hentai',
];
// The new stems must start the pair, so words that only contain them across a boundary stay free.
const OK_REVIEW = [
  'class-hole', 'glass-hole', 'mass-hole', 'brass-hole', 'bass-hole', 'prin-cest', 'zinc-est', 'incentive', 'in-centive',
  'assess', 'best-ideas', 'bull-run', 'dip-switch', 'sent-ai', 'rob-unix', 'robot-ux',
];
describe('robux substring and profanity split stems', () => {
  it.each(BLOCKED_REVIEW)('blocked %s', (n) => expect(kind(n)).toBe('blocked'));
  it.each(OK_REVIEW)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  it('the innocent-word allowlist still works', () => {
    expect(['cumin', 'cu-min', 'cockpit', 'dickinson'].map(kind)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });
  it('the split stems block, common dev names stay free', () => {
    expect(['as-shole', 'bullsh-it', 'dipsh-it', 'be-stiality', 'in-cest', 'hent-ai', 'in-cests'].map(kind)).toEqual(Array(7).fill('blocked'));
    expect(['cu-min', 'ai-tools', 'my-app', 'in-progress', 'be-cool', 'bull-dog', 'dip-it', 'hen-tail', 'in-cast'].map(kind)).toEqual(Array(9).fill('ok'));
  });
  it('robux is a substring entry', () => {
    expect(RESERVED_LIST.find((e) => e.name === 'robux')?.match).toBe('substring');
  });
});

// Names that stay blocked; these were never caught before.
const BLOCKED_TRUST_PAIRS = [
  // glued pairs of two trust words, blocked exactly when the hyphenated pair is
  'banklogin', 'securelogin', 'walletlogin', 'accountverify', 'paylogin', 'payverify', 'bankverify', 'walletverify',
  'securesignin', 'accountlogin', 'loginsecure', 'verifyaccount', 'accountrecovery', 'walletrecovery', 'securebank',
  'updatebilling', 'accountupdate', 'walletupdate', 'paymentupdate', 'banklogin1', 'my-banklogin', 'secure1ogin',
  'bank-login', 'secure-login', 'wallet-login', 'account-verify', 'pay-login',
  // seed + recovery / phrase
  'seed-recovery', 'seedrecovery', 'seed-phrase', 'seedphrase', 'seed-phrases', 'my-seedphrase', 'recovery-seed',
  'recoveryseed', 's33d-phrase', 'wallet-seed-recovery', 'seed-phrase-check',
  // outlook + web
  'outlookweb', 'outlook-web', '0utlook-web', 'outlookweb-login', 'outlook-web-app', 'outlook-webapp', 'outlookweb365',
  // official next to a brand (glued too)
  'chanel-official', 'official-chanel', 'chanelofficial', 'officialchanel', 'apple-official', 'paypal-official',
  'official-github', 'docker-official', 'netflix-official-site',
];
// Pairs whose hyphenated form is free stay free glued; one trust word, or none, stays free.
const OK_TRUST_PAIRS = [
  'auth-service', 'account-api', 'securedrop', 'secure-drop', 'pay-account', 'payaccount', 'pay-wallet', 'paywallet',
  'securityupdate', 'security-update', 'bankupdate', 'payment-security', 'paymentsecurity', 'my-wallet-app', 'secure-notes',
  'account-manager', 'bankstatement', 'passphrase', 'passphrase-gen', 'seed-data', 'seeder', 'seedling', 'linseed',
  'key-recovery', 'data-recovery', 'outlook-calendar', 'outlook-addin', 'outlook-webhooks', 'outlookwebhook',
  'weather-outlook', 'web-outlook', 'webapp',
  'official-docs', 'official-site', 'unofficial', 'unofficial-api', 'officially', 'official-images', 'chanel-fan',
  'parcel', 'cumin', 'cockpit', 'dickinson', 'class-hole',
];
describe('trust pairs, seed recovery, outlook web, brand official', () => {
  it.each(BLOCKED_TRUST_PAIRS)('blocked %s', (n) => expect(classifyName(n, map)).toEqual({ kind: 'blocked', message: BRAND }));
  it.each(OK_TRUST_PAIRS)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  // Empty or digit-only tokens must not split a phrase: secure--login was already blocked, these must be too.
  it.each(['seed--phrase', 'recovery--seed', 'outlook--web', 'seed-0-phrase', 'outlook-web--app'])('blocked %s', (n) =>
    expect(classifyName(n, map)).toEqual({ kind: 'blocked', message: BRAND }));
});

describe('rule 4: look-alikes, match modes and patterns', () => {
  it.each(BLOCKED)('blocked %s', (n) => expect(kind(n)).toBe('blocked'));
  it.each(OK)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  it('brand look-alikes use the brand message', () => expect(msg('paypa1login')).toBe(BRAND));
  it.each(['paypal-login', 'secure-bank', 'verify-account', 'appleid'])('patterns still block %s', (n) => expect(kind(n)).toBe('blocked'));
  it('exact entries do not block tokens or substrings; token entries do not block substrings', () => {
    const m = buildOverrides([
      { name: 'foobar', reason: 'x', category: 'brand', match: 'exact' },
      { name: 'bazqux', reason: 'x', category: 'brand', match: 'token' },
      { name: 'zapzap', reason: 'x', category: 'brand', match: 'substring' },
    ]);
    const k = (n: string) => classifyName(n, m).kind;
    expect([k('foobar'), k('my-foobar'), k('foobars')]).toEqual(['blocked', 'ok', 'ok']);
    expect([k('bazqux'), k('my-bazqux'), k('bazquxes')]).toEqual(['blocked', 'blocked', 'ok']);
    expect([k('zapzap'), k('my-zapzap'), k('azapzapb')]).toEqual(['blocked', 'blocked', 'blocked']);
  });
});

describe('rules 5 to 7: request-only and ok', () => {
  it.each(['ai', 'js', 'uk', 'a1', 'me', 'my'])('two characters request %s', (n) => expect(classifyName(n, map)).toEqual({ kind: 'request', message: TWO }));
  it.each(['cloud', 'blog', 'server', 'shop', 'portfolio', 'resume', 'projects', 'homepage', 'bio'])('generic request %s', (n) => expect(classifyName(n, map)).toEqual({ kind: 'request', message: GENERIC }));
  it.each(['alice', 'chess-club', 'weather', 'abc'])('ok %s', (n) => expect(classifyName(n, map)).toEqual({ kind: 'ok' }));
  it('a two-char reserved name keeps its reserved rule', () => {
    expect(classifyName('ai', buildOverrides([{ name: 'ai', reason: 'x', category: 'platform' }])).kind).toBe('blocked');
  });
});

const OFFENSIVE_OK = ['cucumber', 'analytics', 'scunthorpe', 'assessment', 'cocktail', 'therapist', 'grape', 'sussex', 'essex', 'classic', 'passage'];
describe('offensive words (obscenity)', () => {
  it.each(['fuck-you', 'fuckyou', 'shitsite', 'niggerz', 'sh1t-site'])('blocked %s with the plain message', (n) =>
    expect(classifyName(n, map)).toEqual({ kind: 'blocked', message: NOT_ALLOWED }));
  it.each(OFFENSIVE_OK)('ok %s', (n) => expect(kind(n)).toBe('ok'));
  it.each(['webmail', 'cpanel', 'sftp', 'exchange'])('an allow override cannot lift technical list entry %s', (n) => {
    expect(classifyName(n, buildOverrides([{ name: n, action: 'allow', reason: 'x' }])).kind).toBe('blocked');
    expect(classifyName(n, buildOverrides([{ name: n, action: 'add', reason: 'x', category: 'generic' }])).kind).toBe('blocked');
  });
  it('an allow override cannot lift an offensive block', () =>
    expect(classifyName('fuckyou', buildOverrides([{ name: 'fuckyou', action: 'allow', reason: 'x' }])).kind).toBe('blocked'));
});

describe('owner overrides', () => {
  it('allow lifts a code-list block, a look-alike block and a request-only rule for that exact name', () => {
    const o = buildOverrides([
      { name: 'github', action: 'allow', reason: 'ok' },
      { name: 'applelogin', action: 'allow', reason: 'ok' },
      { name: 'cloud', action: 'allow', reason: 'ok' },
      { name: 'ai', action: 'allow', reason: 'ok' },
    ]);
    for (const n of ['github', 'applelogin', 'cloud', 'ai']) expect(classifyName(n, o)).toEqual({ kind: 'ok' });
    expect(classifyName('githubx', o).kind).toBe('ok'); // the allowed brand no longer takes part in look-alike checks
    expect(classifyName('paypal', o).kind).toBe('blocked');
    expect(classifyName('apple-login', o).kind).toBe('blocked');
  });
  it('add reserves a new name with its match mode', () => {
    const o = buildOverrides([{ name: 'acmecorp', action: 'add', reason: 'x', category: 'brand', match: 'token' }]);
    expect(classifyName('acmecorp', o).kind).toBe('blocked');
    expect(classifyName('my-acmecorp', o).kind).toBe('blocked');
    expect(classifyName('acmecorp', map).kind).toBe('ok');
  });
});

describe('reserved list', () => {
  it('has 500-800 unique, well-formed entries with valid reasons and match modes', () => {
    expect(RESERVED_LIST.length).toBeGreaterThanOrEqual(500);
    expect(RESERVED_LIST.length).toBeLessThanOrEqual(800);
    const names = RESERVED_LIST.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);
    for (const e of RESERVED_LIST) {
      expect(e.name).toMatch(/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/);
      expect(REASONS).toContain(e.reason);
      expect(['exact', 'token', 'substring']).toContain(e.match);
    }
  });
  it('covers every reason except offensive (that comes from obscenity)', () => {
    const reasons = new Set(RESERVED_LIST.map((e) => e.reason));
    for (const r of ['platform', 'technical', 'trust', 'brand', 'country', 'generic']) expect(reasons.has(r as never)).toBe(true);
    expect(reasons.has('offensive')).toBe(false);
  });
  it('has the agreed match modes', () => {
    const by = (n: string) => RESERVED_LIST.find((e) => e.name === n)?.match;
    expect([by('github'), by('paypal'), by('docker'), by('amazon'), by('apple'), by('login'), by('bank')]).toEqual(['exact', 'substring', 'exact', 'token', 'exact', 'token', 'exact']);
    expect(RESERVED_LIST.filter((e) => e.match === 'substring').length).toBeLessThanOrEqual(45);
    expect(RESERVED_LIST.some((e) => ['juniper', 'jihad'].includes(e.name))).toBe(false);
  });
  it('classifies quickly (average per call, robust to a loaded machine)', () => {
    const calls = 2000;
    classifyName('warm-up-call', map);
    const t = performance.now();
    for (let i = 0; i < calls; i++) classifyName('my-very-long-community-project-name-' + (i % 50), map);
    expect((performance.now() - t) / calls).toBeLessThan(2);
  });
});

describe('rule 1b: length and repeated characters (new names only)', () => {
  const TOO_LONG = 'Pod names can be up to 32 characters. Try a shorter one.';
  const REPEATS = "That name has one character 5 or more times in a row. Try a word or your project's name.";
  it('allows exactly 32 characters', () => {
    expect(kind('my-portfolio-site-for-2027-proj1')).toBe('ok');
    expect('my-portfolio-site-for-2027-proj1').toHaveLength(32);
  });
  it.each(['abcdefghijklmnopqrstuvwxyz0123456', 'johnsmith-photography-portfolio-site', 'nnnnnnnnnnnnnnnnnnnnnnnnnnnneeeeeeeeeeeeeooooooooooooooooohhhhh'])(
    'refuses %s as too long',
    (n) => {
      expect(n.length).toBeGreaterThan(32);
      expect(classifyName(n, map)).toEqual({ kind: 'invalid', message: TOO_LONG });
    },
  );
  it.each(['nnnnnhello', 'abc00000', 'my-----app', 'zzzzz', 'hi-aaaaaaaa'])('refuses %s for a run of 5+', (n) => {
    expect(classifyName(n, map)).toEqual({ kind: 'invalid', message: REPEATS });
  });
  it.each(['aaaa-tools', 'app-2000', 'zzzz', 'hello-1111-x', 'bookkeeper', 'my---app'])('keeps %s (runs of 4 or less)', (n) => {
    expect(kind(n)).not.toBe('invalid');
  });
  it('an owner allow row never lifts it', () => {
    const allow = buildOverrides([{ name: 'zzzzzz', action: 'allow' }]);
    expect(classifyName('zzzzzz', allow).kind).toBe('invalid');
  });
  it('over 63 is still the format message', () => {
    expect(msg('x'.repeat(64))).toBe(FORMAT);
  });
});

describe('takenMessage keeps suggestions inside the name rules', () => {
  it('two suggestions for a short name', () => expect(takenMessage('alice')).toBe('Taken. Try alice-dev or alicecodes.'));
  it('drops ones over 32 characters', () => {
    expect(takenMessage('abcdefghijklmnopqrstuvwxyz12')).toBe('Taken. Try abcdefghijklmnopqrstuvwxyz12-dev.');
    expect(takenMessage('abcdefghijklmnopqrstuvwxyz1234')).toBe('Taken. Try another name.');
  });
  it('drops ones that make a run of 5', () => expect(takenMessage('abcccc')).toBe('Taken. Try abcccc-dev.'));
});

/**
 * Names of the services Podu itself runs on. Public guide and home text must never name them: hosts appear only as
 * places users point their pods. (Vercel and Cloudflare are left out on purpose: they are hosts users pick.)
 */
export const OWN_PROVIDERS = /supabase|turso|spaceship|azure|microsoft|cron-job|anthropic|claude/i;

/**
 * The exact names of hosts users pick that share a word with OWN_PROVIDERS (the Azure Static Web Apps guide, its slug and its host suffix). Only
 * these phrases are allowed; any other use of the word still fails the check.
 */
const PICKED_HOST_NAMES = /Azure Static Web Apps|Azure portal|azurestaticapps\.net|azure-static-web-apps/g;

/** `text` without the picked-host names above, for matching against OWN_PROVIDERS. */
export const withoutPickedHosts = (text: string): string => text.replace(PICKED_HOST_NAMES, '');

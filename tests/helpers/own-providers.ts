export const OWN_PROVIDERS = /supabase|turso|spaceship|azure|microsoft|cron-job|anthropic|claude/i;

const PICKED_HOST_NAMES = /Azure Static Web Apps|Azure portal|azurestaticapps\.net|azure-static-web-apps/g;

export const withoutPickedHosts = (text: string): string => text.replace(PICKED_HOST_NAMES, '');

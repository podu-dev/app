export const REQUEST_REASON_MIN = 10;
export const REQUEST_REASON_MAX = 500;

export const MAX_OPEN_NAME_REQUESTS = 3;

export const BRAND_REFUSAL = {
  label: 'Name tied to a brand or trademark',
  note: 'Name tied to a brand or trademark. We approve email and nameserver requests unless the pod name is tied to a well-known brand or trademark. See https://www.podu.dev/rules#requests',
} as const;

export const REQUEST_REFUSAL_PRESETS: readonly { label: string; value: string }[] = [{ label: BRAND_REFUSAL.label, value: BRAND_REFUSAL.note }];

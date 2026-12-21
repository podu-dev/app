/**
 * Labels that belong to the platform when they sit at the pod position (the last label of a relative name). `_psl` is
 * the Public Suffix List proof; `_vercel` is the shared Vercel verification set, written only by its own shared-set
 * path, never as a pod. The `_` labels here are also refused as a pod's own TXT names (txt-presets.ts PODU_TXT_LABELS),
 * except preset names and mail-policy names. Pure, no imports, so the client forms and the content scripts can use it.
 */
export const PLATFORM_LABELS: ReadonlySet<string> = new Set([
  'www', '_dmarc', '_domainkey', 'autodiscover', '_dnsauth', '_acme-challenge', '_mta-sts', 'mta-sts', '_smtp', '_tls',
  'selector1', 'selector2', 'enterpriseregistration', 'enterpriseenrollment', 'lyncdiscover', 'sip', 'msoid',
  '_github-challenge-podu-dev', '_gh-podu-dev-o', 'google-site-verification', '*', '_psl', '_vercel', '_bimi',
]);

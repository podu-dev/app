/**
 * Policy texts are stored once as structured content: the site pages render them and `npm run security:md` turns
 * the security policy into SECURITY.md. Inline links use one tiny markup only: [text](url).
 *
 * These files are also loaded by plain Node (type stripping) from scripts/security-md.mts, so they use relative
 * imports only (no `@/` alias) and no TypeScript-only runtime syntax such as enums.
 */

/** A paragraph (string) or a bulleted list. */
export type PolicyBlock = string | { list: string[] };

export type PolicySection = {
  /** The anchor id on the page (lower-case, hyphens). */
  id: string;
  heading: string;
  blocks: PolicyBlock[];
};

export type PolicySlug = 'terms' | 'privacy' | 'acceptable-use' | 'abuse' | 'security';

export type Policy = {
  slug: PolicySlug;
  title: string;
  /** One plain-English paragraph shown above everything else. */
  summary: string;
  /** ISO date (YYYY-MM-DD). */
  updated: string;
  sections: PolicySection[];
};

const MAX_INPUT = 100;
const SUFFIX = '.podu.dev';
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//;

/**
 * The looked-up name, normalised like the checker (trim, lower-case), so a pasted address finds its pod: a scheme
 * (https://), anything from the first "/" on, a trailing dot and a trailing ".podu.dev" are removed. A bare
 * "podu.dev" stays as typed (the checker explains it). Empty when there is none.
 */
export function lookupName(raw: string | string[] | undefined): string {
  const v = (Array.isArray(raw) ? raw[0] : raw) ?? '';
  const host = v.trim().toLowerCase().replace(SCHEME, '').split('/')[0].replace(/\.$/, '');
  const bare = host.endsWith(SUFFIX) && host.length > SUFFIX.length ? host.slice(0, -SUFFIX.length) : host;
  return bare.slice(0, MAX_INPUT);
}

export const LOOKUP_MAX_INPUT = MAX_INPUT;

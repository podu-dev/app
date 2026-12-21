import type { Announcement } from './rules';

/**
 * What a page or the public endpoint gets of an announcement: the text and how it shows, never who sees it, where,
 * its dates or who wrote it. `version` is the updated time in ms, so a browser can tell an edited message apart.
 */
export type PublicAnnouncement = Pick<Announcement, 'id' | 'kind' | 'tone' | 'title' | 'body' | 'linkText' | 'linkUrl' | 'showOnce'> & {
  version: number;
};

export function publicAnnouncement(a: Announcement): PublicAnnouncement {
  return {
    id: a.id,
    kind: a.kind,
    tone: a.tone,
    title: a.title,
    body: a.body,
    linkText: a.linkText,
    linkUrl: a.linkUrl,
    showOnce: a.showOnce,
    version: a.updatedAt.getTime(),
  };
}

/** True for an https address on podu.dev or one of its subdomains (a link that stays on Podu). */
export function isPoduLink(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'podu.dev' || host.endsWith('.podu.dev');
  } catch {
    return false;
  }
}

/** True when the address parses as an absolute https URL. */
function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The link to draw, or null unless both the text and the address are there. The form only stores https addresses;
 * this checks again, so a row changed some other way can never put a script or plain http link on a page.
 */
export function announcementLink(a: Pick<PublicAnnouncement, 'linkText' | 'linkUrl'>): { text: string; href: string; rel: 'noopener' | undefined } | null {
  if (!a.linkText || !a.linkUrl || !isHttps(a.linkUrl)) return null;
  return { text: a.linkText, href: a.linkUrl, rel: isPoduLink(a.linkUrl) ? undefined : 'noopener' };
}

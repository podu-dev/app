import type { Announcement } from './rules';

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

export function isPoduLink(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'podu.dev' || host.endsWith('.podu.dev');
  } catch {
    return false;
  }
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function announcementLink(a: Pick<PublicAnnouncement, 'linkText' | 'linkUrl'>): { text: string; href: string; rel: 'noopener' | undefined } | null {
  if (!a.linkText || !a.linkUrl || !isHttps(a.linkUrl)) return null;
  return { text: a.linkText, href: a.linkUrl, rel: isPoduLink(a.linkUrl) ? undefined : 'noopener' };
}

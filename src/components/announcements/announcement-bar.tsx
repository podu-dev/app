import { Icon } from '@/components/ui/icon';
import { announcementLink, type PublicAnnouncement } from '@/lib/announcements/public';
import s from './announcement-bar.module.css';

/**
 * The announcement bar: a quiet strip above every chrome, full width. Info is calm with a calendar icon; warning is
 * amber with an alert icon. It can't be closed and is a static note (no live region). The title is bold and the text
 * follows; phones show the title only, while screen readers always get both. Everything is rendered as text.
 * `data-launch-bar` lets the sidebar sit below the sticky bar (dash.module.css).
 * `preview` draws the same bar as a plain block for the admin form: no landmark, never sticky, and a link that is
 * shown but not followed.
 */
export function AnnouncementBar({ announcement: a, preview }: { announcement: Pick<PublicAnnouncement, 'tone' | 'title' | 'body' | 'linkText' | 'linkUrl'>; preview?: boolean }) {
  const link = announcementLink(a);
  const cls = [s.bar, a.tone === 'warning' && s.warning, preview && s.preview].filter(Boolean).join(' ');
  const text = (
    <p className={s.text}>
      <Icon name={a.tone === 'warning' ? 'alert' : 'calendar'} small className={s.icon} />
      <span className={s.line}>
        <b>{a.title}</b>
        {a.body && <span className={s.body}> {a.body}</span>}
      </span>
      {link &&
        (preview ? (
          // The preview draws the link but never follows it: leaving would lose what the admin typed.
          <a role="link" aria-disabled="true" className={s.link}>
            {link.text}
          </a>
        ) : (
          <a href={link.href} rel={link.rel} className={s.link}>
            {link.text}
          </a>
        ))}
    </p>
  );
  if (preview)
    return (
      <div className={cls} data-tone={a.tone}>
        {text}
      </div>
    );
  return (
    <aside className={cls} aria-label="Announcement" data-launch-bar="" data-tone={a.tone}>
      {text}
    </aside>
  );
}

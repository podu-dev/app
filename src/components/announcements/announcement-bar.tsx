import { Icon } from '@/components/ui/icon';
import { announcementLink, type PublicAnnouncement } from '@/lib/announcements/public';
import s from './announcement-bar.module.css';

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

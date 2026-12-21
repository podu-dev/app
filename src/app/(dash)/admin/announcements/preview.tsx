'use client';

import { useId } from 'react';
import { AnnouncementBar } from '@/components/announcements/announcement-bar';
import { AnnouncementPopupPreview } from '@/components/announcements/announcement-popup';
import { announcementLink } from '@/lib/announcements/public';
import type { FormValues } from './form-values';
import s from './announcements.module.css';
import ops from '../ops.module.css';

/** The placeholder title while the box is empty, so the preview always has a shape. */
const NO_TITLE = 'Your title';

/**
 * The live preview beside the form: the real bar, or the popup drawn in the page (never a modal). Text is trimmed as
 * the server will store it; the link shows only when it is a complete https link.
 */
export function AnnouncementPreview({ values: v }: { values: FormValues }) {
  const id = useId();
  const content = {
    tone: v.tone,
    title: v.title.trim() || NO_TITLE,
    body: v.body.trim(),
    linkText: v.linkText.trim() || null,
    linkUrl: v.linkUrl.trim() || null,
  };
  // announcementLink drops anything that isn't https, as on the real pages.
  const shown = announcementLink(content) ? content : { ...content, linkText: null, linkUrl: null };
  return (
    <section className={ops.panel} aria-labelledby={`${id}-h`}>
      <div className={ops.panelHead}>
        <h2 id={`${id}-h`} className={ops.h3}>
          Preview
        </h2>
        <span className={ops.small}>{v.kind === 'bar' ? 'Bar at the top of every page' : 'Popup after the page loads'}</span>
      </div>
      {v.kind === 'bar' ? (
        <>
          <div className={`${s.stage} ${s.stageBar}`}>
            <AnnouncementBar announcement={shown} preview />
          </div>
          <p className={s.stageNote}>Wide screens show the bar on one line and cut long text. Phones show the title only.</p>
        </>
      ) : (
        <div className={`${s.stage} ${s.stagePopup}`}>
          <AnnouncementPopupPreview announcement={shown} />
        </div>
      )}
    </section>
  );
}

import Link from 'next/link';
import type { Metadata } from 'next';
import btn from '@/components/button.module.css';
import { SlimChrome } from '@/components/slim-chrome';
import { Page, PageHead, Split, pageCss } from '@/components/ui/page';
import { ABUSE_REPORT as R } from '@/content/policies/pages';
import { pageMetadata } from '@/lib/seo';
import { ReportFormFromUrl } from './report-form';
import s from './report.module.css';
import '@/components/recaptcha-badge.css';

export const metadata: Metadata = {
  ...pageMetadata({ path: '/report', title: R.title, description: R.page.description }),
  robots: { index: false, follow: false },
};

/**
 * The abuse report form: where the public site's "Report a pod" links go
 * (`/report?pod=<name>`). Public on the dashboard (no sign-in; reCAPTCHA guards it). `?pod=` prefills the pod when it
 * is a valid name. Static: the prefill happens after load, and the header's "Sign in" is the same for everyone
 * (sign-in sends a signed-in visitor straight on to My Pods).
 */
export default function ReportPage() {
  return (
    <SlimChrome
      action={
        <Link href="/signin" className={`${btn.secondary} ${btn.sm}`}>
          Sign in
        </Link>
      }
    >
      <Page centred>
        <PageHead title={R.title} sub={`Tell us which pod and what's wrong. ${R.note}`} />
        <Split
          asideLabel="About reports"
          aside={
            <>
              <section className={pageCss.section} aria-labelledby="report-next">
                <h2 id="report-next" className={pageCss.sectionTitle}>
                  What happens next
                </h2>
                <p className={pageCss.small}>
                  We aim to act on clear phishing within 24 hours. A pod we take down gets a note to its owner saying why. If you leave an email, we&apos;ll
                  tell you what we did.
                </p>
              </section>
              <hr className={pageCss.rule} />
              <section className={pageCss.section} aria-labelledby="report-email">
                <h2 id="report-email" className={pageCss.sectionTitle}>
                  Prefer email?
                </h2>
                <p className={`${pageCss.small} ${s.alt}`}>
                  Write to <a href={`mailto:${R.email.address}`}>{R.email.address}</a>
                  {R.email.middle} <a href={R.email.link.href}>{R.email.link.text}</a>
                  {R.email.after}
                </p>
              </section>
            </>
          }
        >
          {/* /report#report (links from the public site and the policies) lands on the form, not on the notes beside it. */}
          <div id={R.id} className={s.anchor}>
            <ReportFormFromUrl />
          </div>
        </Split>
      </Page>
    </SlimChrome>
  );
}

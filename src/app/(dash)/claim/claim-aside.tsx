import { pageCss } from '@/components/ui/page';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import s from './claim.module.css';

const plural = (n: number) => (n === 1 ? 'pod' : 'pods');

/**
 * The Claim page's side column: how claiming works and the name rules. Static text, so a server component: the page
 * passes it to the client ClaimForm as `aside`, and only the form itself hydrates (Lighthouse 2026-11-23).
 */
export function ClaimAside({ limit, siteUrl }: { limit: number; siteUrl: string }) {
  return (
    <>
      <section className={`${pageCss.panel} ${s.asidePanel}`} aria-labelledby="claim-how">
        <h2 id="claim-how" className={pageCss.sectionTitle}>
          How it works
        </h2>
        <ol className={pageCss.steps}>
          <li>
            <span>
              <b>Claim</b> the name. Instant.
            </span>
          </li>
          <li>
            <span>
              <b>Point</b> it at Vercel, Netlify, GitHub Pages or your own server, from its page in My Pods, within {RESERVE_DAYS} days.
            </span>
          </li>
          <li>
            <span>
              <b>Live</b> about a minute later.
            </span>
          </li>
        </ol>
      </section>
      <section className={`${pageCss.panel} ${s.asidePanel}`} aria-labelledby="claim-rules">
        <h2 id="claim-rules" className={pageCss.sectionTitle}>
          Name rules
        </h2>
        <p className={pageCss.small}>
          Lowercase letters, numbers and hyphens. Brand and reserved names are refused at the check, not after. Up to {limit} {plural(limit)} per
          account; the account you sign in with needs to be at least 30 days old.
        </p>
        <a href={`${siteUrl}/rules`} className={s.noteLink}>
          Full rules<span aria-hidden="true"> ↗</span>
        </a>
      </section>
    </>
  );
}

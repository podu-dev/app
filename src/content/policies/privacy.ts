import { OPERATOR, POLICIES_UPDATED, REPORT_URL, mail } from './contacts';
import { RESERVE_DAYS } from '../../lib/pods/constants';
import type { Policy } from './types';

export const privacy: Policy = {
  slug: 'privacy',
  title: 'Privacy Policy',
  summary:
    `We keep as little as we can. You sign in with GitHub or GitLab, and we store that account’s id, username and creation date, and its primary email address if the provider says it is verified. Your pods are public: anyone can see their names, where they point and when you claimed them in Look up at www.podu.dev, with your username partly hidden (for example “Ia****l”), and their records in DNS. We don’t run ads, analytics or tracking, we don’t sell data, and we only use sign-in cookies, Google reCAPTCHA on the claim and [report forms](${REPORT_URL}), and Cloudflare Turnstile on the name check and Look up at www.podu.dev. Some checks on names and pods are automatic, and a person reviews any appeal. Logs, closed reports and decided requests are deleted after 30 days. You can delete your pods in My Pods and then your account in Account and data, or write to privacy@podu.dev to see, fix or delete your data, free of charge.`,
  updated: POLICIES_UPDATED,
  sections: [
    {
      id: 'who',
      heading: 'Who is responsible',
      blocks: [
        `Podu is run by ${OPERATOR.name}, based in ${OPERATOR.place}. We decide how your data is used (we are the “controller”). For any privacy question or request, write to ${mail('privacy')}. Our postal address is ${OPERATOR.address}.`,
      ],
    },
    {
      id: 'what-we-collect',
      heading: 'What we collect',
      blocks: [
        'You sign in with GitHub or GitLab. For each account you sign in with, we store these details, which come from that account each time you sign in:',
        {
          list: [
            'its numeric id and username (login);',
            'the date it was created, to check the 30-day rule;',
            'its primary email address, only if the provider says the address is verified (GitHub) or confirmed (GitLab);',
            'the time you last signed in with it.',
          ],
        },
        'From GitLab we use only your account id, username, account creation date, primary email address and whether that address is confirmed, for the same purposes as the details from GitHub. We store nothing else from your GitLab profile.',
        'One person has one Podu account. The first time you sign in with a second provider, if its verified email address matches the email address of an existing Podu account, the new sign-in is added to that account and we email that address to say so. An unverified address is never used for this. Your pods and your pod limit belong to your Podu account, so a second provider gives you no extra pods.',
        'We also keep a few fields about your account: whether you are an admin, whether and why your account is banned, and any personal pod limit we set for you, with the reason.',
        'For each pod, we store its name, where it points (the host), its DNS records, the description you give it, its status, the results of our scans and the dates it was claimed and changed. We also keep a journal of the DNS records Podu created, so we only ever change our own records.',
        'If you add host verification values, we store each value, its pod and when it is removed.',
        'If you turn on automatic IP updates for a pod, we store a hash of its token and when it was made and last used. An update uses the address it comes from only to set that pod’s A record.',
        'An audit log of changes: who made the change (username and account id), what they did, which pod, the records before and after, and when.',
        'For rate limits, a keyed hash (HMAC) of your IP address. Podu does not store your raw IP address.',
        'If you report a pod: the pod name, the reason, the details you write and, if you choose to give it, your email address.',
        'If you send a request, we store it with its status, when it was sent and decided, and our decision note:',
        {
          list: [
            'NS delegation: the pod, the nameservers you asked for and your reason;',
            'email (MX) records: the pod, the mail servers with their priorities, the name of your email provider and your reason;',
            'a special name: the name, the host and target you asked for and your reason.',
          ],
        },
        'Pod details and requests come from you. Scan results come from our own checks. A report about a pod comes from the person who sends it.',
        'Podu itself collects nothing else about you: no location, no device fingerprint, no browsing history.',
      ],
    },
    {
      id: 'public',
      heading: 'What is public',
      blocks: [
        'Podu is open by design, to keep the service transparent and abuse easy to spot:',
        {
          list: [
            'Anyone can find a pod by name in [Look up](/lookup) at www.podu.dev and see the owner’s username, partly hidden, where it points, its records and its claim date.',
            'The pod lookup page and its public API show a pod’s owner (the username of the account they first signed in with, partly hidden: only its first two and last characters, or its first character if it is short, followed by four stars), its history and, unless it was taken down, its records and the result of its latest safety scan (clean or flagged). The history shows when the pod was claimed and changed, with the owner’s username partly hidden in the same way, and when it was taken down, shown as “Podu”. Records are shown as they are in DNS, so a record that contains your username (for example a target like `you.github.io`) shows it in full.',
            'A pod you have claimed but not pointed yet shows as reserved in Look up, with your username partly hidden, the claim date and any TXT records it has.',
            'DNS records are public by nature. Anyone can look them up.',
            'If you add a host verification value, it is published in a shared DNS record at _vercel.podu.dev, next to other users’ values. It is public in DNS and shown with your pod in Look up, until it is removed after 14 days or sooner if you remove it.',
            'Email authentication records (SPF, DMARC and DKIM) are public DNS data, like any other pod record.',
          ],
        },
        'The text of your reports and requests, your email address and the email provider you name are never published. An approved name request becomes a public pod, and the records added by an approved NS or email request are public like any other pod record.',
      ],
    },
    {
      id: 'why',
      heading: 'Why we use it',
      blocks: [
        {
          list: [
            'To provide the service you asked for: sign-in, claiming and managing pods, and emails about your pods. This is needed to perform our agreement with you (the [Terms](/terms)).',
            'For security and to prevent abuse: the account age check, rate limits, the Google Safe Browsing checks, our scans (daily in the week after a pod is pointed or repointed, then weekly), the AI page check, handling reports, the audit log and Look up. We rely on legitimate interests: ours, our users’ and those of people who visit pods, in keeping podu.dev safe and trusted. We have weighed these against your interests. We use as little data as we can, scans look at the pod and where it points, not at you, the AI page check reads only the pod’s public page and nothing about the account holder, and Look up shows only part of your username, and DNS data, which is public by nature.',
            'To meet legal obligations, for example answering a valid legal request.',
          ],
        },
        'We email you only about the service, for example claims, scan warnings, releases, takedowns, decisions on your requests, appeals and changes to these policies. No newsletters and no marketing. We do not use your data for advertising, analytics or profiling, and we never sell it.',
      ],
    },
    {
      id: 'automated-decisions',
      heading: 'Automatic decisions',
      blocks: [
        'Some decisions about names and pods are made by software, without a person:',
        {
          list: [
            'the name check, which refuses names our rules don’t allow, such as reserved, technical or offensive names, when you claim one;',
            'the Google Safe Browsing check, which refuses a target Google lists, and suspends a pod at once if a scan finds it listed;',
            'the scans, which release a pod that points at nothing for 14 days, or whose site does not answer for 90 days and still does not answer 14 days after our warning email;',
            `the pointing clock, which releases a new pod that is not pointed within ${RESERVE_DAYS} days of the claim.`,
          ],
        },
        'The AI page check is not one of them: it reads the public page of a pod in the week after it is pointed or repointed and can only flag the pod. A person reviews every flag and decides.',
        `Every automatic suspension can be appealed and is reviewed by a person: see [Appeals](/abuse#appeals). If a name is refused, write to ${mail('support')}, or ask for it with a name request where the claim page offers one. A released name is free again, so you can claim it again. The [Terms](/terms#automated-decisions) explain these checks.`,
      ],
    },
    {
      id: 'retention',
      heading: 'How long we keep it',
      blocks: [
        {
          list: [
            'Audit log, including what our scans did: 30 days. A pod keeps only the result of its latest scan.',
            'Hashed IP addresses for rate limits: 48 hours.',
            'Abuse reports: 30 days after the report is closed. A report that led to a takedown is kept while the pod stays taken down. The copy in our support desk follows the same rule.',
            'NS and email (MX) requests: 30 days after the decision, or sooner if you delete the pod.',
            'Special name requests: 30 days after the decision, or sooner if your account is deleted.',
            'Host verification values: 14 days after you add them, or sooner if you remove them or the pod goes.',
            'Your account: until you delete it in Account and data, or while you have pods or open requests. If you have neither, we delete it 12 months after your last sign-in.',
            'Pods: when you delete a pod or it is released, we remove its row at once, or within minutes if removing its DNS records has to be retried. Its history stays in the audit log for 30 days. It leaves Look up at once, and its DNS records go within minutes.',
            'Suspended (taken-down) pods stay as evidence until we release them. Takedown and ban details are kept on the pod and the account for as long as the takedown or ban lasts.',
            'Backups: backup providers keep a copy of accounts, pods with their records, open and approved requests, takedown and ban details, and a record of the DNS entries Podu created, made every night. We keep the last 14 nightly copies; older copies are deleted, so deleted data leaves the backups once 14 newer copies exist. Backups hold no logs and no IP addresses of visitors or of people signing in. They do include the IPv4 addresses you put in your pods’ records, because those are part of the pods’ public DNS records.',
          ],
        },
      ],
    },
    {
      id: 'sharing',
      heading: 'Who we share it with',
      blocks: [
        'We use a small number of service providers to run Podu. They process data for us, and only what they need:',
        {
          list: [
            'A hosting provider runs the website and app. Its request logs include IP addresses, kept under its own retention.',
            'A database provider stores our Postgres database.',
            'Backup providers store the nightly copies of our database described under [How long we keep it](#retention). They hold no logs and no IP addresses of visitors or of people signing in.',
            'A DNS provider publishes the DNS records for podu.dev.',
            'An email provider sends our emails.',
            'Our own support desk, which runs on a hosting provider, receives each abuse report (the pod, the reason, the details and, if you gave it, your email address) so our team can handle it. If you gave your email address, we use it to reply to you.',
            'GitHub and GitLab: sign-in.',
            `Google: reCAPTCHA (bot checks on the claim and [report forms](${REPORT_URL})) and Safe Browsing. With reCAPTCHA, Google receives your IP address and browser information. Safe Browsing receives where a pod points when you claim or change it or ask for a name, and the pod’s address and where it points during scans.`,
            'Cloudflare: Turnstile, an invisible bot check on the name check and Look up at www.podu.dev. With Turnstile, Cloudflare receives your IP address and browser signals, such as your browser’s user agent. It runs only when you use the name check or Look up.',
            'A scheduling service starts our scheduled jobs. It receives no personal data.',
            'An AI service reads the public page of each pod in the week after it is pointed or repointed, to spot phishing. It receives the page’s address and what the page shows, and nothing about the account holder.',
            'A public DNS-over-HTTPS resolver looks up pod names during scans and the nameservers you ask for in an NS request. It receives no personal data.',
          ],
        },
        'We may share data when the law requires it, or to protect people from harm, for example by reporting child sexual abuse material to the authorities.',
      ],
    },
    {
      id: 'transfers',
      heading: 'International transfers',
      blocks: [
        'Podu is operated from Bangladesh, outside the EU and the UK. Bangladesh has no adequacy decision from the EU or the UK, which means neither has found that its law protects personal data to their standard. We protect your data as this policy describes.',
        'Our providers process data outside Bangladesh and outside the EU and UK, mainly in the USA. Where a provider offers them, we rely on standard contractual clauses or the EU-US Data Privacy Framework to protect your data.',
      ],
    },
    {
      id: 'cookies',
      heading: 'Cookies',
      blocks: [
        'We use only cookies that are strictly needed for what you ask Podu to do:',
        {
          list: [
            'Sign-in cookies from Auth.js: a session token that keeps you signed in, a CSRF token that protects forms, and a callback URL that returns you to the right page after sign-in. Podu’s own admins also get an admin session cookie. They are set only on dash.podu.dev, where you sign in and manage your pods, and are never sent to www.podu.dev or to any pod.',
            `Google reCAPTCHA loads only after you start filling in the claim form or the [report form](${REPORT_URL}), not when a page opens. Google sets its own cookies to tell people from bots. reCAPTCHA is subject to Google’s [Privacy Policy](https://policies.google.com/privacy) and [Terms of Service](https://policies.google.com/terms).`,
            'Cloudflare Turnstile runs only when you use the name check or Look up on www.podu.dev, not when a page opens. It is subject to Cloudflare’s [Turnstile Privacy Addendum](https://www.cloudflare.com/turnstile-privacy-policy/).',
          ],
        },
        'The public site at www.podu.dev sets no cookies at all.',
        `There are no analytics, advertising or tracking cookies, so there is no cookie banner. You can block cookies in your browser, but then you cannot sign in, and the claim and [report forms](${REPORT_URL}) will not work.`,
      ],
    },
    {
      id: 'rights',
      heading: 'Your rights',
      blocks: [
        'Under the GDPR, the UK GDPR, Bangladesh’s personal data protection law and similar laws, you can ask us to:',
        {
          list: [
            'give you a copy of your data (access);',
            'correct it;',
            'delete it;',
            'restrict how we use it, or object to our use based on legitimate interests;',
            'export your pods in a machine-readable format (portability).',
          ],
        },
        `Which of these rights you have depends on the law that applies to you. Email ${mail('privacy')} from the email address on your Podu account. Requests are free of charge. We may ask you to confirm your identity, so we can tell the request is yours. We answer within 30 days. Some data we may need to keep, for example a suspended pod held as evidence. If so, we tell you why.`,
        `You can also delete your data yourself. In My Pods, delete your pods first: a pod that was taken down can’t be deleted by its owner. With no pods left, open Account and data on dash.podu.dev, choose Delete my account and type your username. Your account and your open requests are deleted at once. A banned account can’t be deleted this way, so that a ban can’t be avoided by signing up again: write to ${mail('privacy')} instead, as you can for a taken-down pod.`,
        'You can also complain to a data protection authority, for example the one where you live.',
      ],
    },
    {
      id: 'security',
      heading: 'Security',
      blocks: [
        'All traffic to Podu uses HTTPS. Podu stores only a keyed hash of IP addresses, never the raw address. No system is perfectly secure. If a personal data breach affects you, we will tell you and the relevant authorities where the law requires. If you find a problem, see our [Security policy](/security).',
      ],
    },
    {
      id: 'children',
      heading: 'Age',
      blocks: [
        `Podu is not for anyone under 13. If you are 13 to 17, a parent or guardian must agree to you using Podu. If you believe someone under 13 is using Podu, tell us at ${mail('privacy')} and we will delete their account and pods.`,
      ],
    },
    {
      id: 'changes',
      heading: 'Changes to this policy',
      blocks: [
        'We will post changes on this page at least 14 days before they apply, and email you about material changes, unless a change is needed urgently for legal or security reasons.',
      ],
    },
  ],
};

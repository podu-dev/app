import { POLICIES_UPDATED, REPORT_URL, mail } from './contacts';
import { OFFICIAL_NAMES_TEXT } from './official-names';
import type { Policy } from './types';

export const abuse: Policy = {
  slug: 'abuse',
  title: 'Abuse, takedowns and appeals',
  summary:
    `If a pod is used for phishing, malware, scams or anything else that breaks the [Acceptable Use Policy](/acceptable-use), tell us with the [report form](${REPORT_URL}) or by email. You don’t need an account and your report stays private. A person reviews every report. We can take a pod down, ban the account behind it, and we email the owner the reason. Some checks are automatic, such as Google Safe Browsing. Owners can appeal within 30 days by writing to abuse@podu.dev, and a person reviews every appeal. We publish how many pods we take down and release each month.`,
  updated: POLICIES_UPDATED,
  sections: [
    {
      id: 'how-to-report',
      heading: 'How to report a pod',
      blocks: [
        `Use the [report form](${REPORT_URL}), or write to ${mail('abuse')}. Tell us which pod, what is wrong and what you saw: links and screenshots help. Your email address is optional. If you give it, we may write to you about the report. We never share it with the pod’s owner.`,
        'You can check a pod’s owner, records and history with [Look up a pod](/lookup).',
      ],
    },
    {
      id: 'official-names',
      heading: 'Official podu.dev names',
      blocks: [OFFICIAL_NAMES_TEXT],
    },
    {
      id: 'what-happens',
      heading: 'What happens next',
      blocks: [
        {
          list: [
            'A person reviews the report.',
            'If the pod breaks our rules, we take it down: its DNS records are removed and the pod is suspended.',
            'For serious or repeated abuse we may ban the Podu account, whichever provider it signs in with. All its pods are then suspended.',
            'We email the pod’s owner the reason and how to appeal.',
          ],
        },
        'We aim to act on clear phishing and malware within 24 hours.',
        'A suspended pod stays reserved as evidence until we release it. Its owner cannot edit or delete it in the meantime, and the pod lookup page shows that it was taken down.',
      ],
    },
    {
      id: 'scans',
      heading: 'Our own checks',
      blocks: [
        'Some of our checks are automatic. When a name is claimed, we check it against our name rules and refuse names they don’t allow, such as reserved, technical or offensive names. We also check where a pod points with Google Safe Browsing and refuse a target that Google lists.',
        'We check every pod when it is pointed or repointed, every day for the week after that, and then about once a week. We check that the name resolves, that the site answers, and that it is not listed by Google Safe Browsing. A Safe Browsing match suspends the pod at once, without a person. In the week after a pod is pointed or repointed, an AI service also reads its public page to spot phishing. It only flags the pod for a person to review and never takes a pod down by itself. Pods that point at nothing for 14 days are released, because those records could be taken over. Pods whose site does not answer for 90 days get a warning email and are released 14 days after the warning if they still do not answer. The [Terms](/terms#automated-decisions) explain this in full.',
        `Every automatic suspension can be appealed, as described below, and is reviewed by a person. If a name is refused, write to ${mail('support')}, or ask for it with a name request where the claim page offers one.`,
      ],
    },
    {
      id: 'appeals',
      heading: 'Appeals',
      blocks: [
        `If your pod was taken down, by a person or by an automatic check, or your account was banned, and you think we got it wrong, write to ${mail('abuse')} within 30 days of the decision. Tell us the pod name or your username, and why the decision should change.`,
        'A person reviews every appeal, where possible someone who was not involved in the first decision. We reply within 30 days with the outcome and the reason.',
      ],
    },
    {
      id: 'copyright',
      heading: 'Copyright and other content complaints',
      blocks: [
        'Podu hosts no content. A pod only points DNS at a host its owner chose, so only the host can remove the content itself. Please send notices about content to the host as well. We may still remove a pod for clear or repeated infringement.',
        'Podu is not a US service provider and has no registered DMCA agent. We follow a similar notice and counter-notice process because it is fair to both sides.',
        `To send us a copyright notice, write to ${mail('abuse')} and include:`,
        {
          list: [
            'the work you say is infringed;',
            'the pod (name.podu.dev) and the page where the material appears;',
            'your name, postal address, email address and phone number;',
            'a statement that you believe in good faith that the use is not authorised by the owner, its agent or the law;',
            'a statement that the information in the notice is accurate and that you are the owner of the right, or authorised to act for the owner;',
            'your physical or electronic signature.',
          ],
        },
        `If we act on a notice, we tell the pod’s owner, who can send a counter-notice to ${mail('abuse')} explaining why the material is not infringing.`,
        'Be accurate. If you knowingly misrepresent that material is infringing, or in a counter-notice that it is not, you may be liable for the harm this causes under the law that applies.',
      ],
    },
    {
      id: 'legal-requests',
      heading: 'Legal and law enforcement requests',
      blocks: [`Courts, police and other authorities can send requests and orders to ${mail('legal')}.`],
    },
    {
      id: 'points-of-contact',
      heading: 'Points of contact',
      blocks: [
        'These are our single points of contact under the EU Digital Services Act (Articles 11 and 12). Write to us in English.',
        {
          list: [
            `Authorities, courts and regulators, including the authorities of EU Member States, the European Commission and the European Board for Digital Services: ${mail('legal')}.`,
            `Users of Podu: ${mail('support')} for help with your pods, and ${mail('abuse')} or the [report form](${REPORT_URL}) for abuse reports and appeals.`,
          ],
        },
      ],
    },
    {
      id: 'transparency',
      heading: 'Transparency',
      blocks: [
        `We publish how many pods we took down and released each month, by reason, at [www.podu.dev/transparency](https://www.podu.dev/transparency). It lists each month that had a takedown or release, including the current month so far. It shows counts only. Reports sent through [the form](${REPORT_URL}) or by email, and the people who send them, are never published.`,
      ],
    },
  ],
};

import { OPERATOR, POLICIES_UPDATED, REPORT_URL, mail } from './contacts';
import { LIMITS, RESERVE_DAYS } from '../../lib/pods/constants';
import { REMINDER_TEXT } from './reserve';
import type { Policy } from './types';

export const terms: Policy = {
  slug: 'terms',
  title: 'Terms of Service',
  summary:
    `Podu gives you free name.podu.dev addresses, called pods, that point at a host you choose. It is run by ${OPERATOR.name} in ${OPERATOR.place}. It is free, comes as is, and has no uptime promise. You need to be at least 13 (with a parent’s or guardian’s permission if you are under 18) and sign in with a GitHub or GitLab account that is at least 30 days old. You can hold ${LIMITS.podsPerUser} pods unless we set a different limit for your account, however many ways you sign in. A pod you claim is yours at once, but if you don’t point it within ${RESERVE_DAYS} days it is released. Email (MX) records and your own nameservers are added only on request, checked by a person, and approved unless the pod name is tied to a well-known brand or trademark. Keep your pods lawful and follow the [Acceptable Use Policy](/acceptable-use). We can suspend or release pods that break the rules, stop working, or cause legal trouble. Some checks are automatic, and a person reviews every appeal. You can delete your pods in My Pods, except a pod that is taken down, and then your account in Account and data.`,
  updated: POLICIES_UPDATED,
  sections: [
    {
      id: 'who-we-are',
      heading: 'Who we are',
      blocks: [
        `Podu is run by ${OPERATOR.name}, based in ${OPERATOR.place} (“we”, “us”). Our postal address is ${OPERATOR.address}. These terms are an agreement between you and us. By signing in to Podu or claiming a pod, you agree to them, to the [Acceptable Use Policy](/acceptable-use) and to the way we handle reports described in [Abuse, takedowns and appeals](/abuse). The [Privacy Policy](/privacy) explains what data we keep.`,
        `Legal notices go to ${mail('legal')}. For help with your pods, write to ${mail('support')}.`,
      ],
    },
    {
      id: 'the-service',
      heading: 'What Podu is',
      blocks: [
        'A pod is a name under podu.dev, like alice.podu.dev. Podu creates the DNS records that point your pod at a host you choose, such as Netlify, GitHub Pages, Render or your own server. We do not host your site or store its content. Your host does that.',
        'Podu never issues, stores or sees certificates or private keys. Your host, or your own server, issues the HTTPS certificate for your pod.',
        'Podu is free. There are no ads, no paid tiers and nothing to buy.',
        'Every pod is a public record. Its name, your username (partly hidden), where it points, its records and its claim date are public in [Look up](/lookup) at www.podu.dev, which also shows its history.',
      ],
    },
    {
      id: 'eligibility',
      heading: 'Who can use Podu',
      blocks: [
        {
          list: [
            'You must be at least 13 years old. If you are under 18, you need a parent’s or guardian’s permission to use Podu.',
            'You sign in with GitHub or GitLab. The account you sign in with must be at least 30 days old.',
            'One person has one Podu account. If you sign in with a second provider and its verified email address matches your Podu account, it is added to that account and we email you to say so.',
            'Do not use extra accounts to get more pods or to get around a suspension or ban.',
            'If you use Podu for an organisation, you confirm you may accept these terms for it.',
          ],
        },
      ],
    },
    {
      id: 'limits',
      heading: 'Pods and limits',
      blocks: [
        {
          list: [
            `You can hold up to ${LIMITS.podsPerUser} pods by default. We may set a higher or lower personal limit for your account. The limit is per person: signing in with a second provider gives you no extra pods.`,
            'You can make up to 10 pod changes per hour.',
            'Names are first come, first served. Some names, such as two-letter names and generic words, are available only on request and need our approval.',
            `Claiming takes only the name, and the pod is yours at once. Point it within ${RESERVE_DAYS} days or it is released: point it at a host (a CNAME or A records), or have your own nameservers approved. ${REMINDER_TEXT} Once a pod is released, anyone can claim the name.`,
            'TXT records can sit on the pod name only when the pod points at your own server with A records. Other TXT records go on names that start with an underscore, like _atproto.your-pod. No other names under your pod and no wildcards.',
            'If your host checks your domain with a TXT record on podu.dev itself, you can add its verification value in My Pods. The value is published in a shared DNS record at _vercel.podu.dev, next to other users’ values. It must name your pod, it is public in DNS and in Look up, and it is removed after 14 days.',
            'Email (MX) records and NS delegation (pointing a pod at your own nameservers) are added only on request. A person checks each request. Requests are approved unless the pod name is tied to a well-known brand or trademark. Approved email and nameservers stay while you keep the pod, unless the pod is taken down under the [Acceptable Use Policy](/acceptable-use). Email records can sit only next to A records, not a CNAME. You can remove email records, or switch back from your own nameservers, yourself at any time, unless the pod is taken down or being deleted.',
            'Email authentication records (SPF, DMARC and DKIM) are allowed only while the pod has approved email (MX) records. Removing email removes them too.',
            'A pod is not property. You get the right to use the name while you follow these terms. You may not sell, rent or transfer it.',
          ],
        },
      ],
    },
    {
      id: 'your-responsibilities',
      heading: 'Your responsibilities',
      blocks: [
        {
          list: [
            'Use your pods lawfully and follow the [Acceptable Use Policy](/acceptable-use).',
            'You are responsible for what your pod points at and for the content on that host.',
            'Keep your records accurate. Point a pod only at a host you control or are allowed to use, and remove records you no longer need.',
            'Keep every account you sign in with secure. Anyone who signs in to one of them can change or delete your pods.',
            'Read our emails about your pods, for example a scan warning or a takedown.',
          ],
        },
      ],
    },
    {
      id: 'inactive-pods',
      heading: 'Scans and inactive pods',
      blocks: [
        'We check each pod when it is pointed or repointed, every day for the week after that, and then about once a week: we check that the name resolves, that the site answers over HTTPS or HTTP, and that it is not listed by Google Safe Browsing. We email you the first time a check fails.',
        {
          list: [
            'If your pod points at something that no longer resolves for 14 days, we release it. Records that point at nothing can be taken over by someone else, so we remove them.',
            'If your pod resolves but the site does not answer for 90 days, we email you a warning. If it still does not answer 14 days after the warning, we release it.',
            'If Google Safe Browsing lists your pod, we suspend it at once.',
          ],
        },
        'A released name is free for anyone to claim.',
      ],
    },
    {
      id: 'automated-decisions',
      heading: 'Automatic decisions',
      blocks: [
        'Some decisions are made by software, without a person:',
        {
          list: [
            `Names: when you check or claim a name, we check it automatically against our name rules, for example reserved, technical or offensive names. If we refuse a name you think is fine, write to ${mail('support')}, or ask for it with a name request where the claim page offers one.`,
            'Google Safe Browsing: when you claim or change a pod, we check where it points and refuse a target that Google lists. If a scan finds the pod or its target listed, we suspend the pod at once.',
            'Scans: we release a pod that points at nothing for 14 days, and a pod whose site does not answer for 90 days and still does not answer 14 days after our warning email.',
            `New pods: we release a pod that is not pointed within ${RESERVE_DAYS} days of the claim.`,
            'AI page check: in the week after a pod is pointed or repointed, an AI service reads its public page to spot phishing. It makes no decision. It can only flag the pod, and a person reviews every flag.',
          ],
        },
        'Every automatic suspension can be appealed and is reviewed by a person. See [Appeals](/abuse#appeals).',
      ],
    },
    {
      id: 'our-rights',
      heading: 'What we can do',
      blocks: [
        'We can refuse a name, suspend a pod or release a pod:',
        {
          list: [
            'when it is inactive or points at nothing, as described above;',
            'when it breaks these terms or the [Acceptable Use Policy](/acceptable-use);',
            'for legal reasons, for example a court order or a valid legal notice;',
            'when it conflicts with a brand, trademark or person, or is used to impersonate one. We may then release the name and may reserve it so it can’t be claimed again.',
          ],
        },
        'A suspended pod stays reserved as evidence until we release it. While it is suspended you cannot edit or delete it. We can also ban an account, which suspends all of its pods. We email you the reason and how to appeal. Appeals work as described in [Abuse, takedowns and appeals](/abuse#appeals).',
        'We may change or stop all or part of Podu. Where we can, we give notice on the site and by email first, so you have time to move your projects.',
      ],
    },
    {
      id: 'ending',
      heading: 'Ending your use',
      blocks: [
        'You can delete any of your pods in My Pods, except a pod that is taken down: it stays until we release it. When you delete a pod, its DNS records are removed and the name becomes free for others.',
        `You can stop using Podu whenever you like. Once you have no pods left, you can delete your account in Account and data on dash.podu.dev (Delete my account), or ask us at ${mail('privacy')}. A banned account is deleted only on request to that address. We delete accounts with no pods and no open requests 12 months after the last sign-in.`,
        'We may end your use of Podu if you seriously or repeatedly break these terms. The sections on liability, indemnity and governing law still apply after that.',
      ],
    },
    {
      id: 'no-warranty',
      heading: 'No warranty',
      blocks: [
        'Podu is free and provided “as is” and “as available”. There is no service level agreement. To the maximum extent the law allows, we make no promises that Podu will be available, fast, secure or free of errors, or that a name will stay available to you. DNS changes can take time to reach everyone. Keep your own copy of your records.',
      ],
    },
    {
      id: 'liability',
      heading: 'Limits on our liability',
      blocks: [
        'To the maximum extent the law allows:',
        {
          list: [
            'we are not liable for indirect or consequential loss, such as lost profits, lost data, lost business or lost reputation;',
            'our total liability to you for all claims about Podu is limited to the amount you paid us in the 12 months before the claim, which is zero.',
          ],
        },
        'Nothing in these terms limits liability that cannot be limited by law, such as liability for fraud, or for death or personal injury caused by negligence.',
      ],
    },
    {
      id: 'indemnity',
      heading: 'Claims about your pods',
      blocks: [
        'To the extent the law allows, you agree to cover our reasonable costs and losses from claims by others that arise from your use of Podu or from what your pods point at, for example a claim that your site infringes someone’s rights.',
      ],
    },
    {
      id: 'law',
      heading: 'Governing law',
      blocks: [
        'These terms are governed by the laws of Bangladesh, and the courts of Dhaka handle disputes. If you live in a country whose consumer protection laws give you rights that cannot be removed by agreement, these terms do not take those rights away.',
      ],
    },
    {
      id: 'changes',
      heading: 'Changes to these terms',
      blocks: [
        'We will post changes on this page at least 14 days before they apply, and email you about material changes. If a change is needed urgently for legal or security reasons, it can apply sooner. If you keep using Podu after a change applies, the new terms apply to you. If you do not agree, delete your pods and stop using Podu.',
        'If a court finds part of these terms invalid, the rest still applies. If we do not enforce a term straight away, we can still enforce it later.',
      ],
    },
    {
      id: 'contact',
      heading: 'Contact',
      blocks: [
        `Legal notices: ${mail('legal')}. Help with your pods: ${mail('support')}. Abuse reports: ${mail('abuse')} or the [report form](${REPORT_URL}). Privacy: ${mail('privacy')}. Security issues: ${mail('security')}.`,
      ],
    },
  ],
};

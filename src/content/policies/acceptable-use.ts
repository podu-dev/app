import { POLICIES_UPDATED, REPORT_URL, mail } from './contacts';
import type { Policy } from './types';

export const acceptableUse: Policy = {
  slug: 'acceptable-use',
  title: 'Acceptable Use Policy',
  summary:
    'Every pod shares the podu.dev name, so one bad pod can get the whole domain blocked by browsers and break everyone’s pod. Use your pods for real projects you run, and point them only at hosts you are allowed to use. No phishing, malware, scams, spam, impersonation, illegal content or abuse of any kind. Break these rules and we take the pod down, and we may ban the account.',
  updated: POLICIES_UPDATED,
  sections: [
    {
      id: 'not-allowed',
      heading: 'What is not allowed',
      blocks: [
        'Do not use a pod, or the site it points at, for any of these:',
        {
          list: [
            'Phishing, and fake login or payment pages, even as a “demo” or for a “security test”.',
            'Malware: serving, linking to or controlling harmful software, including command-and-control servers. This includes telling visitors to turn off, ignore or click past antivirus or browser security warnings (such as “Run anyway”) to run a download.',
            'Pirated or cracked software, games, films, music or books, or anything else you have no right to share, including hosting or linking to someone else’s paid game or app.',
            'Scams and fraud, including fake giveaways and crypto scams.',
            'Impersonating a brand, company or person.',
            'Spam, including email spam sent through a pod’s MX records.',
            'Illegal content. Child sexual abuse material is reported to the authorities.',
            'Harassment, doxxing (publishing someone’s private details) and hate against people or groups.',
            'Crypto-mining in visitors’ browsers or on systems without their owner’s permission.',
            'Open proxies or relays used for abuse.',
            'URL shorteners and redirect farms.',
          ],
        },
      ],
    },
    {
      id: 'names',
      heading: 'Fair use of names',
      blocks: [
        'Names are first come, first served. To keep them fair for everyone:',
        {
          list: [
            'Claim names for projects you actually run. Do not claim names just to hold them (squatting).',
            'Do not sell, rent or trade pods, and do not claim names in bulk.',
            'Do not use several accounts, on GitHub, GitLab or anywhere else, or several pods, to get around a limit, a suspension or a ban.',
            'Do not claim a name that copies a brand or person to mislead people. If a name conflicts with a brand or trademark, we may release the name and may reserve it so it can’t be claimed again.',
          ],
        },
      ],
    },
    {
      id: 'pointing',
      heading: 'Where pods point',
      blocks: [
        {
          list: [
            'Point a pod only at infrastructure you control or have permission to use. Do not point it at someone else’s server or service without their permission.',
            'Keep your records current. Remove records for projects you have shut down, because records that point at nothing can be taken over by someone else.',
            'Email (MX) records and your own nameservers are added only on request, and a person checks each request. Requests are approved unless the pod name is tied to a well-known brand or trademark. Approved email and nameservers stay while you keep the pod, unless the pod is taken down under this policy. Ask only for mail servers and nameservers you run or are allowed to use.',
            'Email authentication records (SPF, DMARC and DKIM) are allowed only while the pod has approved email. Use them only for mail you send from your pod.',
            'If we approve NS delegation for your pod, you are responsible for everything under it. Do not use it to create names that break these rules, or to hide them from our scans.',
          ],
        },
      ],
    },
    {
      id: 'enforcement',
      heading: 'What happens if you break the rules',
      blocks: [
        'We may take the pod down: its DNS records are removed and the pod is suspended. For serious or repeated abuse we may ban the account, which suspends all its pods. We email you the reason, and you can appeal. See [Abuse, takedowns and appeals](/abuse) for how this works.',
        `To report a pod that breaks these rules, use the [report form](${REPORT_URL}) or write to ${mail('abuse')}.`,
      ],
    },
  ],
};

# Security policy

Last updated: 11 December 2026

> Found a security problem in Podu? Email security@podu.dev. We acknowledge reports within 3 working days and won’t take legal action against good-faith research that follows the rules below. We don’t pay bounties, but we’re happy to credit you. A pod that hosts something harmful is an abuse issue, not a security bug: report it on [/abuse](https://www.podu.dev/abuse).

## How to report

Email [security@podu.dev](mailto:security@podu.dev), in English. Please include what you found, the steps to reproduce it and the impact you think it has. Our contact details are also in [/.well-known/security.txt](https://www.podu.dev/.well-known/security.txt).

We acknowledge your report within 3 working days. We aim to tell you what we plan to do and to keep you updated until it is fixed.

## What is in scope

The Podu website and app at www.podu.dev, its API, sign-in, and the way Podu manages DNS records for pods. The code is published at [github.com/podu-dev/app](https://github.com/podu-dev/app) from launch day.

## What is out of scope

- Sites that users host elsewhere and point their pods at. Report harmful ones on [/abuse](https://www.podu.dev/abuse).
- Missing security headers or cookie flags with no real impact.
- Ways around rate limits with no real impact. Use your judgement: tell us if you think it matters.
- Reports from automated scanners with no proof of a real problem.
- Problems in GitHub, GitLab, Google or our other providers. Report those to the provider.

## Rules for research

- Test only with your own account and your own pods. Do not touch other users’ pods or data.
- Do not access, change or delete other people’s data. If you see someone else’s data by accident, stop and tell us.
- Do not disrupt the service: no denial-of-service, and no high-volume automated scanning.
- No social engineering or phishing of our team or users, and no physical attacks.
- Give us reasonable time to fix the problem before you publish it.

## Safe harbour

If you research in good faith and follow these rules, avoiding privacy violations, data destruction and service disruption, we will treat your work as authorised, and we will not take legal action against you. If you are unsure whether something is allowed, ask us first.

## Disclosure and credit

We follow coordinated disclosure. By default we ask you to wait 90 days from your report, or until a fix is out if that is sooner, before you publish. We can agree a different timeline together.

We don’t offer a paid bounty. If you would like, we thank you by name in our release notes.

---

This policy is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source: [github.com/podu-dev/app](https://github.com/podu-dev/app) (SECURITY.md). Also published at [www.podu.dev/security](https://www.podu.dev/security).

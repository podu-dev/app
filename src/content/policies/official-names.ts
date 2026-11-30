import { REPORT_URL } from './contacts';

export const OFFICIAL_NAMES = ['www.podu.dev', 'dash.podu.dev', 'podu.dev'] as const;

export const OFFICIAL_NAMES_TEXT =
  `The only websites Podu runs are www.podu.dev, dash.podu.dev, where you sign in and manage your pods, and podu.dev, which redirects to www.podu.dev. Apart from a few technical names that Podu keeps for its own email and services and for domain checks (like _psl, and _vercel, where users publish their own host checks), every other name under podu.dev is a pod run by one of our users, not by us. Podu never asks for your password or payment details on a pod. If a pod pretends to be Podu, [report it](${REPORT_URL}).`;

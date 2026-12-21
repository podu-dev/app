
import { SIGN_IN_LIMIT } from '@/lib/api/limit';
import type { SignInNotice } from '@/lib/auth/signin-notice';

/** What the sign-in notice cookie's codes say (src/lib/auth/signin-notice.ts). */
export const NOTICE_TEXT: Record<SignInNotice, string> = {
  // A new account whose provider has no verified email for it (src/lib/auth/accounts.ts).
  NoVerifiedEmail: 'Podu needs a verified email address on the account you sign in with. Verify one at GitHub or GitLab, then try again.',
  // The per-address sign-in limit (actions.ts).
  RateLimited: SIGN_IN_LIMIT.error,
};

/** ?error=AccessDenied: the provider or Podu turned the sign-in down. Names no provider (any of them can send it). */
export const ACCESS_DENIED_TEXT = "Sign-in didn't go through. Try again, or write to support@podu.dev if it keeps happening.";

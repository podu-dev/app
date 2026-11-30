import { SIGN_IN_LIMIT } from '@/lib/api/limit';
import type { SignInNotice } from '@/lib/auth/signin-notice';

export const NOTICE_TEXT: Record<SignInNotice, string> = {
  NoVerifiedEmail: 'Podu needs a verified email address on the account you sign in with. Verify one at GitHub or GitLab, then try again.',
  RateLimited: SIGN_IN_LIMIT.error,
};

export const ACCESS_DENIED_TEXT = "Sign-in didn't go through. Try again, or write to support@podu.dev if it keeps happening.";

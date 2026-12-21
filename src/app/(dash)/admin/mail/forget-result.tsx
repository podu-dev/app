'use client';

import { useEffect } from 'react';

/**
 * Drops `?result=` from the address once the banner has rendered, so it shows once: a later refresh (Send test mail,
 * Disconnect) or reload renders the page without it. history.replaceState with `null` state on purpose: Next.js's
 * patched replaceState skips its router sync when the data carries its own markers (`__NA`/`_N`, which
 * window.history.state has), and would then keep ?result= as the router's URL; with null it copies its state and
 * restores the router to the new URL without fetching the page. router.replace would re-render at once and hide the
 * banner immediately.
 */
export function ForgetResult() {
  useEffect(() => {
    window.history.replaceState(null, '', '/admin/mail');
  }, []);
  return null;
}

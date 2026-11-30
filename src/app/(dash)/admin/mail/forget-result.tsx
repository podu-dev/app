'use client';

import { useEffect } from 'react';

export function ForgetResult() {
  useEffect(() => {
    window.history.replaceState(null, '', '/admin/mail');
  }, []);
  return null;
}

import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { resetAutoCheck } from '@/app/(dash)/pods/[name]/_components/auto-check';

afterEach(() => {
  cleanup();
  // Point it leaves a one-off Check now request in module state: never let it reach the next test.
  resetAutoCheck();
});

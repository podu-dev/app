import { afterEach, describe, expect, it, vi } from 'vitest';

// Lighthouse 2026-11-23: building an Intl.DateTimeFormat at import time cost ~120 ms of main thread per /claim load on
// a throttled phone, before hydration, for a date only shown after a successful claim. Loading the claim form (and the
// shared date helpers) must build no formatter; the first date shown builds it once.

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

const spyFormatter = () => vi.spyOn(Intl, 'DateTimeFormat');

describe('claim page load cost', () => {
  it('importing the claim form builds no Intl.DateTimeFormat', async () => {
    vi.resetModules();
    const spy = spyFormatter();
    await import('@/app/(dash)/claim/claim-form');
    expect(spy).not.toHaveBeenCalled();
  });

  it('importing the done panel builds no Intl.DateTimeFormat', async () => {
    vi.resetModules();
    const spy = spyFormatter();
    await import('@/app/(dash)/claim/done-panel');
    expect(spy).not.toHaveBeenCalled();
  });

  it('dayText builds its formatter on first use, once, and still formats in UTC', async () => {
    vi.resetModules();
    const spy = spyFormatter();
    const { dayText } = await import('@/lib/dates');
    expect(spy).not.toHaveBeenCalled();
    expect(dayText('2024-03-14T23:30:00Z')).toBe('14 Mar 2024');
    expect(dayText(new Date('2027-02-09T00:00:00Z'))).toBe('9 Feb 2027');
    expect(dayText('nope')).toBe('');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

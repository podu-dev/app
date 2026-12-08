import { afterEach, describe, expect, it, vi } from 'vitest';
import { EARLY_ACCESS_NOTE } from '@/lib/launch';
import { effectivePodLimit, LIMITS } from '@/lib/pods/service';

afterEach(() => vi.unstubAllEnvs());

describe('effectivePodLimit', () => {
  it('early access: 2 by default', () => {
    vi.stubEnv('PRELAUNCH', '1');
    expect(effectivePodLimit({ podLimit: null })).toBe(2);
  });
  it('launched: the default after launch', () => {
    vi.stubEnv('PRELAUNCH', '');
    expect(effectivePodLimit({ podLimit: null })).toBe(LIMITS.podsPerUser);
  });
  it('a personal limit wins either way', () => {
    vi.stubEnv('PRELAUNCH', '1');
    expect(effectivePodLimit({ podLimit: 7 })).toBe(7);
    expect(effectivePodLimit({ podLimit: 0 })).toBe(0);
    vi.stubEnv('PRELAUNCH', '');
    expect(effectivePodLimit({ podLimit: 1 })).toBe(1);
  });
  it('the early-access note names both limits', () => {
    expect(LIMITS.earlyAccessPods).toBe(2);
    expect(LIMITS.podsPerUser).toBe(15);
    expect(EARLY_ACCESS_NOTE).toContain(`up to ${LIMITS.earlyAccessPods} pods`);
    expect(EARLY_ACCESS_NOTE).toContain(`then ${LIMITS.podsPerUser}`);
  });
});

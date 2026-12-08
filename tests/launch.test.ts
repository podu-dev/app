import { afterEach, describe, expect, it, vi } from 'vitest';
import { EARLY_ACCESS_NOTE, isPrelaunch, LAUNCH_DATE_TEXT, MX_OPENS_TEXT, NAMES_OPEN_TEXT, NS_OPENS_TEXT } from '@/lib/launch';

afterEach(() => vi.unstubAllEnvs());

describe('isPrelaunch', () => {
  it('is true only for PRELAUNCH=1, read on every call', () => {
    vi.stubEnv('PRELAUNCH', '');
    expect(isPrelaunch()).toBe(false);
    vi.stubEnv('PRELAUNCH', '1');
    expect(isPrelaunch()).toBe(true);
    vi.stubEnv('PRELAUNCH', 'true');
    expect(isPrelaunch()).toBe(false);
    vi.stubEnv('PRELAUNCH', '0');
    expect(isPrelaunch()).toBe(false);
  });
  it('is false when unset', () => {
    delete process.env.PRELAUNCH;
    expect(isPrelaunch()).toBe(false);
  });
  it('has the early-access texts', () => {
    expect(LAUNCH_DATE_TEXT).toBe('9 February 2027');
    expect(EARLY_ACCESS_NOTE).toBe('Early access: up to 2 pods each until 9 February 2027, then 15.');
    expect(MX_OPENS_TEXT).toBe('Email (MX) requests open on 9 February 2027.');
    expect(NS_OPENS_TEXT).toBe('NS delegation opens on 9 February 2027.');
    expect(NAMES_OPEN_TEXT).toBe('Name requests open on 9 February 2027.');
  });
});


import { describe, expect, it } from 'vitest';
import { maskActor, maskLogin } from '@/lib/pods/mask-login';

describe('maskLogin: a public username, masked', () => {
  it('keeps the first two and the last character of a longer login; always four stars (length hidden)', () => {
    expect(maskLogin('IamTIqbal')).toBe('Ia****l');
    expect(maskLogin('alice')).toBe('al****e');
    expect(maskLogin('octo-on-gitlab-with-a-very-long-name')).toBe('oc****e');
  });
  it('a login of four or fewer keeps only its first character', () => {
    expect(maskLogin('octo')).toBe('o****');
    expect(maskLogin('bob')).toBe('b****');
    expect(maskLogin('x')).toBe('x****');
  });
  it('an empty login is only stars', () => {
    expect(maskLogin('')).toBe('****');
  });
  it('an audit actor keeps its @', () => {
    expect(maskActor('@IamTIqbal')).toBe('@Ia****l');
    expect(maskActor('@bob')).toBe('@b****');
  });
});

/** The policy reads reserved_names.category only; the reason is free text it never parses. */
import { describe, expect, it } from 'vitest';
import { buildOverrides, classifyName } from '@/lib/pods/policy';

describe('buildOverrides reads the category column, never the reason', () => {
  it('a reason that looks like a category word does not change the verdict (null category = platform)', () => {
    for (const reason of ['generic', 'generic: common word', 'brand']) {
      expect(classifyName('cloud', buildOverrides([{ name: 'cloud', action: 'add', reason, category: null }])).kind).toBe('blocked');
    }
  });
  it('a generic category makes the name request-only, whatever the reason says', () => {
    expect(classifyName('cloud', buildOverrides([{ name: 'cloud', action: 'add', reason: 'platform: never', category: 'generic' }])).kind).toBe('request');
  });
  it('an unknown or wrongly-cased category is platform (blocked), not lifted', () => {
    for (const category of ['Generic', ' generic', 'weird']) {
      expect(classifyName('cloud', buildOverrides([{ name: 'cloud', action: 'add', reason: 'x', category }])).kind).toBe('blocked');
    }
  });
  it('a category on an allow row is ignored (allow still lifts a code-list block)', () => {
    const o = buildOverrides([{ name: 'cloud', action: 'allow', reason: 'x', category: 'platform' }]);
    expect(classifyName('cloud', o).kind).toBe('ok');
  });
});

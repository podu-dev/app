import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Dashboard CSS that jsdom can't lay out: checked in the source. */
const css = (p: string) => readFileSync(p, 'utf8');
const phoneBlock = (src: string) => src.slice(src.indexOf('@media (max-width: 819px)'));

describe('dashboard CSS', () => {
  it('sign-in on phones hides the second example (the selector beats `.examples li { display: flex }`)', () => {
    const src = css('src/app/(slim)/signin/signin.module.css');
    expect(phoneBlock(src)).toMatch(/\.examples \.secondExample[^{]*\{ display: none; \}/);
  });

  it('claim: without field-sizing the name input is sized from --chars, so .podu.dev follows the name', () => {
    const src = css('src/app/(dash)/claim/claim.module.css');
    expect(src).toMatch(/@supports not \(field-sizing: content\) \{\s*\.boxInput \{ width: calc\(max\(var\(--chars, 8\), 9\) \* 1ch/);
  });

  it('callout: the action lines up with the first line of text, not the middle of the box', () => {
    const src = css('src/components/ui/callout.module.css');
    expect(src).toMatch(/\.action \{ flex: none; align-self: flex-start; margin: -11\.5px 0;/);
  });
});

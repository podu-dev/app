import { describe, expect, it } from 'vitest';
import { DIGEST_MAX_CHARS, pageDigest } from '@/lib/security/page-digest';

const URL_ = 'https://demo.podu.dev/';

describe('pageDigest', () => {
  it('title, description, forms with their action host and field kinds, external link hosts, visible text', () => {
    const html = `<!doctype html><html><head><title>Sign in &amp; verify</title>
      <meta name="description" content="Your account needs attention">
      <style>.x{color:red}</style><script>var secret = "do not read me";</script></head>
      <body><h1>Welcome   back</h1><!-- hidden comment -->
      <form action="https://collector.example.net/grab" method="POST">
        <input type="email" name="user"><input type="password" name="pw"><input name="cc-number"><input type="hidden" name="t" value="1">
        <button type="submit">Go</button>
      </form>
      <form><input type="text" name="q"></form>
      <a href="https://bank.example.com/help">help</a><a href="https://bank.example.com/x">x</a><a href="/local">local</a>
      <a href="mailto:a@example.org">mail</a><a href="https://cdn.example.org/a">cdn</a>
      <p>Enter&nbsp;your details&#33;</p></body></html>`;
    const d = pageDigest({ url: URL_, body: html, location: null });
    expect(d).toContain('URL: https://demo.podu.dev/');
    expect(d).toContain('Title: Sign in & verify');
    expect(d).toContain('Description: Your account needs attention');
    expect(d).toContain('- form (post) sends to collector.example.net; fields: email, password, card');
    expect(d).toContain('- form (get) sends to this page; fields: text');
    expect(d).toContain('External link hosts: bank.example.com (2), cdn.example.org');
    expect(d).toContain('Text: Welcome back');
    expect(d).toContain('Enter your details!');
    expect(d).not.toContain('do not read me');
    expect(d).not.toContain('color:red');
    expect(d).not.toContain('hidden comment');
    expect(d).not.toContain('Redirects to');
  });

  it('a redirect is recorded with whether it leaves the host; it is never followed', () => {
    expect(pageDigest({ url: URL_, body: '', location: 'https://login.example.net/verify' })).toContain('Redirects to: https://login.example.net/verify (another host (login.example.net))');
    expect(pageDigest({ url: URL_, body: '', location: '/home' })).toContain('Redirects to: /home (the same host)');
  });

  it('never longer than the cap, however big the page', () => {
    const html = `<title>t</title><body>${'word '.repeat(20_000)}</body>`;
    const d = pageDigest({ url: URL_, body: html, location: null });
    expect(d.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(d).toContain('Title: t');
  });

  it('plain text pages and odd markup do not throw', () => {
    expect(pageDigest({ url: URL_, body: 'just text', location: null })).toBe('URL: https://demo.podu.dev/\nText: just text');
    expect(() => pageDigest({ url: URL_, body: '<form action="http://[bad"><input type=password>', location: 'javascript:alert(1)' })).not.toThrow();
  });
});

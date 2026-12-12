import { describe, expect, it } from 'vitest';
import { CLAIM_HOSTS } from '@/app/(dash)/pods/[name]/_components/hosts';
import { GUIDES } from '@/content/site/guides/hosts';
import { pointHost, recogniseHost } from '@/lib/pods/recognise-host';

describe('recogniseHost', () => {
  it.each([
    ['vercel', 'd1d4fc829fe7bc7c.vercel-dns-017.com'],
    ['vercel', 'abc.vercel-dns-1.com'],
    ['vercel', 'cname.vercel-dns.com'],
    ['vercel', 'my-app.vercel.app'],
    ['netlify', 'yoursite.netlify.app'],
    ['ghpages', 'alice.github.io'],
    ['render', 'yourservice.onrender.com'],
    ['cfpages', 'yourproject.pages.dev'],
    ['cfpages', 'main.yourproject.pages.dev'],
    ['railway', 'g05ns7.up.railway.app'],
    ['flyio', 'myapp.fly.dev'],
    ['flyio', 'abc123.myapp.fly.dev'],
    ['codeberg', 'codeberg.page'],
    ['codeberg', 'alice.codeberg.page'],
    ['hashnode', 'hashnode.network'],
    ['surge', 'geo.surge.world'],
    ['surge', 'na-west1.surge.sh'],
    ['azureswa', 'yourapp.azurestaticapps.net'],
    ['azureswa', 'gentle-sea-0a1b2c3d4.5.azurestaticapps.net'],
    ['heroku', 'target-heroku-shows.herokudns.com'],
    ['digitalocean', 'yourapp-abc12.ondigitalocean.app'],
    ['gitlab', 'alice.gitlab.io'],
    ['gitlab', 'my-group.gitlab.io'],
  ])('%s: %s', (host, target) => {
    expect(recogniseHost(target)).toBe(host);
  });

  it('ignores case, spaces around the value and one trailing dot', () => {
    expect(recogniseHost('Alice.GitHub.IO')).toBe('ghpages');
    expect(recogniseHost('  x.netlify.app.  ')).toBe('netlify');
    expect(recogniseHost('x.netlify.app..')).toBe('other');
  });

  it('matches whole labels only: look-alikes are other hosts', () => {
    for (const t of [
      'netlify.app.evil.com',
      'evilnetlify.app',
      'x.netlify.app-evil.com',
      'x.netlify.apps',
      'github.io.evil.com',
      'notgithub.io',
      'pages.dev.example.com',
      'mypages.dev',
      'railway.app',
      'x.railway.app',
      'evilup.railway.app',
      'fly.dev.evil.com',
      'codeberg.pages',
      'xcodeberg.page',
      'hashnode.network.evil.com',
      'geo.surge.world.evil.com',
      'notsurge.sh',
      'vercel-dns.com.evil.com',
      'x.vercel-dns-x.com',
      'x.vercel-dns-.com',
      'evilvercel-dns.com',
      'onrender.com.evil.com',
      'xonrender.com',
      'azurestaticapps.net.evil.com',
      'evilazurestaticapps.net',
      'x.azurestaticapps.network',
      'evilherokudns.com',
      'x.herokudns.com.evil.com',
      'myapp.herokuapp.com',
      'evilondigitalocean.app',
      'x.ondigitalocean.app.evil.com',
      'evilgitlab.io',
      'alice.gitlab.io.evil.com',
      'alice.gitlab.com',
    ]) {
      expect(recogniseHost(t), t).toBe('other');
    }
  });

  it('anything unknown is other, an IP address and an empty value included', () => {
    for (const t of ['www.example.com', 'myhost.azurewebsites.net', '203.0.113.10', '', 'netlify']) {
      expect(recogniseHost(t), t).toBe('other');
    }
  });

  it("each host's example in the pod page and its guide is recognised (Fly's guide shows a placeholder, not a real target)", () => {
    for (const h of CLAIM_HOSTS.filter((x) => x.type === 'CNAME' && x.id !== 'other' && x.id !== 'flyio')) {
      expect(recogniseHost(h.placeholder), h.id).toBe(h.id);
      const guide = GUIDES.find((g) => g.slug === h.guide)!;
      const cname = guide.records.find((r) => r.name === '@' && r.type === 'CNAME')!;
      expect(recogniseHost(cname.value), h.id).toBe(h.id);
    }
    expect(recogniseHost(CLAIM_HOSTS.find((x) => x.id === 'flyio')!.placeholder)).toBe('other');
  });
});

describe('pointHost', () => {
  it('A stays server; a CNAME gets the host its value shows, whatever card id the client sent', () => {
    expect(pointHost({ host: 'server', target: '203.0.113.10' })).toBe('server');
    expect(pointHost({ host: 'vercel', target: 'x.netlify.app' })).toBe('netlify');
    expect(pointHost({ host: 'netlify', target: 'www.example.com' })).toBe('other');
    expect(pointHost({ host: 'other', target: 'alice.github.io' })).toBe('ghpages');
  });
});

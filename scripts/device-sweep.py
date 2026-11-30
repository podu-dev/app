#!/usr/bin/env python3
"""Device sweep: load Podu's public pages at 10 viewports and check the layout rules.

Usage:
    python3 scripts/device-sweep.py <baseUrl> <outDir> [--pages /,/claim,...] [--chromium PATH]

Run it against `npm run build && npm start`. For every page and viewport (light and dark alternate) it
checks:
  1. no horizontal scroll (document wider than the viewport);
  2. no visible element outside the viewport;
  3. no console errors and no uncaught page errors;
  4. every interactive element (a, button, input, select, textarea, summary, and a label with a
     control) is at least 44 x 44 CSS px.
A screenshot of each run goes to <outDir>. The exit code is 1 when any check fails.

Exemptions (documented here, applied in TARGET_JS / OUTSIDE_JS below):
  - Not rendered: display:none, visibility:hidden, zero size, or inside a closed <details>.
  - Visually hidden: `.sr-only` and anything clipped to 1 x 1 px, such as a skip link before it gets
    focus. Screen readers use these; they are not pointer targets.
  - Inline links (WCAG 2.5.8 "inline" exception): an inline or inline-block <a> that sits in running
    text, meaning its nearest block ancestor has text of its own outside the link. The line height of
    the sentence limits its size.
  - A <label for=...> that doesn't wrap its control (a field caption above an input): the control is
    checked on its own, and the label is an extra way to reach it (WCAG 2.5.8 "equivalent"
    exception). A label that wraps its control (checkbox and radio rows) is checked as the target.
  - A checkbox or radio whose wrapping or `for` label is itself at least 44 x 44: the label is the
    target.
  - Third-party frames (reCAPTCHA) are not inspected; they are not in the page DOM.
  - Content inside a horizontally scrollable or clipped box (code blocks with overflow-x) is not
    "outside the viewport": the box scrolls, the page doesn't.

/lookup?name=alice reads the database. Without one the page errors; pass --pages to leave it out (or
use /lookup) when no DATABASE_URL is available.
"""
import argparse
import os
import sys

from playwright.sync_api import sync_playwright

DEFAULT_PAGES = ['/', '/claim', '/guides', '/rules', '/lookup?name=alice']
VIEWPORTS = [
    (320, 640), (360, 780), (390, 844), (414, 896), (844, 390),
    (768, 1024), (1024, 768), (1280, 720), (1440, 900), (1920, 1080),
]
MIN_TARGET = 44
TOLERANCE = 0.5  # sub-pixel rounding

HELPERS_JS = r"""
() => {
  const hidden = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true;
      // inside a closed <details> only its summary renders
      if (n !== el && n.tagName === 'DETAILS' && !n.open && !n.querySelector(':scope > summary')?.contains(el)) return true;
    }
    const r = el.getBoundingClientRect();
    return r.width === 0 || r.height === 0;
  };
  const visuallyHidden = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.classList.contains('sr-only')) return true;
      const r = n.getBoundingClientRect();
      const cs = getComputedStyle(n);
      if (r.width <= 1 && r.height <= 1) return true;
      if (cs.clip && cs.clip !== 'auto' && cs.position === 'absolute') return true;
      if (cs.clipPath && cs.clipPath.startsWith('inset(50%')) return true;
    }
    return false;
  };
  const describe = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${el.tagName.toLowerCase()}${id}${cls} "${text}"`;
  };
  window.__sweep = { hidden, visuallyHidden, describe };
}
"""

TARGET_JS = r"""
([min, tol]) => {
  const { hidden, visuallyHidden, describe } = window.__sweep;
  const blockAncestor = (el) => {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const d = getComputedStyle(n).display;
      if (!d.startsWith('inline')) return n;
    }
    return document.body;
  };
  const inlineLink = (a) => {
    // inline or inline-block (padded for a bigger hit area) both count, as long as it sits in a sentence
    if (!['inline', 'inline-block'].includes(getComputedStyle(a).display)) return false;
    const block = blockAncestor(a);
    const all = (block.innerText || '').replace(/\s+/g, '');
    const own = (a.innerText || '').replace(/\s+/g, '');
    return all.length > own.length;
  };
  const labelFor = (input) => {
    const labels = [];
    if (input.labels) labels.push(...input.labels);
    return labels;
  };
  const big = (r) => r.width + tol >= min && r.height + tol >= min;
  const els = document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, label');
  const fails = [];
  for (const el of els) {
    if (el.tagName === 'LABEL') {
      if (!el.control) continue;
      // A label outside its control (for=...) is a second way to reach that control; the control is checked
      // itself (WCAG 2.5.8 "equivalent" exception). A label that wraps its control is the target.
      if (!el.contains(el.control)) continue;
    }
    if (hidden(el) || visuallyHidden(el)) continue;
    if (el.tagName === 'A' && inlineLink(el)) continue;
    const r = el.getBoundingClientRect();
    if (big(r)) continue;
    if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type)) {
      if (labelFor(el).some((l) => !hidden(l) && big(l.getBoundingClientRect()))) continue;
    }
    // A control fully covered by a bigger clickable label/wrapper that forwards to it counts as that target.
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      if (labelFor(el).some((l) => !hidden(l) && !visuallyHidden(l) && big(l.getBoundingClientRect()) && l.contains(el))) continue;
    }
    fails.push(`${describe(el)} is ${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
  }
  return fails;
}
"""

OUTSIDE_JS = r"""
() => {
  const { hidden, visuallyHidden, describe } = window.__sweep;
  const vw = document.documentElement.clientWidth;
  const contained = (el) => {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX;
      if (ox !== 'visible') return true;
    }
    return false;
  };
  const fails = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    if (r.left >= -1 && r.right <= vw + 1) continue;
    if (hidden(el) || visuallyHidden(el) || contained(el)) continue;
    fails.push(`${describe(el)} spans ${r.left.toFixed(1)}..${r.right.toFixed(1)} (viewport ${vw})`);
    if (fails.length >= 10) break;
  }
  return fails;
}
"""


def slug(path: str) -> str:
    s = path.strip('/').replace('/', '_').replace('?', '_').replace('=', '-').replace('&', '_')
    return s or 'home'


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('base_url')
    ap.add_argument('out_dir')
    ap.add_argument('--pages', default=','.join(DEFAULT_PAGES), help='comma-separated paths')
    ap.add_argument('--chromium', default=os.environ.get('CHROMIUM_PATH'), help='Chromium executable (optional)')
    args = ap.parse_args()

    base = args.base_url.rstrip('/')
    pages = [p.strip() for p in args.pages.split(',') if p.strip()]
    os.makedirs(args.out_dir, exist_ok=True)

    failures = 0
    runs = 0
    with sync_playwright() as pw:
        launch = {'executable_path': args.chromium} if args.chromium else {}
        browser = pw.chromium.launch(**launch)
        for path in pages:
            for i, (w, h) in enumerate(VIEWPORTS):
                scheme = 'light' if i % 2 == 0 else 'dark'
                ctx = browser.new_context(viewport={'width': w, 'height': h}, color_scheme=scheme)
                page = ctx.new_page()
                errors: list[str] = []
                page.on('console', lambda m, e=errors: e.append(f'console: {m.text}') if m.type == 'error' else None)
                page.on('pageerror', lambda exc, e=errors: e.append(f'pageerror: {exc}'))
                problems: list[str] = []
                try:
                    resp = page.goto(base + path, wait_until='networkidle')
                    if resp is None or resp.status >= 400:
                        problems.append(f'HTTP {resp.status if resp else "no response"}')
                    page.evaluate(HELPERS_JS)
                    sw, cw = page.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                    if sw > cw:
                        problems.append(f'horizontal scroll: scrollWidth {sw} > clientWidth {cw}')
                    problems += [f'outside viewport: {f}' for f in page.evaluate(OUTSIDE_JS)]
                    problems += [f'small target: {f}' for f in page.evaluate(TARGET_JS, [MIN_TARGET, TOLERANCE])]
                    page.screenshot(path=os.path.join(args.out_dir, f'{slug(path)}-{w}x{h}-{scheme}.png'), full_page=True)
                except Exception as exc:  # report and carry on with the next run
                    problems.append(f'error: {exc}')
                problems += errors
                runs += 1
                label = f'{path} {w}x{h} {scheme}'
                if problems:
                    failures += 1
                    print(f'FAIL {label}')
                    for p in problems:
                        print(f'     - {p}')
                else:
                    print(f'ok   {label}')
                ctx.close()
        browser.close()

    print(f'\n{runs - failures}/{runs} runs passed; screenshots in {args.out_dir}')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())

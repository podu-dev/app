import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

const h = vi.hoisted(() => ({ pathname: '/admin' }));
vi.mock('next/navigation', () => ({ usePathname: () => h.pathname }));

import { Sidebar } from '@/components/dash/sidebar';
import { CrumbBar } from '@/components/dash/crumb-bar';

async function regionViolations() {
  const r = await axe.run(document.body, { runOnly: ['region'] });
  return r.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' ')));
}

describe('chrome landmarks', () => {
  it('the sidebar (brand, Host guides, account button) is inside a landmark', async () => {
    const { unmount } = render(
      <Sidebar viewer={{ id: 1, login: 'boss', admin: true }} counts={null} guidesUrl="https://www.podu.dev/guides" signOutAction={vi.fn()} />,
    );
    expect(await regionViolations()).toEqual([]);
    unmount();
  });

  it('the admin flags in the crumb bar are inside a landmark', async () => {
    const { unmount } = render(<CrumbBar admin flags={{ dnsDryRun: true, prelaunch: true }} />);
    expect(await regionViolations()).toEqual([]);
    unmount();
  });
});

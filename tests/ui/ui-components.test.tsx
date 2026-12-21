import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { Stat, Stats } from '@/components/ui/stat';
import { KvList } from '@/components/ui/kv-list';
import { SettingRow } from '@/components/ui/setting-row';
import { RowActions } from '@/components/ui/row-actions';
import { Meter } from '@/components/ui/meter';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { Pager, SortHeader, TableBox } from '@/components/ui/table-box';
import { StateChip } from '@/components/dash/state-chip';

const css = (f: string) => readFileSync(`src/components/ui/${f}`, 'utf8');

describe('Badge', () => {
  it('shows its word with the tone; the dot is decorative', () => {
    render(
      <Badge tone="ok" dot>
        Live
      </Badge>,
    );
    const b = screen.getByText('Live');
    expect(b).toHaveAttribute('data-tone', 'ok');
    expect(b.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('every tone has a style, and the default is neutral', () => {
    for (const t of ['ok', 'warn', 'bad', 'info', 'outline']) expect(css('badge.module.css')).toMatch(new RegExp(`\\.${t} \\{`));
    render(<Badge>Plain</Badge>);
    expect(screen.getByText('Plain')).toHaveAttribute('data-tone', 'neutral');
  });

  it('StateChip maps lifecycle tones onto badge tones', () => {
    const cases = [
      ['ok', 'ok'],
      ['warn', 'warn'],
      ['danger', 'bad'],
      ['info', 'info'],
      ['muted', 'outline'],
    ] as const;
    for (const [tone, want] of cases) {
      const { unmount } = render(<StateChip state={{ label: `L-${tone}`, tone }} />);
      expect(screen.getByText(`L-${tone}`)).toHaveAttribute('data-tone', want);
      unmount();
    }
  });
});

describe('StateChip short labels and the reserved tone', () => {
  it('a reserved pod is an outline badge without a dot; `short` reads "Reserved"', () => {
    const state = { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'muted' } as const;
    const { container, unmount } = render(<StateChip state={state} short />);
    const badge = screen.getByText('Reserved');
    expect(badge).toHaveAttribute('data-tone', 'outline');
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
    unmount();
    render(<StateChip state={state} />);
    expect(screen.getByText('Reserved · not pointed yet')).toHaveAttribute('data-tone', 'outline');
  });

  it('Setting up stays info with its dot', () => {
    render(<StateChip state={{ key: 'setting-up', label: 'Setting up', tone: 'info' }} short />);
    expect(screen.getByText('Setting up')).toHaveAttribute('data-tone', 'info');
  });
});

describe('Callout', () => {
  it('title, text and action; no live role unless asked', () => {
    render(
      <Callout tone="warn" title="Point it by 6 Dec." action={<button type="button">Point it</button>}>
        Or the name is released.
      </Callout>,
    );
    const box = screen.getByText('Or the name is released.', { exact: false }).closest('[data-tone]')!;
    expect(box).toHaveAttribute('data-tone', 'warn');
    expect(box).not.toHaveAttribute('role');
    expect(box).toHaveTextContent('Point it by 6 Dec. Or the name is released.');
    expect(within(box as HTMLElement).getByRole('button', { name: 'Point it' })).toBeInTheDocument();
  });

  it('role="alert" or "status" when it reports a result', () => {
    render(
      <Callout tone="bad" role="alert">
        That failed.
      </Callout>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('That failed.');
  });
});

describe('Stats', () => {
  it('a labelled group of term/value pairs; a missing value reads "No data"', () => {
    render(
      <Stats label="Pods by status">
        <Stat label="Live" value={12} sub="2 new" />
        <Stat label="Last backup" value={null} />
      </Stats>,
    );
    const group = screen.getByRole('group', { name: 'Pods by status' });
    expect(group.firstElementChild!.tagName).toBe('DL');
    expect(within(group).getByText('Live').tagName).toBe('DT');
    expect(within(group).getByText('12').tagName).toBe('DD');
    expect(within(group).getByText('No data')).toHaveClass('sr-only');
  });

  it('the sub-line <dd> has no browser indent (margin 0), like the number', () => {
    // The UA style gives every <dd> margin-inline-start: 40px; both dd classes must reset it.
    expect(css('stat.module.css')).toMatch(/\.v \{[^}]*margin: 0/);
    expect(css('stat.module.css')).toMatch(/\.s \{[^}]*margin: 0/);
  });
});

describe('KvList', () => {
  it('a description list of label/value pairs', () => {
    render(<KvList items={[{ key: 'a', label: 'Claimed', value: '22 Nov 2026' }]} />);
    expect(screen.getByText('Claimed').tagName).toBe('DT');
    expect(screen.getByText('22 Nov 2026').tagName).toBe('DD');
  });
});

describe('SettingRow', () => {
  it('a heading, a description and the control, which can point at both', () => {
    render(
      <SettingRow title="Health alerts" description="Email me when my pod stops answering.">
        {({ titleId, descriptionId }) => <input type="checkbox" aria-labelledby={titleId} aria-describedby={descriptionId} />}
      </SettingRow>,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Health alerts' })).toBeInTheDocument();
    const box = screen.getByRole('checkbox', { name: 'Health alerts' });
    expect(box).toHaveAccessibleDescription('Email me when my pod stops answering.');
  });
});

describe('RowActions', () => {
  it('a group named after its row', () => {
    render(
      <RowActions label="Actions for alice.podu.dev">
        <button type="button">Manage</button>
      </RowActions>,
    );
    expect(within(screen.getByRole('group', { name: 'Actions for alice.podu.dev' })).getByRole('button', { name: 'Manage' })).toBeInTheDocument();
  });
});

describe('Meter', () => {
  it('role="meter" with its label, numbers and value text', () => {
    render(<Meter value={3} max={5} label="Pods used" />);
    const m = screen.getByRole('meter', { name: 'Pods used' });
    expect(m).toHaveAttribute('aria-valuenow', '3');
    expect(m).toHaveAttribute('aria-valuemin', '0');
    expect(m).toHaveAttribute('aria-valuemax', '5');
    expect(m).toHaveAttribute('aria-valuetext', '3 of 5');
    expect(screen.getByText('3 of 5')).toHaveAttribute('aria-hidden', 'true');
  });

  it('clamps over the limit and odd input; the text still tells the truth', () => {
    render(<Meter value={7} max={5} label="Pods used" text="7 of 5 (over your limit)" />);
    const m = screen.getByRole('meter');
    expect(m).toHaveAttribute('aria-valuenow', '5');
    expect(m).toHaveAttribute('aria-valuetext', '7 of 5 (over your limit)');
    expect((m.firstElementChild as HTMLElement).style.width).toBe('100%');
  });

  it('a zero or broken limit does not divide by zero', () => {
    render(<Meter value={0} max={0} label="Pods used" />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuemax', '1');
  });
});

describe('Toolbar', () => {
  it('search and select are labelled; the search box is a 44px target', () => {
    const onChange = vi.fn();
    render(
      <Toolbar label="Filter pods">
        <SearchField label="Filter pods by name" name="q" defaultValue="ali" />
        <SelectField
          label="Status"
          name="status"
          defaultValue="all"
          onChange={onChange}
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'live', label: 'Live' },
          ]}
        />
      </Toolbar>,
    );
    expect(screen.getByRole('group', { name: 'Filter pods' })).toBeInTheDocument();
    const search = screen.getByRole('searchbox', { name: 'Filter pods by name' });
    expect(search).toHaveValue('ali');
    expect(search).toHaveAttribute('placeholder', 'Filter pods by name');
    const select = screen.getByRole('combobox', { name: 'Status' });
    fireEvent.change(select, { target: { value: 'live' } });
    expect(onChange).toHaveBeenCalled();
    expect(css('toolbar.module.css')).toMatch(/\.input, \.selectEl \{[^}]*min-height: 44px/);
  });
});

describe('TableBox', () => {
  const table = (dir?: 'ascending' | 'descending', onSort = vi.fn()) =>
    render(
      <TableBox label="Pods" footer={<Pager from={1} to={25} total={60} nextHref="/admin/pods?page=2" />}>
        <table>
          <thead>
            <tr>
              <SortHeader label="Name" direction={dir} onSort={onSort} />
              <SortHeader label="Created" href="/admin/pods?sort=created" />
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>alice</td>
              <td>today</td>
              <td>Live</td>
            </tr>
          </tbody>
        </table>
      </TableBox>,
    );

  it('a focusable, named scroll region', () => {
    table();
    const region = screen.getByRole('region', { name: 'Pods' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(within(region).getByRole('table')).toBeInTheDocument();
  });

  it('aria-sort only on the sorted column; headers are real buttons or links', () => {
    const onSort = vi.fn();
    table('descending', onSort);
    const [name, created] = screen.getAllByRole('columnheader');
    expect(name).toHaveAttribute('aria-sort', 'descending');
    expect(created).not.toHaveAttribute('aria-sort');
    fireEvent.click(within(name).getByRole('button', { name: 'Name' }));
    expect(onSort).toHaveBeenCalledTimes(1);
    expect(within(created).getByRole('link', { name: 'Created' })).toHaveAttribute('href', '/admin/pods?sort=created');
  });

  it('pager: the range in words, previous disabled on the first page, next a link', () => {
    table();
    const pager = screen.getByRole('navigation', { name: 'Pages' });
    expect(pager).toHaveTextContent('1–25 of 60');
    expect(within(pager).getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(within(pager).getByRole('link', { name: 'Next page' })).toHaveAttribute('href', '/admin/pods?page=2');
  });

  it('pager with handlers; nothing to show', () => {
    const onPrev = vi.fn();
    render(<Pager from={0} to={0} total={0} onPrev={onPrev} />);
    expect(screen.getByText('Nothing to show')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(onPrev).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('sort controls and page buttons are 44px targets', () => {
    expect(css('table-box.module.css')).toMatch(/\.sort \{[^}]*min-height: 44px/);
    expect(css('table-box.module.css')).toMatch(/\.pageBtn \{[^}]*width: 44px; height: 44px/);
  });
});

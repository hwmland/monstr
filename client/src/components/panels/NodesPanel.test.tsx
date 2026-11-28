import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { fetchIp24Status } from '../../services/apiClient';
import useNodes from '../../hooks/useNodes';
import useSelectedNodesStore from '../../store/useSelectedNodes';
import type { NodeGroupInfo, NodeInfo } from '../../types';
import NodesPanel from './NodesPanel';

vi.mock('../../hooks/useNodes', () => ({ default: vi.fn() }));
vi.mock('../../services/apiClient', () => ({
  fetchActiveCompactions: vi.fn().mockResolvedValue({}),
  fetchIp24Status: vi.fn().mockResolvedValue({}),
}));
vi.mock('../GroupNodeIcon', async () => {
  const React = await import('react');
  return {
    default: ({ icon }: { icon: string }) =>
      React.createElement('span', { 'data-testid': 'group-node-icon', 'data-icon': icon }),
  };
});

const nodes: NodeInfo[] = [
  { name: 'alpha', path: '/logs/alpha.log' },
  { name: 'beta', path: '/logs/beta.log' },
  { name: 'gamma', path: '/logs/gamma.log' },
];

const nodegroups: NodeGroupInfo[] = [
  { name: 'group-a', nodes: ['alpha', 'beta'], icon: 'mdi:home' },
  { name: 'empty-group', nodes: [] },
  { name: 'missing-node-group', nodes: ['offline-node'] },
  { name: 'partial-node-group', nodes: ['alpha', 'offline-node'] },
];

describe('NodesPanel nodegroup selection', () => {
  beforeEach(() => {
    useSelectedNodesStore.setState({ selected: ['All'] });
    vi.mocked(useNodes).mockReturnValue({
      nodes,
      nodegroups,
      isLoading: false,
      error: undefined,
      nodegroupsError: undefined,
      refresh: vi.fn(),
    });
  });

  it('maps exact node-button selections to groups and selects group members from the combo', async () => {
    const user = userEvent.setup();
    render(<NodesPanel />);

    const groupIcons = screen.getAllByTestId('group-node-icon');
    expect(groupIcons).toHaveLength(2);
    expect(groupIcons[0]).toHaveAttribute('data-icon', 'mdi:home');
    expect(
      screen.getByRole('button', { name: 'alpha' }).querySelector('.node-card__name-row')
        ?.firstElementChild,
    ).toHaveAttribute('data-testid', 'group-node-icon');

    const selector = screen.getByRole('button', { name: 'Node group selection' });
    const selectedLabel = () => selector.querySelector('.panel-controls-combo__label')?.textContent;
    expect(selectedLabel()).toBe('All');

    await user.click(screen.getByRole('button', { name: 'alpha' }));
    expect(selectedLabel()).toBe('<groups>');

    await user.click(screen.getByRole('button', { name: 'beta' }));
    expect(selectedLabel()).toBe('group-a');

    await user.click(screen.getByRole('button', { name: 'gamma' }));
    expect(selectedLabel()).toBe('All');

    await user.click(screen.getByText('▾'));
    expect(screen.queryByRole('button', { name: 'empty-group' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'missing-node-group' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'partial-node-group' })).not.toBeInTheDocument();
    expect(
      screen
        .getByRole('button', { name: 'group-a' })
        .querySelector('.panel-controls-combo__icon [data-testid="group-node-icon"]'),
    ).toHaveAttribute('data-icon', 'mdi:home');
    await user.click(screen.getByRole('button', { name: 'group-a' }));
    expect(selectedLabel()).toBe('group-a');
    expect(
      selector.querySelector('.panel-controls-combo__button .panel-controls-combo__icon'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'alpha' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'beta' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'gamma' })).toHaveAttribute('aria-pressed', 'false');
  });

  it.each([
    { location: 'site-a', label: 'Location: site-a' },
    { location: undefined, label: 'Location: Unknown' },
  ])('shows $label above the vetting details', async ({ location, label }) => {
    const user = userEvent.setup();
    vi.mocked(useNodes).mockReturnValue({
      nodes: [
        {
          name: 'alpha',
          path: '/logs/alpha.log',
          location,
          vetting: { satelliteA: '2026-11-28T12:00:00Z' },
        },
      ],
      nodegroups: [],
      isLoading: false,
      error: undefined,
      nodegroupsError: undefined,
      refresh: vi.fn(),
    });

    render(<NodesPanel />);
    await user.hover(screen.getByRole('button', { name: 'alpha' }));

    const tooltip = screen.getByRole('note');
    const locationRow = within(tooltip).getByText(label);
    const divider = tooltip.querySelector('.node-card__vetting-divider');
    const title = within(tooltip).getByText('Vetting status');
    expect(locationRow.nextElementSibling).toBe(divider);
    expect(divider?.nextElementSibling).toBe(title);
  });

  it('does not show a location tooltip for nodes without vetting or the All card', async () => {
    const user = userEvent.setup();
    render(<NodesPanel />);

    await user.hover(screen.getByRole('button', { name: 'alpha' }));
    expect(screen.queryByRole('note')).not.toBeInTheDocument();

    await user.hover(screen.getByRole('button', { name: 'All' }));
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('hides zero-count IP24 rows while preserving other rows and warning status', async () => {
    vi.mocked(fetchIp24Status).mockResolvedValue({
      '192.0.2.10': { valid: true, expectedInstances: 0, instances: 0 },
      '192.0.2.11': { valid: true, expectedInstances: 0, instances: null },
      '192.0.2.12': { valid: true, expectedInstances: 2, instances: null },
      '192.0.2.13': { valid: true, expectedInstances: 2, instances: 1 },
    });
    const user = userEvent.setup();
    render(<NodesPanel />);

    const indicator = await screen.findByLabelText('IP24 expected vs actual instances differ');
    await user.hover(indicator);

    const tooltip = await screen.findByRole('note');
    const rows = within(tooltip).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual([
      '192.0.2.12',
      '192.0.2.13',
    ]);
    expect(within(rows[0]).getByText('—')).toBeInTheDocument();
    expect(rows[1]).toHaveClass('nodes-ip24-row--warn');
  });

  it('keeps invalid zero-count IP24 rows visible', async () => {
    vi.mocked(fetchIp24Status).mockResolvedValue({
      '192.0.2.14': { valid: false, expectedInstances: 0, instances: null },
    });
    const user = userEvent.setup();
    render(<NodesPanel />);

    const indicator = await screen.findByLabelText('IP24 check failed for one or more IPs');
    await user.hover(indicator);

    const tooltip = await screen.findByRole('note');
    const row = within(tooltip).getByRole('row', { name: /192\.0\.2\.14/ });
    expect(row).toHaveClass('nodes-ip24-row--error');
    expect(within(row).getByText('obsolete')).toBeInTheDocument();
  });
});

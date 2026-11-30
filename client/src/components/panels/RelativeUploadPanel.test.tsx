import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { fetchRelativeUploadTotals } from '../../services/apiClient';
import useNodeStore from '../../store/useNodeStore';
import usePanelVisibilityStore from '../../store/usePanelVisibility';
import type {
  NodeInfo,
  RelativeUploadTotalsResponse,
  RelativeUploadWindowTotals,
} from '../../types';
import RelativeUploadPanel from './RelativeUploadPanel';

vi.mock('../../services/apiClient', () => ({
  fetchRelativeUploadTotals: vi.fn(),
}));

const nodes: NodeInfo[] = [
  { name: 'alpha', path: '/logs/alpha.log', location: 'site-a' },
  { name: 'beta', path: '/logs/beta.log' },
  { name: 'gamma', path: '/logs/gamma.log' },
  { name: 'delta', path: '/logs/delta.log' },
];

const createWindowResponse = (
  intervalSeconds: number,
  uploadBytesByNode: Record<string, { normal: number; repair: number }>,
): RelativeUploadWindowTotals => {
  const totals: RelativeUploadWindowTotals['totals'] = {};
  Object.entries(uploadBytesByNode).forEach(([name, bytes]) => {
    totals[name] = {
      sizeUlSuccNor: bytes.normal,
      sizeUlSuccRep: bytes.repair,
    };
  });
  return { intervalSeconds, totals };
};

const createResponse = (
  windows: RelativeUploadTotalsResponse['windows'],
): RelativeUploadTotalsResponse => ({
  endTime: '2026-01-01T12:00:00Z',
  windows,
});

const response = createResponse({
  '1h': createWindowResponse(3600, {
    alpha: { normal: 9_000_000, repair: 0 },
    beta: { normal: 2_250_000, repair: 0 },
    gamma: { normal: 4_000_000, repair: 500_000 },
    delta: { normal: 4_500_000, repair: 0 },
  }),
  '4h': createWindowResponse(14_400, {
    alpha: { normal: 9_000_000, repair: 0 },
    beta: { normal: 2_250_000, repair: 0 },
    gamma: { normal: 4_000_000, repair: 500_000 },
    delta: { normal: 4_500_000, repair: 0 },
  }),
  '24h': createWindowResponse(86_400, {
    alpha: { normal: 18_000_000, repair: 0 },
    beta: { normal: 4_500_000, repair: 0 },
    gamma: { normal: 9_000_000, repair: 0 },
    delta: { normal: 9_000_000, repair: 0 },
  }),
});

const setInventory = (inventory: NodeInfo[] = nodes) => {
  useNodeStore.setState({
    nodes: inventory,
    nodesLoaded: true,
    isLoading: false,
    error: undefined,
  });
};

describe('RelativeUploadPanel', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    window.localStorage.clear();
    useNodeStore.setState({
      nodes: [],
      nodesLoaded: false,
      isLoading: false,
      error: undefined,
    });
    usePanelVisibilityStore.setState((state) => ({
      panels: { ...state.panels, relativeUpload: true },
    }));
    vi.mocked(fetchRelativeUploadTotals).mockReset();
    vi.mocked(fetchRelativeUploadTotals).mockResolvedValue(response);
  });

  it('prompts for a reference and persists a choice before requesting totals', async () => {
    setInventory();
    const user = userEvent.setup();
    render(<RelativeUploadPanel selectedNodes={['beta', 'alpha']} />);
    const panel = screen.getByRole('heading', { name: 'Relative upload' }).closest('section');

    expect(
      screen.getByText('Select one or more reference nodes to see relative upload speeds.'),
    ).toBeInTheDocument();
    expect(fetchRelativeUploadTotals).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Reference nodes (0)' }));
    expect(panel).toHaveClass('panel--relative-upload-picker-open');
    await user.click(screen.getByRole('checkbox', { name: 'gamma' }));

    expect(window.localStorage.getItem('monstr.panel.RelativeUpload.references')).toBe(
      JSON.stringify(['gamma']),
    );
    await screen.findByRole('table', { name: 'Relative upload rates' });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);
    expect(fetchRelativeUploadTotals).toHaveBeenCalledWith(['beta', 'alpha', 'gamma']);

    await user.click(screen.getByRole('button', { name: 'Reference nodes (1)' }));
    expect(panel).not.toHaveClass('panel--relative-upload-picker-open');
  });

  it('sums references and shows selected comparison rows with per-window units', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma', 'delta']),
    );
    setInventory();

    render(<RelativeUploadPanel selectedNodes={['beta', 'alpha']} />);

    const table = await screen.findByRole('table', { name: 'Relative upload rates' });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);
    expect(fetchRelativeUploadTotals).toHaveBeenCalledWith(['beta', 'alpha', 'gamma', 'delta']);
    expect(screen.getByText(/Retrieved:/)).toBeInTheDocument();

    const rows = within(table).getAllByRole('row');
    expect(rows.slice(2).map((row) => row.firstElementChild?.textContent)).toEqual([
      'Reference total',
      'beta',
      'alpha',
    ]);
    expect(within(table).getAllByRole('columnheader', { name: 'Speed (Kbps)' })).toHaveLength(3);

    const referenceRow = within(table).getByRole('row', { name: /Reference total/ });
    expect(within(referenceRow).getAllByText('100%')).toHaveLength(3);
    expect(within(referenceRow).getAllByRole('cell')[0]).toHaveTextContent('20.00');

    const betaRow = within(table).getByRole('row', { name: /beta/ });
    expect(
      within(betaRow)
        .getAllByRole('cell')
        .slice(0, 2)
        .map((cell) => cell.textContent),
    ).toEqual(['5.00', '25%']);
    const alphaRow = within(table).getByRole('row', { name: /alpha/ });
    expect(
      within(alphaRow)
        .getAllByRole('cell')
        .slice(0, 2)
        .map((cell) => cell.textContent),
    ).toEqual(['20.00', '100%']);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Reference nodes (2)' }));
    expect(screen.getByRole('checkbox', { name: 'gamma' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'delta' })).toBeChecked();
  });

  it('uses the fastest comparison speed for units when the reference total is zero', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();
    vi.mocked(fetchRelativeUploadTotals).mockResolvedValue(
      createResponse({
        '1h': createWindowResponse(3600, { alpha: { normal: 4_500, repair: 0 } }),
        '4h': createWindowResponse(14_400, { alpha: { normal: 4_500, repair: 0 } }),
        '24h': createWindowResponse(86_400, { alpha: { normal: 4_500, repair: 0 } }),
      }),
    );

    render(<RelativeUploadPanel selectedNodes={['alpha', 'beta']} />);
    const table = await screen.findByRole('table', { name: 'Relative upload rates' });

    expect(within(table).getAllByRole('columnheader', { name: 'Speed (bps)' })).toHaveLength(3);
    const referenceRow = within(table).getByRole('row', { name: /Reference total/ });
    expect(within(referenceRow).getAllByText('—')).toHaveLength(3);
    const alphaRow = within(table).getByRole('row', { name: /alpha/ });
    expect(
      within(alphaRow)
        .getAllByRole('cell')
        .slice(0, 2)
        .map((cell) => cell.textContent),
    ).toEqual(['10.00', '—']);
    const betaRow = within(table).getByRole('row', { name: /beta/ });
    expect(
      within(betaRow)
        .getAllByRole('cell')
        .slice(0, 2)
        .map((cell) => cell.textContent),
    ).toEqual(['0.00', '—']);
  });

  it('continues after a failed window and marks only that window unavailable', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();
    vi.mocked(fetchRelativeUploadTotals).mockResolvedValue(
      createResponse({
        '1h': { ...response.windows['1h'], error: '1h timed out' },
        '4h': response.windows['4h'],
        '24h': response.windows['24h'],
      }),
    );

    render(<RelativeUploadPanel selectedNodes={['alpha', 'beta']} />);

    const table = await screen.findByRole('table', { name: 'Relative upload rates' });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(/Some upload windows are unavailable: Last 1h: 1h timed out/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Retrieved:.*\(partial\)/)).toBeInTheDocument();
    expect(
      within(within(table).getByRole('row', { name: /Reference total/ })).getByText('Unavailable'),
    ).toBeInTheDocument();
    expect(
      within(within(table).getByRole('row', { name: /beta/ })).getByText('Unavailable'),
    ).toBeInTheDocument();
  });

  it('shows the full error state and last attempt when every window fails', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();
    vi.mocked(fetchRelativeUploadTotals).mockResolvedValue(
      createResponse({
        '1h': { intervalSeconds: 3600, totals: {}, error: 'offline' },
        '4h': { intervalSeconds: 14_400, totals: {}, error: 'offline' },
        '24h': { intervalSeconds: 86_400, totals: {}, error: 'offline' },
      }),
    );

    render(<RelativeUploadPanel selectedNodes={['alpha']} />);

    expect(
      await screen.findByText(
        'Unable to load relative upload totals: Last 1h: offline; Last 4h: offline; Last 24h: offline',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Last attempt:/)).toBeInTheDocument();
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);
  });

  it('shows a location tooltip on comparison node names only', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();

    render(<RelativeUploadPanel selectedNodes={['alpha', 'beta']} />);

    const table = await screen.findByRole('table', { name: 'Relative upload rates' });
    const alphaRow = within(table).getByRole('row', { name: /alpha/ });
    const alphaName = within(alphaRow).getByText('alpha');
    expect(alphaName).toHaveAttribute('aria-describedby', 'relative-upload-location-alpha');

    act(() => alphaName.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Location: site-a');

    act(() => alphaName.blur());
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /Reference total/ })).not.toHaveTextContent(
      'Location:',
    );
    expect(within(table).getByRole('row', { name: /beta/ })).not.toHaveTextContent('Location:');
  });

  it('updates immediately for manual refresh, node changes, and inventory refreshes', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();
    const user = userEvent.setup();
    const { rerender } = render(<RelativeUploadPanel selectedNodes={['alpha']} />);

    await screen.findByRole('table', { name: 'Relative upload rates' });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(2);

    act(() => rerender(<RelativeUploadPanel selectedNodes={['beta']} />));
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(3);
    expect(fetchRelativeUploadTotals).toHaveBeenLastCalledWith(['beta', 'gamma']);

    await act(async () => {
      useNodeStore.setState({ isLoading: true });
      await Promise.resolve();
    });
    await act(async () => {
      useNodeStore.setState({ isLoading: false });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(4);
    expect(fetchRelativeUploadTotals).toHaveBeenLastCalledWith(['beta', 'gamma']);
  });

  it('shows a panel error when the batch request fails', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();
    vi.mocked(fetchRelativeUploadTotals).mockRejectedValue(new Error('offline'));

    render(<RelativeUploadPanel selectedNodes={['alpha']} />);

    expect(
      await screen.findByText('Unable to load relative upload totals: offline'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Last attempt:/)).toBeInTheDocument();
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);
  });

  it('ignores a response after the node inventory becomes unready', async () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();
    let resolveRequest!: (value: RelativeUploadTotalsResponse) => void;
    vi.mocked(fetchRelativeUploadTotals).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
    );

    render(<RelativeUploadPanel selectedNodes={['alpha']} />);
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);

    act(() => useNodeStore.setState({ isLoading: true }));
    await act(async () => {
      resolveRequest(response);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByRole('table', { name: 'Relative upload rates' })).not.toBeInTheDocument();
    expect(screen.getByText('Loading configured nodes…')).toBeInTheDocument();
  });

  it('prunes removed references only after inventory has loaded successfully', () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    render(<RelativeUploadPanel selectedNodes={[]} />);

    expect(window.localStorage.getItem('monstr.panel.RelativeUpload.references')).toBe(
      JSON.stringify(['gamma']),
    );

    act(() => setInventory(nodes.slice(0, 2)));
    expect(window.localStorage.getItem('monstr.panel.RelativeUpload.references')).toBe('[]');
  });

  it('handles a loaded empty inventory and preserves references on load errors', () => {
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    useNodeStore.setState({
      nodes: [],
      nodesLoaded: true,
      isLoading: false,
      error: undefined,
    });
    const { rerender } = render(<RelativeUploadPanel selectedNodes={[]} />);
    expect(screen.getByText('No configured nodes are available.')).toBeInTheDocument();
    expect(window.localStorage.getItem('monstr.panel.RelativeUpload.references')).toBe('[]');

    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    act(() => {
      useNodeStore.setState({
        nodes: [],
        nodesLoaded: false,
        isLoading: false,
        error: 'node inventory unavailable',
      });
      rerender(<RelativeUploadPanel selectedNodes={[]} />);
    });

    expect(
      screen.getByText('Unable to load node inventory: node inventory unavailable'),
    ).toBeInTheDocument();
    expect(window.localStorage.getItem('monstr.panel.RelativeUpload.references')).toBe(
      JSON.stringify(['gamma']),
    );
  });

  it('refreshes every ten minutes while mounted and stops after unmounting', async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(
      'monstr.panel.RelativeUpload.references',
      JSON.stringify(['gamma']),
    );
    setInventory();

    const { unmount } = render(<RelativeUploadPanel selectedNodes={['alpha']} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(599_999);
    });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(fetchRelativeUploadTotals).toHaveBeenCalledTimes(2);
  });
});

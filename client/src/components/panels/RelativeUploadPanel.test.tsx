import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { fetchTransferTotals } from '../../services/apiClient';
import useNodeStore from '../../store/useNodeStore';
import usePanelVisibilityStore from '../../store/usePanelVisibility';
import type { NodeInfo, TransferTotalsNode, TransferTotalsResponse } from '../../types';
import RelativeUploadPanel from './RelativeUploadPanel';

vi.mock('../../services/apiClient', () => ({
  fetchTransferTotals: vi.fn(),
}));

const nodes: NodeInfo[] = [
  { name: 'alpha', path: '/logs/alpha.log' },
  { name: 'beta', path: '/logs/beta.log' },
  { name: 'gamma', path: '/logs/gamma.log' },
  { name: 'delta', path: '/logs/delta.log' },
];

const createTotalsResponse = (
  intervalSeconds: number,
  uploadBytesByNode: Record<string, { normal: number; repair: number }>,
): TransferTotalsResponse => {
  const totals: Record<string, TransferTotalsNode> = {};
  Object.entries(uploadBytesByNode).forEach(([name, bytes]) => {
    totals[name] = {
      sizeDlSuccNor: 0,
      sizeUlSuccNor: bytes.normal,
      sizeDlFailNor: 0,
      sizeUlFailNor: 0,
      sizeDlSuccRep: 0,
      sizeUlSuccRep: bytes.repair,
      sizeDlFailRep: 0,
      sizeUlFailRep: 0,
      countDlSuccNor: 0,
      countUlSuccNor: 0,
      countDlFailNor: 0,
      countUlFailNor: 0,
      countDlSuccRep: 0,
      countUlSuccRep: 0,
      countDlFailRep: 0,
      countUlFailRep: 0,
    };
  });
  return { intervalSeconds, totals };
};

const response: Record<string, TransferTotalsResponse> = {
  '1h': createTotalsResponse(3600, {
    alpha: { normal: 9_000_000, repair: 0 },
    beta: { normal: 2_250_000, repair: 0 },
    gamma: { normal: 4_000_000, repair: 500_000 },
    delta: { normal: 4_500_000, repair: 0 },
  }),
  '4h': createTotalsResponse(14_400, {
    alpha: { normal: 9_000_000, repair: 0 },
    beta: { normal: 2_250_000, repair: 0 },
    gamma: { normal: 4_000_000, repair: 500_000 },
    delta: { normal: 4_500_000, repair: 0 },
  }),
  '24h': createTotalsResponse(86_400, {
    alpha: { normal: 18_000_000, repair: 0 },
    beta: { normal: 4_500_000, repair: 0 },
    gamma: { normal: 9_000_000, repair: 0 },
    delta: { normal: 9_000_000, repair: 0 },
  }),
};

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
    vi.mocked(fetchTransferTotals).mockReset();
    vi.mocked(fetchTransferTotals).mockImplementation(
      async (_nodes, interval) => response[interval],
    );
  });

  it('prompts for a reference and persists a choice before requesting totals', async () => {
    setInventory();
    const user = userEvent.setup();
    render(<RelativeUploadPanel selectedNodes={['beta', 'alpha']} />);
    const panel = screen.getByRole('heading', { name: 'Relative upload' }).closest('section');

    expect(
      screen.getByText('Select one or more reference nodes to see relative upload speeds.'),
    ).toBeInTheDocument();
    expect(fetchTransferTotals).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Reference nodes (0)' }));
    expect(panel).toHaveClass('panel--relative-upload-picker-open');
    await user.click(screen.getByRole('checkbox', { name: 'gamma' }));

    expect(window.localStorage.getItem('monstr.panel.RelativeUpload.references')).toBe(
      JSON.stringify(['gamma']),
    );
    await screen.findByRole('table', { name: 'Relative upload rates' });
    expect(vi.mocked(fetchTransferTotals).mock.calls.map(([, interval]) => interval)).toEqual([
      '1h',
      '4h',
      '24h',
    ]);
    expect(fetchTransferTotals).toHaveBeenNthCalledWith(1, ['beta', 'alpha', 'gamma'], '1h');
    expect(fetchTransferTotals).toHaveBeenNthCalledWith(2, ['beta', 'alpha', 'gamma'], '4h');
    expect(fetchTransferTotals).toHaveBeenNthCalledWith(3, ['beta', 'alpha', 'gamma'], '24h');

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
    expect(vi.mocked(fetchTransferTotals).mock.calls.map(([, interval]) => interval)).toEqual([
      '1h',
      '4h',
      '24h',
    ]);
    expect(fetchTransferTotals).toHaveBeenNthCalledWith(
      1,
      ['beta', 'alpha', 'gamma', 'delta'],
      '1h',
    );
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
    const zeroReferenceResponses: Record<string, TransferTotalsResponse> = {
      '1h': createTotalsResponse(3600, { alpha: { normal: 4_500, repair: 0 } }),
      '4h': createTotalsResponse(14_400, { alpha: { normal: 4_500, repair: 0 } }),
      '24h': createTotalsResponse(86_400, { alpha: { normal: 4_500, repair: 0 } }),
    };
    vi.mocked(fetchTransferTotals).mockImplementation(
      async (_nodes, interval) => zeroReferenceResponses[interval],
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
    vi.mocked(fetchTransferTotals).mockRejectedValueOnce(new Error('1h timed out'));

    render(<RelativeUploadPanel selectedNodes={['alpha', 'beta']} />);

    const table = await screen.findByRole('table', { name: 'Relative upload rates' });
    expect(vi.mocked(fetchTransferTotals).mock.calls.map(([, interval]) => interval)).toEqual([
      '1h',
      '4h',
      '24h',
    ]);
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
    vi.mocked(fetchTransferTotals).mockRejectedValue(new Error('offline'));

    render(<RelativeUploadPanel selectedNodes={['alpha']} />);

    expect(
      await screen.findByText(
        'Unable to load relative upload totals: Last 1h: offline; Last 4h: offline; Last 24h: offline',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Last attempt:/)).toBeInTheDocument();
    expect(vi.mocked(fetchTransferTotals).mock.calls.map(([, interval]) => interval)).toEqual([
      '1h',
      '4h',
      '24h',
    ]);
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

  it('refreshes every minute while mounted and stops after unmounting', async () => {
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
    expect(fetchTransferTotals).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchTransferTotals).toHaveBeenCalledTimes(6);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchTransferTotals).toHaveBeenCalledTimes(6);
  });
});

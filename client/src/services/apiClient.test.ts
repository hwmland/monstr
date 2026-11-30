import type { AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiClient, fetchNodeGroups, fetchNodes, fetchRelativeUploadTotals } from './apiClient';

const responseWithData = (data: unknown): AxiosResponse<unknown> =>
  ({ data }) as AxiosResponse<unknown>;

describe('fetchNodeGroups', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads group names, flattened node memberships, and optional icons', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(
      responseWithData([
        { name: 'group-a', nodes: ['alpha', 'beta'], icon: 'mdi:home' },
        { name: 'empty', nodes: [], icon: null },
        { name: 'legacy', nodes: ['gamma'] },
      ]),
    );

    await expect(fetchNodeGroups()).resolves.toEqual([
      { name: 'group-a', nodes: ['alpha', 'beta'], icon: 'mdi:home' },
      { name: 'empty', nodes: [] },
      { name: 'legacy', nodes: ['gamma'] },
    ]);
    expect(get).toHaveBeenCalledWith('/nodegroups');
  });

  it('reports malformed group response data', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(
      responseWithData([{ name: 'group-a', nodes: 'alpha' }]),
    );

    await expect(fetchNodeGroups()).rejects.toThrow('Unexpected nodegroup entry format');
  });

  it('reports malformed group icon identifiers', async () => {
    vi.spyOn(apiClient, 'get').mockResolvedValue(
      responseWithData([{ name: 'group-a', nodes: ['alpha'], icon: 'lucide:home' }]),
    );

    await expect(fetchNodeGroups()).rejects.toThrow('Unexpected nodegroup icon format');
  });
});

describe('fetchNodes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes configured locations and leaves missing locations unset', async () => {
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue(
      responseWithData([
        { name: 'alpha', path: '/logs/alpha.log', location: ' site-a ' },
        { name: 'beta', path: '/logs/beta.log', location: null },
      ]),
    );

    const nodes = await fetchNodes();

    expect(nodes.map((node) => node.location)).toEqual(['site-a', undefined]);
    expect(get).toHaveBeenCalledWith('/nodes');
  });
});

describe('fetchRelativeUploadTotals', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads all windows in one request and normalizes totals and partial errors', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue(
      responseWithData({
        end_time: '2026-01-01T12:00:00Z',
        windows: {
          '1h': {
            interval_seconds: 3600,
            totals: { alpha: { size_ul_succ_nor: 120, size_ul_succ_rep: 30 } },
          },
          '4h': {
            intervalSeconds: 14_400,
            totals: { alpha: { sizeUlSuccNor: 240, sizeUlSuccRep: 60 } },
            error: null,
          },
          '24h': {
            intervalSeconds: 86_400,
            totals: {},
            error: 'Unable to load upload totals',
          },
        },
      }),
    );

    await expect(fetchRelativeUploadTotals(['alpha', 'beta'])).resolves.toEqual({
      endTime: '2026-01-01T12:00:00Z',
      windows: {
        '1h': {
          intervalSeconds: 3600,
          totals: { alpha: { sizeUlSuccNor: 120, sizeUlSuccRep: 30 } },
        },
        '4h': {
          intervalSeconds: 14_400,
          totals: { alpha: { sizeUlSuccNor: 240, sizeUlSuccRep: 60 } },
        },
        '24h': {
          intervalSeconds: 86_400,
          totals: {},
          error: 'Unable to load upload totals',
        },
      },
    });
    expect(post).toHaveBeenCalledWith('/transfer-grouped/upload-totals', {
      nodes: ['alpha', 'beta'],
    });
  });
});

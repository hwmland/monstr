import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import { createPortal } from 'react-dom';

import PanelHeader from '../PanelHeader';
import PanelSubtitle from '../PanelSubtitle';
import { fetchRelativeUploadTotals } from '../../services/apiClient';
import useNodeStore from '../../store/useNodeStore';
import usePanelVisibilityStore from '../../store/usePanelVisibility';
import { formatWindowTime } from '../../utils/time';
import { formatRateValue, pickRateUnit, type RateUnit } from '../../utils/units';
import type { RelativeUploadWindow, RelativeUploadWindowTotals } from '../../types';

interface RelativeUploadPanelProps {
  selectedNodes: string[];
}

interface RelativeUploadWindowDisplay {
  unit: RateUnit;
  referenceRate: number;
  comparisonRates: Array<{ name: string; rate: number }>;
}

interface RelativeUploadPanelData {
  retrievedAt: string;
  windows: Partial<Record<RelativeUploadWindow, RelativeUploadWindowTotals>>;
  errors: Partial<Record<RelativeUploadWindow, string>>;
}

const REFERENCE_STORAGE_KEY = 'monstr.panel.RelativeUpload.references';
const REFRESH_INTERVAL_MS = 600_000;
const WINDOWS: ReadonlyArray<{ id: RelativeUploadWindow; label: string }> = [
  { id: '1h', label: 'Last 1h' },
  { id: '4h', label: 'Last 4h' },
  { id: '24h', label: 'Last 24h' },
];
const RATE_UNIT_FACTORS: Record<RateUnit, number> = {
  bps: 1,
  Kbps: 1_000,
  Mbps: 1_000_000,
};

const loadStoredReferences = (): string[] => {
  try {
    const raw = window.localStorage.getItem(REFERENCE_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return [...new Set(parsed.filter((value): value is string => typeof value === 'string'))];
  } catch {
    return [];
  }
};

const formatPercent = (value: number | null): string => {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const rounded = Number(value.toFixed(1));
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
};

const getWindowDisplay = (
  data: RelativeUploadWindowTotals,
  referenceNodes: string[],
  comparisonNodes: string[],
): RelativeUploadWindowDisplay => {
  const { intervalSeconds, totals } = data;
  const toRate = (node: string) => {
    const nodeTotals = totals[node];
    const bytes = nodeTotals ? nodeTotals.sizeUlSuccNor + nodeTotals.sizeUlSuccRep : 0;
    return (bytes * 8) / intervalSeconds;
  };
  const referenceRate = referenceNodes.reduce((total, node) => total + toRate(node), 0);
  const comparisonRates = comparisonNodes.map((name) => ({ name, rate: toRate(name) }));
  const comparisonMax = Math.max(0, ...comparisonRates.map(({ rate }) => rate));
  const unit = pickRateUnit(referenceRate > 0 ? referenceRate : comparisonMax).unit;

  return { unit, referenceRate, comparisonRates };
};

const RelativeUploadNodeLabel: FC<{ node: string; location?: string }> = ({ node, location }) => {
  const tooltipId = `relative-upload-location-${encodeURIComponent(node)}`;
  const [tooltipAnchor, setTooltipAnchor] = useState<DOMRect | null>(null);
  const isFocusedRef = useRef(false);

  if (!location) {
    return <>{node}</>;
  }

  const showTooltip = (target: HTMLElement) => setTooltipAnchor(target.getBoundingClientRect());
  const hideTooltip = () => {
    if (!isFocusedRef.current) {
      setTooltipAnchor(null);
    }
  };

  return (
    <>
      <span
        className="relative-upload__node-name"
        tabIndex={0}
        aria-describedby={tooltipId}
        onFocus={(event) => {
          isFocusedRef.current = true;
          showTooltip(event.currentTarget);
        }}
        onBlur={() => {
          isFocusedRef.current = false;
          setTooltipAnchor(null);
        }}
        onMouseEnter={(event) => showTooltip(event.currentTarget)}
        onMouseLeave={hideTooltip}
      >
        {node}
      </span>
      {createPortal(
        <div
          className="relative-upload__location-tooltip"
          id={tooltipId}
          role="tooltip"
          style={{
            top: tooltipAnchor ? `${tooltipAnchor.bottom + 8}px` : '0px',
            left: tooltipAnchor
              ? `${Math.max(8, Math.min(tooltipAnchor.left, window.innerWidth - 220))}px`
              : '0px',
            visibility: tooltipAnchor ? 'visible' : 'hidden',
          }}
        >
          Location: {location}
        </div>,
        document.body,
      )}
    </>
  );
};

const RelativeUploadPanel: FC<RelativeUploadPanelProps> = ({ selectedNodes }) => {
  const { nodes, nodesLoaded, isLoading: isLoadingNodes, error: nodesError } = useNodeStore();
  const { isVisible } = usePanelVisibilityStore();
  const isPanelVisible = isVisible('relativeUpload');
  const [referenceNodes, setReferenceNodes] = useState<string[]>(loadStoredReferences);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [data, setData] = useState<RelativeUploadPanelData | null>(null);
  const [lastAttemptAt, setLastAttemptAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  const configuredNodeNames = useMemo(
    () => [...new Set(nodes.map(({ name }) => name).filter(Boolean))],
    [nodes],
  );
  const nodeLocations = useMemo(
    () =>
      new Map(nodes.map(({ name, location }) => [name, location?.trim() || undefined] as const)),
    [nodes],
  );
  const comparisonNodes = useMemo(() => {
    const selected =
      selectedNodes.includes('All') || selectedNodes.length === 0
        ? configuredNodeNames
        : selectedNodes;
    const available = new Set(configuredNodeNames);
    return [...new Set(selected)].filter((name) => name !== 'All' && available.has(name));
  }, [configuredNodeNames, selectedNodes]);
  const inventoryReady = nodesLoaded && !isLoadingNodes && !nodesError;
  const activeReferenceNodes = useMemo(() => {
    if (!inventoryReady) {
      return referenceNodes;
    }
    const available = new Set(configuredNodeNames);
    return referenceNodes.filter((name) => available.has(name));
  }, [configuredNodeNames, inventoryReady, referenceNodes]);

  useEffect(() => {
    if (!inventoryReady) {
      return;
    }
    const available = new Set(configuredNodeNames);
    setReferenceNodes((current) => {
      const validReferences = current.filter((name) => available.has(name));
      return validReferences.length === current.length ? current : validReferences;
    });
  }, [configuredNodeNames, inventoryReady]);

  useEffect(() => {
    try {
      window.localStorage.setItem(REFERENCE_STORAGE_KEY, JSON.stringify(referenceNodes));
    } catch {
      // Storage can be unavailable in private browsing contexts.
    }
  }, [referenceNodes]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        pickerRef.current &&
        event.target instanceof Node &&
        !pickerRef.current.contains(event.target)
      ) {
        setIsPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const requestNodes = useMemo(
    () => [...new Set([...comparisonNodes, ...activeReferenceNodes])],
    [activeReferenceNodes, comparisonNodes],
  );

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (!isPanelVisible || !inventoryReady || activeReferenceNodes.length === 0) {
      setIsLoading(false);
      setError(null);
      setData(null);
      setLastAttemptAt(null);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const windows: Partial<Record<RelativeUploadWindow, RelativeUploadWindowTotals>> = {};
      const errors: Partial<Record<RelativeUploadWindow, string>> = {};
      const response = await fetchRelativeUploadTotals(requestNodes);
      if (!mountedRef.current || requestId !== requestIdRef.current) {
        return;
      }

      for (const { id } of WINDOWS) {
        const window = response.windows[id];
        if (window.error) {
          errors[id] = window.error;
        } else {
          windows[id] = window;
        }
      }

      const retrievedAt = new Date().toISOString();
      setLastAttemptAt(retrievedAt);
      if (Object.keys(windows).length === 0) {
        const failures = WINDOWS.filter(({ id }) => errors[id])
          .map(({ id, label }) => `${label}: ${errors[id]}`)
          .join('; ');
        setData(null);
        setError(failures || 'No upload totals were returned');
      } else {
        setData({ retrievedAt, windows, errors });
        setError(null);
      }
    } catch (cause) {
      if (!mountedRef.current || requestId !== requestIdRef.current) {
        return;
      }
      const attemptedAt = new Date().toISOString();
      setLastAttemptAt(attemptedAt);
      setData(null);
      setError(
        cause instanceof Error && cause.message ? cause.message : 'Unable to load upload totals',
      );
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [activeReferenceNodes, inventoryReady, isPanelVisible, requestNodes]);

  useEffect(() => {
    if (!isPanelVisible || !inventoryReady || activeReferenceNodes.length === 0) {
      requestIdRef.current += 1;
      return undefined;
    }
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      requestIdRef.current += 1;
    };
  }, [activeReferenceNodes.length, inventoryReady, isPanelVisible, load]);

  const isReferenceSelected = (name: string) => activeReferenceNodes.includes(name);
  const toggleReference = (name: string, checked: boolean) => {
    setReferenceNodes((current) => {
      if (checked) {
        return current.includes(name) ? current : [...current, name];
      }
      return current.filter((reference) => reference !== name);
    });
  };

  const displayWindows = useMemo(() => {
    if (!data) {
      return null;
    }
    const displays: Partial<Record<RelativeUploadWindow, RelativeUploadWindowDisplay>> = {};
    for (const { id } of WINDOWS) {
      const windowData = data.windows[id];
      if (windowData) {
        displays[id] = getWindowDisplay(windowData, activeReferenceNodes, comparisonNodes);
      }
    }
    return displays;
  }, [activeReferenceNodes, comparisonNodes, data]);

  const renderBody = () => {
    if (nodesError) {
      return <p className="panel__error">Unable to load node inventory: {nodesError}</p>;
    }
    if (!nodesLoaded || isLoadingNodes) {
      return <p className="panel__status">Loading configured nodes…</p>;
    }
    if (configuredNodeNames.length === 0) {
      return <p className="panel__empty">No configured nodes are available.</p>;
    }
    if (activeReferenceNodes.length === 0) {
      return (
        <p className="panel__empty">
          Select one or more reference nodes to see relative upload speeds.
        </p>
      );
    }
    if (error) {
      return <p className="panel__error">Unable to load relative upload totals: {error}</p>;
    }
    if (isLoading || !data || !displayWindows) {
      return <p className="panel__status">Calculating upload speeds…</p>;
    }

    return (
      <>
        <p className="relative-upload__description">
          Average successful upload speed across each full window, including normal and repair
          uploads. Missing totals mean zero recorded bytes.
        </p>
        {Object.keys(data.errors).length > 0 ? (
          <p className="panel__error" role="status">
            Some upload windows are unavailable:{' '}
            {WINDOWS.filter(({ id }) => data.errors[id])
              .map(({ id, label }) => `${label}: ${data.errors[id]}`)
              .join('; ')}
          </p>
        ) : null}
        <div className="relative-upload__table-wrap">
          <table className="relative-upload__table" aria-label="Relative upload rates">
            <thead>
              <tr>
                <th scope="col" rowSpan={2}>
                  Node
                </th>
                {WINDOWS.map(({ id, label }) => (
                  <th key={id} scope="colgroup" colSpan={2}>
                    {label}
                  </th>
                ))}
              </tr>
              <tr>
                {WINDOWS.map(({ id }) => {
                  const window = displayWindows[id];
                  return (
                    <Fragment key={id}>
                      <th className="relative-upload__subhead" scope="col">
                        {window ? `Speed (${window.unit})` : 'Speed'}
                      </th>
                      <th className="relative-upload__subhead" scope="col">
                        %
                      </th>
                    </Fragment>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              <tr className="relative-upload__reference-row">
                <th scope="row">Reference total</th>
                {WINDOWS.map(({ id }) => {
                  const window = displayWindows[id];
                  if (!window) {
                    return (
                      <td className="relative-upload__unavailable" key={id} colSpan={2}>
                        Unavailable
                      </td>
                    );
                  }
                  const speed = window.referenceRate / RATE_UNIT_FACTORS[window.unit];
                  return (
                    <RelativeUploadWindowCells
                      key={id}
                      speed={speed}
                      percent={window.referenceRate > 0 ? 100 : null}
                    />
                  );
                })}
              </tr>
              {comparisonNodes.map((node) => (
                <tr key={node}>
                  <th scope="row">
                    <RelativeUploadNodeLabel node={node} location={nodeLocations.get(node)} />
                  </th>
                  {WINDOWS.map(({ id }) => {
                    const window = displayWindows[id];
                    if (!window) {
                      return (
                        <td className="relative-upload__unavailable" key={id} colSpan={2}>
                          Unavailable
                        </td>
                      );
                    }
                    const comparison = window.comparisonRates.find((row) => row.name === node);
                    const speed = (comparison?.rate ?? 0) / RATE_UNIT_FACTORS[window.unit];
                    const percent =
                      window.referenceRate > 0
                        ? ((comparison?.rate ?? 0) / window.referenceRate) * 100
                        : null;
                    return <RelativeUploadWindowCells key={id} speed={speed} percent={percent} />;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  };

  return (
    <section className={isPickerOpen ? 'panel panel--relative-upload-picker-open' : 'panel'}>
      <PanelHeader
        title="Relative upload"
        subtitle={
          <PanelSubtitle selectedNodes={selectedNodes}>
            {data
              ? `Retrieved: ${formatWindowTime(data.retrievedAt)}${
                  Object.keys(data.errors).length > 0 ? ' (partial)' : ''
                }`
              : error && lastAttemptAt
                ? `Last attempt: ${formatWindowTime(lastAttemptAt)}`
                : 'Compare upload speeds with selected references'}
          </PanelSubtitle>
        }
        onRefresh={() => void load()}
        isRefreshing={isLoading}
        controls={
          <div className="relative-upload-picker" ref={pickerRef}>
            <button
              type="button"
              className="button button--micro"
              aria-label={`Reference nodes (${activeReferenceNodes.length})`}
              aria-haspopup="dialog"
              aria-expanded={isPickerOpen}
              aria-controls="relative-upload-reference-list"
              onClick={() => setIsPickerOpen((open) => !open)}
            >
              Reference nodes ({activeReferenceNodes.length})
            </button>
            {isPickerOpen ? (
              <div
                className="relative-upload-picker__menu"
                id="relative-upload-reference-list"
                role="dialog"
                aria-label="Reference nodes"
              >
                {nodesError ? (
                  <p className="relative-upload-picker__status">Unable to load nodes.</p>
                ) : !nodesLoaded || isLoadingNodes ? (
                  <p className="relative-upload-picker__status">Loading nodes…</p>
                ) : configuredNodeNames.length === 0 ? (
                  <p className="relative-upload-picker__status">No configured nodes.</p>
                ) : (
                  configuredNodeNames.map((name) => (
                    <label className="relative-upload-picker__option" key={name}>
                      <input
                        type="checkbox"
                        checked={isReferenceSelected(name)}
                        onChange={(event) => toggleReference(name, event.currentTarget.checked)}
                      />
                      <span>{name}</span>
                    </label>
                  ))
                )}
              </div>
            ) : null}
          </div>
        }
      />
      <div className="panel__body">{renderBody()}</div>
    </section>
  );
};

const RelativeUploadWindowCells: FC<{
  speed: number;
  percent: number | null;
}> = ({ speed, percent }) => (
  <>
    <td>{formatRateValue(speed)}</td>
    <td>{formatPercent(percent)}</td>
  </>
);

export default RelativeUploadPanel;

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { RealtimeSyncState, SyncTelemetryReport } from '../types';
import { apiFetch } from '../utils/api';

interface SyncLatencyChartProps {
  syncState?: RealtimeSyncState;
  currentLatencyMs?: number | null;
  telemetryVersion?: number;
  connectedDevicesCount?: number;
  onProbeSync?: () => Promise<number | null>;
}

type ChartResolution = 'hourly' | 'live';

interface ChartPoint {
  label: string;
  fullTimestamp: string;
  avgLatencyMs: number | null;
  maxLatencyMs: number | null;
  minLatencyMs: number | null;
  stabilityPct: number | null;
  sampleCount: number;
  statusLabel: string;
}

function formatHourLocal(isoHour: string): string {
  const d = new Date(isoHour);
  if (Number.isNaN(d.getTime())) return isoHour.slice(11, 16);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatTimeLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function formatFullLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: ChartPoint }>;
  resolution: ChartResolution;
}

const SyncTooltip: React.FC<CustomTooltipProps> = ({ active, payload, resolution }) => {
  if (!active || !payload?.length) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;

  return (
    <div className="min-w-[190px] rounded-xl border border-slate-200 bg-white/95 p-3 text-xs shadow-lg backdrop-blur-sm dark:border-white/15 dark:bg-[#0f131d]/95">
      <div className="mb-2 border-b border-slate-100 pb-1.5 font-mono text-[11px] font-medium text-slate-500 dark:border-white/10 dark:text-slate-400">
        {pt.fullTimestamp}
      </div>
      <div className="space-y-1.5 font-mono tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 font-sans text-slate-600 dark:text-slate-300">
            <span className="h-2 w-2 rounded-full bg-indigo-500" />
            {resolution === 'hourly' ? 'Avg Latency' : 'Sync RTT'}
          </span>
          <span className="font-semibold text-slate-900 dark:text-white">
            {pt.avgLatencyMs !== null ? `${pt.avgLatencyMs} ms` : '—'}
          </span>
        </div>
        {resolution === 'hourly' && pt.minLatencyMs !== null && pt.maxLatencyMs !== null && (
          <div className="flex items-center justify-between gap-4 text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-sans">Min / Peak</span>
            <span>
              {pt.minLatencyMs} / {pt.maxLatencyMs} ms
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 font-sans text-slate-600 dark:text-slate-300">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Stability
          </span>
          <span className="font-semibold text-emerald-600 dark:text-emerald-400">
            {pt.stabilityPct !== null ? `${pt.stabilityPct}%` : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-1.5 text-[11px] text-slate-500 dark:border-white/10 dark:text-slate-400">
          <span className="font-sans">{resolution === 'hourly' ? 'Samples' : 'State'}</span>
          <span>{resolution === 'hourly' ? pt.sampleCount : pt.statusLabel}</span>
        </div>
      </div>
    </div>
  );
};

export const SyncLatencyChart: React.FC<SyncLatencyChartProps> = ({
  syncState = 'connected',
  currentLatencyMs = null,
  telemetryVersion = 0,
  connectedDevicesCount,
  onProbeSync,
}) => {
  const [report, setReport] = useState<SyncTelemetryReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [probing, setProbing] = useState<boolean>(false);
  const [resolution, setResolution] = useState<ChartResolution>('hourly');
  const [errorMsg, setErrorMsg] = useState<string>('');

  const fetchTelemetry = useCallback(async () => {
    try {
      const res = await apiFetch<{ telemetry: SyncTelemetryReport }>('/api/sync/telemetry');
      setReport(res.telemetry);
      setErrorMsg('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load sync telemetry');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchTelemetry();
  }, [fetchTelemetry, telemetryVersion]);

  const handleProbe = async () => {
    if (probing) return;
    setProbing(true);
    try {
      if (onProbeSync) {
        await onProbeSync();
      } else {
        const started = performance.now();
        await apiFetch('/api/health');
        const rtt = Math.max(1, Math.round(performance.now() - started));
        await apiFetch('/api/sync/telemetry', {
          method: 'POST',
          body: JSON.stringify({ status: 'probe', latencyMs: rtt }),
        });
      }
      await fetchTelemetry();
    } finally {
      setProbing(false);
    }
  };

  const chartData = useMemo<ChartPoint[]>(() => {
    if (!report) return [];
    if (resolution === 'hourly') {
      return report.hourly.map((b) => ({
        label: formatHourLocal(b.hourKey),
        fullTimestamp: `${formatFullLocal(b.hourKey)} (1h bucket)`,
        avgLatencyMs: b.avgLatencyMs,
        maxLatencyMs: b.maxLatencyMs,
        minLatencyMs: b.minLatencyMs,
        stabilityPct: b.stabilityPct,
        sampleCount: b.sampleCount,
        statusLabel: b.sampleCount > 0 ? `${b.stableCount}/${b.sampleCount} stable` : 'No probes',
      }));
    }
    return report.recent.map((s) => ({
      label: formatTimeLocal(s.createdAt),
      fullTimestamp: formatFullLocal(s.createdAt),
      avgLatencyMs: s.latencyMs,
      maxLatencyMs: s.latencyMs,
      minLatencyMs: s.latencyMs,
      stabilityPct: s.isStable ? 100 : 0,
      sampleCount: 1,
      statusLabel: s.status,
    }));
  }, [report, resolution]);

  const hasMeasuredLatency = useMemo(
    () => chartData.some((pt) => pt.avgLatencyMs !== null || pt.stabilityPct !== null),
    [chartData]
  );

  const liveRtt = currentLatencyMs ?? report?.currentLatencyMs ?? null;
  const dropCount = (report?.reconnectCount || 0) + (report?.offlineCount || 0);

  const stateLabel =
    syncState === 'connected'
      ? 'Connected'
      : syncState === 'reconnecting'
        ? 'Reconnecting'
        : syncState === 'offline'
          ? 'Offline'
          : 'Connecting';

  const stateColor =
    syncState === 'connected'
      ? 'text-emerald-600 dark:text-emerald-400'
      : syncState === 'offline'
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-amber-600 dark:text-amber-400';

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 dark:border-white/10 dark:bg-[#121620]">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-indigo-500" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Real-Time Sync Latency &amp; Network Stability (24h)
            </h3>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            WebSocket round-trip ping latency and link continuity recorded across the past 24 hours.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Chart granularity"
            className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs dark:border-white/10 dark:bg-slate-900/80"
          >
            <button
              type="button"
              onClick={() => setResolution('hourly')}
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                resolution === 'hourly'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              24h Hourly
            </button>
            <button
              type="button"
              onClick={() => setResolution('live')}
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                resolution === 'live'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Live Samples
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleProbe()}
            disabled={probing}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-white/15 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
            <span>{probing ? 'Probing...' : 'Probe Sync'}</span>
          </button>
        </div>
      </div>

      {/* Key Metrics Strip */}
      <div className="mt-4 grid grid-cols-2 gap-4 border-y border-slate-100 py-3.5 sm:grid-cols-5 dark:border-white/10">
        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Live Link</div>
          <div className={`mt-0.5 flex items-center gap-1.5 text-sm font-semibold ${stateColor}`}>
            {syncState === 'offline' ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
            <span>{stateLabel}</span>
          </div>
          {typeof connectedDevicesCount === 'number' && (
            <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
              {connectedDevicesCount} {connectedDevicesCount === 1 ? 'device' : 'devices'}
            </div>
          )}
        </div>

        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Current RTT</div>
          <div className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums dark:text-white">
            {liveRtt !== null ? `${liveRtt} ms` : '—'}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">24h Avg / P95</div>
          <div className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums dark:text-white">
            {report?.avgLatencyMs !== null && report?.avgLatencyMs !== undefined
              ? `${report.avgLatencyMs} / ${report.p95LatencyMs ?? report.avgLatencyMs} ms`
              : '—'}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">24h Stability</div>
          <div className="mt-0.5 font-mono text-base font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
            {report?.stabilityPct !== null && report?.stabilityPct !== undefined ? `${report.stabilityPct}%` : '—'}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Reconnects / Probes</div>
          <div className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums dark:text-white">
            {dropCount} / {report?.totalSamples ?? 0}
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-indigo-500" />
            Sync Latency (ms, left axis)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Network Stability (%, right axis)
          </span>
        </div>
        {report?.avgLatencyMs !== null && report?.avgLatencyMs !== undefined && (
          <span className="font-mono tabular-nums">Dashed line: {report.avgLatencyMs} ms 24h mean</span>
        )}
      </div>

      {/* Chart Area */}
      <div className="mt-3 h-[260px] w-full min-w-0">
        {loading ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            Loading 24-hour sync telemetry...
          </div>
        ) : errorMsg ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-rose-500">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => void fetchTelemetry()}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
            >
              Retry
            </button>
          </div>
        ) : !hasMeasuredLatency ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-200 px-4 text-center dark:border-white/10">
            <p className="max-w-md text-xs text-slate-500 dark:text-slate-400">
              No WebSocket RTT samples captured yet in this 24-hour window. Trigger an active ping probe to measure live sync latency and stability.
            </p>
            <button
              type="button"
              onClick={() => void handleProbe()}
              disabled={probing}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
              <span>Run Sync Probe</span>
            </button>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 10, right: 10, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="syncLatencyGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--color-indigo-500, #8b5cf6)" stopOpacity={0.28} />
                  <stop offset="95%" stopColor="var(--color-indigo-500, #8b5cf6)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.2)" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: '#94a3b8' }}
                tickLine={false}
                axisLine={{ stroke: 'rgba(148, 163, 184, 0.25)' }}
                minTickGap={24}
              />
              <YAxis
                yAxisId="latency"
                orientation="left"
                tick={{ fontSize: 11, fill: '#94a3b8' }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => `${v}ms`}
                width={52}
                allowDecimals={false}
              />
              <YAxis
                yAxisId="stability"
                orientation="right"
                domain={[0, 100]}
                tick={{ fontSize: 11, fill: '#10b981' }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => `${v}%`}
                width={42}
              />
              <Tooltip content={<SyncTooltip resolution={resolution} />} />
              {report?.avgLatencyMs !== null && report?.avgLatencyMs !== undefined && (
                <ReferenceLine
                  yAxisId="latency"
                  y={report.avgLatencyMs}
                  stroke="var(--color-indigo-400, #a78bfa)"
                  strokeDasharray="4 4"
                  strokeOpacity={0.65}
                />
              )}
              <Area
                yAxisId="latency"
                type="monotone"
                dataKey="avgLatencyMs"
                name="Latency (ms)"
                stroke="var(--color-indigo-500, #8b5cf6)"
                strokeWidth={2}
                fill="url(#syncLatencyGradient)"
                dot={{ r: 3, fill: 'var(--color-indigo-500, #8b5cf6)', strokeWidth: 0 }}
                activeDot={{ r: 5, fill: 'var(--color-indigo-500, #8b5cf6)', stroke: '#fff', strokeWidth: 1.5 }}
                connectNulls={false}
                isAnimationActive={false}
              />
              <Line
                yAxisId="stability"
                type="monotone"
                dataKey="stabilityPct"
                name="Stability (%)"
                stroke="#10b981"
                strokeWidth={2}
                dot={{ r: 2.5, fill: '#10b981', strokeWidth: 0 }}
                activeDot={{ r: 4.5, fill: '#10b981', stroke: '#fff', strokeWidth: 1.5 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
};

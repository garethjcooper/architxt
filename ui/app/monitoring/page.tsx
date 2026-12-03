'use client';

import { useState, useEffect, useCallback } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { PageShell } from '@/app/components/page-shell';
import { monitoringApi, mcpTraceApi, type MonitoringOverview, type MonitoringService, type MonitoringDaemon, type MonitoringMcpCall } from '@/lib/api/client';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import { CheckCircle2, XCircle, Loader2, RefreshCw, CircleDot, Trash2, ChevronRight, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';

const REFRESH_MS = 10000;

function StatusDot({ ok }: { ok: boolean }) {
  return ok ? (
    <CheckCircle2 className="h-4 w-4 text-accent-primary-fg shrink-0" />
  ) : (
    <XCircle className="h-4 w-4 text-status-error shrink-0" />
  );
}

function ServiceRow({ svc }: { svc: MonitoringService }) {
  return (
    <tr className="border-b border-border-default hover:bg-surface-hover">
      <td className="py-1.5 pr-3">
        <div className="flex items-center gap-2">
          <StatusDot ok={svc.ok} />
          <span className="text-sm text-foreground-default font-medium">{svc.name}</span>
        </div>
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint font-mono">{svc.url ?? '—'}</td>
      <td className="py-1.5 pr-3">
        <span
          className={`text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border ${
            svc.ok
              ? 'bg-badge-success-bg text-badge-success-fg border-badge-success-bd'
              : 'bg-destructive-bg text-destructive-fg border-destructive-bd/50'
          }`}
        >
          {svc.ok ? 'healthy' : 'down'}
        </span>
      </td>
      <td className="py-1.5 text-xs text-foreground-subtle">{svc.detail}</td>
    </tr>
  );
}

function DaemonRow({ d }: { d: MonitoringDaemon }) {
  const ok = d.running;
  const label = !d.spawned ? 'disabled' : ok ? 'running' : 'down';
  return (
    <tr className="border-b border-border-default hover:bg-surface-hover">
      <td className="py-1.5 pr-3">
        <div className="flex items-center gap-2">
          {!d.spawned ? (
            <CircleDot className="h-4 w-4 text-foreground-placeholder shrink-0" />
          ) : (
            <StatusDot ok={ok} />
          )}
          <span className="text-sm text-foreground-default font-medium">{d.name}</span>
        </div>
      </td>
      <td className="py-1.5 pr-3">
        <span
          className={`text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border ${
            ok
              ? 'bg-badge-success-bg text-badge-success-fg border-badge-success-bd'
              : !d.spawned
                ? 'bg-surface-panel text-foreground-subtle border-border-default'
                : 'bg-destructive-bg text-destructive-fg border-destructive-bd/50'
          }`}
        >
          {label}
        </span>
      </td>
      <td className="py-1.5 text-xs text-foreground-subtle font-mono">{d.pid ?? '—'}</td>
    </tr>
  );
}

function fmtMs(ms: number | null): string {
  if (ms == null) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Absolute timestamp with seconds + milliseconds, e.g. 2026-11-26 20:05:23.816 */
function fmtTs(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function TraceRow({ call, pollCount = 1 }: { call: MonitoringMcpCall; pollCount?: number }) {
  const isError = call.mtc_is_error === 1;
  const [expanded, setExpanded] = useState(false);
  const detailJson = JSON.stringify(call, null, 2);
  return (
    <>
    <tr className="border-b border-border-default hover:bg-surface-hover">
      <td className="py-1.5 pr-3 text-xs text-foreground-subtle whitespace-nowrap font-mono" title={formatDistanceToNow(new Date(call.mtc_ts), { addSuffix: true })}>
        {fmtTs(call.mtc_ts)}
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint whitespace-nowrap font-mono" title={call.mtc_client ?? 'unattributed caller (no x-architxt-client header)'}>
        {call.mtc_client ?? '—'}
      </td>
      <td className="py-1.5 pr-3">
        <span className={`text-xs font-medium font-mono ${isError ? 'text-status-error' : 'text-foreground-default'}`}>
          {call.mtc_tool || call.mtc_method}
          {pollCount > 1 && (
            <span className="ml-1.5 text-[10px] text-accent-secondary-fg font-sans" title={`${pollCount} consecutive polls collapsed`}>
              ×{pollCount}
            </span>
          )}
        </span>
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint max-w-[280px] truncate" title={call.mtc_preview ?? ''}>
        {call.mtc_preview ?? '—'}
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint max-w-[220px] truncate font-mono" title={call.mtc_params ? JSON.stringify(call.mtc_params) : ''}>
        {call.mtc_params
          ? Object.entries(call.mtc_params).filter(([k]) => k !== 'question' && k !== 'query').map(([k, v]) => `${k}=${String(v)}`).join(' ')
          : '—'}
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint max-w-[280px] truncate" title={call.mtc_result_preview ?? ''}>
        {call.mtc_result_preview ?? '—'}
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-subtle whitespace-nowrap">{fmtMs(call.mtc_duration_ms)}</td>
      <td className="py-1.5 pr-3 text-xs text-foreground-subtle whitespace-nowrap">
        {call.mtc_status ?? '—'}
        {call.mtc_result_bytes != null ? ` · ${call.mtc_result_bytes}B` : ''}
      </td>
      <td className="py-1.5 pl-1 text-right">
        <button
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center justify-center rounded p-1 text-foreground-faint hover:text-foreground-default hover:bg-surface-hover transition-colors"
          title={expanded ? 'Hide full row data' : 'Show full row data'}
          aria-label={expanded ? 'Hide full row data' : 'Show full row data'}
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
      </td>
    </tr>
    {expanded && (
      <tr className="border-b border-border-default bg-surface-panel/60">
        <td colSpan={8} className="py-2 pr-3">
          <pre className="text-[11px] font-mono text-foreground-subtle whitespace-pre-wrap break-all max-h-72 overflow-auto rounded bg-surface-card border border-border-default p-2">{detailJson}</pre>
        </td>
      </tr>
    )}
    </>
  );
}

export default function MonitoringPage() {
  const [data, setData] = useState<MonitoringOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  const fetchOverview = useCallback(async () => {
    try {
      const result = await monitoringApi.overview();
      setData(result);
      setError(null);
      setLastRefresh(new Date());
    } catch (err: any) {
      setError(err?.message || 'Failed to load monitoring data');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleClearTrace = useCallback(async () => {
    setIsClearing(true);
    try {
      const r = await mcpTraceApi.clear();
      toast.success(`Cleared MCP trace (${r.cleared} rows)`);
      setClearConfirmOpen(false);
      await fetchOverview();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to clear trace');
    } finally {
      setIsClearing(false);
    }
  }, [fetchOverview]);

  useEffect(() => {
    fetchOverview();
    const interval = setInterval(fetchOverview, REFRESH_MS);
    return () => clearInterval(interval);
  }, [fetchOverview]);

  const services = data?.services ?? [];
  const up = services.filter((s) => s.ok).length;
  const daemons = data?.daemons ?? [];
  // Consolidation job counts folded into the Pending operations strip card.
  const consolidation = data?.hindsight_consolidation ?? null;
  const consolidationRows = (consolidation?.servers ?? []).flatMap((s) =>
    (s.banks ?? []).filter((b) => b.total > 0).map((b) => ({ ...b, server: s }))
  );
  const consolidationJobs = consolidationRows.reduce((n, r) => n + r.total, 0);
  const pendingOpsSub = consolidationJobs > 0
    ? `${consolidationJobs} consolidating${consolidationRows.length > 0 ? ` across ${consolidationRows.length} bank${consolidationRows.length !== 1 ? 's' : ''}` : ''} · MCP errors (window): ${data?.mcp_trace.stats.errors ?? 0}`
    : `MCP errors (window): ${data?.mcp_trace.stats.errors ?? 0}`;
  // Newest first (time desc) — belt and braces over the API's ORDER BY mtc_id DESC.
  const traceCalls = [...(data?.mcp_trace.calls ?? [])].sort(
    (a, b) => new Date(b.mtc_ts).getTime() - new Date(a.mtc_ts).getTime()
  );

  // Collapse runs of consecutive get_operation polls for the same operation_id
  // into a single row (showing ×N); other calls always render individually.
  const [collapsePolls, setCollapsePolls] = useState(true);
  const [clientFilter, setClientFilter] = useState<string>('');
  const clientOptions = [...new Set(traceCalls.map((c) => c.mtc_client).filter((v): v is string => v != null))].sort();
  const filteredCalls = clientFilter ? traceCalls.filter((c) => c.mtc_client === clientFilter) : traceCalls;
  const displayCalls: { call: MonitoringMcpCall; pollCount: number }[] = [];
  if (collapsePolls) {
    for (const c of filteredCalls) {
      const last = displayCalls[displayCalls.length - 1];
      if (
        c.mtc_tool === 'get_operation' &&
        last &&
        last.call.mtc_tool === 'get_operation' &&
        c.mtc_operation_id != null &&
        c.mtc_operation_id === last.call.mtc_operation_id
      ) {
        last.pollCount += 1; // newest of the run carries the row; count grows downward
      } else {
        displayCalls.push({ call: c, pollCount: 1 });
      }
    }
  } else {
    for (const c of filteredCalls) displayCalls.push({ call: c, pollCount: 1 });
  }

  return (
    <PageShell
      title="Monitoring"
      subtitle="Service health, daemons, queues, and the live MCP call trace."
      loading={loading}
    >
      <div className="flex items-center justify-between mb-2">
        <p className="text-sm text-foreground-faint">
          {data ? `${up}/${services.length} services healthy` : ''}
          {lastRefresh ? ` · refreshed ${formatDistanceToNow(lastRefresh, { addSuffix: true })}` : ''}
          {data ? ` · auto-refresh ${REFRESH_MS / 1000}s` : ''}
        </p>
        <button
          onClick={fetchOverview}
          className="flex items-center gap-1.5 rounded-lg border border-border-default px-2.5 py-1.5 text-xs text-foreground-faint hover:text-foreground-default hover:bg-surface-hover transition-colors"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-destructive-bd/50 bg-destructive-bg px-3 py-2 text-sm text-destructive-fg mb-4">
          {error}
        </div>
      )}

      {/* Server + queues strip */}
      {data && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
          {[
            { label: 'Server', value: `${data.server.status} · ${data.server.env}`, sub: data.server.version ? `v${data.server.version.version} · ${data.server.version.commit}` : null },
            { label: 'Uptime', value: `${Math.floor(data.server.uptime_s / 3600)}h ${Math.floor((data.server.uptime_s % 3600) / 60)}m`, sub: null },
            { label: 'Documents processing', value: String(data.queues.documents_processing), sub: null },
            { label: 'Pending operations', value: String(data.queues.pending_operations), sub: pendingOpsSub },
          ].map((c) => (
            <div key={c.label} className="rounded-md bg-surface-card border border-on-dark/[0.08] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-foreground-faint">{c.label}</div>
              <div className="text-sm font-medium text-foreground-default mt-0.5">{c.value}</div>
              {c.sub && <div className="text-[10px] text-foreground-subtle font-mono mt-0.5">{c.sub}</div>}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Services */}
        <div className="rounded-md bg-surface-card border border-on-dark/[0.08] p-3">
          <h2 className="text-lg font-semibold text-foreground-default mb-2">Services</h2>
          <table className="w-full">
            <thead>
              <tr className="border-b border-border-default">
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Service</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">URL</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Status</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5">Detail</th>
              </tr>
            </thead>
            <tbody>
              {services.map((s) => <ServiceRow key={s.name} svc={s} />)}
              {data && (
                <tr className="border-b border-border-default hover:bg-surface-hover">
                  <td className="py-1.5 pr-3">
                    <div className="flex items-center gap-2">
                      <StatusDot ok={data.self_check.ok} />
                      <span className="text-sm text-foreground-default font-medium">architxt server (self)</span>
                    </div>
                  </td>
                  <td className="py-1.5 pr-3 text-xs text-foreground-faint font-mono">{data.mcp_endpoint.url}</td>
                  <td className="py-1.5 pr-3">
                    <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border bg-badge-success-bg text-badge-success-fg border-badge-success-bd">
                      {data.self_check.ok ? 'healthy' : 'down'}
                    </span>
                  </td>
                  <td className="py-1.5 text-xs text-foreground-subtle">{data.mcp_endpoint.protocol} · {fmtMs(data.self_check.ms)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Daemons */}
        <div className="rounded-md bg-surface-card border border-on-dark/[0.08] p-3">
          <h2 className="text-lg font-semibold text-foreground-default mb-2">Daemons</h2>
          <table className="w-full">
            <thead>
              <tr className="border-b border-border-default">
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Daemon</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Status</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5">PID</th>
              </tr>
            </thead>
            <tbody>
              {daemons.map((d) => <DaemonRow key={d.name} d={d} />)}
            </tbody>
          </table>
        </div>

        {/* Pending operations — local queue plus Hindsight-side consolidation jobs */}
        <div className="rounded-md bg-surface-card border border-on-dark/[0.08] p-3">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-lg font-semibold text-foreground-default">Pending operations</h2>
            <span className={`text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border ${consolidationJobs > 0 || (data?.queues.pending_operations ?? 0) > 0 ? 'bg-badge-info-bg text-badge-info-fg border-badge-info-bd' : 'bg-badge-success-bg text-badge-success-fg border-badge-success-bd'}`}>
              {(data?.queues.pending_operations ?? 0) + consolidationJobs} active
            </span>
          </div>
          {!(data?.queues.pending_operations ?? 0) && consolidationRows.length === 0 ? (
            <p className="text-xs text-foreground-subtle">No pending operations or consolidation jobs.</p>
          ) : (
            <table className="w-full">
              <thead>
                <tr className="border-b border-border-default">
                  <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Source</th>
                  <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Server</th>
                  <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Bank</th>
                  <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5">Detail</th>
                </tr>
              </thead>
              <tbody>
                {(data?.queues.pending_operations ?? 0) > 0 && (
                  <tr className="border-b border-border-default hover:bg-surface-hover">
                    <td className="py-1.5 pr-3 text-xs text-foreground-default font-medium">architxt queue</td>
                    <td className="py-1.5 pr-3 text-xs text-foreground-faint">—</td>
                    <td className="py-1.5 pr-3 text-xs text-foreground-faint">—</td>
                    <td className="py-1.5 text-xs text-foreground-subtle tabular-nums">{data?.queues.pending_operations} pending op{data?.queues.pending_operations !== 1 ? 's' : ''}</td>
                  </tr>
                )}
                {consolidationRows.map((r) => (
                  <tr key={`${r.server.server_id}-${r.bank_id}`} className="border-b border-border-default hover:bg-surface-hover">
                    <td className="py-1.5 pr-3 text-xs text-foreground-default font-medium">consolidation</td>
                    <td className="py-1.5 pr-3">
                      <div className="text-xs text-foreground-default">{r.server.name || `server ${r.server.server_id}`}</div>
                      <div className="text-[10px] text-foreground-faint font-mono">{r.server.base_url}</div>
                    </td>
                    <td className="py-1.5 pr-3 text-xs text-foreground-faint font-mono">{r.bank_id}</td>
                    <td className="py-1.5 text-xs text-foreground-subtle tabular-nums">
                      {r.processing > 0 && `${r.processing} running`}
                      {r.processing > 0 && r.pending > 0 && ' · '}
                      {r.pending > 0 && `${r.pending} queued`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {consolidation && (
            <p className="text-[10px] text-foreground-placeholder mt-2">
              consolidation probed {formatDistanceToNow(new Date(consolidation.checked_at), { addSuffix: true })} · type=consolidation, status=pending|processing
            </p>
          )}
        </div>
      </div>

      {/* MCP trace — fills remaining viewport height */}
      <div className="rounded-md bg-surface-card border border-on-dark/[0.08] p-3 mt-4 flex-1 min-h-0 flex flex-col">
        <div className="flex items-center justify-between mb-2 shrink-0">
          <h2 className="text-lg font-semibold text-foreground-default">MCP call trace</h2>
          <div className="flex items-center gap-3">
            {clientOptions.length > 0 && (
              <select
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
                className="rounded-lg border border-border-default bg-surface-panel px-2 py-1 text-xs text-foreground-default"
                title="Filter by caller (x-architxt-client)"
              >
                <option value="">all clients</option>
                {clientOptions.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            )}
            <label className="flex items-center gap-1.5 text-xs text-foreground-faint cursor-pointer select-none">
              <Switch
                id="collapse-polls"
                checked={collapsePolls}
                onCheckedChange={setCollapsePolls}
                size="sm"
              />
              collapse polls
            </label>
            <button
              onClick={() => setClearConfirmOpen(true)}
              disabled={isClearing || traceCalls.length === 0}
              className="flex items-center gap-1.5 rounded-lg border border-destructive-bd/50 bg-destructive-bg px-2.5 py-1 text-xs text-destructive-fg hover:bg-destructive-bg/80 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Delete all rows from the MCP trace"
            >
              {isClearing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              Clear trace
            </button>
            {data && (
              <span className="text-xs text-foreground-subtle">
                showing {displayCalls.length} rows = {filteredCalls.length} calls{clientFilter ? ` · client=${clientFilter}` : ''} · {data.mcp_trace.stats.last_24h} in last 24h · {data.mcp_trace.stats.errors} errors
              </span>
            )}
          </div>
        </div>
        <div className="overflow-auto flex-1 min-h-0">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b border-border-default">
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">When</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Client</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Tool</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Question</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Params</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Result</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Duration</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Status</th>
                <th className="w-8 py-1.5" aria-label="Details" />
              </tr>
            </thead>
            <tbody>
              {displayCalls.map(({ call, pollCount }) => <TraceRow key={call.mtc_id} call={call} pollCount={pollCount} />)}
              {traceCalls.length === 0 && !loading && (
                <tr><td colSpan={9} className="py-4 text-center text-sm text-foreground-subtle">No MCP calls recorded yet</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <ConfirmDialog
        open={clearConfirmOpen}
        onOpenChange={setClearConfirmOpen}
        title="Clear MCP trace?"
        description={`Delete all ${traceCalls.length} recorded MCP tool-call rows? This cannot be undone.`}
        onConfirm={handleClearTrace}
        confirmLabel={isClearing ? 'Clearing...' : 'Clear trace'}
        variant="destructive"
      />
    </PageShell>
  );
}

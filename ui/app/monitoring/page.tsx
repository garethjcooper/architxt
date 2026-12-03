'use client';

import { useState, useEffect, useCallback } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { PageShell } from '@/app/components/page-shell';
import { monitoringApi, type MonitoringOverview, type MonitoringService, type MonitoringDaemon } from '@/lib/api/client';
import { CheckCircle2, XCircle, RefreshCw, CircleDot } from 'lucide-react';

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

export default function MonitoringPage() {
  const [data, setData] = useState<MonitoringOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);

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

  useEffect(() => {
    fetchOverview();
    const interval = setInterval(fetchOverview, REFRESH_MS);
    return () => clearInterval(interval);
  }, [fetchOverview]);

  const services = data?.services ?? [];
  const up = services.filter((s) => s.ok).length;
  const daemons = data?.daemons ?? [];
  // Consolidation job counts shown in the 5th strip card.
  const consolidation = data?.hindsight_consolidation ?? null;
  const consolidationRows = (consolidation?.servers ?? []).flatMap((s) =>
    (s.banks ?? []).filter((b) => b.total > 0).map((b) => ({ ...b, server: s }))
  );
  const consolidationJobs = consolidationRows.reduce((n, r) => n + r.total, 0);

  return (
    <PageShell
      title="Monitoring"
      subtitle="Service health, daemons, and queues."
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
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 mb-4">
          {[
            { label: 'Server', value: `${data.server.status} · ${data.server.env}`, sub: data.server.version ? `v${data.server.version.version} · ${data.server.version.commit}` : null },
            { label: 'Uptime', value: `${Math.floor(data.server.uptime_s / 3600)}h ${Math.floor((data.server.uptime_s % 3600) / 60)}m`, sub: null },
            { label: 'Documents processing', value: String(data.queues.documents_processing), sub: null },
            { label: 'Pending operations', value: String(data.queues.pending_operations), sub: `MCP errors (window): ${data.mcp_trace.stats.errors}` },
            { label: 'Consolidating', value: String(consolidationJobs), sub: consolidationRows.length > 0 ? `${consolidationRows.length} bank${consolidationRows.length !== 1 ? 's' : ''} · ${consolidationRows.slice(0, 3).map((r) => `${r.server.name || `srv ${r.server.server_id}`}/${r.bank_id}`).join(', ')}${consolidationRows.length > 3 ? '…' : ''}` : 'idle' },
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
      </div>
    </PageShell>
  );
}

'use client';

import { useState, useEffect, useCallback } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { PageShell } from '@/app/components/page-shell';
import { mcpTraceApi, changesApi, type MonitoringMcpCall, type MonitoringChange } from '@/lib/api/client';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import { Loader2, RefreshCw, Trash2, ChevronRight, ChevronDown, Undo2 } from 'lucide-react';
import { toast } from 'sonner';

const REFRESH_MS = 10000;
const TRACE_WINDOW = 200;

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

/** Compact op pill colouring for the change log. */
const OP_CLASS: Record<string, string> = {
  insert: 'text-status-success',
  update: 'text-accent-secondary-fg',
  delete: 'text-status-error',
  undo: 'text-foreground-faint',
};

/** Ordered union of keys across before/after for a stable diff layout. */
function diffKeys(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].sort();
}

function fmtVal(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return v.length > 120 ? `${v.slice(0, 120)}…` : v;
  return JSON.stringify(v);
}

/** Before→after field diff for one change row. Null renders when no images exist (e.g. undo rows). */
function ChangeDiff({ change }: { change: MonitoringChange }) {
  if (!change.before && !change.after) {
    return <p className="text-[11px] text-foreground-faint">No before/after payload (undo row).</p>;
  }
  const keys = diffKeys(change.before, change.after);
  return (
    <table className="w-full text-[11px] font-mono">
      <thead>
        <tr className="border-b border-border-default text-foreground-faint uppercase text-[9px]">
          <th className="text-left py-0.5 pr-2">field</th>
          <th className="text-left py-0.5 pr-2">before</th>
          <th className="text-left py-0.5">after</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => {
          const b = change.before?.[k];
          const a = change.after?.[k];
          const changed = JSON.stringify(b ?? null) !== JSON.stringify(a ?? null);
          return (
            <tr key={k} className={changed ? 'bg-accent-secondary-bg/40' : ''}>
              <td className="py-0.5 pr-2 text-foreground-subtle align-top">{k}</td>
              <td className={`py-0.5 pr-2 align-top break-all ${changed ? 'text-status-error' : 'text-foreground-faint'}`}>
                {change.before ? fmtVal(b) : <span className="italic">—</span>}
              </td>
              <td className={`py-0.5 align-top break-all ${changed ? 'text-status-success' : 'text-foreground-faint'}`}>
                {change.after ? fmtVal(a) : <span className="italic">—</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ChangeRow({ change, onUndone }: { change: MonitoringChange; onUndone: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [undoConfirmOpen, setUndoConfirmOpen] = useState(false);
  const [isUndoing, setIsUndoing] = useState(false);
  const undone = change.undoneBy != null;
  const undoable = change.op !== 'undo' && !undone;

  const handleUndo = useCallback(async () => {
    setIsUndoing(true);
    try {
      const r = await changesApi.undo(change.id);
      toast.success(`Undone change ${r.undone} (undo row ${r.undoChangeId})`);
      setUndoConfirmOpen(false);
      onUndone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Undo failed');
    } finally {
      setIsUndoing(false);
    }
  }, [change.id, onUndone]);

  return (
    <>
    <tr className={`border-b border-border-default hover:bg-surface-hover ${undone ? 'opacity-50' : ''}`}>
      <td className="py-1.5 pr-3 text-xs text-foreground-subtle whitespace-nowrap font-mono" title={formatDistanceToNow(new Date(change.ts), { addSuffix: true })}>
        {fmtTs(change.ts)}
      </td>
      <td className="py-1.5 pr-3 text-xs font-mono">
        <span className={`font-medium ${OP_CLASS[change.op] ?? 'text-foreground-default'}`}>{change.op}</span>
        {undone && <span className="ml-1.5 text-[10px] text-foreground-faint" title={`undone by change ${change.undoneBy}`}>undone</span>}
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-default font-mono">{change.table}</td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint font-mono max-w-[160px] truncate" title={change.rowId}>{change.rowId}</td>
      <td className="py-1.5 pr-3 text-xs text-foreground-subtle whitespace-nowrap">
        {change.actor}
        {change.actor === 'mcp' && change.actorRef && (
          <span className="ml-1 text-[10px] text-foreground-faint" title={`mcp_tool_calls #${change.actorRef}`}>#{change.actorRef}</span>
        )}
      </td>
      <td className="py-1.5 pr-3 text-xs text-foreground-faint max-w-[200px] truncate font-mono" title={change.batch ?? ''}>
        {change.batch ?? '—'}
      </td>
      <td className="py-1.5 pl-1 text-right whitespace-nowrap">
        {undoable && (
          <button
            onClick={() => setUndoConfirmOpen(true)}
            disabled={isUndoing}
            className="inline-flex items-center gap-1 rounded border border-border-default px-1.5 py-0.5 text-[10px] text-foreground-faint hover:text-foreground-default hover:bg-surface-hover transition-colors disabled:opacity-50"
            title={`Undo change ${change.id} (restores before-state)`}
          >
            {isUndoing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />}
            Undo
          </button>
        )}
        <button
          onClick={() => setExpanded((v) => !v)}
          className="ml-1 inline-flex items-center justify-center rounded p-1 text-foreground-faint hover:text-foreground-default hover:bg-surface-hover transition-colors align-middle"
          title={expanded ? 'Hide diff' : 'Show before → after diff'}
          aria-label={expanded ? 'Hide diff' : 'Show before → after diff'}
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
      </td>
    </tr>
    {expanded && (
      <tr className="border-b border-border-default bg-surface-panel/60">
        <td colSpan={7} className="py-2 pr-3">
          <div className="rounded bg-surface-card border border-border-default p-2 max-h-72 overflow-auto">
            <ChangeDiff change={change} />
          </div>
        </td>
      </tr>
    )}
    <ConfirmDialog
      open={undoConfirmOpen}
      onOpenChange={setUndoConfirmOpen}
      title={`Undo change ${change.id}?`}
      description={`Restores the ${change.table} row ${change.rowId} to its before-state and appends an undo row to the log. The original change stays in the log marked undone.`}
      onConfirm={handleUndo}
      confirmLabel={isUndoing ? 'Undoing...' : 'Undo'}
      variant="destructive"
    />
    </>
  );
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
        <td colSpan={9} className="py-2 pr-3">
          <pre className="text-[11px] font-mono text-foreground-subtle whitespace-pre-wrap break-all max-h-72 overflow-auto rounded bg-surface-card border border-border-default p-2">{detailJson}</pre>
        </td>
      </tr>
    )}
    </>
  );
}

export default function McpTracePage() {
  const [calls, setCalls] = useState<MonitoringMcpCall[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  // Collapse runs of consecutive get_operation polls for the same operation_id
  // into a single row (showing ×N); other calls always render individually.
  const [collapsePolls, setCollapsePolls] = useState(true);
  const [clientFilter, setClientFilter] = useState<string>('');
  const [changes, setChanges] = useState<MonitoringChange[]>([]);
  const [changesLoading, setChangesLoading] = useState(true);
  const [changeActorFilter, setChangeActorFilter] = useState<string>('');

  const fetchChanges = useCallback(async () => {
    try {
      const result = await changesApi.list({ limit: TRACE_WINDOW, actor: changeActorFilter || undefined });
      setChanges([...(result.changes ?? [])].sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime()));
    } catch { /* change log panel is best-effort */ } finally {
      setChangesLoading(false);
    }
  }, [changeActorFilter]);

  const fetchTrace = useCallback(async () => {
    try {
      const result = await mcpTraceApi.list({ limit: TRACE_WINDOW });
      // Newest first (time desc) — belt and braces over the API's ORDER BY mtc_id DESC.
      setCalls([...(result.calls ?? [])].sort((a, b) => new Date(b.mtc_ts).getTime() - new Date(a.mtc_ts).getTime()));
      setError(null);
      setLastRefresh(new Date());
    } catch (err: any) {
      setError(err?.message || 'Failed to load MCP trace');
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
      await fetchTrace();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to clear trace');
    } finally {
      setIsClearing(false);
    }
  }, [fetchTrace]);

  useEffect(() => {
    fetchTrace();
    fetchChanges();
    const interval = setInterval(() => { fetchTrace(); fetchChanges(); }, REFRESH_MS);
    return () => clearInterval(interval);
  }, [fetchTrace, fetchChanges]);

  const clientOptions = [...new Set(calls.map((c) => c.mtc_client).filter((v): v is string => v != null))].sort();
  const filteredCalls = clientFilter ? calls.filter((c) => c.mtc_client === clientFilter) : calls;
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
  const errors = calls.filter((c) => c.mtc_is_error).length;
  const last24h = calls.filter((c) => new Date(c.mtc_ts).getTime() >= Date.now() - 86400000).length;

  return (
    <PageShell
      title="MCP Call Trace"
      subtitle="Live record of MCP tool calls hitting the architxt server."
      loading={loading && calls.length === 0}
    >
      <div className="flex items-center justify-between mb-2">
        <p className="text-sm text-foreground-faint">
          {lastRefresh ? `refreshed ${formatDistanceToNow(lastRefresh, { addSuffix: true })}` : ''}
          {` · auto-refresh ${REFRESH_MS / 1000}s · ${last24h} calls in last 24h · ${errors} errors`}
        </p>
        <button
          onClick={fetchTrace}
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

      {/* MCP trace — fills remaining viewport height */}
      <div className="rounded-md bg-surface-card border border-on-dark/[0.08] p-3 flex-1 min-h-0 flex flex-col">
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
              disabled={isClearing || calls.length === 0}
              className="flex items-center gap-1.5 rounded-lg border border-destructive-bd/50 bg-destructive-bg px-2.5 py-1 text-xs text-destructive-fg hover:bg-destructive-bg/80 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Delete all rows from the MCP trace"
            >
              {isClearing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              Clear trace
            </button>
            <span className="text-xs text-foreground-subtle">
              showing {displayCalls.length} rows = {filteredCalls.length} calls{clientFilter ? ` · client=${clientFilter}` : ''}
            </span>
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
              {calls.length === 0 && !loading && (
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
        description={`Delete all ${calls.length} recorded MCP tool-call rows? This cannot be undone.`}
        onConfirm={handleClearTrace}
        confirmLabel={isClearing ? 'Clearing...' : 'Clear trace'}
        variant="destructive"
      />

      {/* Change log — row-level history behind every MCP write */}
      <div className="rounded-md bg-surface-card border border-on-dark/[0.08] p-3 mt-4 shrink-0 flex flex-col max-h-[45vh]">
        <div className="flex items-center justify-between mb-2 shrink-0">
          <h2 className="text-lg font-semibold text-foreground-default">Change log</h2>
          <div className="flex items-center gap-3">
            <select
              value={changeActorFilter}
              onChange={(e) => setChangeActorFilter(e.target.value)}
              className="rounded-lg border border-border-default bg-surface-panel px-2 py-1 text-xs text-foreground-default"
              title="Filter by actor"
            >
              <option value="">all actors</option>
              <option value="ui">ui</option>
              <option value="mcp">mcp</option>
              <option value="sync">sync</option>
              <option value="system">system</option>
            </select>
            <button
              onClick={fetchChanges}
              className="flex items-center gap-1.5 rounded-lg border border-border-default px-2.5 py-1.5 text-xs text-foreground-faint hover:text-foreground-default hover:bg-surface-hover transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${changesLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <span className="text-xs text-foreground-subtle">
              showing {changes.length} changes{changeActorFilter ? ` · actor=${changeActorFilter}` : ''}
            </span>
          </div>
        </div>
        <div className="overflow-auto flex-1 min-h-0">
          <table className="w-full min-w-[680px]">
            <thead>
              <tr className="border-b border-border-default">
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">When</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Op</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Table</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Row</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Actor</th>
                <th className="text-left text-foreground-faint uppercase text-[10px] py-1.5 pr-3">Batch</th>
                <th className="w-20 py-1.5" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => <ChangeRow key={c.id} change={c} onUndone={fetchChanges} />)}
              {changes.length === 0 && !changesLoading && (
                <tr><td colSpan={7} className="py-4 text-center text-sm text-foreground-subtle">No changes recorded yet</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </PageShell>
  );
}

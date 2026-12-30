/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';


// Monitoring overview
export type MonitoringService = {
  name: string;
  url: string | null;
  ok: boolean;
  detail: string;
  ms?: number | null;
};


export type MonitoringDaemon = {
  name: string;
  spawned: boolean;
  running: boolean;
  pid: number | null;
};


export type MonitoringMcpCall = {
  mtc_id: number;
  mtc_ts: string;
  mtc_method: string;
  mtc_tool: string;
  mtc_arg_keys: string[] | null;
  mtc_preview: string | null;
  mtc_params: Record<string, string | number | boolean> | null;
  mtc_budget: string | null;
  mtc_mode: string | null;
  mtc_max_tokens: number | null;
  mtc_duration_ms: number | null;
  mtc_status: number | null;
  mtc_is_error: number;
  mtc_result_bytes: number | null;
  mtc_result_preview: string | null;
  mtc_operation_id: string | null;
  mtc_client: string | null;
};


export type MonitoringConsolidationBank = {
  bank_id: string;
  pending: number;
  processing: number;
  total: number;
  error?: string;
};
export type MonitoringConsolidationServer = {
  server_id: number;
  name: string | null;
  base_url: string;
  ok: boolean;
  error?: string;
  banks: MonitoringConsolidationBank[];
};
export type MonitoringConsolidationStatus = {
  checked_at: string;
  servers: MonitoringConsolidationServer[];
};


export type MonitoringOverview = {
  server: { status: string; env: string; version: { version: string; commit: string } | null; uptime_s: number };
  self_check: { ok: boolean; ms: number; url: string; error?: string };
  services: MonitoringService[];
  mcp_endpoint: { url: string; protocol: string };
  daemons: MonitoringDaemon[];
  queues: { documents_processing: number; pending_operations: number };
  hindsight_consolidation: MonitoringConsolidationStatus | null;
  mcp_trace: {
    stats: { total_rows_kept: number | null; last_24h: number; errors: number };
    calls: MonitoringMcpCall[];
  };
  checked_at: string;
  duration_ms: number;
};


export const monitoringApi = {
  overview: () => fetchApi<MonitoringOverview>('/monitoring/overview'),
};


export const hindsightConsolidationApi = {
  status: (fresh = false) =>
    fetchApi<{ success: boolean } & MonitoringConsolidationStatus>(`/hindsight/consolidation-status${fresh ? '?fresh=true' : ''}`),
};

// MCP trace (mounted under /api/v1/mcp)

// MCP trace (mounted under /api/v1/mcp)
export type MonitoringChange = {
  id: number;
  ts: string;
  table: string;
  rowId: string;
  op: 'insert' | 'update' | 'delete' | 'undo';
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  actor: string;
  actorRef: string | null;
  batch: string | null;
  undoneBy: number | null;
};


export const changesApi = {
  list: (params?: { limit?: number; table?: string; rowId?: string; actor?: string; batch?: string }) => {
    const q = new URLSearchParams();
    if (params?.limit != null) q.set('limit', String(params.limit));
    if (params?.table) q.set('table', params.table);
    if (params?.rowId) q.set('rowId', params.rowId);
    if (params?.actor) q.set('actor', params.actor);
    if (params?.batch) q.set('batch', params.batch);
    const qs = q.toString();
    return fetchApi<{ count: number; changes: MonitoringChange[] }>(`/changes${qs ? '?' + qs : ''}`);
  },
  get: (id: number) => fetchApi<MonitoringChange>(`/changes/${id}`),
  undo: (id: number) => fetchApi<{ undone: number; undoChangeId: number }>(`/changes/${id}/undo`, { method: 'POST' }),
};


export const mcpTraceApi = {
  list: (params?: { limit?: number; tool?: string; method?: string; client?: string }) => {
    const q = new URLSearchParams();
    if (params?.limit != null) q.set('limit', String(params.limit));
    if (params?.tool) q.set('tool', params.tool);
    if (params?.method) q.set('method', params.method);
    if (params?.client) q.set('client', params.client);
    const qs = q.toString();
    return fetchApi<{ count: number; calls: MonitoringMcpCall[] }>(`/mcp/trace${qs ? '?' + qs : ''}`);
  },
  clear: () => fetchApi<{ cleared: number }>('/mcp/trace', { method: 'DELETE' }),
};


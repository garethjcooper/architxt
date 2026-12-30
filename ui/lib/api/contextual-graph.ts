/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi, ApiError, API_URL } from './core';

function buildExportParams(
  serverId: number,
  bankId: string,
  options?: {
    format?: 'json' | 'graphml' | 'gexf' | 'cypher' | 'csv' | 'c4' | 'c4-mermaid' | 'archimate' | 'likec4';
    filename?: string;
    labels?: string[];
    ids?: string[];
    sourceId?: string;
    targetId?: string;
    type?: string | null;
    undirected?: boolean;
    includeEntityContent?: boolean;
    includeEdgeContent?: boolean;
  }
): URLSearchParams {
  const params = new URLSearchParams();
  params.set('server_id', String(serverId));
  params.set('bank_id', bankId);
  params.set('format', options?.format ?? 'json');
  if (options?.filename) params.set('filename', options.filename);
  if (options?.labels?.length) params.set('labels', options.labels.join(','));
  if (options?.ids?.length) params.set('ids', options.ids.join(','));
  if (options?.sourceId) params.set('source_id', options.sourceId);
  if (options?.targetId) params.set('target_id', options.targetId);
  if (options?.type !== undefined) params.set('type', options.type ?? '');
  if (options?.undirected) params.set('undirected', 'true');
  if (options?.includeEntityContent) params.set('include_entity_content', 'true');
  if (options?.includeEdgeContent) params.set('include_edge_content', 'true');
  return params;
}

import type { GraphExportEnvelope } from './entity-info';

import type { CsvExportEnvelope } from './entity-info';



export const contextualGraphApi = {
  import: (serverId: number, bankId: string, options?: { min_count?: number; min_weight?: number }) =>
    fetchApi<{ success: boolean; imported?: { nodes: number; edges: number }; raw?: { nodes: number; edges: number }; error?: string; code?: string }>('/contextual-graph/import', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ...options }),
    }),

  export: (
    serverId: number,
    bankId: string,
    options?: {
      format?: 'json' | 'graphml' | 'gexf' | 'cypher' | 'csv' | 'c4' | 'c4-mermaid' | 'archimate' | 'likec4';
      filename?: string;
      labels?: string[];
      ids?: string[];
      sourceId?: string;
      targetId?: string;
      type?: string | null;
      undirected?: boolean;
      includeEntityContent?: boolean;
      includeEdgeContent?: boolean;
    }
  ) => {
    const params = buildExportParams(serverId, bankId, options);
    if (options?.format === 'graphml' || options?.format === 'gexf' || options?.format === 'cypher' || options?.format === 'c4' || options?.format === 'c4-mermaid' || options?.format === 'archimate' || options?.format === 'likec4') {
      const accept = options.format === 'graphml'
        ? 'application/graphml+xml'
        : options.format === 'gexf'
          ? 'application/gexf+xml'
          : options.format === 'cypher' || options.format === 'c4' || options.format === 'c4-mermaid' || options.format === 'likec4'
            ? 'text/plain'
            : 'application/xml';
      return fetch(`${API_URL}/contextual-graph/export?${params.toString()}`, {
        method: 'GET',
        headers: { Accept: accept },
      }).then((res) => res.text());
    }
    if (options?.format === 'csv') {
      return fetchApi<CsvExportEnvelope>(`/contextual-graph/export?${params.toString()}`);
    }
    return fetchApi<GraphExportEnvelope>(`/contextual-graph/export?${params.toString()}`);
  },

  /**
   * Export the contextual graph and return the raw fetch Response.
   * Useful for non-browser consumers that want to stream the download,
   * inspect headers, or handle the body themselves.
   */
  exportStream: (
    serverId: number,
    bankId: string,
    options?: {
      format?: 'json' | 'graphml' | 'gexf' | 'cypher' | 'csv' | 'c4' | 'c4-mermaid' | 'archimate' | 'likec4';
      filename?: string;
      labels?: string[];
      ids?: string[];
      sourceId?: string;
      targetId?: string;
      type?: string | null;
      undirected?: boolean;
    }
  ): Promise<Response> => {
    const params = buildExportParams(serverId, bankId, options);
    return fetch(`${API_URL}/contextual-graph/export?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: options?.format === 'graphml' ? 'application/graphml+xml' : options?.format === 'gexf' ? 'application/gexf+xml' : options?.format === 'cypher' || options?.format === 'c4' || options?.format === 'c4-mermaid' || options?.format === 'likec4' ? 'text/plain' : options?.format === 'archimate' ? 'application/xml' : 'application/json' },
    });
  },

  addContext: (serverId: number, bankId: string, options?: {
    min_count?: number;
    min_weight?: number;
    seed_node_ids?: string[];
    node_ids?: string[];
    import_skeleton?: boolean;
    neighborhood?: { top_k_neighbors?: number; min_weight?: number; min_count?: number };
  }) =>
    fetchApi<{
      success: boolean;
      queued?: { entitySummary: number; entityCapabilities: number; edge: number; discover: number };
      deployed?: string[];
      pushed?: string[];
      skipped?: string[];
      failed?: { ext_id: string; error: string; code?: string }[];
      error?: string;
      code?: string;
    }>('/contextual-graph/add-context', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ...options }),
    }),

  listNodes: (serverId: number, bankId: string, options?: { labels?: string[]; idPrefix?: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    params.set('server_id', String(serverId));
    params.set('bank_id', bankId);
    if (options?.labels?.length) params.set('labels', options.labels.join(','));
    if (options?.idPrefix) params.set('idPrefix', options.idPrefix);
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.offset !== undefined) params.set('offset', String(options.offset));
    return fetchApi<Array<{ id: string; labels: string[]; properties: Record<string, unknown> }>>(`/contextual-graph/nodes?${params.toString()}`);
  },

  getNode: (id: string, serverId: number, bankId: string) => {
    const params = new URLSearchParams();
    params.set('server_id', String(serverId));
    params.set('bank_id', bankId);
    return fetchApi<{ id: string; labels: string[]; properties: Record<string, unknown> }>(`/contextual-graph/nodes/${encodeURIComponent(id)}?${params.toString()}`);
  },

  upsertNode: (id: string, serverId: number, bankId: string, data: { labels?: string[]; properties?: Record<string, unknown> }) =>
    fetchApi<{ id: string; labels: string[]; properties: Record<string, unknown> }>(`/contextual-graph/nodes/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, labels: data.labels, properties: data.properties }),
    }),

  deleteNode: (id: string, serverId: number, bankId: string) =>
    fetchApi<void>(`/contextual-graph/nodes/${encodeURIComponent(id)}?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}`, { method: 'DELETE' }),

  listEdges: (serverId: number, bankId: string, options?: { sourceId?: string; targetId?: string; type?: string | null; undirected?: boolean; limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    params.set('server_id', String(serverId));
    params.set('bank_id', bankId);
    if (options?.sourceId) params.set('source_id', options.sourceId);
    if (options?.targetId) params.set('target_id', options.targetId);
    if (options?.type !== undefined) params.set('type', options.type ?? '');
    if (options?.undirected) params.set('undirected', 'true');
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.offset !== undefined) params.set('offset', String(options.offset));
    return fetchApi<Array<{ id: string; source_id: string; target_id: string; type: string | null; properties: Record<string, unknown> }>>(`/contextual-graph/edges?${params.toString()}`);
  },

  getEdge: (id: string, serverId: number, bankId: string) => {
    const params = new URLSearchParams();
    params.set('server_id', String(serverId));
    params.set('bank_id', bankId);
    return fetchApi<{ id: string; source_id: string; target_id: string; type: string | null; properties: Record<string, unknown> }>(`/contextual-graph/edges/${encodeURIComponent(id)}?${params.toString()}`);
  },

  upsertEdge: (id: string, serverId: number, bankId: string, data: { source_id: string; target_id: string; type?: string | null; properties?: Record<string, unknown> }) =>
    fetchApi<{ id: string; source_id: string; target_id: string; type: string | null; properties: Record<string, unknown> }>(`/contextual-graph/edges/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, source_id: data.source_id, target_id: data.target_id, type: data.type ?? null, properties: data.properties }),
    }),

  deleteEdge: (id: string, serverId: number, bankId: string) =>
    fetchApi<void>(`/contextual-graph/edges/${encodeURIComponent(id)}?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}`, { method: 'DELETE' }),

  clear: (serverId: number, bankId: string) =>
    fetchApi<{ success: boolean; cleared?: { nodes: number; edges: number }; error?: string; code?: string }>('/contextual-graph/clear', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId }),
    }),

  deleteGenerated: (serverId: number, bankId: string, options?: { dry_run?: boolean }) =>
    fetchApi<{
      success: boolean;
      dry_run?: boolean;
      total?: number;
      ids?: string[];
      failed?: { ext_id: string; error: string }[];
      by_role?: Record<string, number>;
      deleted?: Array<{ ext_id: string; success: boolean; error?: string }>;
      cleared?: { nodes: number; edges: number };
      error?: string;
      code?: string;
    }>('/contextual-graph/delete-generated', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, dry_run: options?.dry_run ?? false }),
    }),

  refresh: (serverId: number, bankId: string, options?: { dry_run?: boolean; rerun?: boolean }) =>
    fetchApi<{
      success: boolean;
      stats?: {
        fetched: number;
        matched: number;
        skippedDisabled: number;
        skippedUnchanged: number;
        applied: number;
        failed: number;
        rerunRequested?: number;
        rerunFailed?: number;
        sync?: {
          checked: number;
          skippedNoChange: number;
          skippedMissingRemote: number;
          skippedNoTemplate: number;
          skippedNoSpec: number;
          updated: number;
          failed: number;
        };
      };
      error?: string;
      code?: string;
    }>('/contextual-graph/refresh', {
      method: 'POST',
      body: JSON.stringify({
        server_id: serverId,
        bank_id: bankId,
        dry_run: options?.dry_run ?? false,
      }),
    }),

  undeployBank: (serverId: number, bankId: string, options?: { dry_run?: boolean; delete_local_graph?: boolean }) =>
    fetchApi<{
      success: boolean;
      dry_run?: boolean;
      delete_local_graph?: boolean;
      stopped_auto_sync?: boolean;
      target_count?: number;
      deleted_count?: number;
      deleted?: string[];
      failed?: { ext_id: string; error: string }[];
      cleared?: { nodes: number; edges: number };
      marked_stale?: { nodes: number; edges: number };
      deleted_local_graph?: { nodes: number; edges: number };
      error?: string;
      code?: string;
    }>('/contextual-graph/undeploy-bank', {
      method: 'POST',
      body: JSON.stringify({
        server_id: serverId,
        bank_id: bankId,
        dry_run: options?.dry_run ?? false,
        delete_local_graph: options?.delete_local_graph ?? false,
      }),
    }),

  listSyncJobs: (options: {
    serverId?: number;
    bankId?: string;
    status?: string;
    since?: string;
    until?: string;
    limit?: number;
    offset?: number;
  } = {}) => {
    const params = new URLSearchParams();
    if (options.serverId !== undefined) params.set('server_id', String(options.serverId));
    if (options.bankId) params.set('bank_id', options.bankId);
    if (options.status) params.set('status', options.status);
    if (options.since) params.set('since', options.since);
    if (options.until) params.set('until', options.until);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.offset !== undefined) params.set('offset', String(options.offset));
    return fetchApi<Array<{
      id: string;
      server_id: number;
      bank_id: string;
      status: string;
      stages: Array<{ name: string; label: string; status: string; started_at?: string; finished_at?: string; error_message?: string; error_code?: string; stats?: unknown }>;
      options: unknown;
      stats: unknown;
      error_message?: string;
      error_code?: string;
      created_at: string;
      started_at?: string;
      finished_at?: string;
      updated_at?: string;
    }>>(`/contextual-graph/sync-jobs?${params.toString()}`);
  },

  startSyncJob: (serverId: number, bankId: string, options?: {
    dry_run?: boolean;
    rerun?: boolean;
    node_ids?: string[];
    seed_node_ids?: string[];
    min_count?: number;
    min_weight?: number;
    neighborhood?: { top_k_neighbors?: number; min_weight?: number; min_count?: number };
  }) =>
    fetchApi<{
      success: boolean;
      job?: {
        id: string;
        server_id: number;
        bank_id: string;
        status: string;
        stages: unknown[];
        options: unknown;
        created_at: string;
      };
      error?: string;
      code?: string;
    }>('/contextual-graph/sync-jobs', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ...options }),
    }).catch((err) => {
      if (err instanceof ApiError && err.status === 409) {
        return { success: false, job: undefined, error: err.message, code: err.code };
      }
      throw err;
    }),

  getSyncJob: (id: string, options?: { limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.offset !== undefined) params.set('offset', String(options.offset));
    const query = params.toString();
    return fetchApi<{
      id: string;
      server_id: number;
      bank_id: string;
      status: string;
      stages: Array<{ name: string; label: string; status: string; started_at?: string; finished_at?: string; error_message?: string; error_code?: string; stats?: unknown }>;
      options: unknown;
      stats: unknown;
      error_message?: string;
      error_code?: string;
      created_at: string;
      started_at?: string;
      finished_at?: string;
      updated_at?: string;
      logs: Array<{ id: number; stage: string | null; level: string; message: string; details?: unknown; created_at: string }>;
    }>(`/contextual-graph/sync-jobs/${encodeURIComponent(id)}${query ? `?${query}` : ''}`);
  },

  cancelSyncJob: (id: string) =>
    fetchApi<{ success: boolean; error?: string; code?: string }>(`/contextual-graph/sync-jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
};

// Views API

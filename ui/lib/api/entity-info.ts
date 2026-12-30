/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { UnifiedNarrativeBlock } from './research';


// Entity info API
interface EntityInfoCacheEntry {
  promise: Promise<{
    entities: Record<string, EntityInfo>;
    content?: Record<string, { found: boolean; error?: string; mental_model?: MentalModelContent }>;
    meta: { server_id: number; bank_id: string; requested_count: number; graph_nodes_found: number; catalog_entities_found: number };
  }>;
  result?: {
    entities: Record<string, EntityInfo>;
    content?: Record<string, { found: boolean; error?: string; mental_model?: MentalModelContent }>;
    meta: { server_id: number; bank_id: string; requested_count: number; graph_nodes_found: number; catalog_entities_found: number };
  };
  expiresAt: number;
}

const entityInfoCache = new Map<string, EntityInfoCacheEntry>();
const ENTITY_INFO_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ENTITY_INFO_CACHE_MAX_ENTRIES = 50;

function makeEntityInfoCacheKey(serverId: number, bankId: string, entityIds: string[], includeContent: boolean, edgeIds?: string[]): string {
  const sortedIds = [...entityIds].sort().join(',');
  const sortedEdgeIds = edgeIds?.length ? [...edgeIds].sort().join(',') : '';
  return `${serverId}:${bankId}:${includeContent}:${sortedIds}:${sortedEdgeIds}`;
}

function trimEntityInfoCache() {
  while (entityInfoCache.size > ENTITY_INFO_CACHE_MAX_ENTRIES) {
    const firstKey = entityInfoCache.keys().next().value;
    if (firstKey != null) {
      entityInfoCache.delete(firstKey);
    }
  }
}



export const entityInfoApi = {
  info: (serverId: number, bankId: string, entityIds: string[], includeContent = true, edgeIds?: string[]) => {
    // Deduplicate calls across re-renders, resizes, and repeated mounts. Entity
    // names rarely change, so cache completed results for 5 minutes with LRU
    // eviction so the same set of IDs does not keep hitting the server.
    const key = makeEntityInfoCacheKey(serverId, bankId, entityIds, includeContent, edgeIds);
    const now = Date.now();
    const cached = entityInfoCache.get(key);

    if (cached != null && cached.expiresAt > now) {
      if (cached.result != null) {
        return Promise.resolve(cached.result);
      }
      return cached.promise;
    }

    const body: Record<string, unknown> = {
      server_id: serverId,
      bank_id: bankId,
      entity_ids: entityIds,
      include_content: includeContent,
    };
    if (edgeIds?.length) {
      body.edge_ids = edgeIds;
    }

    const promise = fetchApi<{
      entities: Record<string, EntityInfo>;
      content?: Record<string, { found: boolean; error?: string; mental_model?: MentalModelContent }>;
      meta: { server_id: number; bank_id: string; requested_count: number; graph_nodes_found: number; catalog_entities_found: number };
    }>('/entities/info', {
      method: 'POST',
      body: JSON.stringify(body),
    });

    const entry: EntityInfoCacheEntry = { promise, expiresAt: now + ENTITY_INFO_CACHE_TTL_MS };
    entityInfoCache.set(key, entry);
    trimEntityInfoCache();

    promise.then(
      (result) => {
        entry.result = result;
      },
      () => {
        // On failure, clear the cache entry so the next caller retries.
        entityInfoCache.delete(key);
      },
    );

    return promise;
  },
};

// Entities API
export interface GraphNode {
  id: string;
  name?: string;
  label?: string;
  type?: string;
  source?: 'canonical' | 'alias' | 'hindsight' | 'mental_model' | 'mental_model_referenced' | string;
  provenance?: 'known' | 'discovered' | 'inferred' | string;
  mental_model_applied?: boolean;
  /** Attached contextual mental-model refs, if any. */
  modelRefs?: Array<{ model_ext_id?: string; ext_id?: string; attached_at?: string; fetched_at?: string; content_hash?: string }>;
  /** Raw contextual-graph properties stored on this node. */
  properties?: Record<string, unknown>;
  /** Patch health status (green = all roles present, orange = some, red = none). */
  health?: 'green' | 'orange' | 'red';
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
}

/**
 * Canonical graph edge shape. All edges use `from`/`to` regardless of their
 * origin; Cytoscape conversion is the only place where `source`/`target`
 * terminology is used for the renderer.
 */
export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  type?: string;
  label?: string;
  detail?: string;
  weight?: number;
  provenance?: 'known' | 'discovered' | 'inferred' | string;
  source?: 'co_occurrence' | 'mental_model' | 'synthesize' | 'reflect' | string;
  mental_model_applied?: boolean;
  source_fact_ids?: string[];
  evidence?: string[];
  /** Attached contextual mental-model refs, if any. */
  modelRefs?: Array<{ model_ext_id?: string; ext_id?: string; attached_at?: string; fetched_at?: string; content_hash?: string }>;
  /** Raw contextual-graph properties stored on this edge. */
  properties?: Record<string, unknown>;
  /** Patch health status (green = all roles present, orange = some, red = none). */
  health?: 'green' | 'orange' | 'red';
}


export interface CsvExportEnvelope {
  nodes: string;
  edges: string;
  meta: {
    server_id: number;
    bank_id: string;
    format: string;
    version: string;
    generated_at: string;
    node_count: number;
    edge_count: number;
  };
}

/**
 * Raw contextual-graph export envelope returned for `format=json`.
 */
export interface GraphExportEnvelope {
  nodes: Array<{ id: string; labels: string[]; properties: Record<string, unknown> }>;
  edges: Array<{ id: string; source_id: string; target_id: string; type: string | null; properties: Record<string, unknown> }>;
  meta: {
    server_id: number;
    bank_id: string;
    format: string;
    version: string;
    generated_at: string;
    node_count: number;
    edge_count: number;
  };
}


export interface GraphCanvas {
  nodes: GraphNode[];
  edges: GraphEdge[];
}


export interface EntityInfoGraphNode {
  id: string;
  labels: string[];
  display_name: string;
  is_grounded: boolean;
  is_candidate: boolean;
}


export interface EntityInfoCatalog {
  id: number;
  entity_id: string;
  name: string;
  type_name: string;
  description: string | null;
  aliases: string[];
}


export interface EntityInfoContextualRef {
  model_ext_id: string;
  ext_id: string;
  name: string | null;
  scope: Record<string, unknown> | null;
  attached_at: string | null;
  fetched_at: string | null;
  content_hash: string | null;
  last_refresh_status: string | null;
  last_refresh_at: string | null;
  last_refresh_error: string | null;
}


export interface EntityInfoMentalModel {
  id: number | string;
  ext_id: string;
  name: string;
  source_query: string | null;
  derivation_scope: 'node' | 'edge' | 'none' | null;
  is_template: boolean;
  returns: string | null;
  refresh_mode: string | null;
  refresh_after_consolidation: boolean;
  exclude_all_mental_models: boolean;
  exclude_mental_model_list: string | null;
  max_tokens: number | null;
  tags_match_mode: string | null;
  description: string | null;
  meta: Record<string, unknown>;
  concatenation: string | null;
  created_at: string;
  updated_at: string;
  overrides: {
    refresh_mode: string | null;
    refresh_after_consolidation: boolean;
    exclude_all_mental_models: boolean;
    max_tokens: number | null;
  };
}


export interface EntityInfoEdgeContext {
  source_id: string;
  target_id: string;
  edge_id: string;
  edge_type: string | null;
  origin: 'hindsight' | 'derived';
  is_grounded?: boolean;
  scope: { source_id: string; target_id: string } | null;
  refs: EntityInfoContextualRef[];
}

// Normalized envelope returned by `/research/mental-models/content` in addition to raw content.

// Normalized envelope returned by `/research/mental-models/content` in addition to raw content.
export interface MentalModelEnvelope {
  narratives: UnifiedNarrativeBlock[];
  graph: { name: string; nodes: GraphNode[]; edges: GraphEdge[] };
  tables: Array<{ name: string; columns: string[]; rows: Record<string, unknown>[]; evidence: string[] }>;
  diagrams: Array<{ name: string; type: string; content: string; evidence: string[] }>;
}


export interface MentalModelContent {
  ext_id: string;
  found?: boolean;
  content?: string | object | null;
  content_hash?: string | null;
  updated_at?: string | null;
  envelope?: MentalModelEnvelope;
  /** @deprecated Prefer `narratives`. Kept for raw legacy payloads. */
  narrative?: string;
  /** @deprecated Prefer `narratives`. Kept for raw legacy payloads. */
  narrative_name?: string;
  narratives?: UnifiedNarrativeBlock[];
  concatenation?: string;
  graph?: { name?: string | null; nodes: unknown[]; edges: unknown[] };
  diagrams?: Array<{ name: string; type: string; content: string }>;
  tables?: Array<{ name: string; columns: string[]; rows: Record<string, unknown>[] }>;
  findings?: Array<{ summary: string; confidence?: number; evidence?: string }>;
  seams?: Array<{ target: string; issue: string }>;
  [key: string]: unknown;
}


export interface EntityInfo {
  graph_node: EntityInfoGraphNode | null;
  catalog: EntityInfoCatalog | null;
  contextual_refs: EntityInfoContextualRef[];
  derived_models: EntityInfoMentalModel[];
  plain_models: EntityInfoMentalModel[];
  edge_contexts: EntityInfoEdgeContext[];
  content?: Record<string, { found: boolean; error?: string; mental_model?: MentalModelContent }>;
}


export interface GraphMeta {
  mental_model_applied_to?: string[];
  mental_model_missing?: string[];
  mental_model_referenced_entity_ids?: string[];
  mental_model_edge_count?: number;
}


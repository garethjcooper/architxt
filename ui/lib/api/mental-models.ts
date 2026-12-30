/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { MentalModelEnvelope } from './entity-info';

import type { Tag, Entity, MentalModel, DerivedMentalModel, MentalModelEntityOverrides, MentalModelEdgeEntityPair, MentalModelReturns } from '../types';


// Mental Models API
export const mentalModelsApi = {
  list: (params?: { limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    query.set('limit', (params?.limit ?? 1000).toString());
    if (params?.offset) query.set('offset', params.offset.toString());
    const queryString = query.toString();
    return fetchApi<MentalModel[]>(`/mentalmodels${queryString ? '?' + queryString : ''}`);
  },
  listDimensions: () => fetchApi<string[]>('/mentalmodels/dimensions'),
  listStandardDimensions: () => fetchApi<{ value: string; label: string }[]>('/mentalmodels/dimensions/standard'),
  listTemplateRoles: () => fetchApi<Array<{ value: string; label: string; derivation_scope?: string }>>('/mentalmodels/roles/template'),
  getSystemTemplateDefaults: () => fetchApi<{ role: string; ext_id: string; name: string; source_query: string }[]>('/mentalmodels/system-template-defaults'),
  get: (id: number) => fetchApi<MentalModel>(`/mentalmodels/${id}`),
  create: (data: {
    ext_id: string;
    name?: string;
    source_query?: string;
    refresh_after_consolidation?: boolean;
    refresh_mode?: 'full' | 'delta';
    exclude_all_mental_models?: boolean;
    exclude_mental_model_list?: string;
    max_tokens?: number;
    budget?: 'low' | 'mid' | 'high';
    fact_types?: string[];
    tags_match_mode?: 'all_strict' | 'any_strict' | 'all' | 'any' | 'exact';
    is_template?: boolean;
    derivation_scope?: 'node' | 'edge' | 'none';
    viewp_description?: string | null;
  }) => fetchApi<{ id: number }>('/mentalmodels', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  update: (id: number, data: {
    ext_id?: string;
    name?: string;
    source_query?: string;
    refresh_after_consolidation?: boolean;
    refresh_mode?: 'full' | 'delta';
    exclude_all_mental_models?: boolean;
    exclude_mental_model_list?: string;
    max_tokens?: number;
    budget?: 'low' | 'mid' | 'high';
    fact_types?: string[];
    tags_match_mode?: 'all_strict' | 'any_strict' | 'all' | 'any' | 'exact';
    is_template?: boolean;
    derivation_scope?: 'node' | 'edge' | 'none';
    viewp_description?: string | null;
  }) => fetchApi<{ success: boolean }>(`/mentalmodels/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  delete: (id: number) => fetchApi<void>(`/mentalmodels/${id}`, { method: 'DELETE' }),

  // Refresh a single Hindsight mental model (async, tracked via pending_operations)
  refresh: (payload: {
    server_id: number;
    bank_id: string;
    ext_id: string;
  }) =>
    fetchApi<{
      operation_id: string;
      pop_id: number;
      status: string;
    }>('/research/mental-models/refresh', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Health check for derived mental-model ext_ids against Hindsight content
  healthCheck: (payload: {
    server_id: number;
    bank_id: string;
    models: { ext_id: string; returns?: MentalModelReturns }[];
  }) =>
    fetchApi<{
      results: {
        ext_id: string;
        healthy: boolean;
        found?: boolean;
        content?: string | object | null;
        content_length?: number;
        parsed?: { narrative?: string; graph?: { nodes: unknown[]; edges: unknown[] } };
        error?: string;
      }[];
    }>('/research/mental-models/health', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Fetch normalized Hindsight mental-model envelope (plus raw content for inspection)
  fetchContent: (serverId: number, bankId: string, extId: string) =>
    fetchApi<{
      ext_id: string;
      found: boolean;
      content: string | object | null;
      content_hash: string | null;
      updated_at: string | null;
      envelope: MentalModelEnvelope | null;
    }>(`/research/mental-models/content?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}&ext_id=${encodeURIComponent(extId)}`),
  // Tags
  getTags: (id: number) => fetchApi<Tag[]>(`/mentalmodels/${id}/tags`),
  addTag: (mmId: number, tagId: number) =>
    fetchApi<{ mental_model_id: number; tag_id: number }>(`/mentalmodels/${mmId}/tags/add`, {
      method: 'POST',
      body: JSON.stringify({ id: tagId }),
    }),
  removeTag: (mmId: number, tagId: number) =>
    fetchApi<void>(`/mentalmodels/${mmId}/tags/remove`, {
      method: 'POST',
      body: JSON.stringify({ id: tagId }),
    }),

  // Entities
  getEntities: (id: number) => fetchApi<Entity[]>(`/mentalmodels/${id}/entities`),
  addEntity: (mmId: number, entId: number) =>
    fetchApi<{ mental_model_id: number; entity_id: number }>(`/mentalmodels/${mmId}/entities/add`, {
      method: 'POST',
      body: JSON.stringify({ id: entId }),
    }),
  removeEntity: (mmId: number, entId: number) =>
    fetchApi<void>(`/mentalmodels/${mmId}/entities/remove`, {
      method: 'POST',
      body: JSON.stringify({ id: entId }),
    }),

  // Edge-entity pairs (edge-scope templates)
  getEdgeEntityPairs: (id: number) => fetchApi<MentalModelEdgeEntityPair[]>(`/mentalmodels/${id}/edge-entities`),
  addEdgeEntityPair: (mmId: number, fromEntId: number, toEntId: number) =>
    fetchApi<{ mental_model_id: number; from_ent_id: number; to_ent_id: number }>(`/mentalmodels/${mmId}/edge-entities/add`, {
      method: 'POST',
      body: JSON.stringify({ from_ent_id: fromEntId, to_ent_id: toEntId }),
    }),
  removeEdgeEntityPair: (mmId: number, fromEntId: number, toEntId: number) =>
    fetchApi<{ success: boolean }>(`/mentalmodels/${mmId}/edge-entities/remove`, {
      method: 'POST',
      body: JSON.stringify({ from_ent_id: fromEntId, to_ent_id: toEntId }),
    }),

  // Compose preview for mental-model prompts (templates and system templates)
  composePreview: (items: { returns?: string | null; source_query?: string | null; model_ext_id?: string | null }[]) =>
    fetchApi<{ results: { composed_query: string | null; compose_error?: string }[] }>('/mentalmodels/compose-preview', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  // Derived instances
  getDerived: (id: number) => fetchApi<DerivedMentalModel[]>(`/mentalmodels/${id}/derived`),
  batchUpdateEntityOverrides: (mmId: number, entityIds: number[], overrides: MentalModelEntityOverrides) =>
    fetchApi<{ updated: number }>(`/mentalmodels/${mmId}/entities/overrides`, {
      method: 'PUT',
      body: JSON.stringify({ entity_ids: entityIds, overrides }),
    }),
  updateEntityOverrides: (mmId: number, entityId: number, overrides: MentalModelEntityOverrides) =>
    fetchApi<{ success: boolean }>(`/mentalmodels/${mmId}/entities/${entityId}/overrides`, {
      method: 'PUT',
      body: JSON.stringify(overrides),
    }),
  deleteEntityOverrides: (mmId: number, entityId: number) =>
    fetchApi<{ success: boolean }>(`/mentalmodels/${mmId}/entities/${entityId}/overrides`, { method: 'DELETE' }),

  // Batch
  batchUpdateTags: (mmIds: number[], tagsToAdd: number[] = [], tagsToRemove: number[] = []) =>
    fetchApi<{ success: boolean; models_updated: number; tags_added: number; tags_removed: number }>(
      '/mentalmodels/batch/updatetags',
      {
        method: 'POST',
        body: JSON.stringify({ mental_model_ids: mmIds, tags_to_add: tagsToAdd, tags_to_remove: tagsToRemove }),
      }
    ),

  batchUpdateEntities: (mmIds: number[], entitiesToAdd: number[] = [], entitiesToRemove: number[] = []) =>
    fetchApi<{ success: boolean; models_updated: number; entities_added: number; entities_removed: number }>(
      '/mentalmodels/batch/updateentities',
      {
        method: 'POST',
        body: JSON.stringify({ mental_model_ids: mmIds, entities_to_add: entitiesToAdd, entities_to_remove: entitiesToRemove }),
      }
    ),

  batchUpdateConfig: (mmIds: number[], config: {
    refresh_mode?: 'full' | 'delta' | null;
    refresh_after_consolidation?: boolean | null;
    exclude_all_mental_models?: boolean | null;
    tags_match_mode?: 'all_strict' | 'any_strict' | 'all' | 'any' | 'exact' | null;
    max_tokens?: number | null;
    budget?: 'low' | 'mid' | 'high' | null;
    fact_types?: string[] | null;
  }) =>
    fetchApi<{ success: boolean; models_updated: number; entities_updated: number }>(
      '/mentalmodels/batch/updateconfig',
      {
        method: 'POST',
        body: JSON.stringify({ mental_model_ids: mmIds, ...config }),
      }
    ),
};

// Health check

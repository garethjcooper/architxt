/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { Entity, EntityHistogramResult } from '../types';

export interface RefactorAffectedRow {
  kind: 'document' | 'model' | 'relation';
  id: number;
  key?: string;
  label: string;
  detail: string;
  refs: string;
  source: string | null;
  sourceIds?: string[];
}

export interface RefactorImpact {
  sources: Array<{ entity_id: string; name: string | null; type_name?: string; aliases?: string[]; missing?: boolean }>;
  documents: Array<{ doc_id: number; ext_id: string | null; filename: string | null; tagCount: number; matchedTexts: string[] }>;
  mentalModels: Array<{ mm_id: number; mm_title: string | null; mm_derivation_scope: string; source_entity_id: string }>;
  relations: {
    incoming: Array<{ er_id: number; other_id: string; other_name: string; source_entity_id: string }>;
    outgoing: Array<{ er_id: number; other_id: string; other_name: string; source_entity_id: string }>;
  };
  totals: { docCount: number; tagCount: number; mentalModelCount: number; relationCount: number };
  affected: RefactorAffectedRow[];
}

export interface RefactorResult {
  success: boolean;
  updated: Array<{ doc_id: number; changed: number; entityIds?: string[]; entityCounts?: Record<string, number>; name?: string }>;
  failed: Array<{ doc_id: number; problems: string[]; name?: string }>;
  junctionRemoved?: number;
  junctionAdded?: number;
  coverageWarnings?: Array<{ doc_id: number; total: number; covered: number; uncovered: string[] }>;
  harvestedAliases?: string[];
  deletedEntities?: string[];
  target?: { entity_id: string; name: string; type_name: string };
}


// Entities API
export const entitiesApi = {
  list: () => fetchApi<Entity[]>('/entities'),
  get: (id: number) => fetchApi<Entity>(`/entities/${id}`),
  create: (data: {
    type_id: number;
    entity_id: string;
    name: string;
    description?: string;
    aliases?: string[];
    case_match?: 'insensitive' | 'sensitive';
    word_boundary_match?: 'boundaries' | 'no-boundaries';
    generated_by?: 'user' | 'import';
    related_entity_id?: number | null;
    related_edge_type_id?: number | null;
  }) => fetchApi<{ id: number }>('/entities', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  update: (id: number, data: {
    type_id?: number;
    entity_id?: string;
    name?: string;
    description?: string | null;
    aliases?: string[];
    case_match?: 'insensitive' | 'sensitive' | null;
    word_boundary_match?: 'boundaries' | 'no-boundaries' | null;
    generated_by?: 'user' | 'import';
    related_entity_id?: number | null;
    related_edge_type_id?: number | null;
  }) => fetchApi<void>(`/entities/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  delete: (id: number) => fetchApi<void>(`/entities/${id}`, { method: 'DELETE' }),
  batchUpdateConfig: (entIds: number[], config: {
    type_id?: number | null;
    case_match?: 'insensitive' | 'sensitive' | null;
    word_boundary_match?: 'boundaries' | 'no-boundaries' | null;
  }) => fetchApi<{ success: boolean; entities_updated: number }>('/entities/batch/updateconfig', {
    method: 'POST',
    body: JSON.stringify({ entity_ids: entIds, ...config }),
  }),
  getDocuments: (entIds: number[], limit?: number) =>
    fetchApi<Array<{ id: number; ext_id: string | null; filename: string | null }>>('/entities/documents', {
      method: 'POST',
      body: JSON.stringify({ entity_ids: entIds, limit }),
    }),
  resolveFromText: (text: string) =>
    fetchApi<{
      entities: Array<{
        id: number;
        db_id: number;
        entity_id: string;
        canonical_id: string;
        name: string;
        type_name: string;
        canonical_reference: string;
        matched_text: string;
        from_tag: boolean;
        ranges: Array<{ start: number; end: number }>;
      }>;
    }>('/entities/resolve-from-text', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  histogram: (documentIds: number[], options?: Record<string, unknown>, maskTags?: boolean) =>
    fetchApi<EntityHistogramResult>('/entities/histogram', {
      method: 'POST',
      body: JSON.stringify({ documentIds, options, maskTags }),
    }),
  refactorPreview: (sourceIds: string[]) =>
    fetchApi<RefactorImpact>('/entities/refactor/preview', {
      method: 'POST',
      body: JSON.stringify({ source_ids: sourceIds }),
    }),
  refactorRemove: (sourceIds: string[], opts: { deleteEntities?: boolean; confirmModels?: boolean } = {}) =>
    fetchApi<RefactorResult>('/entities/refactor/remove', {
      method: 'POST',
      body: JSON.stringify({ source_ids: sourceIds, delete_entities: opts.deleteEntities === true, confirm_models: opts.confirmModels === true }),
    }),
  refactorReplace: (sourceIds: string[], targetEntityId: string, opts?: { harvestAliases?: boolean }) =>
    fetchApi<RefactorResult>('/entities/refactor/replace', {
      method: 'POST',
      body: JSON.stringify({ source_ids: sourceIds, target_entity_id: targetEntityId, harvest_aliases: opts?.harvestAliases === true }),
    }),
  refactorIdentity: (fromEntityId: string, toEntityId: string, toTypeName?: string) =>
    fetchApi<RefactorResult>('/entities/refactor/identity', {
      method: 'POST',
      body: JSON.stringify({ from_entity_id: fromEntityId, to_entity_id: toEntityId, to_type_name: toTypeName }),
    }),
};


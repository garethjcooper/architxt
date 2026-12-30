/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { BankSettings } from '../types';


export type HindsightDocument = {
  id: string;
  title?: string | null;
  content?: string | null;
  content_hash?: string | null;
  tags?: string[];
  document_metadata?: Record<string, unknown> | null;
  retain_params?: { context?: string; event_date?: string; [key: string]: unknown } | null;
  timestamp?: string | null;
  event_date?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};


export type HindsightChunk = {
  bank_id: string;
  chunk_id: string;
  chunk_index: number;
  chunk_text: string;
  created_at: string;
  document_id: string;
};

// Hindsight Sync API

// Hindsight Sync API
export interface DiffEntry {
  ext_id: string;
  arch: Record<string, unknown>;
  hindsight: Record<string, unknown>;
  divergence?: unknown;
}

export const hindsightApi = {
  diff: (serverId: number, bankId: string, object: 'documents' | 'entities' | 'mental-models' | 'directives' | 'bank-settings' = 'documents', summary = false) =>
    fetchApi<{
      data: {
        same: DiffEntry[];
        different: DiffEntry[];
        only_architxt: DiffEntry[];
        only_hindsight: DiffEntry[];
      };
      counts: {
        same: number;
        different: number;
        only_architxt: number;
        only_hindsight: number;
        total: number;
      };
    }>(`/hindsight/diff?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}&object=${object}${summary ? '&summary=true' : ''}`),

  pushBankSettings: (serverId: number, bankId: string) =>
    fetchApi<{ success: boolean; profile_skipped?: boolean }>('/hindsight/bank-settings/push', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId }),
    }),

  pullBankSettings: (serverId: number, bankId: string) =>
    fetchApi<{ success: boolean; settings: BankSettings; profile_skipped?: boolean }>('/hindsight/bank-settings/pull', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId }),
    }),

  pull: (serverId: number, bankId: string, documentId: string) =>
    fetchApi<{ success: boolean; created: boolean; document: { id: number; ext_id: string | null } }>('/hindsight/pull', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, document_id: documentId }),
    }),

  push: (serverId: number, bankId: string, docId: number) =>
    fetchApi<{ success: boolean; operation_id: string; popId: number | null }>('/hindsight/push', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, doc_id: docId }),
    }),

  pushEntities: (serverId: number, bankId: string, typeNames?: string[]) =>
    fetchApi<{ success: boolean; mapLabelsPushed?: number }>('/hindsight/entities/push', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, type_names: typeNames }),
    }),

  pullEntities: (serverId: number, bankId: string, typeNames?: string[]) =>
    fetchApi<{ success: boolean; createdTypes?: number; createdEntities?: number; updatedEntities?: number; deletedEntities?: number }>('/hindsight/entities/pull', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, type_names: typeNames }),
    }),

  pushMentalModel: (serverId: number, bankId: string, model: Record<string, unknown>, create = false, refreshAfter = false) =>
    fetchApi<{
      success: boolean;
      created?: boolean;
      operation_id?: string | null;
      status?: string | null;
      pop_id?: number | null;
      refresh_operation_id?: string | null;
      refresh_status?: string | null;
      refresh_pop_id?: number | null;
      refresh_failed?: boolean;
      refresh_error?: string;
    }>('/hindsight/push-mental-model', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, model, create, refresh_after: refreshAfter }),
    }),

  pushDirective: (serverId: number, bankId: string, dirId: number, create = false) =>
    fetchApi<{ success: boolean; ext_id: string }>('/hindsight/push/directive', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, dir_id: dirId, create }),
    }),

  pullDirective: (serverId: number, bankId: string, directiveId: string) =>
    fetchApi<{ success: boolean; created: boolean }>('/hindsight/pull/directive', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, directive_id: directiveId }),
    }),

  pullMentalModels: (serverId: number, bankId: string, targets: { ext_id: string; hind_id: string; is_derived: boolean; derived_entity?: { mm_id: number; id: number } }[]) =>
    fetchApi<{ success: boolean; created?: number; updated?: number; inSync?: number; errors?: string[] }>('/hindsight/pull-mental-models', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, targets }),
    }),

  clearAllMentalModels: (serverId: number, bankId: string) =>
    fetchApi<{
      success: boolean;
      total?: number;
      deleted_count?: number;
      failed_count?: number;
      deleted?: string[];
      failed?: { ext_id: string; error: string }[];
      error?: string;
      code?: string;
    }>('/hindsight/mental-models/bulk', {
      method: 'DELETE',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId }),
    }),

  deleteMentalModels: (serverId: number, bankId: string, extIds: string[]) =>
    fetchApi<{
      success: boolean;
      total?: number;
      deleted_count?: number;
      failed_count?: number;
      deleted?: string[];
      failed?: { ext_id: string; error: string }[];
      error?: string;
      code?: string;
    }>('/hindsight/mental-models/delete', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ext_ids: extIds }),
    }),

  previewDeleteMentalModels: (serverId: number, bankId: string, mmIds: number[]) =>
    fetchApi<{
      success: boolean;
      models: {
        mm_id: number;
        ext_id: string | null;
        name: string | null;
        is_template: boolean;
        derived: {
          ext_id: string;
          name: string | null;
          entity_id: string;
          entity_name: string;
          present: boolean;
        }[];
        present: boolean;
        missing_reason: string | null;
      }[];
      present_count: number;
      missing_count: number;
    }>('/hindsight/mental-models/preview-delete', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, mm_ids: mmIds }),
    }),

  compare: (serverId: number, bankId: string, documentId: string) =>
    fetchApi<{
      ext_id: string;
      architxt_id: number;
      fields: Array<{
        name: string;
        architxt: unknown;
        hindsight: unknown;
        same: boolean;
      }>;
    }>(`/hindsight/compare?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}&document_id=${encodeURIComponent(documentId)}`),

  /**
   * List local pending operations for a server+bank (excludes acknowledged).
   * Set includeTerminal to also receive completed/failed ops from the last 15 minutes.
   */
  listOperations: (serverId: number, bankId: string, includeTerminal?: boolean) =>
    fetchApi<{
      success: boolean;
      operations: Array<{
        pop_id: number;
        pop_operation_id: string;
        pop_server_id: number;
        pop_bank_id: string;
        pop_doc_id: number;
        pop_ext_id: string | null;
        pop_action: string;
        pop_status: string;
        pop_error_message: string | null;
        pop_created_at: string;
        pop_updated_at: string;
      }>;
      server_id: number;
      bank_id: string;
    }>(`/hindsight/operations?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}${includeTerminal ? '&include_terminal=true' : ''}`),

  dismissOperation: (popId: number) =>
    fetchApi<{ success: boolean; dismissed: number }>(`/hindsight/operations/${popId}`, {
      method: 'DELETE',
    }),

  /**
   * List ALL pending operations across all servers/banks (global status indicator).
   */
  listAllOperations: () =>
    fetchApi<{
      success: boolean;
      operations: Array<{
        pop_id: number;
        pop_operation_id: string;
        pop_server_id: number;
        pop_bank_id: string;
        pop_doc_id: number;
        pop_ext_id: string | null;
        pop_action: string;
        pop_status: string;
        pop_error_message: string | null;
        pop_created_at: string;
        pop_updated_at: string;
      }>;
    }>('/hindsight/operations/all'),

  recall: (serverId: number, bankId: string, body: { query: string; limit?: number; trace?: boolean }) =>
    fetchApi<unknown>('/hindsight/recall', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ...body }),
    }, { timeoutMs: 60000 }),

  reflect: (serverId: number, bankId: string, body: { query: string; budget?: string }) =>
    fetchApi<unknown>('/hindsight/reflect', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ...body }),
    }, { timeoutMs: 120000 }),

  reflectWithBudgetFallback: async (serverId: number, bankId: string, body: { query: string; budget?: string }) => {
    const result = await hindsightApi.reflect(serverId, bankId, body);
    if (result && typeof result === 'object' && 'success' in result && result.success === false) {
      const errorText = String((result as { error?: unknown }).error || '').toLowerCase();
      const isTimeout = errorText.includes('timeout') || errorText.includes('timed out') || errorText.includes('request time');
      if (isTimeout && (!body.budget || body.budget === 'mid')) {
        return hindsightApi.reflect(serverId, bankId, { ...body, budget: 'low' });
      }
    }
    return result;
  },

  dryRunExtract: (serverId: number, bankId: string, body: {
    content: string;
    context?: string | null;
    timestamp?: string | null;
    agent_name?: string | null;
    retain_mission?: string | null;
    retain_extraction_mode?: string | null;
    retain_custom_instructions?: string | null;
    retain_extract_causal_links?: boolean | null;
    retain_chunk_size?: number | null;
    entity_labels?: unknown[] | null;
    entities_allow_free_form?: boolean | null;
    llm_output_language?: string | null;
  }) =>
    fetchApi<{
      facts: Array<{
        text: string;
        fact_type: string;
        occurred_start: string | null;
        occurred_end: string | null;
        entities: string[];
      }>;
      usage: {
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
        cached_tokens: number;
        thoughts_tokens: number;
      };
    }>('/hindsight/dry-run-extract', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ...body }),
    }),

  getBankConfig: (serverId: number, bankId: string) =>
    fetchApi<{ bank_id: string; config: { entity_labels?: unknown[]; retain_mission?: string | null; retain_extraction_mode?: string | null; model?: string; llm?: { default_model?: string } } }>(
      `/hindsight/bank-config?server_id=${encodeURIComponent(serverId)}&bank_id=${encodeURIComponent(bankId)}`
    ),

  memoryEvidence: (serverId: number, bankId: string, memoryIds: string[]) =>
    fetchApi<HindsightMemoryEvidenceResponse>('/hindsight/memory-evidence', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, memory_ids: memoryIds }),
    }),

  getHindsightDocument: (serverId: number, bankId: string, documentId: string, excludeContent = false) =>
    fetchApi<HindsightDocument>(
      `/hindsight/documents/${encodeURIComponent(documentId)}?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}${excludeContent ? '&exclude_content=true' : ''}`
    ),


  listHindsightDocuments: (serverId: number, bankId: string, params?: { limit?: number; offset?: number }) =>
    fetchApi<{
      success: boolean;
      items: HindsightDocument[];
      total: number;
    }>(`/hindsight/documents?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}${params?.limit ? `&limit=${params.limit}` : ''}${params?.offset ? `&offset=${params.offset}` : ''}`),

  previewDeleteDocuments: (serverId: number, bankId: string, docIds: number[]) =>
    fetchApi<{
      success: boolean;
      documents: {
        doc_id: number;
        ext_id: string | null;
        name: string | null;
        present: boolean;
        missing_reason: string | null;
      }[];
      present_count: number;
      missing_count: number;
    }>('/hindsight/documents/preview-delete', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, doc_ids: docIds }),
    }),

  deleteDocuments: (serverId: number, bankId: string, extIds: string[]) =>
    fetchApi<{
      success: boolean;
      total?: number;
      deleted_count?: number;
      failed_count?: number;
      deleted?: string[];
      failed?: { ext_id: string; error: string }[];
      error?: string;
      code?: string;
    }>('/hindsight/documents/delete', {
      method: 'POST',
      body: JSON.stringify({ server_id: serverId, bank_id: bankId, ext_ids: extIds }),
    }),
  getHindsightDocumentChunks: async (serverId: number, bankId: string, documentId: string, pageSize = 1000) => {
    const allItems: HindsightChunk[] = [];
    let offset = 0;
    let total = 0;
    let lastPageSize = 0;
    do {
      const page = await fetchApi<{ items: HindsightChunk[]; total: number; limit: number; offset: number }>(
        `/hindsight/documents/${encodeURIComponent(documentId)}/chunks?server_id=${serverId}&bank_id=${encodeURIComponent(bankId)}&limit=${pageSize}&offset=${offset}`
      );
      total = page.total ?? page.items.length;
      lastPageSize = page.items.length;
      allItems.push(...page.items);
      offset += pageSize;
    } while (lastPageSize === pageSize && allItems.length < total);

    return { items: allItems, total: Math.max(total, allItems.length), limit: pageSize, offset: 0 };
  },
};


export type HindsightMemoryEvidenceResponse = {
  success: boolean;
  document_count: number;
  document_list: string[];
  documents: Array<{
    document_id: string;
    queried_memory_count: number;
    supporting_memory_count: number;
    queried_memory_ids: string[];
    chunks: Array<{
      chunk_id: string;
      chunk_index: number | null;
      chunk_text: string;
      memory_ids: string[];
      memory_types?: Record<string, string>;
      queried_memory_ids: string[];
    }>;
  }>;
  evidence: Array<{
    memory_id: string;
    memory_type: string | null;
    document_count: number;
    document_list: string[];
    documents: Array<{
      document_id: string;
      document_referenced_count: number;
      chunks: Array<{
        chunk_id: string;
        chunk_index: number | null;
        memory_ids: string[];
        memory_types?: Record<string, string>;
      }>;
    }>;
    observations_skipped: string[];
    unresolved_error?: string;
  }>;
  errors: string[];
};

// Bank Settings API — Architxt master defaults

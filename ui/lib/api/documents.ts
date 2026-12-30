/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi, ApiError, API_URL } from './core';
import type { Document, DocumentProcessingOptions, Tag, Metadata } from '../types';

export interface ProcessingStage {
  status: string;
  started_at?: string;
  completed_at?: string;
  metrics?: Record<string, unknown>;
  sub_progress?: {
    current: number;
    total: number;
    label: string;
    event?: string;
    durationMs?: number;
    tokens?: number;
  };
  timeline?: Array<{
    at: string;
    current: number;
    total: number;
    label: string;
    event?: string;
    durationMs?: number;
    tokens?: number;
  }>;
}

export interface ProcessingProgress {
  pipeline: string[];
  current_step: number;
  started_at: string;
  updated_at: string;
  stages: Record<string, ProcessingStage>;
  current_stage: string;
}

export interface ProcessingHistoryEntry {
  timestamp: string;
  from: string;
  to: string;
  success: boolean;
  error?: string;
  reason?: string;
  metrics?: Record<string, unknown>;
}

export interface DryRunFact {
  text: string;
  fact_type: string;
  occurred_start: string | null;
  occurred_end: string | null;
  entities: string[];
}


// Documents API
export const documentsApi = {
  list: (params?: { status?: string; limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    query.set('limit', (params?.limit ?? 1000).toString());
    if (params?.offset) query.set('offset', params.offset.toString());
    const queryString = query.toString();
    return fetchApi<Document[]>(`/documents${queryString ? '?' + queryString : ''}`);
  },

  get: (id: number) => fetchApi<Document>(`/documents/${id}`),

  getProcessingStatus: () =>
    fetchApi<{
      processing: {
        document: { id: number; ext_id: string | null; filename: string | null; status: string };
        progress: ProcessingProgress | null;
        history: ProcessingHistoryEntry[] | null;
      } | null;
    }>(`/documents/processing`),

  getContent: (id: number) =>
    fetchApi<{ content: string | null; content_hash: string | null; content_blocks: unknown[] | null }>(`/documents/${id}/content`),

  getProcessingHistory: (id: number) =>
    fetchApi<{ processing_history: ProcessingHistoryEntry[] | null }>(`/documents/${id}/processinghistory`),

  create: (file: File | null, extId: string, options?: {
    source_type?: 'document' | 'trace' | 'repository';
    trace_profile?: string;
    repo_uri?: string;
    context_id?: number | null;
    tags_to_add?: number[];
    metadata_to_add?: number[];
  }) => {
    const formData = new FormData();
    if (file) formData.append('file', file);
    formData.append('ext_id', extId);
    if (options?.source_type) {
      formData.append('source_type', options.source_type);
    }
    if (options?.trace_profile !== undefined) {
      formData.append('trace_profile', options.trace_profile);
    }
    if (options?.repo_uri) {
      formData.append('repo_uri', options.repo_uri);
    }
    if (options?.context_id !== null && options?.context_id !== undefined) {
      formData.append('context_id', String(options.context_id));
    }
    if (options?.tags_to_add) {
      // Always send tags_to_add, even when empty: an explicit empty array means
      // "client manages taxonomy" and stops the server from stamping the legacy
      // system source tag (e.g. ARCHITXT-COMPONENT-DESIGN) on a CHANGE doc.
      formData.append('tags_to_add', JSON.stringify(options.tags_to_add));
    }
    if (options?.metadata_to_add && options.metadata_to_add.length > 0) {
      formData.append('metadata_to_add', JSON.stringify(options.metadata_to_add));
    }
    return fetch(`${API_URL}/documents`, {
      method: 'POST',
      body: formData,
    });
  },

  // API field names: context_id (not DB ctxt_id)
  update: (id: number, data: { ext_id?: string; context_id?: number | null; content?: string | null; blocks?: unknown[] | null; processing_options?: DocumentProcessingOptions | null }) => 
    fetchApi<{ success: boolean }>(`/documents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  delete: (id: number) => 
    fetchApi<void>(`/documents/${id}`, { method: 'DELETE' }),

  // Workflow
  getImage: (id: number, imageId: string) =>
    fetch(`${API_URL}/documents/${id}/images/${imageId}`),

  claim: (id: number) => 
    fetchApi<Document>(`/documents/${id}/claim`, { method: 'POST' }),

  release: (id: number, reason: string) => 
    fetchApi<Document>(`/documents/${id}/release`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  markReady: (id: number) => 
    fetchApi<Document>(`/documents/${id}/ready`, { method: 'POST' }),

  process: (id: number) => 
    fetchApi<Document>(`/documents/${id}/process`, { method: 'POST' }),

  // Cancel processing
  cancel: (id: number) =>
    fetchApi<{ id: number; status: string; cancelled: boolean }>(`/documents/${id}/cancel`, { method: 'POST' }),

  // Process document with action type
  processDocument: (id: number, actionType: string) => {
    const endpoint = {
      'uploaded': `/documents/${id}/process`,
      'extracting': `/documents/${id}/cancel`,
      'extracted_unpublished': `/documents/${id}/process`,
      'extracted_published': `/documents/${id}/process`,
      'extracted_failed': `/documents/${id}/process`,
    }[actionType];
    
    if (!endpoint) throw new Error(`Unknown action type: ${actionType}`);
    return fetchApi<Document>(endpoint, { method: 'POST' });
  },

  // Extract endpoints
  getSource: (id: number) =>
    fetch(`${API_URL}/documents/${id}/source`),

  getSourceText: async (id: number): Promise<string> => {
    const response = await fetch(`${API_URL}/documents/${id}/source`);
    if (!response.ok) {
      throw new ApiError(
        `Failed to fetch document source: ${response.statusText}`,
        response.status,
        'SOURCE_FETCH_ERROR'
      );
    }
    return response.text();
  },

  submitExtracted: (id: number, data: { markdown: string; images?: string[] }) =>
    fetchApi<void>(`/documents/${id}/extracted`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Tags — GET returns Tag[] (via toApiDocumentTag which maps tag_* → API names)
  getTags: (id: number) => 
    fetchApi<Tag[]>(`/documents/${id}/tags`),

  // POST /add body uses API field name: { id: tagId }
  addTag: (docId: number, tagId: number, confidence: number = 1.0) => 
    fetchApi<{ document_id: number; id: number }>(`/documents/${docId}/tags/add`, {
      method: 'POST',
      body: JSON.stringify({ id: tagId, confidence }),
    }),

  // POST /remove body uses API field name: { id: tagId }
  removeTag: (docId: number, tagId: number) => 
    fetchApi<void>(`/documents/${docId}/tags/remove`, {
      method: 'POST',
      body: JSON.stringify({ id: tagId }),
    }),

  // Metadata — GET returns Metadata[]
  getMetadata: (id: number) => 
    fetchApi<Metadata[]>(`/documents/${id}/metadata`),

  // Expanded metadata — includes computed system preset values
  getExpandedMetadata: (id: number) =>
    fetchApi<Metadata[]>(`/documents/${id}/metadata/expanded`),

  // POST /add body uses API field name: { id: metaId }
  addMetadata: (docId: number, metaId: number) =>
    fetchApi<{ document_id: number; id: number }>(`/documents/${docId}/metadata/add`, {
      method: 'POST',
      body: JSON.stringify({ id: metaId }),
    }),

  // POST /remove body uses API field name: { id: metaId }
  removeMetadata: (docId: number, metaId: number) =>
    fetchApi<void>(`/documents/${docId}/metadata/remove`, {
      method: 'POST',
      body: JSON.stringify({ id: metaId }),
    }),

  // Batch metadata update — use API list field names
  batchUpdateMetadata: (docIds: number[], metadataToAdd: number[] = [], metadataToRemove: number[] = []) =>
    fetchApi<{ success: boolean; docs_updated: number; metadata_added: number; metadata_removed: number }>(
      '/documents/batch/updatemetadata',
      {
        method: 'POST',
        body: JSON.stringify({ document_ids: docIds, metadata_to_add: metadataToAdd, metadata_to_remove: metadataToRemove }),
      }
    ),

  // Batch tag update — use API list field names
  batchUpdateTags: (docIds: number[], tagsToAdd: number[] = [], tagsToRemove: number[] = []) =>
    fetchApi<{ success: boolean; docs_updated: number; tags_added: number; tags_removed: number }>(
      '/documents/batch/updatetags',
      {
        method: 'POST',
        body: JSON.stringify({ document_ids: docIds, tags_to_add: tagsToAdd, tags_to_remove: tagsToRemove }),
      }
    ),

  // Batch context update — use API field names
  batchUpdateContexts: (docIds: number[], contextId: number | null) =>
    fetchApi<{ success: boolean; docs_updated: number }>(
      '/documents/batch/context',
      {
        method: 'POST',
        body: JSON.stringify({ document_ids: docIds, context_id: contextId }),
      }
    ),
  // Batch config update — use API field names
  batchUpdateConfig: (docIds: number[], config: { timestamp?: string | null; trace_profile?: string | null }) =>
    fetchApi<{ success: boolean; docs_updated: number; trace_docs_updated?: number; trace_docs_skipped?: number }>(
      '/documents/batch/updateconfig',
      {
        method: 'POST',
        body: JSON.stringify({ document_ids: docIds, ...config }),
      },
    ),

  // Retain runs — persisted dry-run extraction outputs
  listRetainRuns: (id: number) =>
    fetchApi<Array<{
      id: number;
      run_label: string | null;
      server_id: number | null;
      bank_id: string | null;
      context: string | null;
      retain_mission: string | null;
      extraction_mode: string | null;
      timestamp: string | null;
      entity_label_source: string | null;
      free_form_entities: boolean;
      content_snapshot: string | null;
      content_hash: string | null;
      facts: DryRunFact[];
      usage: unknown;
      model: string | null;
      created_at: string;
      updated_at: string;
    }>>(`/documents/${id}/retain-runs`),

  createRetainRun: (id: number, data: {
    server_id?: number | null;
    bank_id?: string | null;
    context?: string | null;
    retain_mission?: string | null;
    extraction_mode?: string | null;
    timestamp?: string | null;
    entity_label_source?: string | null;
    free_form_entities?: boolean;
    content_snapshot?: string | null;
    content_hash?: string | null;
    facts?: DryRunFact[];
    usage?: unknown;
    model?: string | null;
  }) =>
    fetchApi<{
      id: number;
      run_label: string | null;
      server_id: number | null;
      bank_id: string | null;
      context: string | null;
      retain_mission: string | null;
      extraction_mode: string | null;
      timestamp: string | null;
      entity_label_source: string | null;
      free_form_entities: boolean;
      content_snapshot: string | null;
      content_hash: string | null;
      facts: DryRunFact[];
      usage: unknown;
      model: string | null;
      created_at: string;
      updated_at: string;
    }>(`/documents/${id}/retain-runs`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  getRetainRun: (docId: number, runId: number) =>
    fetchApi<{
      id: number;
      run_label: string | null;
      server_id: number | null;
      bank_id: string | null;
      context: string | null;
      retain_mission: string | null;
      extraction_mode: string | null;
      timestamp: string | null;
      entity_label_source: string | null;
      free_form_entities: boolean;
      content_snapshot: string | null;
      content_hash: string | null;
      facts: DryRunFact[];
      usage: unknown;
      model: string | null;
      created_at: string;
      updated_at: string;
    }>(`/documents/${docId}/retain-runs/${runId}`),

  deleteRetainRun: (docId: number, runId: number) =>
    fetchApi<void>(`/documents/${docId}/retain-runs/${runId}`, { method: 'DELETE' }),
};

// Trace Profiles API

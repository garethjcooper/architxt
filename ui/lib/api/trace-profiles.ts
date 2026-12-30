/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { TraceProfile, TraceEngineManifest, TraceProfileValidationResult, TraceProfileSuggestionResult, TraceProfileFieldExtractionResult, TraceProfileDiscoveryHistogramResult, TraceProfileSequencePreviewResult } from '../types';


// Trace Profiles API
export const traceProfilesApi = {
  list: () => fetchApi<TraceProfile[]>('/trace-profiles?limit=1000'),

  get: (id: number) => fetchApi<TraceProfile>(`/trace-profiles/${id}`),

  engines: () => fetchApi<{ engines: TraceEngineManifest[] }>('/trace-profiles/engines'),

  validate: (config: Record<string, unknown>, sample: string) =>
    fetchApi<TraceProfileValidationResult>('/trace-profiles/validate', {
      method: 'POST',
      body: JSON.stringify({ config, sample }),
    }),

  suggestConfig: (
    sample: string,
    options?: {
      currentConfig?: Record<string, unknown>;
      sampleBudget?: number;
    }
  ) =>
    fetchApi<TraceProfileSuggestionResult>('/trace-profiles/suggest-config', {
      method: 'POST',
      body: JSON.stringify({ sample, ...options }),
    }),

  create: (data: { name: string; description?: string; config: Record<string, unknown> }) =>
    fetchApi<{ id: number }>('/trace-profiles', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  update: (id: number, data: { name?: string; description?: string | null; config?: Record<string, unknown> }) =>
    fetchApi<TraceProfile>(`/trace-profiles/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  delete: (id: number) => fetchApi<void>(`/trace-profiles/${id}`, { method: 'DELETE' }),

  extractFields: (
    profileId: number | null,
    rows: Array<{ raw: string }>,
    existingRules?: Record<string, unknown>,
    parserConfig?: Record<string, unknown>,
    sample?: string
  ) =>
    fetchApi<TraceProfileFieldExtractionResult>('/trace-profiles/extract-fields', {
      method: 'POST',
      body: JSON.stringify({ profileId, rows, existingRules, parserConfig, sample }),
    }, { timeoutMs: 300000 }),

  discoveryHistogram: (
    config: Record<string, unknown>,
    sample: string,
    options?: { minSupport?: number; minSupportPct?: number; constantRatio?: number; maxEntries?: number; contextChars?: number; minTokenLength?: number; includeShapes?: string[]; stopwords?: string[] | false }
  ) =>
    fetchApi<TraceProfileDiscoveryHistogramResult>('/trace-profiles/discovery-histogram', {
      method: 'POST',
      body: JSON.stringify({ config, sample, options }),
    }, { timeoutMs: 30000 }),

  previewSequences: (config: Record<string, unknown>, sample: string) =>
    fetchApi<TraceProfileSequencePreviewResult>('/trace-profiles/preview-sequences', {
      method: 'POST',
      body: JSON.stringify({ config, sample }),
    }),
};

// Contexts API

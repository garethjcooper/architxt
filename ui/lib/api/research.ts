/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { GraphEdge } from './entity-info';

import type { GraphNode } from './entity-info';




export interface PrebuiltModelResult {
  id: number;
  ext_id: string;
  name: string;
  returns: string;
  concatenation: string;
  found: boolean;
  error?: string;
  narrative?: string;
  graph?: {
    nodes: GraphNode[];
    edges: GraphEdge[];
  };
  graph_error?: string;
}


export interface PrebuiltEntityResult {
  entity: string;
  found: boolean;
  model_results: PrebuiltModelResult[];
}


export interface NarrativeSection {
  narrative_name: string;
  narrative: string;
}


export interface PrebuiltRoleResult {
  role: string;
  entities: PrebuiltEntityResult[];
  found_count: number;
  missing_count: number;
  result: {
    narratives?: NarrativeSection[];
    json_result?:
      | {
          nodes: GraphNode[];
          edges: GraphEdge[];
        }
      | Array<{
          nodes: GraphNode[];
          edges: GraphEdge[];
        }>;
    tables: Array<{
      name: string;
      columns: string[];
      rows: Record<string, unknown>[];
      evidence: string[];
    }>;
    diagrams: Array<{
      name: string;
      type: string;
      content: string;
      evidence: string[];
    }>;
    errors?: Array<{ model?: string; error: string }>;
  };
}


export interface PrebuiltResponse {
  step_id: number;
  session_id: number;
  status: 'running';
  action_type: 'prebuilt';
}


export interface ResearchSession {
  id: number;
  title: string;
  description: string | null;
  server_id: number | null;
  bank_id: string;
  viewpoint_ids: number[];
  scope_entity_ids: string[] | null;
  status: 'active' | 'closed' | 'archived';
  current_step_id: number | null;
  created_at: string;
  updated_at: string;
}



export interface DiscoverStepResponse {
  session_id: number;
  step_id: number;
  status: 'running' | 'completed' | 'failed';
  bank_id: string;
  viewpoint_ids: number[];
  query_depth?: 'prebuilt' | 'recall' | 'reflect' | 'models' | string;
  action_type?: string;
  parameters?: Record<string, unknown> | null;
  /** Unified envelope is the canonical shape for all step responses. */
  envelope: UnifiedEnvelope;
  calls?: Array<{
    tool: string;
    mode: string;
    status: 'success' | 'failure';
    duration_ms: number;
    error?: string;
    code?: string;
    prompt_text?: string;
    response_text?: string;
    model?: string;
    usage?: { total_tokens?: number; [key: string]: unknown };
  }>;
  tool_calls_used?: number;
  error_message?: string | null;
}


export interface UnifiedNarrativeBlock {
  id?: string;
  narrative_name: string;
  narrative: string;
  evidence: string[];
}


export interface UnifiedEnvelope {
  narratives: UnifiedNarrativeBlock[];
  graph: {
    name?: string | null;
    nodes: GraphNode[];
    edges: GraphEdge[];
  };
  tables: Array<{
    id?: string;
    name: string;
    columns: string[];
    rows: Record<string, unknown>[];
    evidence: string[];
  }>;
  diagrams: Array<{
    id?: string;
    name: string;
    type: string;
    content: string;
    evidence: string[];
  }>;
}


export interface ResearchStepCall {
  tool: string;
  mode: string;
  status: 'success' | 'failure';
  duration_ms: number;
  error?: string;
  code?: string;
  topic_goal?: string;
  metrics?: Record<string, unknown>;
  request_payload_chars?: number;
  model?: string;
  usage?: { total_tokens?: number; [key: string]: unknown };
  prompt_text?: string;
  response_text?: string;
  backend?: string;
  response_summary?: string | { kind: string; preview?: string; findingCount?: number; seamCount?: number; keys?: string[] };
  request?: {
    method: string;
    url: string;
    body: Record<string, unknown>;
  };
}


export interface ResearchRecallParams {
  budget?: 'low' | 'mid' | 'high';
  max_tokens?: number;
  types?: string[];
  tags?: string[];
  tags_match?: string;
}


export interface ResearchStep {
  id: number;
  session_id: number;
  parent_step_id: number | null;
  intent_text: string;
  title: string | null;
  description: string | null;
  raw_query: string | null;
  action_type: string;
  parameters: Record<string, unknown> | null;
  selections: unknown[] | null;
  viewpoint_ids: number[] | null;
  /** Unified envelope is the canonical shape for all step responses. */
  envelope: UnifiedEnvelope;
  calls: ResearchStepCall[] | null;
  status: 'running' | 'completed' | 'failed';
  error_message: string | null;
  tool_calls_used: number;
  created_at: string;
}


export interface ResearchStepSummary {
  id: number;
  session_id: number;
  parent_step_id: number | null;
  intent_text: string;
  title: string | null;
  description: string | null;
  raw_query: string | null;
  action_type: string;
  parameters: Record<string, unknown> | null;
  created_at: string;
  /** Unified envelope is the canonical shape for all step responses. */
  envelope: UnifiedEnvelope;
  selections: unknown[] | null;
  viewpoint_ids: number[] | null;
  calls: ResearchStepCall[] | null;
  status: 'running' | 'completed' | 'failed';
  error_message: string | null;
  tool_calls_used: number;
  updated_at: string | null;
}


export const researchApi = {
  previewPrompt: (payload: {
    raw_query: string;
    section_focus?: Record<string, string | { name?: string; content: string } | string[] | { name?: string; content: string }[] | { name?: string; type?: string; content: string }[]>;
  }) =>
    fetchApi<{ prompt: string; topic: string; section_focus: Record<string, unknown> }>('/research/preview-prompt', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 30000 }),

  discover: (payload: {
    server_id: number;
    session_id?: number;
    bank_id: string;
    viewpoint_ids: number[];
    intent_text: string;
    raw_query?: string;
    query_depth?: 'prebuilt' | 'recall' | 'reflect' | 'models' | 'templates';
    selections?: unknown[];
    budget?: 'low' | 'mid' | 'high';
    max_tokens?: number;
    types?: string[];
    prefer_observations?: boolean;
    include?: { facts?: unknown; source_facts?: unknown };
    fact_types?: string[];
    exclude_mental_models?: boolean;
    include_source_facts?: boolean;
    tags?: string[];
    tags_match?: string;
    section_focus?: Record<string, string | { name?: string; content: string } | string[] | { name?: string; content: string }[] | { name?: string; type?: string; content: string }[]>;
  }) =>
    fetchApi<DiscoverStepResponse>('/research/discover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 30000 }),
  prebuilt: (payload: {
    server_id: number;
    bank_id: string;
    entities: string[];
    roles: string[];
    session_id?: number;
    raw_query?: string;
  }) =>
    fetchApi<PrebuiltResponse>('/research/prebuilt', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 60000 }),

  discoverMentalModels: (payload: {
    server_id: number;
    bank_id: string;
    entities: string[];
    roles: string[];
  }) =>
    fetchApi<{ success: boolean; data?: unknown; error?: string; code?: string }>('/research/mental-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 60000 }),

  prebuiltOneshot: (payload: {
    server_id: number;
    bank_id: string;
    entities: string[];
    roles: string[];
  }) =>
    fetchApi<PrebuiltResponse>('/research/prebuilt/oneshot', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 60000 }),

  resolveEdges: (payload: {
    server_id: number;
    bank_id: string;
    graph: { nodes?: unknown[]; edges: unknown[] };
  }) =>
    fetchApi<{
      success: boolean;
      edges: Array<{
        input_index: number;
        id: string | null;
        from: string;
        to: string;
        type: string | null;
        label: string | null;
        detail: string | null;
        match_class: 'id' | 'full' | 'label' | 'partial' | 'evidence' | null;
        stage: 'id' | 'full' | 'label' | 'partial' | 'evidence' | 'no_endpoints' | 'no_type' | 'ambiguous_type' | 'no_label_match' | 'ambiguous_label' | 'ambiguous_evidence';
        reversed?: boolean;
        candidates: Array<{
          id: string;
          from: string;
          to: string;
          type: string | null;
          label: string | null;
          detail: string | null;
        }>;
      }>;
      error?: string;
      code?: string;
    }>('/research/resolve-edges', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 30000 }),

  resolveGraph: (payload: {
    server_id: number;
    bank_id: string;
    section_type: 'graph' | 'tables' | 'diagrams' | 'narrative';
    graph?: { nodes?: unknown[]; edges: unknown[] };
    text?: string;
  }) =>
    fetchApi<{
      success: boolean;
      nodes: Array<{
        id: number;
        db_id: number;
        entity_id: string;
        canonical_id?: string;
        name: string;
        type_name: string;
        canonical_reference?: string;
        matched_text: string;
        from_tag: boolean;
      }>;
      edges: Array<{
        input_index: number;
        id: string | null;
        from: string;
        to: string;
        type: string | null;
        label: string | null;
        detail: string | null;
        match_class: 'id' | 'full' | 'label' | 'partial' | 'evidence' | null;
        stage: 'id' | 'full' | 'label' | 'partial' | 'evidence' | 'no_endpoints' | 'no_type' | 'ambiguous_type' | 'no_label_match' | 'ambiguous_label' | 'ambiguous_evidence';
        reversed?: boolean;
        candidates: Array<{
          id: string;
          from: string;
          to: string;
          type: string | null;
          label: string | null;
          detail: string | null;
        }>;
      }>;
      aliases: Record<string, string>;
      error?: string;
      code?: string;
    }>('/research/resolve-graph', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 30000 }),

  eligibleTemplateModels: (payload: {
    server_id: number;
    bank_id: string;
    entities: string[];
  }) =>
    fetchApi<{
      success: boolean;
      data: {
        templates: Array<{
          id: number;
          ext_id: string;
          name: string;
          matched_entities: Array<{
            entity_id: string;
            name: string;
            type_name?: string;
            derived_ext_id: string;
          }>;
        }>;
      };
    }>('/research/eligible-template-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }, { timeoutMs: 30000 }).then((res) => res.data),

  getSessionSteps: (sessionId: number) =>
    fetchApi<ResearchStepSummary[]>(`/research/sessions/${sessionId}/steps`),
  getStep: (stepId: number) =>
    fetchApi<ResearchStep>(`/research/steps/${stepId}`),
  deleteStep: (stepId: number) =>
    fetchApi<{ deleted_step_id: number; session_id: number; remaining_step_count: number }>(`/research/steps/${stepId}`, {
      method: 'DELETE',
    }),

  updateStepTitle: (stepId: number, title: string | null) =>
    fetchApi<ResearchStepSummary>(`/research/steps/${stepId}/title`, {
      method: 'PUT',
      body: JSON.stringify({ title }),
    }),

  rerunStep: (stepId: number, payload: { server_id: number }) =>
    fetchApi<{ step_id: number; session_id: number; status: string; action_type: string }>(`/research/steps/${stepId}/rerun`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listSessions: (serverId: number, bankId: string) =>
    fetchApi<ResearchSession[]>(`/research/sessions?server_id=${encodeURIComponent(serverId)}&bank_id=${encodeURIComponent(bankId)}`),

  createSession: (payload: {
    server_id: number;
    bank_id: string;
    viewpoint_ids: number[];
    title?: string;
    description?: string;
    scope_entity_ids?: string[];
  }) =>
    fetchApi<{ session_id: number }>('/research/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSession: (sessionId: number, data: { title?: string; description?: string; status?: 'active' | 'closed' | 'archived'; scope_entity_ids?: string[] }) =>
    fetchApi<{ updated: true; session_id: number }>(`/research/sessions/${sessionId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  createSessionPage: (sessionId: number, title: string, description?: string | null) =>
    fetchApi<ResearchStepSummary>(`/research/sessions/${sessionId}/pages`, {
      method: 'POST',
      body: JSON.stringify({ title, ...(description != null ? { description } : {}) }),
    }),

  updateCuratedPage: (stepId: number, data: { intent_text?: string; description?: string | null; canvas?: unknown; synthesis?: { narrative?: string }; envelope?: UnifiedEnvelope }) =>
    fetchApi<ResearchStep>(`/research/steps/${stepId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteSession: (sessionId: number) =>
    fetchApi<{ deleted: true; session_id: number }>(`/research/sessions/${sessionId}`, {
      method: 'DELETE',
    }),
};


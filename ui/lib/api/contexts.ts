/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { UnifiedEnvelope } from './research';
import type { Context } from '../types';


// Contexts API
export const contextsApi = {
  list: () => fetchApi<Context[]>('/contexts?limit=1000'),
  get: (id: number) => fetchApi<Context>(`/contexts/${id}`),
  create: (data: { description: string }) => 
    fetchApi<{ id: number }>('/contexts', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  // Contexts API accepts name+description on update (even though schema only has description)
  update: (id: number, data: { name?: string; description?: string }) => 
    fetchApi<void>(`/contexts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: number) => 
    fetchApi<void>(`/contexts/${id}`, { method: 'DELETE' }),
};

// Directives API


export interface ContextRelatedEntityHit {
  kind: 'node' | 'edge_source' | 'edge_target' | 'narrative' | string;
  ref?: string | null;
  id?: string | null;
  name?: string | null;
  matched?: Array<{ ref: string; name: string }>;
  edge_type?: string | null;
  edge_label?: string | null;
}


export interface ContextEnvelopeItem {
  id: number | string;
  name: string;
  query?: string | null;
  envelope: UnifiedEnvelope;
  scope?: Record<string, unknown> | null;
  node_id?: string | null;
  entity_id?: string | null;
  derivation_type?: string | null;
  related_entity_refs?: string[];
  related_entity_hits?: ContextRelatedEntityHit[];
}


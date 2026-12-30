/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { EdgeType } from '../types';


export const edgeTypesApi = {
  list: () => fetchApi<EdgeType[]>('/entities/edge-types'),
  previewPrompt: () => fetchApi<{ prompt: string }>('/entities/edge-types/prompt-preview'),
  get: (id: number) => fetchApi<EdgeType>(`/entities/edge-types/${id}`),
  create: (data: {
    type_name: string;
    description?: string;
    c4_description?: string;
    archimate_relationship?: string;
  }) => fetchApi<{ id: number }>('/entities/edge-types', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  update: (
    id: number,
    data: {
      type_name?: string;
      description?: string | null;
      c4_description?: string | null;
      archimate_relationship?: string | null;
    }
  ) => fetchApi<unknown>(`/entities/edge-types/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  delete: (id: number) => fetchApi<void>(`/entities/edge-types/${id}`, { method: 'DELETE' }),
};

// Mental Models API

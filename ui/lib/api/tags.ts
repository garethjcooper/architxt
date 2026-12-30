/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { Tag, TaxonomyNode } from '../types';


// Tags API
export const tagsApi = {
  list: () => fetchApi<Tag[]>('/tags?limit=1000'),
  get: (id: number) => fetchApi<Tag>(`/tags/${id}`),
  create: (data: { name: string; generated_by?: 'user' | 'import' }) => 
    fetchApi<{ id: number }>('/tags', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: number, data: { name?: string; display_name?: string | null; description?: string | null; source_type?: string | null }) =>
    fetchApi<void>(`/tags/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: number) => fetchApi<void>(`/tags/${id}`, { method: 'DELETE' }),
  // Taxonomy / scope meta layer
  listTaxonomy: () => fetchApi<TaxonomyNode[]>('/tags/taxonomy'),
  createTaxonomyChild: (parentId: number, data: { name: string; display_name?: string; description?: string; source_type?: string | null }) =>
    fetchApi<{ id: number }>(`/tags/taxonomy/${parentId}/children`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  listScopes: () => fetchApi<Tag[]>('/tags/scopes'),
  createScope: (data: { name: string; display_name?: string; description?: string }) =>
    fetchApi<{ id: number }>('/tags/scopes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// Servers API

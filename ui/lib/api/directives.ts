/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { Directive, Tag } from '../types';


// Directives API
export const directivesApi = {
  list: () => fetchApi<Directive[]>('/directives?limit=1000'),
  get: (id: number) => fetchApi<Directive>(`/directives/${id}`),
  create: (data: { name: string; ext_id?: string; statement: string; is_active?: boolean; priority?: number; generated_by?: 'user' | 'import' }) =>
    fetchApi<{ id: number }>('/directives', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: number, data: { name?: string; ext_id?: string; statement?: string; is_active?: boolean; priority?: number }) =>
    fetchApi<void>(`/directives/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: number) => fetchApi<void>(`/directives/${id}`, { method: 'DELETE' }),
  getTags: (id: number) => fetchApi<Tag[]>(`/directives/${id}/tags`),
  addTag: (id: number, tagId: number) =>
    fetchApi<void>(`/directives/${id}/tags/add`, {
      method: 'POST',
      body: JSON.stringify({ tag_id: tagId }),
    }),
  removeTag: (id: number, tagId: number) =>
    fetchApi<void>(`/directives/${id}/tags/remove`, {
      method: 'POST',
      body: JSON.stringify({ tag_id: tagId }),
    }),
  batchUpdateTags: (directiveIds: number[], tagsToAdd: number[], tagsToRemove: number[]) =>
    fetchApi<{ directives_updated: number; tags_added: number; tags_removed: number }>(
      '/directives/batch/updatetags',
      {
        method: 'POST',
        body: JSON.stringify({ directive_ids: directiveIds, tags_to_add: tagsToAdd, tags_to_remove: tagsToRemove }),
      }
    ),
};

// Tags API

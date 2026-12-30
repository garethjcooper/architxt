/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { Metadata } from '../types';


// Metadata API
export const metadataApi = {
  list: () => fetchApi<Metadata[]>('/metadata?limit=1000'),
  get: (id: number) => fetchApi<Metadata>(`/metadata/${id}`),
  create: (data: { key: string; value?: string; generated_by?: 'user' | 'import' }) => 
    fetchApi<{ id: number }>('/metadata', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: number, data: { key?: string; value?: string; generated_by?: 'user' | 'import' }) => 
    fetchApi<void>(`/metadata/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: number) => fetchApi<void>(`/metadata/${id}`, { method: 'DELETE' }),
};



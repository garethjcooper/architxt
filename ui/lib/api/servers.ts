/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { GraphEdge } from './entity-info';

import type { GraphNode } from './entity-info';

import type { Server, ContextualGraphBankConfig } from '../types';


// Servers API
export const serversApi = {
  list: () => fetchApi<Server[]>('/servers'),
  get: (id: number) => fetchApi<Server>(`/servers/${id}`),
  create: (data: { base_url: string; name?: string; api_key?: string; api_version?: string; contextual_graph_banks?: ContextualGraphBankConfig[] }) => 
    fetchApi<{ id: number }>('/servers', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: number, data: { base_url?: string; name?: string; api_key?: string; api_version?: string; contextual_graph_banks?: ContextualGraphBankConfig[]; mcp_default?: boolean; mcp_default_bank?: string | null }) => 
    fetchApi<void>(`/servers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  delete: (id: number) => fetchApi<void>(`/servers/${id}`, { method: 'DELETE' }),
  // Health check
  checkHealth: (id: number) => 
    fetchApi<{ status: string; timestamp: string; [key: string]: unknown }>(`/servers/${id}/health`),
  // List banks from server
  listBanks: (id: number) =>
    fetchApi<Array<{ bank_id: string; name: string; description?: string }>>(`/servers/${id}/banks`),
  getBankGraph: (serverId: number, bankId: string) =>
    fetchApi<{ nodes: GraphNode[]; edges: GraphEdge[] }>(`/research/graph?server_id=${encodeURIComponent(serverId)}&bank_id=${encodeURIComponent(bankId)}`),
  getBankEntities: (serverId: number, bankId: string) =>
    fetchApi<{ nodes: GraphNode[]; edges: GraphEdge[] }>(`/research/entities?server_id=${encodeURIComponent(serverId)}&bank_id=${encodeURIComponent(bankId)}`),
};

// Metadata API

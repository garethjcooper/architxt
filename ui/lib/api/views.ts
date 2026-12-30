/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { View, ViewGroup, CreateViewGroupRequest, UpdateViewGroupRequest, CreateViewRequest, UpdateViewRequest, ViewTimelineSlice } from '../types';


// Views API
export const viewsApi = {
  list: (serverId: number, bankId: string) =>
    fetchApi<View[]>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views`),

  get: (serverId: number, bankId: string, viewId: string) =>
    fetchApi<View>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views/${encodeURIComponent(viewId)}`),

  create: (serverId: number, bankId: string, data: CreateViewRequest) =>
    fetchApi<{ id: string }>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  update: (serverId: number, bankId: string, viewId: string, data: UpdateViewRequest) =>
    fetchApi<View>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views/${encodeURIComponent(viewId)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  delete: (serverId: number, bankId: string, viewId: string) =>
    fetchApi<void>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views/${encodeURIComponent(viewId)}`, {
      method: 'DELETE',
    }),

  getTimelineSnapshot: (
    serverId: number,
    bankId: string,
    viewId: string,
    snapshotId: string
  ): Promise<{ graph: View['graph']; layout: View['layout']; slice: ViewTimelineSlice }> =>
    fetchApi<{ graph: View['graph']; layout: View['layout']; slice: ViewTimelineSlice }>(
      `/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views/${encodeURIComponent(viewId)}/timeline/${encodeURIComponent(snapshotId)}/snapshot`
    ),

  clearTimeline: (serverId: number, bankId: string, viewId: string): Promise<{ deleted: number }> =>
    fetchApi<{ deleted: number }>(
      `/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views/${encodeURIComponent(viewId)}/timeline`,
      { method: 'DELETE' }
    ),

  clearAll: (serverId: number, bankId: string) =>
    fetchApi<{ deleted: number }>(
      `/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/views`,
      { method: 'DELETE' }
    ),
};

// View Groups API

// View Groups API
export const viewGroupsApi = {
  list: (serverId: number, bankId: string) =>
    fetchApi<ViewGroup[]>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/view-groups`),

  create: (serverId: number, bankId: string, data: CreateViewGroupRequest) =>
    fetchApi<{ id: string }>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/view-groups`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  update: (serverId: number, bankId: string, groupId: string, data: UpdateViewGroupRequest) =>
    fetchApi<ViewGroup>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/view-groups/${encodeURIComponent(groupId)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  delete: (serverId: number, bankId: string, groupId: string) =>
    fetchApi<void>(`/servers/${encodeURIComponent(serverId)}/banks/${encodeURIComponent(bankId)}/view-groups/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
    }),
};

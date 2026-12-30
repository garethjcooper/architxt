/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { EntityType, EntityTypeRelation, EntityRelation, C4Element, ArchiMateElement, LikeC4Shape } from '../types';


export const entityTypesApi = {
  list: () => fetchApi<EntityType[]>('/entities/types'),
  get: (id: number) => fetchApi<EntityType>(`/entities/types/${id}`),
  create: (data: {
    type_name: string;
    description?: string;
    id_label?: string;
    name_label?: string;
    case_match?: 'insensitive' | 'sensitive';
    word_boundary_match?: 'boundaries' | 'no-boundaries';
    uses_entity_id_pattern?: boolean;
    id_format_prefix?: string;
    min_id_digits?: number;
    id_separator?: 'none' | '-';
    c4_element?: C4Element | null;
    archimate_element?: ArchiMateElement | null;
    likec4_shape?: LikeC4Shape | null;
  }) => fetchApi<{ id: number }>('/entities/types', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  update: (
    id: number,
    data: {
      type_name?: string;
      description?: string | null;
      id_label?: string;
      name_label?: string;
      case_match?: 'insensitive' | 'sensitive';
      word_boundary_match?: 'boundaries' | 'no-boundaries';
      uses_entity_id_pattern?: boolean;
      id_format_prefix?: string;
      min_id_digits?: number;
      id_separator?: 'none' | '-';
      c4_element?: C4Element | null;
      archimate_element?: ArchiMateElement | null;
      likec4_shape?: LikeC4Shape | null;
      relations?: Array<{
        id?: number;
        from_type_id: number;
        to_type_id: number;
        edge_type_id: number;
        cardinality?: string;
        required?: boolean;
      }>;
    }
  ) => fetchApi<unknown>(`/entities/types/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  delete: (id: number) => fetchApi<void>(`/entities/types/${id}`, { method: 'DELETE' }),
  getNextEntityId: (id: number, excludeEntityId?: string) => {
    const query = excludeEntityId ? `?exclude_entity_id=${encodeURIComponent(excludeEntityId)}` : '';
    return fetchApi<{ next_entity_id: string | null }>(`/entities/types/${id}/next-id${query}`);
  },
};

export const typeRelationsApi = {
  list: () => fetchApi<EntityTypeRelation[]>('/entities/type-relations'),
  create: (data: {
    from_type_id: number;
    to_type_id: number;
    edge_type_id: number;
    cardinality?: string;
    required?: boolean;
  }) => fetchApi<{ id: number }>('/entities/type-relations', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  update: (
    id: number,
    data: {
      cardinality?: string;
      required?: boolean;
    }
  ) => fetchApi<unknown>(`/entities/type-relations/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  delete: (id: number) => fetchApi<void>(`/entities/type-relations/${id}`, { method: 'DELETE' }),
};

export const entityRelationsApi = {
  list: () => fetchApi<EntityRelation[]>('/entities/relations'),
  create: (data: {
    from_ent_id: number;
    to_ent_id: number;
    edge_type_id: number;
  }) => fetchApi<{ id: number }>('/entities/relations', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  delete: (id: number) => fetchApi<void>(`/entities/relations/${id}`, { method: 'DELETE' }),
  forEntity: (id: number) => fetchApi<{ incoming: EntityRelation[]; outgoing: EntityRelation[] }>(`/entities/${id}/relations`),
};


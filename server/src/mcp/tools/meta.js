import { z } from 'zod';
import { CONTEXTUAL_GRAPH_TEMPLATES } from '../../db/ensure-schema.js';
import { db } from '../../db/connection.js';
import { unwrap, errorResult } from '../helpers.js';
import { listServers } from '../../db/crud/servers.js';
import { listEdgeTypes } from '../../db/crud/edge-types.js';
import { listEntityTypes } from '../../db/crud/entity-types.js';
import { listBanks } from '../../services/hindsight/banks.js';
import { getTemplateScopeMap } from '../../db/crud/mental-models.js';

export function registerMetaTools(server) {
  server.registerTool(
    'list_servers',
    {
      description: 'COST 0 · local read · ms. List configured Hindsight servers (id, name, base_url). First discovery step: pass an id to list_banks, or omit server_id on other tools to use the MCP default server.',
      inputSchema: {},
    },
    async () => {
      const result = listServers(db, {});
      const rows = unwrap(result).map((s) => ({
        id: s.svr_id,
        name: s.svr_name,
        base_url: s.svr_base_url,
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: rows.length, servers: rows }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_banks',
    {
      description: 'COST 0 · remote list call, no LLM · <1s. List memory banks on a given Hindsight server. Use after list_servers to pick a bank_id when not using the MCP default bank.',
      inputSchema: {
        server_id: z.number().int().describe('Server ID from list_servers'),
      },
    },
    async ({ server_id }) => {
      const result = await listBanks(server_id);
      if (!result.success) return errorResult(result.error || 'listBanks failed');
      const banks = result.banks.map((b) => ({ id: b.id, name: b.name, description: b.description }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: banks.length, banks }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_edge_types',
    {
      description: 'COST 0 · local read · ms. Edge/relationship type catalog (name + description per type). Call BEFORE find_paths when using the edge_types filter so you pass valid names (unknown names are silently dropped); also shows what relationship kinds exist in the local graph at all.',
      inputSchema: {},
    },
    async () => {
      const result = listEdgeTypes(db, { orderBy: 'edt_type_name' });
      const rows = Array.isArray(result?.data ?? result) ? (result.data ?? result) : [];
      const items = rows.map((r) => ({ name: r.edt_type_name, description: r.edt_description ?? null, archimate_relationship: r.edt_archimate_relationship ?? null }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, edge_types: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_entity_types',
    {
      description: 'COST 0 · local read · ms. Entity type catalog — the classification groups behind node labels and id prefixes (e.g. Application Component, Service, Database). Use to interpret the labels returned by search_entities / get_entity_graph / find_paths.',
      inputSchema: {},
    },
    async () => {
      const result = listEntityTypes(db, { orderBy: 'et_type_name' });
      const rows = Array.isArray(result?.data ?? result) ? (result.data ?? result) : [];
      const items = rows.map((r) => ({ name: r.et_type_name, description: r.et_description ?? null, id_prefix: r.et_id_format_prefix ?? null, archimate_element: r.et_archimate_element ?? null }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, entity_types: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_synthesis_templates',
    {
      description: 'COST 0 · local read · ms. Synthesis TEMPLATES architxt can derive — each row carries its derivation `scope`: "node" = per-entity shapes (entity summary, capabilities), "edge" = per-relationship shape (edge context for a source→target pair), "seed" = discovery. This is what list_context_artifacts kind=synthesis rows return: role, scope, ext_id pattern, source AQL query, scope settings (max_tokens, refresh mode). Use before list_context_artifacts to know what to look for — edge-scope syntheses answer integration/connection questions between two entities; node-scope syntheses describe a single entity. No Hindsight call.',
      inputSchema: {
        role: z.string().optional().describe('Filter by template ext_id pattern (e.g. entity-summary-{entity-id}, edge-ctx-{source-id}|{target-id})'),
        scope: z.enum(['node', 'edge', 'seed']).optional().describe('Filter by derivation scope: node = per-entity, edge = per-relationship, seed = discovery'),
      },
    },
    async ({ role, scope: scopeFilter }) => {
      const templateScopeMap = getTemplateScopeMap(db);
      let templates = CONTEXTUAL_GRAPH_TEMPLATES.map((t) => ({
        role: t.extId,
        scope: templateScopeMap.get(t.extId) ?? (t.role === 'sys_edge_context' ? 'edge' : 'node'),
        ext_id_pattern: t.extId,
        name_pattern: t.name,
        description: t.description ?? null,
        source_query: t.sourceQuery,
        max_tokens: t.maxTokens,
        refresh_mode: t.refreshMode,
        exclude_all_mental_models: t.excludeAllMentalModels,
      }));
      if (role) {
        const q = role.toLowerCase();
        templates = templates.filter((t) => t.role.toLowerCase().includes(q));
      }
      if (scopeFilter) templates = templates.filter((t) => t.scope === scopeFilter);
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: templates.length, templates }, null, 2) }],
      };
    },
  );
}

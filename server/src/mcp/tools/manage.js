import { z } from 'zod';
import { db } from '../../db/connection.js';
import { listDocuments } from '../../db/crud/documents.js';
import { toApiDocument } from '../../routes/documents-core.js';
import { effectiveDocSourceType } from '../../db/crud/documents.js';
import {
  listEntityTypes, getEntityType, createEntityType, updateEntityType, deleteEntityType,
  C4_ELEMENTS, ARCHIMATE_ELEMENTS, LIKEC4_SHAPES, VALID_ID_SEPARATORS,
} from '../../db/crud/entity-types.js';
import {
  listEntitiesWithType, getEntityWithType, createEntity, updateEntity, deleteEntity,
  getNextEntityIdForType,
} from '../../db/crud/entities.js';
import {
  listEdgeTypes, createEdgeType, updateEdgeType, deleteEdgeType,
  ARCHIMATE_RELATIONSHIPS,
} from '../../db/crud/edge-types.js';
import { getDocument, batchUpdateDocumentContext } from '../../db/crud/documents.js';
import {
  getContext, listContexts, createContext, updateContext, deleteContext, getContextUsageCounts,
} from '../../db/crud/contexts.js';
import { listEntitiesForDetection } from '../../db/crud/entities.js';
import {
  listAllRelations, createRelation, updateRelation, deleteRelation, listIncomingRelations,
} from '../../db/crud/entity-type-relations.js';
import {
  listAllEntityRelations, listIncomingForEntity, listOutgoingForEntity,
  createEntityRelation, deleteEntityRelation,
} from '../../db/crud/entity-relations.js';
import { buildEntityHistogram, DEFAULT_ENTITY_HISTOGRAM_KNOBS } from '../../services/entity-histogram.js';
import { proposeEntityCandidates } from '../../services/entities/entity-candidates-propose.js';
import { listChanges, getChange, undoChange } from '../../db/crud/change-log.js';
import { unwrap, errorResult } from '../helpers.js';
import {
  getEntityRefactorImpact, removeEntitiesFromDocuments, replaceEntities,
} from '../../services/entity-refactor.js';
import { scanForEntityMatches } from '../../utils/entity-matcher.js';

/* DB → API field mapping (mirrors the translators in routes/entities.js,
 * which are module-private — so no db-style column names cross the boundary). */
const toApiEntityType = (r) => {
  const rels = Array.isArray(r.incoming_relations) ? r.incoming_relations : [];
  const required = rels.find((rel) => rel.etr_required === 1 || rel.required === true);
  return {
    id: r.et_id,
    type_name: r.et_type_name,
    description: r.et_description,
    id_label: r.et_id_label,
    name_label: r.et_name_label,
    case_match: r.et_case_match,
    word_boundary_match: r.et_word_boundary_match,
    uses_entity_id_pattern: r.et_uses_entity_id_pattern === 1,
    id_format_prefix: r.et_id_format_prefix,
    min_id_digits: r.et_min_id_digits,
    id_separator: r.et_separator ?? 'none',
    c4_element: r.et_c4_element,
    archimate_element: r.et_archimate_element,
    likec4_shape: r.et_likec4_shape,
    ...(required
      ? { related_type_id: required.etr_from_type_id, related_edge_type_id: required.etr_edge_type_id }
      : {}),
  };
};

const toApiEdgeType = (r) => ({
  id: r.edt_id,
  type_name: r.edt_type_name,
  description: r.edt_description,
  c4_description: r.edt_c4_description,
  archimate_relationship: r.edt_archimate_relationship,
});

const toApiEntity = (r) => ({
  id: r.ent_id,
  type_id: r.ent_type_id,
  type_name: r.et_type_name,
  entity_id: r.ent_entity_id,
  name: r.ent_name,
  description: r.ent_description,
  aliases: Array.isArray(r.ent_aliases) ? r.ent_aliases : JSON.parse(r.ent_aliases || '[]'),
  case_match: r.ent_case_match,
  word_boundary_match: r.ent_word_boundary_match,
  generated_by: r.ent_generated_by,
  ...(r.parent_entity_id != null
    ? { related_entity_id: r.parent_entity_id, related_entity_ref: r.related_entity_ref ?? r.parent_entity_id }
    : {}),
});

const toApiRelation = (r) => ({
  id: r.etr_id,
  from_type_id: r.etr_from_type_id,
  from_type_name: r.from_type_name,
  to_type_id: r.etr_to_type_id,
  to_type_name: r.to_type_name,
  edge_type_id: r.etr_edge_type_id,
  edge_type_name: r.edge_type_name,
  cardinality: r.etr_cardinality,
  required: r.etr_required === 1,
});

const toApiEntityRelation = (r) => ({
  id: r.erel_id,
  from_ent_id: r.erel_from_ent_id,
  from_entity_id: r.from_entity_id ?? null,
  from_entity_name: r.from_entity_name ?? null,
  from_type_name: r.from_type_name ?? null,
  to_ent_id: r.erel_to_ent_id,
  to_entity_id: r.to_entity_id ?? null,
  to_entity_name: r.to_entity_name ?? null,
  to_type_name: r.to_type_name ?? null,
  edge_type_id: r.erel_edge_type_id,
  edge_type_name: r.edge_type_name ?? null,
});

const toApiContext = (r) => ({
  id: r.ctxt_id,
  description: r.ctxt_desc,
  generated_by: r.ctxt_generated_by,
  usage_count: r.usage_count ?? 0,
  created_at: r.ctxt_created_at,
  updated_at: r.ctxt_updated_at,
});

const CASE_MATCH = z.enum(['insensitive', 'sensitive']);
const WORD_BOUNDARY = z.enum(['boundaries', 'no-boundaries']);

export function registerManageTools(server) {
  server.registerTool(
    'health',
    {
      description: 'COST 0 · local read · ms. Server health status + current timestamp. Use first to confirm the MCP endpoint is reachable.',
      inputSchema: {},
    },
    async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }),
        },
      ],
    }),
  );

  server.registerTool(
    'list_documents',
    {
      description: 'COST 0 · local read · ms. List documents ingested into architxt, newest first, optionally filtered by status — what source material exists. Document content is read in the architxt UI, not over MCP.',
      inputSchema: {
        status: z.string().optional().describe('Filter by document status (e.g. "processed", "pending")'),
        limit: z.number().int().min(1).max(500).optional().describe('Max rows to return (default 100)'),
        offset: z.number().int().min(0).optional().describe('Rows to skip (default 0)'),
      },
    },
    async ({ status, limit, offset }) => {
      const result = listDocuments(db, { status, limit: limit ?? 100, offset: offset ?? 0 });
      const rows = result?.data ?? result ?? [];
      // Translate through the same toApiDocument the REST /documents route uses,
      // so no db-style column names (doc_*) leak across the MCP boundary.
      const documents = rows.map((r) => {
        const api = toApiDocument(r, null);
        api.source_type = effectiveDocSourceType(db, r.doc_id, r.doc_source_type) || r.doc_source_type || 'document';
        // MCP list view: omit heavy body fields; content stays in the UI.
        delete api.content;
        return api;
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: documents.length, documents }, null, 2) }],
      };
    },
  );

  /* ── Entity types ─────────────────────────────────────────── */

  server.registerTool(
    'list_entity_types_manage',
    {
      description: 'COST 0 · local read · ms. List all entity types (id, type_name, id-pattern settings, architecture element mappings). Use save_entity_type/update_entity_type/delete_entity_type to manage them. Typed relationships between types are listed via list_entity_type_relations_manage.',
      inputSchema: {},
    },
    async () => {
      const result = listEntityTypes(db, { orderBy: 'et_type_name' });
      const rows = unwrap(result).map((t) => ({
        ...t,
        incoming_relations: unwrap(listIncomingRelations(db, t.et_id)),
      })).map(toApiEntityType);
      return { content: [{ type: 'text', text: JSON.stringify({ count: rows.length, entity_types: rows }, null, 2) }] };
    },
  );

  server.registerTool(
    'save_entity_type',
    {
      description: 'COST 0 · local write · ms. Create an entity type (classification group for entities). type_name is required. When uses_entity_id_pattern is true, id_format_prefix (alphanumeric), min_id_digits (1-10) and id_separator ("none"|"-") define the formatted entity id pattern used by get_next_entity_id. c4_element/archimate_element/likec4_shape are optional architecture mappings. Typed relationships to other types are declared separately via save_entity_type_relation.',
      inputSchema: {
        type_name: z.string().min(1).describe('Unique type name'),
        description: z.string().optional(),
        id_label: z.string().optional(),
        name_label: z.string().optional(),
        case_match: CASE_MATCH.optional(),
        word_boundary_match: WORD_BOUNDARY.optional(),
        uses_entity_id_pattern: z.boolean().optional(),
        id_format_prefix: z.string().optional().describe('Alphanumeric prefix, e.g. "APP"'),
        min_id_digits: z.number().int().min(1).max(10).optional(),
        id_separator: z.enum(VALID_ID_SEPARATORS).optional(),
        c4_element: z.enum(C4_ELEMENTS).nullish(),
        archimate_element: z.enum(ARCHIMATE_ELEMENTS).nullish(),
        likec4_shape: z.enum(LIKEC4_SHAPES).nullish(),
        related_type_id: z.number().int().nullish().describe('Optional scoping/parent type id — convenience for declaring a typed incoming relation (see save_entity_type_relation); stored via entity_type_relations, not on the type row'),
        related_edge_type_id: z.number().int().nullish().describe('Edge type id for that relation (required when related_type_id is given)'),
        related_required: z.boolean().optional().describe('Whether entities of this type require the related_entity_id (default true when the relation is created via related_type_id)'),
      },
    },
    async (args) => {
      const { related_type_id, related_edge_type_id, related_required, ...typeArgs } = args;
      const result = createEntityType(db, typeArgs);
      if (!result.success) return errorResult(result.error);
      const newId = result.data;
      if (related_type_id != null) {
        if (related_edge_type_id == null) return errorResult('related_edge_type_id is required when related_type_id is given');
        const rel = createRelation(db, {
          from_type_id: related_type_id,
          to_type_id: newId,
          edge_type_id: related_edge_type_id,
          required: related_required ?? true,
        });
        if (!rel.success) {
          deleteEntityType(db, newId);
          return errorResult(rel.error);
        }
      }
      return { content: [{ type: 'text', text: JSON.stringify({ id: newId }) }] };
    },
  );

  server.registerTool(
    'update_entity_type',
    {
      description: 'COST 0 · local write · ms. Patch an entity type by numeric id. Provide at least one field. Turning uses_entity_id_pattern off clears the pattern fields.',
      inputSchema: {
        id: z.number().int().describe('Entity type id (from list_entity_types_manage)'),
        type_name: z.string().min(1).optional(),
        description: z.string().optional(),
        id_label: z.string().optional(),
        name_label: z.string().optional(),
        case_match: CASE_MATCH.optional(),
        word_boundary_match: WORD_BOUNDARY.optional(),
        uses_entity_id_pattern: z.boolean().optional(),
        id_format_prefix: z.string().nullish(),
        min_id_digits: z.number().int().min(1).max(10).nullish(),
        id_separator: z.string().nullish(),
        c4_element: z.enum(C4_ELEMENTS).nullish(),
        archimate_element: z.enum(ARCHIMATE_ELEMENTS).nullish(),
        likec4_shape: z.enum(LIKEC4_SHAPES).nullish(),
      },
    },
    async ({ id, ...data }) => {
      const result = updateEntityType(db, id, data);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'delete_entity_type',
    {
      description: 'COST 0 · local write · ms. Delete an entity type by numeric id. Fails (RESTRICT) if any entities still reference it — delete or retype those entities first.',
      inputSchema: { id: z.number().int().describe('Entity type id') },
    },
    async ({ id }) => {
      const result = deleteEntityType(db, id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'get_next_entity_id',
    {
      description: 'COST 0 · local read · ms. Compute the next formatted entity id for an entity type that has an id pattern (e.g. "APP-001"). Returns null when the type has no pattern. Use exclude_entity_id when editing an existing entity so its own id is skipped.',
      inputSchema: {
        type_id: z.number().int().describe('Entity type id (from list_entity_types_manage)'),
        exclude_entity_id: z.string().optional().describe('Entity id to exclude from the max calculation (when editing)'),
      },
    },
    async ({ type_id, exclude_entity_id }) => {
      const typeResult = getEntityType(db, type_id);
      if (!typeResult.success || !typeResult.data) return errorResult('Entity type not found');
      const next = getNextEntityIdForType(db, typeResult.data, { excludeEntityId: exclude_entity_id });
      return { content: [{ type: 'text', text: JSON.stringify({ next_entity_id: next.success ? next.data : null }) }] };
    },
  );

  /* ── Entity type relations ──────────────────────────────── */

  server.registerTool(
    'list_entity_type_relations_manage',
    {
      description: 'COST 0 · local read · ms. List all typed relations between entity types (from_type -[edge]-> to_type, e.g. a-sys -[exposes]-> a-int), with cardinality and required flag. Use save/update/delete_entity_type_relation to manage them.',
      inputSchema: {},
    },
    async () => {
      const rows = unwrap(listAllRelations(db)).map(toApiRelation);
      return { content: [{ type: 'text', text: JSON.stringify({ count: rows.length, relations: rows }, null, 2) }] };
    },
  );

  server.registerTool(
    'save_entity_type_relation',
    {
      description: 'COST 0 · local write · ms. Create a typed relation between two entity types: from_type -[edge_type]-> to_type (e.g. a-sys -[exposes]-> a-int). from_type_id, to_type_id and edge_type_id must reference existing rows (ids from list_entity_types_manage / list_edge_types_manage). cardinality is free text (default "many"); required marks relations every entity of to_type must have.',
      inputSchema: {
        from_type_id: z.number().int().describe('Source entity type id'),
        to_type_id: z.number().int().describe('Target entity type id'),
        edge_type_id: z.number().int().describe('Edge type id (from list_edge_types_manage)'),
        cardinality: z.string().optional().describe('Free-text cardinality (default "many")'),
        required: z.boolean().optional().describe('Whether entities of to_type require this relation (default false)'),
      },
    },
    async (args) => {
      const result = createRelation(db, args);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ id: result.data }) }] };
    },
  );

  server.registerTool(
    'update_entity_type_relation',
    {
      description: 'COST 0 · local write · ms. Patch a relation by numeric id (cardinality and/or required only; from/to/edge are its identity).',
      inputSchema: {
        id: z.number().int().describe('Relation id (from list_entity_type_relations_manage)'),
        cardinality: z.string().optional(),
        required: z.boolean().optional(),
      },
    },
    async ({ id, ...data }) => {
      const result = updateRelation(db, id, data);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'delete_entity_type_relation',
    {
      description: 'COST 0 · local write · ms. Delete an entity type relation by numeric id.',
      inputSchema: { id: z.number().int().describe('Relation id') },
    },
    async ({ id }) => {
      const result = deleteRelation(db, id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  /* ── Entity relations (instance-level) ─────────────────── */

  server.registerTool(
    'list_entity_relations_manage',
    {
      description: 'COST 0 · local read · ms. List all instance-level entity relations (from_entity -[edge]-> to_entity, e.g. SYS-001 -[exposes]-> INT-003). Use save_entity_relation/delete_entity_relation to manage them.',
      inputSchema: {
        entity_id: z.number().int().optional().describe('Only relations where this entity is the source'),
        to_entity_id: z.number().int().optional().describe('Only relations where this entity is the target'),
      },
    },
    async ({ entity_id, to_entity_id }) => {
      let rows = unwrap(listAllEntityRelations(db)).map(toApiEntityRelation);
      if (entity_id !== undefined) rows = rows.filter((r) => r.from_ent_id === entity_id);
      if (to_entity_id !== undefined) rows = rows.filter((r) => r.to_ent_id === to_entity_id);
      return { content: [{ type: 'text', text: JSON.stringify({ count: rows.length, relations: rows }, null, 2) }] };
    },
  );

  server.registerTool(
    'save_entity_relation',
    {
      description: 'COST 0 · local write · ms. Create an instance-level relation from_entity -[edge_type]-> to_entity. Both entities must exist and their types must match a declared entity_type_relations row (see list_entity_type_relations_manage).',
      inputSchema: {
        from_ent_id: z.number().int().describe('Source entity id'),
        to_ent_id: z.number().int().describe('Target entity id'),
        edge_type_id: z.number().int().describe('Edge type id (from list_edge_types_manage)'),
      },
    },
    async (args) => {
      const result = createEntityRelation(db, args);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ id: result.data }) }] };
    },
  );

  server.registerTool(
    'delete_entity_relation',
    {
      description: 'COST 0 · local write · ms. Delete an instance-level entity relation by id.',
      inputSchema: { id: z.number().int().describe('Relation id (from list_entity_relations_manage)') },
    },
    async ({ id }) => {
      const result = deleteEntityRelation(db, id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'get_entity_relations',
    {
      description: 'COST 0 · local read · ms. Get incoming and outgoing instance-level relations for one entity.',
      inputSchema: { id: z.number().int().describe('Entity id (from list_entities_manage)') },
    },
    async ({ id }) => {
      const [incoming, outgoing] = await Promise.all([
        listIncomingForEntity(db, id),
        listOutgoingForEntity(db, id),
      ]);
      return { content: [{ type: 'text', text: JSON.stringify({
        incoming: (incoming.success ? incoming.data : []).map(toApiEntityRelation),
        outgoing: (outgoing.success ? outgoing.data : []).map(toApiEntityRelation),
      }, null, 2) }] };
    },
  );

  /* ── Entities ───────────────────────────────────────────── */

  server.registerTool(
    'list_entities_manage',
    {
      description: 'COST 0 · local read · ms. List all entities with their type name, aliases and matching rules. Supports optional type_name and substring filters.',
      inputSchema: {
        type_name: z.string().optional().describe('Only entities whose type has this type_name'),
        query: z.string().optional().describe('Substring match on entity_id, name, or aliases'),
        related_entity_id: z.number().int().optional().describe('Only entities whose parent link points at this entity id'),
        limit: z.number().int().min(1).max(500).optional().describe('Max rows (default 100)'),
        offset: z.number().int().min(0).optional().describe('Rows to skip (default 0)'),
      },
    },
    async ({ type_name, query, related_entity_id, limit, offset }) => {
      let rows = unwrap(listEntitiesWithType(db)).map(toApiEntity);
      if (type_name) rows = rows.filter((r) => r.type_name === type_name);
      if (related_entity_id != null) rows = rows.filter((r) => String(r.related_entity_id) === String(related_entity_id));
      if (query) {
        const q = query.toLowerCase();
        rows = rows.filter((r) =>
          r.entity_id.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q) ||
          r.aliases.some((a) => a.toLowerCase().includes(q)));
      }
      const total = rows.length;
      const page = rows.slice(offset ?? 0, (offset ?? 0) + (limit ?? 100));
      return { content: [{ type: 'text', text: JSON.stringify({ total, count: page.length, entities: page }, null, 2) }] };
    },
  );

  // Shared create-one-entity logic behind save_entity / save_entities.
  // Returns { ok: true, row } or { ok: false, error } — never throws to the caller.
  const createOneEntity = (args) => {
    const types = unwrap(listEntityTypes(db));
    const type = types.find((t) => t.et_type_name === args.type_name);
    if (!type) return { ok: false, error: `Entity type "${args.type_name}" not found` };
    const { entity_id, ...rest } = args; // type_name consumed above
    // Accept entity_id strings ("SYS-001") or names/aliases ("architxt") for
    // related_entity_id, matching what list_entities / root_options return.
    if (typeof rest.related_entity_id === 'string') {
      const ref = rest.related_entity_id;
      const all = unwrap(listEntitiesWithType(db));
      const parent = all.find((e) => e.ent_entity_id === ref)
        ?? all.find((e) => e.ent_name?.toLowerCase() === ref.toLowerCase())
        ?? all.find((e) => (e.aliases ?? []).some((a) => a.toLowerCase() === ref.toLowerCase()));
      if (!parent) return { ok: false, error: `related_entity_id "${ref}" not found (tried entity_id, name, aliases)` };
      rest.related_entity_id = parent.ent_id;
    }
    let finalEntityId = entity_id;
    if (!finalEntityId && type.et_uses_entity_id_pattern) {
      const next = getNextEntityIdForType(db, type);
      if (next.success && next.data) finalEntityId = next.data;
    }
    if (!finalEntityId) return { ok: false, error: 'entity_id is required for entity types without an id pattern' };
    const result = createEntity(db, { generated_by: 'user', ...rest, type_id: type.et_id, entity_id: finalEntityId });
    if (!result.success) return { ok: false, error: result.error };
    const apiRow = unwrap(listEntitiesWithType(db)).find((r) => r.ent_id === result.data) ?? { ent_id: result.data, ...args };
    return { ok: true, row: toApiEntity(apiRow) };
  };

  const ENTITY_INPUT_FIELDS = {
    type_name: z.string().min(1).describe('Entity type name (e.g. "a-svc", from list_entity_types_manage)'),
    entity_id: z.string().min(1).optional().describe('External entity identifier (e.g. "SVC-301"). Omit for patterned types to auto-allocate the next id via the type\'s id pattern'),
    name: z.string().min(1).describe('Entity name'),
    description: z.string().optional(),
    aliases: z.array(z.string()).optional().describe('Alternative names for detection matching'),
    generated_by: z.enum(['user', 'import']).optional(),
    case_match: CASE_MATCH.optional(),
    word_boundary_match: WORD_BOUNDARY.optional(),
    related_entity_id: z.union([z.number().int(), z.string()]).nullish().describe('Parent entity — numeric id, entity_id string ("SYS-001"), or name/alias ("architxt"), resolved server-side; required when the entity type declares a required incoming relation'),
    related_edge_type_id: z.number().int().nullish().describe('Edge type id for the parent link; defaults to the declared relation edge'),
  };

  server.registerTool(
    'save_entity',
    {
      description: 'COST 0 · local write · ms. Create an entity by type NAME (type_name, e.g. "a-svc") and name. entity_id is optional: for patterned types it is auto-allocated from the type\'s id pattern (prefix + separator + next digits); for unpatterned types it is required. entity_id and name must be globally unique and must not collide with any existing alias (for parent-scoped types the alias check is per related entity). aliases is an optional array of alternative names used for detection. name must be the raw matched text only (e.g. "/health") — for parent-scoped types the server composes the full name as {related_type}:{related_entity_id}:{local}. When the entity type has a REQUIRED incoming type relation (list_entity_type_relations_manage), related_entity_id is REQUIRED and must reference an entity whose type matches the declared from-type — accepted as numeric id, entity_id string ("SYS-001"), or name/alias ("architxt"); the parent link is stored as an instance relation (see save_entity_relation). For many entities at once use save_entities.',
      inputSchema: ENTITY_INPUT_FIELDS,
    },
    async (args) => {
      const res = createOneEntity(args);
      if (!res.ok) return errorResult(res.error);
      return { content: [{ type: 'text', text: JSON.stringify(res.row, null, 2) }] };
    },
  );

  server.registerTool(
    'save_entities',
    {
      description: 'COST 0 · local write · ms. Batch-create entities in one call — each entry takes the same fields as save_entity (type_name, name, optional entity_id/aliases/description/related_entity_id/...). NOT atomic: every entry is attempted and reported individually in results[] (ok + created row, or error) — one duplicate does not roll back the rest. Entries with patterned types and no entity_id get sequential auto-allocated ids (ENT-001, ENT-002, ...) since each create is visible to the next. Returns { created, failed, results }. Use for bulk loads from entity_candidates; the per-item change-log rows share this call actorRef.',
      inputSchema: {
        entities: z.array(z.object(ENTITY_INPUT_FIELDS)).min(1).max(200).describe('Entities to create (same fields as save_entity per entry)'),
      },
    },
    async ({ entities }) => {
      const results = entities.map((entry) => {
        const res = createOneEntity(entry);
        return res.ok
          ? { ok: true, entity: res.row }
          : { ok: false, name: entry.name ?? null, type_name: entry.type_name ?? null, error: res.error };
      });
      const created = results.filter((r) => r.ok).length;
      return { content: [{ type: 'text', text: JSON.stringify({ created, failed: results.length - created, results }, null, 2) }] };
    },
  );

  server.registerTool(
    'update_entity',
    {
      description: 'COST 0 · local write · ms. Patch an entity by numeric id. Provide at least one field. Changing entity_id/name/aliases re-runs the uniqueness check (per parent scope for parent-scoped types). entity_id is immutable; type_id change is rejected for entities linked by a relation. related_entity_id re-points the parent link (must satisfy the required incoming relation of the entity type); null clears it.',
      inputSchema: {
        id: z.number().int().describe('Entity id (from list_entities_manage)'),
        type_id: z.number().int().optional(),
        entity_id: z.string().min(1).optional(),
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        aliases: z.array(z.string()).optional(),
        generated_by: z.enum(['user', 'import']).optional(),
        case_match: CASE_MATCH.optional(),
        word_boundary_match: WORD_BOUNDARY.optional(),
        related_entity_id: z.number().int().nullish().describe('Parent entity id to link; null clears the parent link'),
        related_edge_type_id: z.number().int().nullish().describe('Edge type id for the parent link'),
      },
    },
    async ({ id, ...data }) => {
      const result = updateEntity(db, id, data);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'delete_entity',
    {
      description: 'COST 0 · local write · ms. Delete an entity by numeric id.',
      inputSchema: { id: z.number().int().describe('Entity id') },
    },
    async ({ id }) => {
      const result = deleteEntity(db, id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  /* ── Edge types ───────────────────────────────────────────── */

  server.registerTool(
    'list_edge_types_manage',
    {
      description: 'COST 0 · local read · ms. List all edge (relationship) types. Use save_edge_type/update_edge_type/delete_edge_type to manage them.',
      inputSchema: {},
    },
    async () => {
      const rows = unwrap(listEdgeTypes(db, { orderBy: 'edt_type_name' })).map(toApiEdgeType);
      return { content: [{ type: 'text', text: JSON.stringify({ count: rows.length, edge_types: rows }, null, 2) }] };
    },
  );

  server.registerTool(
    'save_edge_type',
    {
      description: 'COST 0 · local write · ms. Create an edge type. type_name must be lowercase letters/digits/hyphens (no spaces, no consecutive hyphens) and unique; description is required. archimate_relationship is optional and must be one of the ArchiMate relationship kinds.',
      inputSchema: {
        type_name: z.string().min(1).describe('Lowercase slug, e.g. "depends-on"'),
        description: z.string().min(1),
        c4_description: z.string().optional(),
        archimate_relationship: z.enum(ARCHIMATE_RELATIONSHIPS).nullish(),
      },
    },
    async (args) => {
      const result = createEdgeType(db, args);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ id: result.data }) }] };
    },
  );

  server.registerTool(
    'update_edge_type',
    {
      description: 'COST 0 · local write · ms. Patch an edge type by numeric id. Provide at least one field. type_name keeps the same slug rules as on create.',
      inputSchema: {
        id: z.number().int().describe('Edge type id (from list_edge_types_manage)'),
        type_name: z.string().min(1).optional(),
        description: z.string().min(1).optional(),
        c4_description: z.string().nullish(),
        archimate_relationship: z.enum(ARCHIMATE_RELATIONSHIPS).nullish(),
      },
    },
    async ({ id, ...data }) => {
      const result = updateEdgeType(db, id, data);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'delete_edge_type',
    {
      description: 'COST 0 · local write · ms. Delete an edge type by numeric id.',
      inputSchema: { id: z.number().int().describe('Edge type id') },
    },
    async ({ id }) => {
      const result = deleteEdgeType(db, id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  /* ── Discovery: entity candidates from documents ─────────── */

  server.registerTool(
    'entity_candidates',
    {
      description: 'COST LLM · one model call · seconds-minutes on large docs (uncapped histogram pre-filter). Human-in-the-loop discovery loop: (1) call once per document set — an LLM proposes entity candidates from the histogram and returns them as a MARKDOWN TABLE (Value | Count | Type | Alias Of | Parent | Rationale); (2) present the table per group and let the human answer accept-all / review-list / skip — decide per group, not per row; (3) if the chosen type has a required incoming relation in type_relations, pass the picked entity from root_options as related_entity_id to save_entity (accepts numeric id, entity_id string, or name/alias); (4) pass the RAW matched text as name — for parent-scoped types the server composes {related_type}:{related_entity_id}:{local}; (5) omit entity_id and let save_entity allocate it; (6) re-call after saves — accepted candidates flip to matched. Payload: documents, entity_types, type_relations, parent_options, root_options, matched, and the markdown table as `candidates_markdown`.',
      inputSchema: {
        document_ids: z.array(z.number().int().min(1)).min(1).describe('Document ids from list_documents'),
        mask_tags: z.boolean().optional().describe('Mask existing entity-tag spans before histogramming (default true)'),
        min_support: z.number().int().min(1).optional().describe(`Min supporting lines (default ${DEFAULT_ENTITY_HISTOGRAM_KNOBS.minSupport})`),
        min_token_length: z.number().int().min(1).max(20).optional().describe(`Min token chars (default ${DEFAULT_ENTITY_HISTOGRAM_KNOBS.minTokenLength})`),
      },
    },
    async ({ document_ids, mask_tags, min_support, min_token_length }) => {
      const documents = [];
      for (const id of document_ids) {
        const docResult = getDocument(db, id);
        const doc = docResult?.data ?? docResult;
        if (!doc || doc.doc_id === undefined || doc.doc_id === null) return errorResult(`Document ${id} not found`);
        documents.push({ docId: doc.doc_id, docName: doc.doc_filename || doc.doc_ext_id, content: doc.doc_content || '' });
      }
      const knobs = {};
      if (min_support !== undefined) knobs.minSupport = min_support;
      if (min_token_length !== undefined) knobs.minTokenLength = min_token_length;
      const entities = unwrap(listEntitiesForDetection(db));
      const histogram = buildEntityHistogram(documents, entities, knobs, mask_tags ?? true);

      const types = unwrap(listEntityTypes(db)).map((t) => toApiEntityType(t));

      // Typed relation rules + concrete parent/root options, so the human can
      // see exactly which existing entities can fill declared relations.
      const relations = unwrap(listAllRelations(db)).map((r) => ({
        from_type: r.from_type_name, edge: r.edge_type_name, to_type: r.to_type_name,
        required: !!r.etr_required, cardinality: r.etr_cardinality,
      }));
      const relationTargets = new Map();
      for (const r of relations) {
        if (!relationTargets.has(r.to_type)) {
          const ents = unwrap(listEntitiesWithType(db))
            .filter((e) => e.et_type_name === r.to_type)
            .map((e) => ({ entity_id: e.ent_entity_id, name: e.ent_name }));
          relationTargets.set(r.to_type, ents);
        }
      }
      const parentOptions = {};
      for (const r of relations) parentOptions[`${r.from_type} -[${r.edge}]-> ${r.to_type}${r.required ? ' (required)' : ''}`] = relationTargets.get(r.to_type) ?? [];
      const rootOptions = {};
      {
        const seen = new Set();
        for (const r of relations) {
          if (seen.has(r.from_type)) continue;
          seen.add(r.from_type);
          const ents = unwrap(listEntitiesWithType(db))
            .filter((e) => e.et_type_name === r.from_type)
            .map((e) => ({ entity_id: e.ent_entity_id, name: e.ent_name }));
          rootOptions[r.from_type] = ents;
        }
      }

      const matched = histogram.entries.filter((e) => e.matched)
        .map((e) => ({ value: e.value, count: e.count, matched: e.matched }));

      const proposal = await proposeEntityCandidates({
        documents, histogram, entityTypes: types, typeRelations: relations, rootOptions, matched,
      });
      if (!proposal.success) return errorResult(`LLM proposal failed: ${proposal.error} (${proposal.code ?? 'unknown'})`);

      return { content: [{ type: 'text', text: JSON.stringify({
        documents: histogram.documents,
        entity_types: types,
        type_relations: relations,
        parent_options: parentOptions,
        root_options: rootOptions,
        matched,
        candidates_markdown: proposal.table,
        totalRows: histogram.totalRows,
        totalCandidates: histogram.totalCandidates,
      }, null, 2) }] };
    },
  );

  /* ── Discovery: entity histogram over document lines ───────── */

  server.registerTool(
    'entity_histogram',
    {
      description: 'COST 0 · local read · seconds-minutes on large docs. Discovery aid: value histogram across the LINES of one or more documents, each entry flagged with `matched` when it already exists as an entity name or alias. Never returns the full document text — token values with short context windows only. Use it to find candidate entities in documents before calling save_entity, in a human-in-the-loop discovery loop.',
      inputSchema: {
        document_ids: z.array(z.number().int().min(1)).min(1).describe('Document ids from list_documents'),
        mask_tags: z.boolean().optional().describe('Mask existing entity-tag spans before tokenizing (default false)'),
        min_support: z.number().int().min(1).optional().describe(`Min supporting lines (default ${DEFAULT_ENTITY_HISTOGRAM_KNOBS.minSupport})`),
        max_entries: z.number().int().min(1).max(2000).optional().describe('Max entries returned (default: uncapped — entries sorted by support, filter client-side)'),
        min_token_length: z.number().int().min(1).max(20).optional().describe(`Min token chars (default ${DEFAULT_ENTITY_HISTOGRAM_KNOBS.minTokenLength})`),
      },
    },
    async ({ document_ids, mask_tags, min_support, max_entries, min_token_length }) => {
      const documents = [];
      for (const id of document_ids) {
        const docResult = getDocument(db, id);
        const doc = docResult?.data ?? docResult;
        if (!doc || doc.doc_id === undefined || doc.doc_id === null) return errorResult(`Document ${id} not found`);
        documents.push({ docId: doc.doc_id, docName: doc.doc_filename || doc.doc_ext_id, content: doc.doc_content || '' });
      }
      const knobs = {};
      if (min_support !== undefined) knobs.minSupport = min_support;
      if (max_entries !== undefined) knobs.maxEntries = max_entries;
      if (min_token_length !== undefined) knobs.minTokenLength = min_token_length;
      const entities = unwrap(listEntitiesForDetection(db));
      const histogram = buildEntityHistogram(documents, entities, knobs, mask_tags === true);
      return { content: [{ type: 'text', text: JSON.stringify(histogram, null, 2) }] };
    },
  );

  /* ── Contexts ───────────────────────────────────────────── */

  server.registerTool(
    'list_contexts_manage',
    {
      description: 'COST 0 · local read · ms. List all contexts (id, description, generated_by, usage_count = documents referencing it, timestamps). System contexts (generated_by "system", derived from doc_source_type) are read-only: they cannot be updated or deleted. Use save/update/delete_context to manage user/import contexts and set_document_context to attach a context to documents.',
      inputSchema: {},
    },
    async () => {
      const result = listContexts(db, {});
      const rows = unwrap(result);
      const counts = rows.length > 0 ? unwrap(getContextUsageCounts(db, rows.map((c) => c.ctxt_id))) : new Map();
      const contexts = rows.map((c) => toApiContext({ ...c, usage_count: counts.get(c.ctxt_id) || 0 }));
      return { content: [{ type: 'text', text: JSON.stringify({ count: contexts.length, contexts }, null, 2) }] };
    },
  );

  server.registerTool(
    'save_context',
    {
      description: 'COST 0 · local write · ms. Create a context (a label grouping documents, e.g. a project or domain). description is required. generated_by is "user" (default) or "import" — "system" is reserved and rejected. Attach the new context to documents via set_document_context.',
      inputSchema: {
        description: z.string().min(1).describe('Context description (unique label)'),
        generated_by: z.enum(['user', 'import']).optional().describe('Origin of the context (default "user")'),
      },
    },
    async (args) => {
      const result = createContext(db, {
        ctxt_desc: args.description,
        ctxt_generated_by: args.generated_by ?? 'user',
      });
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ id: result.data }) }] };
    },
  );

  server.registerTool(
    'update_context',
    {
      description: 'COST 0 · local write · ms. Patch a context by numeric id (description only). System contexts are rejected.',
      inputSchema: {
        id: z.number().int().describe('Context id (from list_contexts_manage)'),
        description: z.string().min(1).describe('New context description'),
      },
    },
    async ({ id, description }) => {
      const existing = getContext(db, id);
      if (!existing.success || !existing.data) return errorResult('Context not found');
      if (existing.data.ctxt_generated_by === 'system') return errorResult('System contexts are read-only');
      const result = updateContext(db, id, { ctxt_desc: description });
      if (!result.success) return errorResult(result.error || 'Context not found');
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'delete_context',
    {
      description: 'COST 0 · local write · ms. Delete a context by numeric id. Documents referencing it keep their rows (the FK is ON DELETE SET NULL, so they become context-less). System contexts are rejected.',
      inputSchema: { id: z.number().int().describe('Context id') },
    },
    async ({ id }) => {
      const existing = getContext(db, id);
      if (!existing.success || !existing.data) return errorResult('Context not found');
      if (existing.data.ctxt_generated_by === 'system') return errorResult('System contexts are read-only');
      const result = deleteContext(db, id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ success: true }) }] };
    },
  );

  server.registerTool(
    'set_document_context',
    {
      description: 'COST 0 · local write · ms. Attach a context to one or more documents (sets documents.ctxt_id — the user context, separate from the system context derived from doc_source_type). Pass context_id null with document_ids to detach (clear) the context from those documents. Returns how many documents were updated.',
      inputSchema: {
        document_ids: z.array(z.number().int().min(1)).min(1).describe('Document ids (from list_documents)'),
        context_id: z.number().int().nullish().describe('Context id to attach (from list_contexts_manage); null clears the context'),
      },
    },
    async ({ document_ids, context_id }) => {
      if (context_id != null) {
        const existing = getContext(db, context_id);
        if (!existing.success || !existing.data) return errorResult(`Context ${context_id} not found`);
      }
      const result = batchUpdateDocumentContext(db, document_ids, context_id ?? null);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify(result.data) }] };
    },
  );

  /* ── Change history: list + undo ─────────────────────────────── */

  server.registerTool(
    'list_changes',
    {
      description: 'COST 0 · local read. List rows from the append-only change_log (newest first): table, row id, op (insert/update/delete/undo), before/after JSON, actor (ui|mcp|sync|system), actorRef (joins to mcp_tool_calls.mtc_id for mcp), batch, undoneBy. Filter by table/rowId/actor/batch.',
      inputSchema: {
        limit: z.number().int().min(1).max(500).optional().describe('Max rows (default 100)'),
        table: z.string().optional().describe('Filter by source table (entities, views, view_groups, entity_relations)'),
        rowId: z.string().optional().describe('Filter by row id'),
        actor: z.enum(['ui', 'mcp', 'sync', 'system']).optional().describe('Filter by actor'),
        batch: z.string().optional().describe('Filter by batch id (multi-row ops)'),
      },
    },
    async ({ limit, table, rowId, actor, batch }) => {
      const result = listChanges(db, { limit, table, rowId, actor, batch });
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify({ count: result.data.length, changes: result.data }, null, 2) }] };
    },
  );

  server.registerTool(
    'undo_change',
    {
      description: 'COST 1 · local write. Undo one change_log row: restores the before-image (deletes the row for an insert, re-inserts for a delete, reverts fields for an update), appends an op=undo row, and marks the original undone. The log is never rewritten. Refuses already-undone rows.',
      inputSchema: {
        change_id: z.number().int().min(1).describe('change_log id to undo (from list_changes)'),
      },
    },
    async ({ change_id }) => {
      const result = undoChange(db, change_id);
      if (!result.success) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify(result.data, null, 2) }] };
    },
  );

  /* ── Entity refactor (remove / replace) ───────────────────── */

  server.registerTool(
    'entity_refactor_preview',
    {
      description: 'COST 0 · local read. Impact analysis for removing or replacing one or more entities: which documents, mental models, and relations reference them, with matched texts and per-row source entity ids. STEP 1 of the refactor loop — call this before entity_refactor_remove / entity_refactor_replace, keep the affected document_ids, then after the write call entity_tag_scan on those ids to validate.',
      inputSchema: {
        source_ids: z.array(z.string().min(1)).describe('Entity ids to refactor, e.g. ["a-svc:SVC-256"] (type:id) or bare ["SVC-256"]'),
      },
    },
    async ({ source_ids }) => {
      const impact = getEntityRefactorImpact(db, source_ids);
      return { content: [{ type: 'text', text: JSON.stringify(impact, null, 2) }] };
    },
  );

  server.registerTool(
    'entity_refactor_remove',
    {
      description: 'COST 2 · local write. Remove entity tags for the given source ids from all documents (matched text is kept as plain text), swap document_tags junction rows, optionally delete the entities from the catalog. Returns a per-document report (updated/failed rows, per-entity counts, junctions removed, deleted entities). WORKFLOW: call entity_refactor_preview first, then this tool, then entity_tag_scan over the affected document_ids to confirm sources now show tagMatches 0.',
      inputSchema: {
        source_ids: z.array(z.string().min(1)).describe('Entity ids whose tags should be stripped, e.g. ["a-svc:SVC-256"]'),
        delete_entities: z.boolean().optional().describe('Also delete the source entities from the catalog (default false)'),
        confirm_models: z.boolean().optional().describe('Required true when affected mental models exist; aborts with MODEL_IMPACT instead of touching them (default false)'),
      },
    },
    async ({ source_ids, delete_entities, confirm_models }) => {
      const impact = getEntityRefactorImpact(db, source_ids);
      if (impact.models.length > 0 && confirm_models !== true) {
        return errorResult(`MODEL_IMPACT: ${impact.models.length} mental model(s) reference these entities; re-run with confirm_models=true`);
      }
      const result = removeEntitiesFromDocuments(db, source_ids, { deleteEntities: delete_entities === true });
      if (result.error) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    'entity_refactor_replace',
    {
      description: 'COST 2 · local write. Collapse one or more source entities into a target: rewrites their tags in all documents to point at the target (matched text preserved), swaps document_tags junction rows, and optionally harvests the sources\' names/aliases/matched texts into the target\'s alias list so future scans re-detect them. Returns per-document report, coverage warnings, harvested aliases, junction counts. WORKFLOW: entity_refactor_preview → this tool → entity_tag_scan over the affected document_ids to confirm sources show tagMatches 0 and the target shows its new tag count.',
      inputSchema: {
        source_ids: z.array(z.string().min(1)).describe('Entity ids to collapse, e.g. ["a-svc:SVC-256", "a-svc:SVC-257"]'),
        target_entity_id: z.string().min(1).describe('Target entity id to rewrite tags to (bare id or type:id)'),
        harvest_aliases: z.boolean().optional().describe('Add source names/aliases/matched texts to the target alias list (default false)'),
      },
    },
    async ({ source_ids, target_entity_id, harvest_aliases }) => {
      const result = replaceEntities(db, source_ids, target_entity_id, { harvestAliases: harvest_aliases === true });
      if (result.error) return errorResult(result.error);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    'entity_tag_scan',
    {
      description: 'COST 0 · local read · seconds on large docs. STEP 3 of the refactor loop: validates entity-tag changes after entity_refactor_remove/replace. Scans document content with the full entity catalog (name + entity_id + aliases) and returns per-entity match counts, distinguishing existing tag matches (tagMatches, fromTag) from raw-text matches (textMatches). Run over the affected document_ids from entity_refactor_preview — removed sources should drop to tagMatches 0 (textMatches may remain if harvest_aliases kept them), and a replace target should show its new tagMatches. Returns counts only, never document text.',
      inputSchema: {
        document_ids: z.array(z.number().int().min(1)).min(1).describe('Document ids (from list_documents or a refactor report)'),
        entity_ids: z.array(z.string().min(1)).optional().describe('Restrict the report to these entity ids (bare or type:id); omit for all matched entities'),
      },
    },
    async ({ document_ids, entity_ids }) => {
      const catalog = unwrap(listEntitiesForDetection(db)).map((e) => ({
        id: e.ent_id, entity_id: e.ent_entity_id, name: e.ent_name,
        type_name: e.et_type_name, aliases: e.aliases || [],
      }));
      const filter = entity_ids ? new Set(entity_ids) : null;
      const perDoc = [];
      for (const id of document_ids) {
        const docResult = getDocument(db, id);
        const doc = docResult?.data ?? docResult;
        if (!doc || doc.doc_id === undefined || doc.doc_id === null) return errorResult(`Document ${id} not found`);
        const matches = scanForEntityMatches(catalog, doc.doc_content || '');
        const byEntity = new Map();
        for (const m of matches) {
          const key = m.type_name ? `${m.type_name}:${m.entity_id}` : m.entity_id;
          if (filter && !filter.has(key) && !filter.has(m.entity_id)) continue;
          const g = byEntity.get(key) || { entity_id: key, name: m.name, tagMatches: 0, textMatches: 0, sampleTexts: [] };
          if (m.fromTag) g.tagMatches++; else g.textMatches++;
          if (g.sampleTexts.length < 5) g.sampleTexts.push(m.matchedText);
          byEntity.set(key, g);
        }
        perDoc.push({
          doc_id: doc.doc_id, name: doc.doc_filename || doc.doc_ext_id,
          totalMatches: matches.length,
          entities: [...byEntity.values()].sort((a, b) => (b.tagMatches + b.textMatches) - (a.tagMatches + a.textMatches)),
        });
      }
      return { content: [{ type: 'text', text: JSON.stringify({ documents: perDoc }, null, 2) }] };
    },
  );
}

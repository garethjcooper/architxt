/**
 * Mental model discovery service.
 *
 * Looks up role-classified mental models in the local (bank-agnostic) DB,
 * derives template instances for the requested entities, queries Hindsight for
 * each candidate ext_id, and merges/compiles found content per role.
 *
 * Contract:
 *   Input:  { db, serverId, bankId, entities: string[], roles: string[] }
 *   Output: { success, roles: { [role]: RoleResult }, error?, code? }
 *
 *   RoleResult:
 *   {
 *     candidates: Candidate[],
 *     found_count: number,
 *     missing_count: number,
 *     result?: { graph?: { nodes, edges }, narrative?: string },
 *   }
 */

import { listMentalModels as listLocalMentalModels, deriveMentalModels } from '../../db/crud/mental-models.js';
import { listEdges } from '../../db/crud/contextual-graph.js';
import { getMentalModel as getHindsightMentalModel } from '../hindsight/mental-models.js';
import { modelMatchesEntities } from '../../prompts/graph-parser.js';
import { createLogger } from '../../utils/logger.js';
import { substituteTemplateFields } from '../contextual-graph/template-models.js';

const logger = createLogger('research-mental-model-discovery');

const DEFAULT_TIMEOUT_MS = 15000;

function normalizeDbBool(value) {
  return value === true || value === 'true';
}

function normalizeLocalModel(dbRow) {
  if (!dbRow) return null;
  const entities = Array.isArray(dbRow.mm_entities)
    ? dbRow.mm_entities.map((e) => ({
        id: e.id ?? e.ent_id,
        name: e.name ?? e.ent_name,
        entity_id: e.entity_id ?? e.ent_entity_id,
        type_name: e.type_name ?? e.et_type_name ?? null,
        overrides: e.overrides,
      }))
    : [];

  return {
    id: dbRow.mm_id,
    ext_id: dbRow.mm_ext_id,
    name: dbRow.mm_name,
    source_query: dbRow.mm_source_query,
    derivation_scope: dbRow.mm_derivation_scope || 'none',
    returns: dbRow.mm_returns,
    concatenation: dbRow.mm_concatenation,
    is_template: normalizeDbBool(dbRow.mm_is_template),
    entities,
    tags: dbRow.mm_tags || [],
    refresh_mode: dbRow.mm_refresh_mode,
    max_tokens: dbRow.mm_max_tokens,
    exclude_all_mental_models: dbRow.mm_exclude_all_mental_models,
    exclude_mental_model_list: dbRow.mm_exclude_mental_model_list,
  };
}

function stripTypePrefix(value) {
  if (typeof value !== 'string') return value;
  const colonIdx = value.indexOf(':');
  return colonIdx > 0 ? value.slice(colonIdx + 1) : value;
}

/**
 * Build candidate mental models from local template / model rows.
 *
 * For system templates (sys_* roles):
 *   - Single-entity roles (entity-summary, entity-capabilities, discovery) substitute
 *     the full type-prefixed entity id (e.g. "a-com:COM-AAA") into placeholders.
 *   - Edge-context derives candidates from actual undirected graph edges between
 *     selected entities; it cannot be inferred from a single entity id.
 *
 * For normal templates: delegates to deriveMentalModels.
 */
function buildCandidatesForRole(localModels, entityIds, db, serverId, bankId) {
  const queryEntitySet = new Set(entityIds.map(stripTypePrefix));
  const hasEntityFilter = entityIds.length > 0;
  const candidates = [];

  for (const raw of localModels) {
    const model = normalizeLocalModel(raw);
    if (!model) continue;
    const isTemplate = model.is_template;
    const base = {
      id: model.id,
      ext_id: model.ext_id,
      name: model.name,
      template_ext_id: model.ext_id,
      returns: model.returns || 'json',
      concatenation: model.concatenation || 'merge',
      is_template: isTemplate,
      is_derived: false,
    };

    if (!isTemplate) {
      candidates.push(base);
      continue;
    }

    // Scoped templates expand graph-wide (add-context style) only when they
    // have no attachment rows; with attachments they derive per attachment
    // via the normal path below.
    const scope = model.derivation_scope || 'none';
    const hasAttachments = Array.isArray(model.entities) && model.entities.length > 0;
    if ((scope === 'node' || scope === 'edge') && !hasAttachments) {
      if (scope === 'edge') {
        // Edge-context requires actual graph edges between selected entities.
        if (!db || !serverId || !bankId) continue;
        const edgesResult = listEdges(db, serverId, bankId, { undirected: true, limit: 10000 });
        if (!edgesResult.success) continue;
        const edges = edgesResult.data || [];
        const selectedSet = new Set(entityIds);
        const seenPairs = new Set();
        for (const edge of edges) {
          const sourceId = edge.cge_source_id;
          const targetId = edge.cge_target_id;
          if (!selectedSet.has(sourceId) || !selectedSet.has(targetId)) continue;
          const pk = `${sourceId}|${targetId}`;
          if (seenPairs.has(pk)) continue;
          seenPairs.add(pk);

          const values = {
            '{source-id}': sourceId,
            '{source-name}': stripTypePrefix(sourceId),
            '{target-id}': targetId,
            '{target-name}': stripTypePrefix(targetId),
          };
          const extId = substituteTemplateFields(model.ext_id, values);
          const name = substituteTemplateFields(model.name, values);
          candidates.push({
            ...base,
            id: `${model.id}:${sourceId}|${targetId}`,
            ext_id: extId,
            name,
            is_derived: true,
            derived_entity_id: `${stripTypePrefix(sourceId)}|${stripTypePrefix(targetId)}`,
          });
        }
        continue;
      }

      // Single-entity scoped templates. Use the FULL type-prefixed id for
      // ext_id placeholders; bare id for display name fallback.
      for (const entityId of entityIds) {
        const bareId = stripTypePrefix(entityId);
        const values = {
          '{entity-id}': entityId,
          '{entity-name}': bareId,
          '{seed-id}': entityId,
          '{seed-name}': bareId,
        };
        const extId = substituteTemplateFields(model.ext_id, values);
        const name = substituteTemplateFields(model.name, values);
        candidates.push({
          ...base,
          id: `${model.id}:${bareId}`,
          ext_id: extId,
          name,
          is_derived: true,
          derived_entity_id: bareId,
        });
      }
      continue;
    }

    // Normal entity templates with mental_model_entities junction rows
    const derived = deriveMentalModels(model, {}, { includeSystemTemplates: false });
    for (const d of derived) {
      const derivedEntityId = stripTypePrefix(d.derived_entity?.entity_id);
      if (hasEntityFilter && !queryEntitySet.has(derivedEntityId)) {
        continue;
      }
      candidates.push({
        ...base,
        id: d.id,
        ext_id: d.ext_id,
        name: d.name,
        is_derived: true,
        derived_entity_id: derivedEntityId,
      });
    }
  }

  return candidates;
}

async function fetchCandidateContents(serverId, bankId, candidates, timeoutMs) {
  return Promise.all(
    candidates.map(async (candidate) => {
      const extId = candidate.ext_id;
      if (!extId) {
        return {
          ...candidate,
          found: false,
          error: 'Candidate has no ext_id',
        };
      }

      const result = await getHindsightMentalModel(serverId, bankId, extId, {
        detail: 'full',
        timeoutMs,
      });

      if (!result.success) {
        return {
          ...candidate,
          found: false,
          error: result.error,
        };
      }

      const mentalModel = result.mentalModel;
      if (!mentalModel) {
        return {
          ...candidate,
          found: false,
          error: 'Hindsight returned empty mental model',
        };
      }

      const structuredOutput = mentalModel.reflect_response?.structured_output;
      if (!structuredOutput || typeof structuredOutput !== 'object') {
        return {
          ...candidate,
          found: false,
          error: 'Hindsight mental model missing reflect_response.structured_output',
        };
      }

      return {
        ...candidate,
        found: true,
        content: structuredOutput,
      };
    })
  );
}

async function mergeRoleResult(candidates, entityIds) {
  const nodeById = new Map();
  const edgeKeys = new Set();
  const edges = [];
  const narratives = [];
  const errors = [];

  for (const candidate of candidates) {
    if (!candidate.found || !candidate.content) continue;
    if (!modelMatchesEntities({ content: candidate.content }, entityIds)) continue;

    const content = candidate.content;
    const rawNarratives = Array.isArray(content.narratives)
      ? content.narratives.filter((n) => n && typeof n === 'object' && !Array.isArray(n) && typeof n.narrative === 'string')
      : [];
    const legacyNarrative = typeof content.narrative === 'string' ? content.narrative : '';
    const roleNarratives = rawNarratives.length > 0
      ? rawNarratives.map((n) => ({
        narrative_name: typeof n.narrative_name === 'string' ? n.narrative_name : '',
        narrative: n.narrative,
        evidence: Array.isArray(n.evidence) ? n.evidence.filter((id) => typeof id === 'string') : [],
      }))
      : legacyNarrative ? [{ narrative_name: '', narrative: legacyNarrative, evidence: [] }] : [];
    let graph = { nodes: [], edges: [] };
    if (content.graph && typeof content.graph === 'object') {
      graph = {
        nodes: Array.isArray(content.graph.nodes) ? content.graph.nodes : [],
        edges: Array.isArray(content.graph.edges) ? content.graph.edges : [],
      };
    }

    for (const n of roleNarratives) {
      if (n.narrative) narratives.push(n);
    }

    if (graph.nodes.length > 0 || graph.edges.length > 0) {
      for (const n of graph.nodes) {
        if (!nodeById.has(n.id)) nodeById.set(n.id, n);
      }
      for (const e of graph.edges) {
        const key = `${e.from}|${e.to}|${e.label}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push(e);
      }
    }
  }

  const result = {};
  if (nodeById.size > 0 || edges.length > 0) {
    result.graph = { nodes: Array.from(nodeById.values()), edges };
  }
  if (narratives.length > 0) {
    result.narratives = narratives;
  }
  if (errors.length > 0) {
    result.errors = errors;
  }
  return result;
}

export async function discoverMentalModelsByRoles(db, serverId, bankId, options = {}) {
  if (!db) {
    return { success: false, error: 'db is required', code: 'MISSING_DB' };
  }
  if (!serverId) {
    return { success: false, error: 'server_id is required', code: 'MISSING_SERVER' };
  }
  if (!bankId) {
    return { success: false, error: 'bank_id is required', code: 'MISSING_BANK' };
  }

  const entityIds = Array.isArray(options.entities) ? options.entities : [];
  const templateExtIds = Array.isArray(options.roles) && options.roles.length > 0
    ? options.roles
    : ['entity-summary-{entity-id}'];
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_TIMEOUT_MS;

  const roleResults = {};

  for (const templateExtId of templateExtIds) {
    const localResult = await listLocalMentalModels(db, { templateExtId, limit: 1000 });
    if (!localResult.success) {
      logger.error('Failed to list local mental models', { templateExtId, error: localResult.error, code: localResult.code });
      return { success: false, error: localResult.error, code: localResult.code || 'DATABASE_ERROR' };
    }

    const candidates = buildCandidatesForRole(localResult.data || [], entityIds, db, serverId, bankId);
    const populated = await fetchCandidateContents(serverId, bankId, candidates, timeoutMs);

    const found = populated.filter((c) => c.found);
    const missing = populated.filter((c) => !c.found);

    logger.info('Discovered mental models for template', {
      serverId,
      bankId,
      templateExtId,
      entityCount: entityIds.length,
      candidateCount: populated.length,
      foundCount: found.length,
      missingCount: missing.length,
      candidateExtIds: populated.map((c) => ({ ext_id: c.ext_id, found: c.found, error: c.error })),
    });

    roleResults[templateExtId] = {
      candidates: populated,
      found_count: found.length,
      missing_count: missing.length,
      result: await mergeRoleResult(populated, entityIds),
    };
  }

  return {
    success: true,
    entities: entityIds,
    roles: roleResults,
  };
}

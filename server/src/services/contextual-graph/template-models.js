import { dbExec } from '../../utils/db-helpers.js';
import { stmt } from '../../cache.js';
import { getRoleScopeMap, isKnownTemplateRole } from '../../db/crud/template-roles.js';
import { parseFactTypes } from '../../db/crud/mental-models.js';

export const CONTEXTUAL_GRAPH_ROLES = {
  entitySummary: 'sys_entity_summary',
  entityCapabilities: 'sys_entity_capabilities',
  edge: 'sys_edge_context',
  discover: 'sys_discovery_context',
};

/**
 * Fetch a contextual-graph template by role.
 * Returns the normalized row with tags array, or null if not seeded.
 */
export function getContextualGraphTemplate(db, role) {
  return dbExec(() => {
    const row = db.prepare(`
      SELECT m.*,
        (SELECT json_group_array(t.tag_name)
         FROM mental_model_tags mmt
         JOIN tags t ON mmt.tag_id = t.tag_id
         WHERE mmt.mm_id = m.mm_id) AS tags
      FROM mental_models m
      WHERE m.mm_is_template = ? AND m.mm_template_role = ?
      LIMIT 1
    `).get('true', role);

    if (!row) return null;
    return normalizeTemplateRow(row);
  }, 'contextualGraph.template.get');
}

/**
 * Substitute placeholder tokens in a template string.
 * Throws if a placeholder is present but has no value provided.
 */
export function substituteTemplateFields(template, values) {
  if (typeof template !== 'string') return '';
  let text = template;
  for (const [key, val] of Object.entries(values)) {
    if (text.includes(key) && (val === undefined || val === null)) {
      throw new Error(`Missing template value for placeholder ${key}`);
    }
    text = text.replaceAll(key, String(val));
  }
  return text;
}

/**
 * Derive an entity-summary mental model spec from the system template + graph node.
 */
export async function deriveEntitySummaryModel(db, node) {
  const template = getContextualGraphTemplate(db, CONTEXTUAL_GRAPH_ROLES.entitySummary)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_ROLES.entitySummary}`);

  const values = {
    '{entity-id}': node.id,
    '{entity-name}': node.displayName || node.id,
    '{seed-id}': node.id,
    '{seed-name}': node.displayName || node.id,
  };

  return {
    role: template.role,
    scope: { node_id: node.id },
    ext_id: substituteTemplateFields(template.ext_id, values),
    name: substituteTemplateFields(template.name, values),
    source_query: substituteTemplateFields(template.source_query, values),
    max_tokens: template.max_tokens,
    budget: template.budget,
    fact_types: template.fact_types,
    refresh_mode: template.refresh_mode,
    refresh_after_consolidation: template.refresh_after_consolidation,
    exclude_all_mental_models: template.exclude_all_mental_models,
    exclude_mental_model_list: template.exclude_mental_model_list,
    tags_match_mode: template.tags_match_mode,
  };
}

/**
 * Derive an entity-capabilities mental model spec from a node.
 */
export async function deriveEntityCapabilitiesModel(db, node) {
  const template = getContextualGraphTemplate(db, CONTEXTUAL_GRAPH_ROLES.entityCapabilities)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_ROLES.entityCapabilities}`);

  const values = {
    '{entity-id}': node.id,
    '{entity-name}': node.displayName || node.id,
    '{seed-id}': node.id,
    '{seed-name}': node.displayName || node.id,
  };

  return {
    role: template.role,
    scope: { node_id: node.id },
    ext_id: substituteTemplateFields(template.ext_id, values),
    name: substituteTemplateFields(template.name, values),
    source_query: substituteTemplateFields(template.source_query, values),
    max_tokens: template.max_tokens,
    budget: template.budget,
    fact_types: template.fact_types,
    refresh_mode: template.refresh_mode,
    refresh_after_consolidation: template.refresh_after_consolidation,
    exclude_all_mental_models: template.exclude_all_mental_models,
    exclude_mental_model_list: template.exclude_mental_model_list,
    tags_match_mode: template.tags_match_mode,
  };
}

/**
 * Derive an edge-ctx mental model spec from the system template + graph edge.
 */
export async function deriveEdgeContextModel(db, sourceNode, targetNode) {
  const template = getContextualGraphTemplate(db, CONTEXTUAL_GRAPH_ROLES.edge)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_ROLES.edge}`);

  const values = {
    '{source-id}': sourceNode.id,
    '{source-name}': sourceNode.displayName || sourceNode.id,
    '{target-id}': targetNode.id,
    '{target-name}': targetNode.displayName || targetNode.id,
  };

  return {
    role: template.role,
    scope: { source_id: sourceNode.id, target_id: targetNode.id },
    ext_id: substituteTemplateFields(template.ext_id, values),
    name: substituteTemplateFields(template.name, values),
    source_query: substituteTemplateFields(template.source_query, values),
    max_tokens: template.max_tokens,
    budget: template.budget,
    fact_types: template.fact_types,
    refresh_mode: template.refresh_mode,
    refresh_after_consolidation: template.refresh_after_consolidation,
    exclude_all_mental_models: template.exclude_all_mental_models,
    exclude_mental_model_list: template.exclude_mental_model_list,
    tags_match_mode: template.tags_match_mode,
  };
}

/**
 * Derive a discover-ctx mental model spec from the system template + seed node.
 */
export async function deriveDiscoverContextModel(db, seedNode, neighbors = []) {
  const template = getContextualGraphTemplate(db, CONTEXTUAL_GRAPH_ROLES.discover)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_ROLES.discover}`);

  const values = {
    '{entity-id}': seedNode.id,
    '{seed-id}': seedNode.id,
    '{seed-name}': seedNode.displayName || seedNode.id,
    '{entity-name}': seedNode.displayName || seedNode.id,
  };

  return {
    role: template.role,
    scope: { seed_id: seedNode.id },
    ext_id: substituteTemplateFields(template.ext_id, values),
    name: substituteTemplateFields(template.name, values),
    source_query: substituteTemplateFields(template.source_query, values),
    max_tokens: template.max_tokens,
    budget: template.budget,
    fact_types: template.fact_types,
    refresh_mode: template.refresh_mode,
    refresh_after_consolidation: template.refresh_after_consolidation,
    exclude_all_mental_models: template.exclude_all_mental_models,
    exclude_mental_model_list: template.exclude_mental_model_list,
    tags_match_mode: template.tags_match_mode,
    // Pass neighbors to the deploy layer so it can include them in the prompt topic.
    neighbor_ids: neighbors.map((n) => (typeof n === 'string' ? n : n.id)),
  };
}


/**
 * Derive a contextual mental-model spec for any configured role.
 *
 * @param {Object} db
 * @param {string} role - template role id
 * @param {'node'|'edge'|'seed'} scopeType
 * @param {Record<string, string>} values - placeholder substitutions
 * @returns {Object} spec compatible with deployMentalModelBatch
 */
export async function deriveContextualModelSpec(db, role, scopeType, values) {
  const template = getContextualGraphTemplate(db, role)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${role}`);

  const scope =
    scopeType === 'edge'
      ? { source_id: values['{source-id}'], target_id: values['{target-id}'] }
      : scopeType === 'seed'
        ? { seed_id: values['{seed-id}'] }
        : { node_id: values['{node-id}'] };

  return {
    role: template.role,
    scope,
    ext_id: substituteTemplateFields(template.ext_id, values),
    name: substituteTemplateFields(template.name, values),
    source_query: substituteTemplateFields(template.source_query, values),
    max_tokens: template.max_tokens,
    budget: template.budget,
    fact_types: template.fact_types,
    refresh_mode: template.refresh_mode,
    refresh_after_consolidation: template.refresh_after_consolidation,
    exclude_all_mental_models: template.exclude_all_mental_models,
    exclude_mental_model_list: template.exclude_mental_model_list,
    tags_match_mode: template.tags_match_mode,
    neighbor_ids: scopeType === 'seed' ? (values.neighbor_ids || []).map((n) => (typeof n === 'string' ? n : n.id)) : undefined,
  };
}

export const SCOPE_VALUES = {
  node: (target) => ({
    '{entity-id}': target.id,
    '{node-id}': target.id,
    '{entity-name}': target.displayName || target.id,
    '{node-name}': target.displayName || target.id,
    '{seed-id}': target.id,
    '{seed-name}': target.displayName || target.id,
  }),
  edge: (sourceNode, targetNode) => ({
    '{source-id}': sourceNode.id,
    '{source-name}': sourceNode.displayName || sourceNode.id,
    '{target-id}': targetNode.id,
    '{target-name}': targetNode.displayName || targetNode.id,
  }),
  seed: (seedNode, neighborIds = []) => ({
    '{entity-id}': seedNode.id,
    '{node-id}': seedNode.id,
    '{entity-name}': seedNode.displayName || seedNode.id,
    '{node-name}': seedNode.displayName || seedNode.id,
    '{seed-id}': seedNode.id,
    '{seed-name}': seedNode.displayName || seedNode.id,
    neighbor_ids: neighborIds,
  }),
};

function normalizeTemplateRow(row) {
  return {
    id: row.mm_id,
    ext_id: row.mm_ext_id,
    name: row.mm_name,
    source_query: row.mm_source_query,
    role: row.mm_template_role,
    is_template: row.mm_is_template === 'true',
    max_tokens: row.mm_max_tokens,
    budget: row.mm_budget,
    fact_types: parseFactTypes(row.mm_fact_types),
    refresh_mode: row.mm_refresh_mode,
    refresh_after_consolidation: row.mm_refresh_after_consolidation === 'true',
    exclude_all_mental_models: row.mm_exclude_all_mental_models === 'true',
    exclude_mental_model_list: row.mm_exclude_mental_model_list,
    tags_match_mode: row.mm_tags_match_mode,
    tags: parseJsonArray(row.tags),
  };
}

function parseJsonArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

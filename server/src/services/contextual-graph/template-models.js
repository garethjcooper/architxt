import { dbExec } from '../../utils/db-helpers.js';
import { parseFactTypes } from '../../db/crud/mental-models.js';

/**
 * Canonical ext_ids of the seeded system contextual-graph templates
 * (mirrors CONTEXTUAL_GRAPH_TEMPLATES in db/ensure-schema.js).
 */
export const CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS = {
  entitySummary: 'entity-summary-{entity-id}',
  entityCapabilities: 'entity-capabilities-{entity-id}',
  edge: 'edge-ctx-{source-id}|{target-id}',
};

/**
 * Escape a string for safe embedding in a RegExp.
 */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True if `extId` is a derived instance of template ext_id `templateExtId`.
 *
 * A template ext_id contains `{placeholder}` tokens (e.g.
 * `edge-ctx-{source-id}|{target-id}` or `{entity-id}-Billing-Issues`); a
 * derived instance replaces every placeholder with a value. Matching is done
 * by turning the template into a regex where each placeholder becomes `.+?`
 * and everything else is literal, anchored at both ends. This works no matter
 * where in the id the placeholders sit — including at the very start, where
 * the old `split('-{')[0] + '-'` prefix hack produced a broken `'-'` prefix.
 */
export function templateExtIdMatches(templateExtId, extId) {
  if (typeof templateExtId !== 'string' || typeof extId !== 'string') return false;
  if (templateExtId === extId) return true;
  if (!templateExtId.includes('{')) return false;
  const pattern = templateExtId
    .split(/(\{[^}]*\})/)
    .map((part) => (part.startsWith('{') && part.endsWith('}') ? '(.+?)' : escapeRegExp(part)))
    .join('');
  return new RegExp(`^${pattern}$`).test(extId);
}

/**
 * Fetch a template mental model by ext_id.
 * Returns the normalized row with tags array, or null if not seeded.
 */
export function getTemplateByExtId(db, extId) {
  return dbExec(() => {
    const row = db.prepare(`
      SELECT m.*,
        (SELECT json_group_array(t.tag_name)
         FROM mental_model_tags mmt
         JOIN tags t ON mmt.tag_id = t.tag_id
         WHERE mmt.mm_id = m.mm_id) AS tags
      FROM mental_models m
      WHERE m.mm_is_template = ? AND m.mm_ext_id = ?
      LIMIT 1
    `).get('true', extId);

    if (!row) return null;
    return normalizeTemplateRow(row);
  }, 'contextualGraph.template.getByExtId');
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

function nodeValues(node) {
  return {
    '{entity-id}': node.id,
    '{entity-name}': node.displayName || node.id,
    '{node-id}': node.id,
    '{node-name}': node.displayName || node.id,
    '{seed-id}': node.id,
    '{seed-name}': node.displayName || node.id,
  };
}

/**
 * Derive an entity-summary mental model spec from the system template + graph node.
 */
export async function deriveEntitySummaryModel(db, node) {
  const template = getTemplateByExtId(db, CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS.entitySummary)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS.entitySummary}`);

  const values = nodeValues(node);

  return {
    model_ext_id: template.ext_id,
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
  const template = getTemplateByExtId(db, CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS.entityCapabilities)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS.entityCapabilities}`);

  const values = nodeValues(node);

  return {
    model_ext_id: template.ext_id,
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
 * Derive an edge-context mental model spec from a grounded edge pair.
 */
export async function deriveEdgeContextModel(db, sourceNode, targetNode) {
  const template = getTemplateByExtId(db, CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS.edge)?.data;
  if (!template) throw new Error(`Missing contextual graph template: ${CONTEXTUAL_GRAPH_TEMPLATE_EXT_IDS.edge}`);

  const values = SCOPE_VALUES.edge(sourceNode, targetNode);

  return {
    model_ext_id: template.ext_id,
    scope: {
      source_id: sourceNode.id,
      target_id: targetNode.id,
    },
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
 * Derive a contextual mental-model spec for any template model.
 *
 * @param {Object} db
 * @param {Object} template - mental model row (uses mm_ext_id / mm_derivation_scope)
 * @param {'node'|'edge'|'seed'} scopeType
 * @param {Record<string, string>} values - placeholder substitutions
 * @returns {Object} spec compatible with deployMentalModelBatch
 */
export async function deriveContextualModelSpec(db, template, scopeType, values) {
  const scope =
    scopeType === 'edge'
      ? { source_id: values['{source-id}'], target_id: values['{target-id}'] }
      : scopeType === 'seed'
        ? { seed_id: values['{seed-id}'] }
        : { node_id: values['{node-id}'] };

  // Template rows arrive from two loaders with different tag shapes:
  // getTemplateByExtId/normalizeTemplateRow expose `tags` (string[]), while
  // listMentalModels/getMentalModelRowByExtId expose `mm_tags` (object[]) or
  // `mm_tag_names` (string[]). Resolve whatever is present.
  const templateTags = Array.isArray(template.tags)
    ? template.tags
    : Array.isArray(template.mm_tag_names)
      ? template.mm_tag_names
      : Array.isArray(template.mm_tags)
        ? template.mm_tags.map((t) => (typeof t === 'string' ? t : t.tag_name ?? t.name)).filter(Boolean)
        : [];

  return {
    model_ext_id: template.mm_ext_id,
    scope,
    scopeType,
    ext_id: substituteTemplateFields(template.mm_ext_id, values),
    name: substituteTemplateFields(template.mm_name, values),
    source_query: substituteTemplateFields(template.mm_source_query, values),
    max_tokens: template.mm_max_tokens,
    budget: template.mm_budget,
    fact_types: parseFactTypes(template.mm_fact_types),
    refresh_mode: template.mm_refresh_mode,
    refresh_after_consolidation: template.mm_refresh_after_consolidation === 'true',
    exclude_all_mental_models: template.mm_exclude_all_mental_models === 'true',
    exclude_mental_model_list: template.mm_exclude_mental_model_list,
    tags_match_mode: template.mm_tags_match_mode,
    tags: templateTags,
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
    derivation_scope: row.mm_derivation_scope || 'none',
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

import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { fromJson, requireInt, requireString, dbExec } from '../../utils/db-helpers.js';
import { getOrCreateTagByName } from './tags.js';
import { createLogger } from '../../utils/logger.js';
import { composeMentalModelPrompt } from '../../prompts/template-service.js';
import { validateRoleBasedTemplate } from '../../services/contextual-graph/template-validation.js';
import { getRoleScopeMap, isContextualGraphRole } from './template-roles.js';

const logger = createLogger('mental-models-crud');

const TABLE = 'mental_models';
const PK = 'mm_id';
const JSON_FIELDS = [];

const base = createBaseCrud(TABLE, PK, JSON_FIELDS, { pkType: 'integer' });

export const getMentalModel = base.get;

/** Roles owned by the system. User actions must not mutate these rows. */
export const SYSTEM_TEMPLATE_ROLES = new Set([
  'sys_entity_summary',
  'sys_entity_capabilities',
  'sys_edge_context',
  'sys_discovery_context',
]);

/** Returns values used by contextual-graph system templates. */
export const CONTEXTUAL_RETURNS = new Set(['sys_patch']);

export function isSystemTemplateRole(role) {
  return SYSTEM_TEMPLATE_ROLES.has(role);
}

/** Returns true if the role is in template_roles (system or user). */
export function isTemplateRole(db, role) {
  if (!role) return false;
  return isKnownTemplateRole(db, role);
}

/** Read the template role and external id for a mental model directly from the current DB. */
function getMentalModelTemplateIdentity(db, id) {
  const row = db.prepare(`SELECT mm_template_role, mm_ext_id FROM ${TABLE} WHERE ${PK} = ?`).get(requireInt(PK, id));
  return row ? { role: row.mm_template_role, extId: row.mm_ext_id } : null;
}

/** Read the template role for a mental model directly from the current DB. */
function getMentalModelTemplateRole(db, id) {
  const identity = getMentalModelTemplateIdentity(db, id);
  return identity ? identity.role : null;
}

/** Reusable guard result for system-template mutations. */
function systemTemplateGuard(role, action) {
  if (!isSystemTemplateRole(role)) return { blocked: false };
  return {
    blocked: true,
    error: `System template cannot be ${action}.`,
    code: 'SYSTEM_TEMPLATE_IMMUTABLE',
  };
}

/** Returns true if the role is a built-in role that should be protected in admin. */
export function isBuiltInTemplateRole(role) {
  return role === 'user_entity_derived' || isSystemTemplateRole(role);
}

/** Reusable guard result for built-in template-role mutations. */
function builtInTemplateRoleGuard(role, action) {
  if (!isBuiltInTemplateRole(role)) return { blocked: false };
  return {
    blocked: true,
    error: `Built-in template role cannot be ${action}.`,
    code: 'BUILT_IN_TEMPLATE_ROLE_IMMUTABLE',
  };
}

export function getMentalModelSystemTemplateGuard(db, id, action) {
  const role = getMentalModelTemplateRole(db, id);
  return systemTemplateGuard(role, action);
}

/** Guard entity mutations on any contextual-graph template role. */
function contextualGraphEntityGuard(role) {
  if (!role || !isContextualGraphRole(role)) return { blocked: false };
  return {
    blocked: true,
    error: 'Contextual graph template roles cannot have attached entities.',
    code: 'CONTEXTUAL_TEMPLATE_NO_ENTITIES',
  };
}

function getMentalModelContextualGraphEntityGuard(db, id) {
  const role = getMentalModelTemplateRole(db, id);
  return contextualGraphEntityGuard(role);
}

export const deleteMentalModel = (db, id) => dbExec(() => {
  const guard = getMentalModelSystemTemplateGuard(db, id, 'deleted');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  return base.del(db, id);
}, 'mentalModels.delete');

/** Placeholders supported in template fields (ext_id, name, source_query). */
const ENTITY_NAME_PLACEHOLDER = '{entity-name}';
const ENTITY_ID_PLACEHOLDER = '{entity-id}';
const ENTITY_TYPE_PLACEHOLDER = '{entity-type}';
const ENTITY_DESCRIPTION_PLACEHOLDER = '{entity-description}';
const ENTITY_ALIASES_PLACEHOLDER = '{entity-aliases}';
const BANK_ID_PLACEHOLDER = '{bank-id}';
const SERVER_ID_PLACEHOLDER = '{server-id}';
const NOW_PLACEHOLDER = '{now}';
const DATE_PLACEHOLDER = '{date}';

/** Contextual-graph placeholders that can also satisfy template eligibility. */
const CONTEXTUAL_PLACEHOLDERS = [
  '{node-id}',
  '{node-name}',
  '{source-id}',
  '{source-name}',
  '{target-id}',
  '{target-name}',
  '{seed-id}',
  '{seed-name}',
  '{batch}',
];

const PLACEHOLDER_PATTERN = new RegExp(
  [
    ENTITY_NAME_PLACEHOLDER,
    ENTITY_ID_PLACEHOLDER,
    ENTITY_TYPE_PLACEHOLDER,
    ENTITY_DESCRIPTION_PLACEHOLDER,
    ENTITY_ALIASES_PLACEHOLDER,
    BANK_ID_PLACEHOLDER,
    SERVER_ID_PLACEHOLDER,
    NOW_PLACEHOLDER,
    DATE_PLACEHOLDER,
    ...CONTEXTUAL_PLACEHOLDERS,
  ]
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$\u0026'))
    .join('|'),
  'g'
);

const VALID_REFRESH_MODES = new Set(['full', 'delta']);
const VALID_TAGS_MATCH_MODES = new Set(['all_strict', 'any_strict', 'all', 'any', 'exact']);
const VALID_BUDGETS = new Set(['low', 'mid', 'high']);
export const VALID_FACT_TYPES = new Set(['world', 'experience', 'observation']);
export const DEFAULT_BUDGET = 'mid';
export const VALID_RETURNS = new Set(['generic']);
export const VALID_CONCATENATIONS = new Set(['merge', 'compile']);
export const STANDARD_DIMENSIONS = ['none', 'interface', 'summary', 'interface-found', 'capability', 'contextual-graph'];
const VALID_BOOLEAN_STRINGS = new Set(['true', 'false']);
const MIN_MAX_TOKENS = 256;
const MAX_MAX_TOKENS = 8192;
export const DEFAULT_MAX_TOKENS = 2048;
export const DEFAULT_REFRESH_MODE = 'full';
export const DEFAULT_TAGS_MATCH_MODE = 'all_strict';
export const DEFAULT_BOOL = 'false';

/**
 * Convert a boolean-like value to the DB text representation ('true' / 'false').
 * Throws if the value is not boolean-like.
 */
export function toDbBool(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (value === 1) return 'true';
    if (value === 0) return 'false';
  }
  if (typeof value === 'string') {
    const normalised = value.trim().toLowerCase();
    if (VALID_BOOLEAN_STRINGS.has(normalised)) return normalised;
  }
  if (value === null || value === undefined) {
    return null;
  }
  throw new Error(`Invalid boolean value: ${JSON.stringify(value)}`);
}

/**
 * Validate and normalise a refresh_mode value.
 * Returns 'full' or 'delta'; throws for invalid non-null values.
 */
export function normaliseRefreshMode(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!VALID_REFRESH_MODES.has(value)) {
    throw new Error(`Invalid refresh_mode: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Validate and normalise a tags_match_mode value.
 * Returns one of the valid modes; throws for invalid non-null values.
 */
export function normaliseTagsMatchMode(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!VALID_TAGS_MATCH_MODES.has(value)) {
    throw new Error(`Invalid tags_match_mode: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Validate and clamp max_tokens to the allowed range.
 * Returns an integer or null; throws for non-finite, out-of-range, or non-integer values.
 */
export function normaliseMaxTokens(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Invalid max_tokens: ${JSON.stringify(value)}`);
  const truncated = Math.trunc(n);
  if (truncated < MIN_MAX_TOKENS || truncated > MAX_MAX_TOKENS) {
    throw new Error(`max_tokens must be an integer between ${MIN_MAX_TOKENS} and ${MAX_MAX_TOKENS}`);
  }
  if (n !== truncated) {
    throw new Error(`max_tokens must be an integer`);
  }
  return truncated;
}

/**
 * Validate and normalise a budget value ('low' | 'mid' | 'high').
 * Returns the budget or null; throws for invalid non-null values.
 */
export function normaliseBudget(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!VALID_BUDGETS.has(value)) {
    throw new Error(`Invalid budget: ${JSON.stringify(value)} (expected low|mid|high)`);
  }
  return value;
}

/**
 * Validate and normalise a fact_types array. Only world/experience/observation
 * are accepted; returns the deduped array as a JSON string, an empty-string
 * JSON ('[]') for an empty array, or null for null/undefined.
 */
export function normaliseFactTypes(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) throw new Error(`Invalid fact_types: ${JSON.stringify(value)} (expected array)`);
  const seen = new Set();
  const out = [];
  for (const t of value) {
    if (!VALID_FACT_TYPES.has(t)) {
      throw new Error(`Invalid fact_type: ${JSON.stringify(t)} (expected world|experience|observation)`);
    }
    if (!seen.has(t)) { seen.add(t); out.push(t); }
  }
  return JSON.stringify(out);
}

/** Parse a stored mm_fact_types JSON column back to an array (or null). */
export function parseFactTypes(value) {
  if (value === null || value === undefined || value === '') return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function normaliseReturns(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!VALID_RETURNS.has(value)) {
    throw new Error(`Invalid returns: ${JSON.stringify(value)}`);
  }
  return value;
}

export function normaliseConcatenation(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!VALID_CONCATENATIONS.has(value)) {
    throw new Error(`Invalid concatenation: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Returns true if the given dimension is one of the standard dimensions.
 */
export function isStandardDimension(value) {
  if (typeof value !== 'string' || value === '') return false;
  return STANDARD_DIMENSIONS.includes(value);
}

/**
 * Substitute entity and runtime placeholders into a template string.
 *
 * @param {string} template
 * @param {Object} entity
 * @param {Object} [context]
 * @param {string} [context.bankId]
 * @param {number|string} [context.serverId]
 * @param {string|Date} [context.now] - defaults to current time
 */
export function substitutePlaceholders(template, entity, context = {}) {
  if (!template) return template;
  const now = context.now ? new Date(context.now) : new Date();
  const date = now.toISOString().slice(0, 10);
  const aliases = Array.isArray(entity.aliases)
    ? entity.aliases.join(', ')
    : typeof entity.aliases === 'string'
      ? entity.aliases
      : '';
  return template
    .replaceAll(ENTITY_NAME_PLACEHOLDER, entity.name ?? '')
    .replaceAll(ENTITY_ID_PLACEHOLDER, entity.entity_id ?? '')
    .replaceAll(ENTITY_TYPE_PLACEHOLDER, entity.type_name ?? '')
    .replaceAll(ENTITY_DESCRIPTION_PLACEHOLDER, entity.description ?? '')
    .replaceAll(ENTITY_ALIASES_PLACEHOLDER, aliases)
    .replaceAll(BANK_ID_PLACEHOLDER, context.bankId ?? '')
    .replaceAll(SERVER_ID_PLACEHOLDER, context.serverId != null ? String(context.serverId) : '')
    .replaceAll(NOW_PLACEHOLDER, now.toISOString())
    .replaceAll(DATE_PLACEHOLDER, date);
}

/**
 * Returns true if any template field contains a supported placeholder.
 */
export function hasEntityPlaceholders(mmName, mmExtId, mmSourceQuery) {
  const haystack = `${mmName ?? ''}${mmExtId ?? ''}${mmSourceQuery ?? ''}`;
  return PLACEHOLDER_PATTERN.test(haystack);
}

/**
 * Returns true if the external id contains a supported entity placeholder.
 * Templates require this because ext_id becomes read-only after creation.
 */
export function hasEntityPlaceholderInExtId(mmExtId) {
  return PLACEHOLDER_PATTERN.test(mmExtId ?? '');
}

/**
 * Validate that a model is eligible to act as an entity template.
 * Returns { valid: boolean, error: string?, code: string? } instead of throwing.
 */
export function validateEntityTemplateEligibility({
  mm_is_template,
  mm_name,
  mm_ext_id,
  mm_template_role,
  mm_source_query,
}) {
  if (mm_is_template !== 'true') {
    return { valid: true };
  }

  // System templates are pre-seeded and do not require user entity placeholders.
  if (isSystemTemplateRole(mm_template_role)) {
    return { valid: true };
  }

  // The default user entity role is a plain template; it only needs the
  // generic entity placeholders used during derivation, not the strict
  // contextual role format enforced by validateRoleBasedTemplate.
  if (isUnlimitedTemplateRole(mm_template_role)) {
    if (!mm_source_query || mm_source_query.trim() === '') {
      return {
        valid: false,
        error: 'Template mode requires a source_query.',
        code: 'VALIDATION_ERROR',
      };
    }
    return { valid: true };
  }

  if (!hasEntityPlaceholders(mm_name, mm_ext_id, '')) {
    return {
      valid: false,
      error: `Template mode requires a supported placeholder in Template Id (External ID) or Name. Supported: {entity-id}, {entity-name}, {entity-type}, {entity-description}, {entity-aliases}, {bank-id}, {server-id}, {now}, {date}, {node-id}, {node-name}, {source-id}, {source-name}, {target-id}, {target-name}, {seed-id}, {seed-name}, {batch}.`,
      code: 'VALIDATION_ERROR',
    };
  }

  return { valid: true };
}

/**
 * Validate that a role-based template conforms to the required format for its
 * derivation scope. Called after the generic placeholder check.
 *
 * @param {object} db
 * @param {object} params
 * @returns {{valid: boolean, error?: string, code?: string}}
 */
export function validateRoleBasedTemplateEligibility(db, { mm_template_role, mm_ext_id, mm_name, mm_source_query }) {
  if (!mm_template_role) return { valid: true };
  if (isSystemTemplateRole(mm_template_role)) return { valid: true };
  if (isUnlimitedTemplateRole(mm_template_role)) return { valid: true };

  const result = validateRoleBasedTemplate(db, {
    roleId: mm_template_role,
    extId: mm_ext_id,
    name: mm_name,
    sourceQuery: mm_source_query,
  });

  if (!result.valid) {
    return { valid: false, error: result.errors.join(' '), code: 'VALIDATION_ERROR' };
  }

  return { valid: true };
}

/**
 * Derive virtual mental models from a template model.
 * The template must be pre-loaded with tags and entities.
 *
 * @param {Object} template
 * @param {Object} [context]
 * @param {string} [context.bankId]
 * @param {number|string} [context.serverId]
 * @param {string|Date} [context.now]
 * @param {Object} [context.db] - optional database connection for role scope lookup
 */
export function deriveMentalModels(template, context = {}, { includeSystemTemplates = false } = {}) {
  const entities = template?.entities;
  if (template?.is_template !== true || !Array.isArray(entities) || entities.length === 0) {
    return [];
  }

  // System templates are normally derived by the contextual-graph service from
  // graph state, but the prebuilt research path needs per-entity derivation too.
  if (!includeSystemTemplates && isSystemTemplateRole(template.template_role)) {
    return [];
  }

  const effectiveRole = template.template_role || 'user_entity_derived';
  const scopeMap = getRoleScopeMap(context?.db);
  const scope = scopeMap.get(effectiveRole) || null;

  if (scope === 'edge') {
    // Edge role templates cannot derive per-entity instances from attached
    // entities. Derivation for edges is handled by the contextual graph.
    return [];
  }

  const baseModel = {
    id: template.id,
    ext_id: template.ext_id,
    name: template.name,
    source_query: template.source_query,
    refresh_after_consolidation: template.refresh_after_consolidation,
    refresh_mode: normaliseRefreshMode(template.refresh_mode),
    exclude_all_mental_models: template.exclude_all_mental_models,
    exclude_mental_model_list: template.exclude_mental_model_list,
    max_tokens: normaliseMaxTokens(template.max_tokens),
    budget: normaliseBudget(template.budget) ?? DEFAULT_BUDGET,
    fact_types: template.fact_types ?? ['observation'],
    tags_match_mode: normaliseTagsMatchMode(template.tags_match_mode),
    is_template: template.is_template,
    template_role: template.template_role || null,
    tags: template.tags || [],
    entities: entities,
    created_at: template.created_at,
    updated_at: template.updated_at,
  };

  return entities.map((entity) => {
    const overrides = entity.overrides || {};
    return {
      ...baseModel,
      id: `${template.id}:${entity.id}`,
      ext_id: substitutePlaceholders(template.ext_id, entity, context),
      name: substitutePlaceholders(template.name, entity, context),
      source_query: substitutePlaceholders(template.source_query, entity, context),
      refresh_mode: overrides.refresh_mode ?? normaliseRefreshMode(template.refresh_mode),
      refresh_after_consolidation: overrides.refresh_after_consolidation ?? template.refresh_after_consolidation,
      exclude_all_mental_models: overrides.exclude_all_mental_models ?? template.exclude_all_mental_models,
      max_tokens: overrides.max_tokens ?? normaliseMaxTokens(template.max_tokens),
      budget: normaliseBudget(template.budget) ?? DEFAULT_BUDGET,
      fact_types: template.fact_types ?? ['observation'],
      tags_match_mode: normaliseTagsMatchMode(template.tags_match_mode),
      derived_entity: entity,
      is_derived: true,
    };
  });
}

/**
 * Attach the fully composed prompt (fragments + runtime variables) to each
 * derived mental model row. The raw source_query is preserved so callers can
 * still compare it with Hindsight's stored source_query.
 */
export async function composeDerivedMentalModels(db, derivedRows) {
  if (!Array.isArray(derivedRows) || derivedRows.length === 0) {
    return [];
  }
  return Promise.all(
    derivedRows.map(async (row) => {
      try {
        const composedQuery = await composeMentalModelPrompt(db, 'generic', row.source_query);
        return { ...row, composed_query: composedQuery };
      } catch (err) {
        logger.warn('Failed to compose derived mental model prompt', {
          derivedId: row.id,
          error: err.message,
        });
        return { ...row, composed_query: null, compose_error: err.message };
      }
    })
  );
}

const TAGS_SQL = `
  (SELECT json_group_array(json_object('id', t.tag_id, 'name', t.tag_name, 'generated_by', t.tag_generated_by))
   FROM mental_model_tags mmt
   JOIN tags t ON mmt.tag_id = t.tag_id
   WHERE mmt.mm_id = m.${PK})`;

/**
 * Return the tag list as a simple JSON array of tag names. Used by the
 * Hindsight diff path to avoid unnecessary object shape translation in SQL.
 */
const TAG_NAMES_SQL = `
  (SELECT json_group_array(t.tag_name)
   FROM mental_model_tags mmt
   JOIN tags t ON mmt.tag_id = t.tag_id
   WHERE mmt.mm_id = m.${PK})`;

const ENTITIES_SQL = `
  (SELECT json_group_array(json_object(
      'id', e.ent_id,
      'type_id', e.ent_type_id,
      'entity_id', e.ent_entity_id,
      'name', e.ent_name,
      'description', e.ent_description,
      'aliases', e.ent_aliases,
      'case_match', e.ent_case_match,
      'type_case_match', et.et_case_match,
      'type_name', et.et_type_name,
      'generated_by', e.ent_generated_by,
      'overrides', json_object(
        'refresh_mode', mme.mm_ent_refresh_mode,
        'refresh_after_consolidation', mme.mm_ent_refresh_after_consolidation,
        'exclude_all_mental_models', mme.mm_ent_exclude_all_mental_models,
        'max_tokens', mme.mm_ent_max_tokens
      )
   ))
   FROM mental_model_entities mme
   JOIN entities e ON mme.ent_id = e.ent_id
   JOIN entity_types et ON e.ent_type_id = et.et_id
   WHERE mme.mm_id = m.${PK})`;

/**
 * List all mental models with their associated tags and entities as JSON arrays.
 */
export const listMentalModels = (db, options = {}) => dbExec(() => {
  const { limit = 1000, offset = 0, dimension, dimensions, templateRole, templateRoles, returns } = options;
  const conditions = [];
  const params = [];
  if (dimension !== undefined && dimension !== null) {
    conditions.push('m.mm_dimension = ?');
    params.push(dimension);
  }
  if (Array.isArray(dimensions) && dimensions.length > 0) {
    conditions.push(`m.mm_dimension IN (${dimensions.map(() => '?').join(',')})`);
    params.push(...dimensions);
  }
  if (templateRole !== undefined && templateRole !== null) {
    conditions.push('m.mm_template_role = ?');
    params.push(templateRole);
  }
  if (Array.isArray(templateRoles) && templateRoles.length > 0) {
    conditions.push(`m.mm_template_role IN (${templateRoles.map(() => '?').join(',')})`);
    params.push(...templateRoles);
  }
  if (returns !== undefined && returns !== null) {
    conditions.push('m.mm_returns = ?');
    params.push(returns);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `
    SELECT m.*,
      ${TAGS_SQL} AS mm_tags,
      ${ENTITIES_SQL} AS mm_entities
    FROM ${TABLE} m
    ${where}
    ORDER BY m.${PK} DESC
    LIMIT ? OFFSET ?
  `;
  params.push(requireInt('limit', limit), requireInt('offset', offset));
  const rows = stmt(db, sql).all(...params);
  return rows.map(r => fromJson(r, ['mm_tags', 'mm_entities']));
}, 'mentalModels.list');

/**
 * List distinct mental model dimensions. Returns an array of non-empty
 * dimension strings sorted alphabetically.
 */
export const listMentalModelDimensions = (db) => dbExec(() => {
  const sql = `
    SELECT DISTINCT mm_dimension AS dimension
    FROM ${TABLE}
    WHERE mm_dimension IS NOT NULL
      AND mm_dimension != ''
      AND mm_dimension != 'none'
    ORDER BY mm_dimension ASC
  `;
  return stmt(db, sql).all().map((r) => r.dimension);
}, 'mentalModels.listDimensions');

/**
 * Return the canonical list of standard mental model dimensions with display
 * labels. Kept in code today; can be moved to a DB lookup table later without
 * changing the API contract.
 */
const DISPLAY_LABELS = {
  none: 'None',
  interface: 'Interface',
  summary: 'Summary',
  'interface-found': 'Interface-Discovered',
  capability: 'Capability',
  'contextual-graph': 'Contextual Graph',
};

export const listStandardDimensions = () => {
  const dimensions = STANDARD_DIMENSIONS.map((value) => ({
    value,
    label: DISPLAY_LABELS[value] ?? value,
  }));
  return { success: true, data: dimensions };
};

/**
 * List mental models suitable for a Hindsight diff.
 * Returns both plain and template rows; templates include their entity list so
 * the route can expand them into derived rows. Tag names are returned as a
 * plain string array for easy set comparison.
 */
export const listMentalModelsForDiff = (db, options = {}) => dbExec(() => {
  const { limit = 1000, offset = 0 } = options;
  const sql = `
    SELECT m.*,
      ${TAG_NAMES_SQL} AS mm_tag_names,
      ${ENTITIES_SQL} AS mm_entities
    FROM ${TABLE} m
    ORDER BY m.${PK}
    LIMIT ? OFFSET ?
  `;
  const rows = stmt(db, sql).all(requireInt('limit', limit), requireInt('offset', offset));
  return rows.map(r => fromJson(r, ['mm_tag_names', 'mm_entities']));
}, 'mentalModels.listForDiff');
/**
 * List distinct template roles with display labels from template_roles table.
 * Falls back to sys_* roles discovered in mental_models if template_roles missing.
 */
const ROLE_LABELS = {
  sys_entity_summary: 'Entity summary',
  sys_entity_capabilities: 'Entity capabilities',
  sys_edge_context: 'Edge context',
  sys_discovery_context: 'Discovery',
};

export const listTemplateRoles = (db, { availableOnly = false, excludeMmId = null } = {}) => {
  const result = dbExec(() => {
    const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'template_roles'").get();
    if (tableExists) {
      let rows = stmt(db, `
        SELECT tr_role_id AS role,
               tr_display_name AS label,
               tr_derivation_scope AS derivation_scope
        FROM template_roles
        ORDER BY COALESCE(tr_sort_order, 9999) ASC, tr_role_id ASC
      `).all();
      if (availableOnly) {
        // Roles already assigned to another mental model are not available for a new assignment.
        // user_entity_derived is intentionally unlimited and always available.
        const inUseRows = stmt(db, `
          SELECT DISTINCT mm_template_role AS role
          FROM ${TABLE}
          WHERE mm_template_role IS NOT NULL
            AND mm_template_role != 'user_entity_derived'
            ${excludeMmId != null ? 'AND mm_id != ?' : ''}
        `).all(...(excludeMmId != null ? [excludeMmId] : []));
        const inUse = new Set(inUseRows.map((r) => r.role));
        rows = rows.filter((r) => !inUse.has(r.role));
      }
      return rows;
    }

    // Legacy fallback for old schemas before template_roles migration.
    const rows = stmt(db, `
      SELECT DISTINCT mm_template_role AS role
      FROM ${TABLE}
      WHERE mm_template_role IS NOT NULL
        AND mm_template_role LIKE 'sys_%'
      ORDER BY mm_template_role ASC
    `).all();
    return rows.map((r) => ({
      value: r.role,
      label: ROLE_LABELS[r.role] ?? r.role,
    }));
  }, 'mentalModels.listTemplateRoles');
  return result.success ? result.data : [];
};

/**
 * Get a single mental model with tags and entities.
 */
export const getMentalModelWithRelations = (db, id) => dbExec(() => {
  const sql = `
    SELECT m.*,
      ${TAGS_SQL} AS mm_tags,
      ${ENTITIES_SQL} AS mm_entities
    FROM ${TABLE} m
    WHERE m.${PK} = ?
  `;
  const row = stmt(db, sql).get(requireInt(PK, id));
  return fromJson(row, ['mm_tags', 'mm_entities']);
}, 'mentalModels.getWithRelations');

/**
 * Fetch mental model id by external ID.
 * @param {Object} db
 * @param {string} extId
 * @returns {{success: boolean, data?: number, error?: string, code?: string}}
 */
export const getMentalModelIdByExtId = (db, extId) => dbExec(() => {
  const sql = `SELECT ${PK} FROM ${TABLE} WHERE mm_ext_id = ?`;
  const row = stmt(db, sql).get(extId);
  return row ? row[PK] : null;
}, `${TABLE}.getIdByExtId`);

export function isUnlimitedTemplateRole(role) {
  return role === 'user_entity_derived';
}

/** Read the mental model id that currently owns a non-null template role, if any. */
function getMentalModelIdByTemplateRole(db, role) {
  if (!role || isUnlimitedTemplateRole(role)) return null;
  const row = db.prepare(`SELECT ${PK} FROM ${TABLE} WHERE mm_template_role = ?`).get(role);
  return row ? row[PK] : null;
}

/**
 * Create mental model.
 * Route layer should already validate and translate API field names to DB names.
 */
export const createMentalModel = (db, data) => dbExec(() => {
  requireString('mm_ext_id', data.mm_ext_id);

  // Prevent anyone from minting a new system-template row via the API.
  if (isSystemTemplateRole(data.mm_template_role)) {
    const err = new Error('Reserved system template role cannot be assigned.');
    err.code = 'SYSTEM_TEMPLATE_IMMUTABLE';
    throw err;
  }
  if (SYSTEM_TEMPLATE_ROLES.has(data.mm_ext_id)) {
    const err = new Error('Reserved system template external id cannot be used.');
    err.code = 'SYSTEM_TEMPLATE_IMMUTABLE';
    throw err;
  }

  // Each non-null template role may be assigned to at most one mental model.
  const existingId = getMentalModelIdByTemplateRole(db, data.mm_template_role);
  if (existingId) {
    const err = new Error(`Template role is already assigned to mental model ${existingId}.`);
    err.code = 'TEMPLATE_ROLE_IN_USE';
    throw err;
  }

  // Contextual roles require a source query so derivation has something to compose.
  if (data.mm_template_role && !data.mm_source_query) {
    const err = new Error('Contextual template role requires a source_query.');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const cols = ['mm_ext_id', 'mm_name', 'mm_source_query', 'mm_refresh_after_consolidation', 'mm_refresh_mode', 'mm_exclude_all_mental_models', 'mm_exclude_mental_model_list', 'mm_tags_match_mode', 'mm_is_template', 'mm_max_tokens', 'mm_budget', 'mm_fact_types', 'mm_template_role', 'mm_viewp_description'];
  const presentCols = cols.filter(c => data[c] !== undefined && data[c] !== null);
  const placeholders = presentCols.map(() => '?').join(',');
  const values = presentCols.map(c => data[c]);

  const sql = `INSERT INTO ${TABLE} (${presentCols.join(',')}) VALUES (${placeholders})`;
  const result = stmt(db, sql).run(...values);
  return result.lastInsertRowid;
}, 'mentalModels.create');

/**
 * Update mental model. Only present fields are updated.
 */
export const updateMentalModel = (db, id, data) => dbExec(() => {
  const cols = ['mm_ext_id', 'mm_name', 'mm_source_query', 'mm_refresh_after_consolidation', 'mm_refresh_mode', 'mm_exclude_all_mental_models', 'mm_exclude_mental_model_list', 'mm_tags_match_mode', 'mm_is_template', 'mm_max_tokens', 'mm_budget', 'mm_fact_types', 'mm_template_role', 'mm_viewp_description'];
  const updates = [];
  const values = [];

  const identity = getMentalModelTemplateIdentity(db, id);
  const role = identity?.role ?? null;

  // For system templates, keep the historical SYSTEM_TEMPLATE_IMMUTABLE code
  // when any role change is attempted. Otherwise use the generic immutability
  // code for all other mental models.
  if (data.mm_template_role !== undefined && data.mm_template_role !== role) {
    const isSystem = isSystemTemplateRole(role);
    const err = new Error(isSystem ? 'System template role cannot be changed.' : 'Template role cannot be changed after creation.');
    err.code = isSystem ? 'SYSTEM_TEMPLATE_IMMUTABLE' : 'TEMPLATE_ROLE_IMMUTABLE';
    throw err;
  }

  // Guard against assigning a role that is already owned by a different model
  // during an update that introduces a new role (e.g., from null to a role).
  if (role === null && data.mm_template_role !== undefined && data.mm_template_role !== null) {
    const existingId = getMentalModelIdByTemplateRole(db, data.mm_template_role);
    if (existingId && existingId !== id) {
      const err = new Error(`Template role is already assigned to mental model ${existingId}.`);
      err.code = 'TEMPLATE_ROLE_IN_USE';
      throw err;
    }
  }

  if (isSystemTemplateRole(role)) {
    // System templates cannot stop being templates, change role, change
    // their reserved ext_id, or be renamed. Other configurable fields remain editable.
    if (data.mm_is_template === 'false') {
      const err = new Error('System template cannot be converted to a non-template.');
      err.code = 'SYSTEM_TEMPLATE_IMMUTABLE';
      throw err;
    }
    if (data.mm_ext_id !== undefined && data.mm_ext_id !== identity.extId) {
      const err = new Error('System template external id cannot be changed.');
      err.code = 'SYSTEM_TEMPLATE_IMMUTABLE';
      throw err;
    }
    if (data.mm_name !== undefined) {
      const err = new Error('System template name cannot be changed.');
      err.code = 'SYSTEM_TEMPLATE_IMMUTABLE';
      throw err;
    }
  }

  for (const c of cols) {
    // mm_viewp_description may be explicitly cleared to NULL; all other
    // columns treat null as "not provided".
    if (data[c] !== undefined && (data[c] !== null || c === 'mm_viewp_description')) {
      updates.push(`${c} = ?`);
      values.push(data[c]);
    }
  }

  if (updates.length === 0) {
    throw new Error('No fields to update');
  }

  values.push(requireInt(PK, id));
  const sql = `UPDATE ${TABLE} SET ${updates.join(', ')}, mm_updated_at = CURRENT_TIMESTAMP WHERE ${PK} = ?`;
  const result = stmt(db, sql).run(...values);

  if (result.changes === 0) {
    return null;
  }
  return true;
}, 'mentalModels.update');

/**
 * Get all tags for a specific mental model.
 */
export const getMentalModelTags = (db, mmId) => dbExec(() => {
  const sql = `
    SELECT t.* FROM tags t
    JOIN mental_model_tags mmt ON t.tag_id = mmt.tag_id
    WHERE mmt.mm_id = ?
  `;
  return stmt(db, sql).all(requireInt('mm_id', mmId));
}, 'mentalModelTags.getByModel');

/**
 * Add a tag to a mental model.
 */
export const addMentalModelTag = (db, mmId, tagId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: tags are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const tId = requireInt('tag_id', tagId);
  const sql = `INSERT OR IGNORE INTO mental_model_tags (mm_id, tag_id) VALUES (?, ?)`;
  stmt(db, sql).run(mId, tId);
  return { mm_id: mId, tag_id: tId };
}, 'mentalModelTags.add');

/**
 * Remove a tag from a mental model.
 */
export const removeMentalModelTag = (db, mmId, tagId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: tags are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const tId = requireInt('tag_id', tagId);
  const sql = `DELETE FROM mental_model_tags WHERE mm_id = ? AND tag_id = ?`;
  const result = stmt(db, sql).run(mId, tId);
  return result.changes > 0;
}, 'mentalModelTags.remove');

/**
 * Replace all tag relationships for a mental model with the given tag names.
 * Resolves each tag by name (creating it if necessary) and ignores any that
 * fail to resolve so a single bad tag does not abort the whole sync.
 *
 * @param {Object} db - Database connection
 * @param {number} mmId - Mental model ID
 * @param {string[]} tagNames - Tag names to attach
 * @returns {Promise<{success: true, data: { added: number, removed: number }}|{success: false, error: string, code: string}>}
 */
export const syncMentalModelTags = (db, mmId, tagNames) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: tags are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }

  // Remove existing tags
  const deleteSql = `DELETE FROM mental_model_tags WHERE mm_id = ?`;
  stmt(db, deleteSql).run(mId);

  if (!tagNames || tagNames.length === 0) {
    return { added: 0, removed: 0 };
  }

  const insertSql = `INSERT OR IGNORE INTO mental_model_tags (mm_id, tag_id) VALUES (?, ?)`;
  let added = 0;
  for (const tagName of tagNames) {
    const tagResult = getOrCreateTagByName(db, tagName, 'import');
    if (!tagResult.success || tagResult.data == null) {
      logger.warn('syncMentalModelTags: tag resolution failed', { tagName, error: tagResult.error });
      continue;
    }
    const result = stmt(db, insertSql).run(mId, tagResult.data);
    if (result.changes > 0) added++;
  }

  return { added, removed: 0 };
}, 'mentalModelTags.sync');

/**
 * Get all entities for a specific mental model.
 */
export const getMentalModelEntities = (db, mmId) => dbExec(() => {
  const sql = `
    SELECT e.*, et.et_type_name, et.et_case_match AS type_case_match,
      mme.mm_ent_refresh_mode,
      mme.mm_ent_refresh_after_consolidation,
      mme.mm_ent_exclude_all_mental_models,
      mme.mm_ent_max_tokens
    FROM entities e
    JOIN mental_model_entities mme ON e.ent_id = mme.ent_id
    JOIN entity_types et ON e.ent_type_id = et.et_id
    WHERE mme.mm_id = ?
  `;
  const rows = stmt(db, sql).all(requireInt('mm_id', mmId));
  return rows.map(r => fromJson(r, ['ent_aliases']));
}, 'mentalModelEntities.getByModel');

/**
 * Read the current template/override source values from a mental model.
 * Used when seeding a new junction row so the new entity inherits the
 * parent model's current configuration instead of the table defaults.
 */
function getMentalModelTemplateValues(db, mmId) {
  const row = stmt(db, `
    SELECT mm_refresh_mode AS refresh_mode,
           mm_refresh_after_consolidation AS refresh_after_consolidation,
           mm_exclude_all_mental_models AS exclude_all_mental_models,
           mm_max_tokens AS max_tokens
    FROM mental_models
    WHERE mm_id = ?
  `).get(mmId);
  return row || null;
}

/**
 * Add an entity to a mental model.
 * The new junction row is seeded with the parent mental model's current
 * values so it behaves consistently with existing entities.
 */
export const addMentalModelEntity = (db, mmId, entId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity associations are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
  if (contextualGuard.blocked) {
    const err = new Error(contextualGuard.error);
    err.code = contextualGuard.code;
    throw err;
  }
  const eId = requireInt('ent_id', entId);
  const template = getMentalModelTemplateValues(db, mId);

  if (template) {
    const sql = `INSERT OR IGNORE INTO mental_model_entities (
      mm_id, ent_id,
      mm_ent_refresh_mode, mm_ent_refresh_after_consolidation,
      mm_ent_exclude_all_mental_models, mm_ent_max_tokens
    ) VALUES (?, ?, ?, ?, ?, ?)`;
    stmt(db, sql).run(
      mId, eId,
      normaliseRefreshMode(template.refresh_mode),
      toDbBool(template.refresh_after_consolidation),
      toDbBool(template.exclude_all_mental_models),
      normaliseMaxTokens(template.max_tokens)
    );
  } else {
    // Parent model not found; fall back to the legacy insert so callers still
    // receive a consistent result. Foreign-key rules will prevent bad data.
    const sql = `INSERT OR IGNORE INTO mental_model_entities (mm_id, ent_id) VALUES (?, ?)`;
    stmt(db, sql).run(mId, eId);
  }

  return { mm_id: mId, ent_id: eId };
}, 'mentalModelEntities.add');

/**
 * Get per-entity config overrides for a single related entity.
 */
export const getMentalModelEntityOverrides = (db, mmId, entId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const eId = requireInt('ent_id', entId);
  const sql = `
    SELECT mm_ent_refresh_mode AS refresh_mode,
           mm_ent_refresh_after_consolidation AS refresh_after_consolidation,
           mm_ent_exclude_all_mental_models AS exclude_all_mental_models,
           mm_ent_max_tokens AS max_tokens
    FROM mental_model_entities
    WHERE mm_id = ? AND ent_id = ?
  `;
  const row = stmt(db, sql).get(mId, eId);
  if (!row) return null;
  return {
    refresh_mode: row.refresh_mode,
    refresh_after_consolidation: row.refresh_after_consolidation === 'true',
    exclude_all_mental_models: row.exclude_all_mental_models === 'true',
    max_tokens: row.max_tokens,
  };
}, 'mentalModelEntities.getOverrides');

/**
 * Update per-entity config overrides. Only provided fields are changed.
 * Missing fields are left as-is (not cleared).
 */
export const updateMentalModelEntityOverrides = (db, mmId, entId, overrides) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity overrides are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
  if (contextualGuard.blocked) {
    const err = new Error(contextualGuard.error);
    err.code = contextualGuard.code;
    throw err;
  }
  const eId = requireInt('ent_id', entId);

  const updates = [];
  const values = [];

  if (overrides.refresh_mode !== undefined) {
    if (!VALID_REFRESH_MODES.has(overrides.refresh_mode)) {
      throw new Error(`Invalid refresh_mode: ${overrides.refresh_mode}`);
    }
    updates.push('mm_ent_refresh_mode = ?');
    values.push(overrides.refresh_mode);
  }
  if (overrides.refresh_after_consolidation !== undefined) {
    updates.push('mm_ent_refresh_after_consolidation = ?');
    values.push(toDbBool(overrides.refresh_after_consolidation));
  }
  if (overrides.exclude_all_mental_models !== undefined) {
    updates.push('mm_ent_exclude_all_mental_models = ?');
    values.push(toDbBool(overrides.exclude_all_mental_models));
  }
  if (overrides.max_tokens !== undefined) {
    updates.push('mm_ent_max_tokens = ?');
    values.push(normaliseMaxTokens(overrides.max_tokens));
  }

  if (updates.length === 0) {
    throw new Error('No override fields to update');
  }

  // Read current values so we can report whether anything actually changed.
  const current = stmt(db, `
    SELECT mm_ent_refresh_mode AS refresh_mode,
           mm_ent_refresh_after_consolidation AS refresh_after_consolidation,
           mm_ent_exclude_all_mental_models AS exclude_all_mental_models,
           mm_ent_max_tokens AS max_tokens
    FROM mental_model_entities
    WHERE mm_id = ? AND ent_id = ?
  `).get(mId, eId);

  if (!current) {
    throw new Error(`No mental_model_entities row for mm_id=${mId}, ent_id=${eId}`);
  }

  // Only include fields whose new value differs from the current DB value.
  const changedUpdates = [];
  const changedValues = [];

  if (overrides.refresh_mode !== undefined && overrides.refresh_mode !== current.refresh_mode) {
    changedUpdates.push('mm_ent_refresh_mode = ?');
    changedValues.push(overrides.refresh_mode);
  }
  if (overrides.refresh_after_consolidation !== undefined &&
      toDbBool(overrides.refresh_after_consolidation) !== current.refresh_after_consolidation) {
    changedUpdates.push('mm_ent_refresh_after_consolidation = ?');
    changedValues.push(toDbBool(overrides.refresh_after_consolidation));
  }
  if (overrides.exclude_all_mental_models !== undefined &&
      toDbBool(overrides.exclude_all_mental_models) !== current.exclude_all_mental_models) {
    changedUpdates.push('mm_ent_exclude_all_mental_models = ?');
    changedValues.push(toDbBool(overrides.exclude_all_mental_models));
  }
  if (overrides.max_tokens !== undefined &&
      normaliseMaxTokens(overrides.max_tokens) !== current.max_tokens) {
    changedUpdates.push('mm_ent_max_tokens = ?');
    changedValues.push(normaliseMaxTokens(overrides.max_tokens));
  }

  if (changedUpdates.length === 0) {
    return { changed: false, row: current };
  }

  changedValues.push(mId, eId);
  const sql = `UPDATE mental_model_entities SET ${changedUpdates.join(', ')}, mm_ent_updated_at = CURRENT_TIMESTAMP WHERE mm_id = ? AND ent_id = ?`;
  const result = stmt(db, sql).run(...changedValues);

  if (result.changes === 0) {
    throw new Error(`Update had no effect for mm_id=${mId}, ent_id=${eId}`);
  }

  return { changed: true, row: current };
}, 'mentalModelEntities.updateOverrides');

/**
 * Delete per-entity config overrides (reset all three to NULL).
 */
export const deleteMentalModelEntityOverrides = (db, mmId, entId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity overrides are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
  if (contextualGuard.blocked) {
    const err = new Error(contextualGuard.error);
    err.code = contextualGuard.code;
    throw err;
  }
  const eId = requireInt('ent_id', entId);
  const sql = `UPDATE mental_model_entities SET mm_ent_refresh_mode = NULL, mm_ent_refresh_after_consolidation = NULL, mm_ent_exclude_all_mental_models = NULL, mm_ent_max_tokens = NULL, mm_ent_updated_at = CURRENT_TIMESTAMP WHERE mm_id = ? AND ent_id = ?`;
  const result = stmt(db, sql).run(mId, eId);
  return result.changes > 0;
}, 'mentalModelEntities.deleteOverrides');

/**
 * Clear per-entity config overrides for all entities associated with a mental model.
 */
export const clearMentalModelEntityOverrides = (db, mmId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity overrides are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
  if (contextualGuard.blocked) {
    const err = new Error(contextualGuard.error);
    err.code = contextualGuard.code;
    throw err;
  }
  const sql = `UPDATE mental_model_entities SET mm_ent_refresh_mode = NULL, mm_ent_refresh_after_consolidation = NULL, mm_ent_exclude_all_mental_models = NULL, mm_ent_max_tokens = NULL, mm_ent_updated_at = CURRENT_TIMESTAMP WHERE mm_id = ?`;
  const result = stmt(db, sql).run(mId);
  return { cleared: result.changes };
}, 'mentalModelEntities.clearOverrides');

/**
 * Batch update per-entity config overrides for multiple related entities of a template.
 */
export const batchUpdateMentalModelEntityOverrides = (db, mmId, entityIds, overrides) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity overrides are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
  if (contextualGuard.blocked) {
    const err = new Error(contextualGuard.error);
    err.code = contextualGuard.code;
    throw err;
  }
  if (!Array.isArray(entityIds) || entityIds.length === 0) {
    throw new Error('At least one entity_id is required');
  }

  const values = [];
  const refreshMode = overrides.refresh_mode !== undefined ? normaliseRefreshMode(overrides.refresh_mode) : null;
  const refreshAfterConsolidation = overrides.refresh_after_consolidation !== undefined ? toDbBool(overrides.refresh_after_consolidation) : null;
  const excludeAllMentalModels = overrides.exclude_all_mental_models !== undefined ? toDbBool(overrides.exclude_all_mental_models) : null;
  const maxTokens = overrides.max_tokens !== undefined ? normaliseMaxTokens(overrides.max_tokens) : null;

  values.push(refreshMode, refreshAfterConsolidation, excludeAllMentalModels, maxTokens);

  const placeholders = entityIds.map(() => '?').join(', ');
  const sql = `UPDATE mental_model_entities SET mm_ent_refresh_mode = ?, mm_ent_refresh_after_consolidation = ?, mm_ent_exclude_all_mental_models = ?, mm_ent_max_tokens = ?, mm_ent_updated_at = CURRENT_TIMESTAMP WHERE mm_id = ? AND ent_id IN (${placeholders})`;
  const result = stmt(db, sql).run(...values, mId, ...entityIds);
  return { updated: result.changes };
}, 'mentalModelEntities.batchUpdateOverrides');

/**
 * Remove an entity from a mental model.
 */
export const removeMentalModelEntity = (db, mmId, entId) => dbExec(() => {
  const mId = requireInt('mm_id', mmId);
  const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity associations are managed by the system');
  if (guard.blocked) {
    const err = new Error(guard.error);
    err.code = guard.code;
    throw err;
  }
  const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
  if (contextualGuard.blocked) {
    const err = new Error(contextualGuard.error);
    err.code = contextualGuard.code;
    throw err;
  }
  const eId = requireInt('ent_id', entId);
  const sql = `DELETE FROM mental_model_entities WHERE mm_id = ? AND ent_id = ?`;
  const result = stmt(db, sql).run(mId, eId);
  return result.changes > 0;
}, 'mentalModelEntities.remove');

/**
 * Batch update tags for multiple mental models (transactional).
 */
export const batchUpdateMentalModelTags = (db, mmIds, tagsToAdd, tagsToRemove) => dbExec(() => {
  const ids = mmIds.map((id) => requireInt('mm_id', id));
  for (const mId of ids) {
    const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: tags are managed by the system');
    if (guard.blocked) {
      const err = new Error(guard.error);
      err.code = guard.code;
      throw err;
    }
  }
  let tagsAdded = 0;
  let tagsRemoved = 0;

  if (tagsToRemove && tagsToRemove.length > 0) {
    for (const rawTagId of tagsToRemove) {
      const tagId = requireInt('tag_id', rawTagId);
      const sql = `DELETE FROM mental_model_tags WHERE mm_id IN (${ids.map(() => '?').join(',')}) AND tag_id = ?`;
      const result = stmt(db, sql).run(...ids, tagId);
      tagsRemoved += result.changes;
    }
  }

  if (tagsToAdd && tagsToAdd.length > 0) {
    for (const rawTagId of tagsToAdd) {
      const tagId = requireInt('tag_id', rawTagId);
      for (const mmId of ids) {
        const sql = `INSERT OR IGNORE INTO mental_model_tags (mm_id, tag_id) VALUES (?, ?)`;
        try {
          const result = stmt(db, sql).run(mmId, tagId);
          if (result.changes > 0) tagsAdded++;
        } catch (err) {
          if (!err.message.includes('UNIQUE')) throw err;
        }
      }
    }
  }

  return { modelsUpdated: ids.length, tagsAdded, tagsRemoved };
}, 'mentalModelTags.batchUpdate');

/**
 * Batch update entities for multiple mental models (transactional).
 */
export const batchUpdateMentalModelEntities = (db, mmIds, entitiesToAdd, entitiesToRemove) => dbExec(() => {
  const ids = mmIds.map((id) => requireInt('mm_id', id));
  for (const mId of ids) {
    const guard = getMentalModelSystemTemplateGuard(db, mId, 'modified: entity associations are managed by the system');
    if (guard.blocked) {
      const err = new Error(guard.error);
      err.code = guard.code;
      throw err;
    }
    const contextualGuard = getMentalModelContextualGraphEntityGuard(db, mId);
    if (contextualGuard.blocked) {
      const err = new Error(contextualGuard.error);
      err.code = contextualGuard.code;
      throw err;
    }
  }
  let entitiesAdded = 0;
  let entitiesRemoved = 0;

  if (entitiesToRemove && entitiesToRemove.length > 0) {
    for (const rawEntId of entitiesToRemove) {
      const entId = requireInt('ent_id', rawEntId);
      const sql = `DELETE FROM mental_model_entities WHERE mm_id IN (${ids.map(() => '?').join(',')}) AND ent_id = ?`;
      const result = stmt(db, sql).run(...ids, entId);
      entitiesRemoved += result.changes;
    }
  }

  if (entitiesToAdd && entitiesToAdd.length > 0) {
    for (const rawEntId of entitiesToAdd) {
      const entId = requireInt('ent_id', rawEntId);
      for (const mmId of ids) {
        const template = getMentalModelTemplateValues(db, mmId);
        let sql;
        let params;
        if (template) {
          sql = `INSERT OR IGNORE INTO mental_model_entities (
            mm_id, ent_id,
            mm_ent_refresh_mode, mm_ent_refresh_after_consolidation,
            mm_ent_exclude_all_mental_models, mm_ent_max_tokens
          ) VALUES (?, ?, ?, ?, ?, ?)`;
          params = [
            mmId, entId,
            normaliseRefreshMode(template.refresh_mode),
            toDbBool(template.refresh_after_consolidation),
            toDbBool(template.exclude_all_mental_models),
            normaliseMaxTokens(template.max_tokens),
          ];
        } else {
          sql = `INSERT OR IGNORE INTO mental_model_entities (mm_id, ent_id) VALUES (?, ?)`;
          params = [mmId, entId];
        }
        try {
          const result = stmt(db, sql).run(...params);
          if (result.changes > 0) entitiesAdded++;
        } catch (err) {
          if (!err.message.includes('UNIQUE')) throw err;
        }
      }
    }
  }

  return { modelsUpdated: ids.length, entitiesAdded, entitiesRemoved };
}, 'mentalModelEntities.batchUpdate');

/**
 * Batch update mental model configuration fields (refresh_mode, tags_match_mode, refresh_after_consolidation,
 * exclude_all_mental_models) across multiple mental models (transactional).
 */
export const batchUpdateMentalModelConfig = (db, mmIds, config) => dbExec(() => {
  const ids = mmIds.map((id) => requireInt('mm_id', id));

  const updates = [];
  const values = [];

  if (config.refresh_mode !== undefined && config.refresh_mode !== null) {
    updates.push('mm_refresh_mode = ?');
    values.push(normaliseRefreshMode(config.refresh_mode));
  }
  if (config.tags_match_mode !== undefined && config.tags_match_mode !== null) {
    updates.push('mm_tags_match_mode = ?');
    values.push(normaliseTagsMatchMode(config.tags_match_mode));
  }
  if (config.refresh_after_consolidation !== undefined && config.refresh_after_consolidation !== null) {
    updates.push('mm_refresh_after_consolidation = ?');
    values.push(toDbBool(config.refresh_after_consolidation));
  }
  if (config.exclude_all_mental_models !== undefined && config.exclude_all_mental_models !== null) {
    updates.push('mm_exclude_all_mental_models = ?');
    values.push(toDbBool(config.exclude_all_mental_models));
  }
  if (config.max_tokens !== undefined && config.max_tokens !== null) {
    updates.push('mm_max_tokens = ?');
    values.push(normaliseMaxTokens(config.max_tokens));
  }
  if (config.budget !== undefined && config.budget !== null) {
    updates.push('mm_budget = ?');
    values.push(normaliseBudget(config.budget));
  }
  if (config.fact_types !== undefined && config.fact_types !== null) {
    updates.push('mm_fact_types = ?');
    values.push(normaliseFactTypes(config.fact_types));
  }

  if (updates.length === 0 || ids.length === 0) {
    return { modelsUpdated: 0, entitiesUpdated: 0 };
  }

  const placeholders = ids.map(() => '?').join(',');
  const sql = `UPDATE ${TABLE} SET ${updates.join(', ')}, mm_updated_at = CURRENT_TIMESTAMP WHERE ${PK} IN (${placeholders})`;
  const result = stmt(db, sql).run(...values, ...ids);

  // For template mental models, also write the same per-entity config values as
  // explicit overrides on every linked entity. This keeps derived instances
  // aligned with the template, matching the behaviour of the modal form.
  let entitiesUpdated = 0;
  const entityColumns = [];
  const entityValues = [];
  if (config.refresh_mode !== undefined && config.refresh_mode !== null) {
    entityColumns.push('mm_ent_refresh_mode = ?');
    entityValues.push(normaliseRefreshMode(config.refresh_mode));
  }
  if (config.refresh_after_consolidation !== undefined && config.refresh_after_consolidation !== null) {
    entityColumns.push('mm_ent_refresh_after_consolidation = ?');
    entityValues.push(toDbBool(config.refresh_after_consolidation));
  }
  if (config.exclude_all_mental_models !== undefined && config.exclude_all_mental_models !== null) {
    entityColumns.push('mm_ent_exclude_all_mental_models = ?');
    entityValues.push(toDbBool(config.exclude_all_mental_models));
  }
  if (config.max_tokens !== undefined && config.max_tokens !== null) {
    entityColumns.push('mm_ent_max_tokens = ?');
    entityValues.push(normaliseMaxTokens(config.max_tokens));
  }

  if (entityColumns.length > 0) {
    const templateIds = stmt(db, `SELECT ${PK} FROM ${TABLE} WHERE ${PK} IN (${placeholders}) AND mm_is_template = 'true'`).all(...ids).map((r) => r[PK]);
    for (const templateId of templateIds) {
      const entRows = stmt(db, 'SELECT ent_id FROM mental_model_entities WHERE mm_id = ?').all(templateId);
      if (entRows.length === 0) continue;
      const entPlaceholders = entRows.map(() => '?').join(', ');
      const entitySql = `UPDATE mental_model_entities SET ${entityColumns.join(', ')}, mm_ent_updated_at = CURRENT_TIMESTAMP WHERE mm_id = ? AND ent_id IN (${entPlaceholders})`;
      const entityResult = stmt(db, entitySql).run(...entityValues, templateId, ...entRows.map((r) => r.ent_id));
      entitiesUpdated += entityResult.changes;
    }
  }

  return { modelsUpdated: result.changes, entitiesUpdated };
}, 'mentalModels.batchUpdateConfig');

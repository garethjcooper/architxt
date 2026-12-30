import { Router } from 'express';
import { db } from '../db/connection.js';
import { createLogger } from '../utils/logger.js';
import { composeMentalModelPromptBatch } from '../prompts/template-service.js';
import {
  sendResponse,
  validateId,
  validateBodyId,
  validateRequiredString,
  validateOptionalIdArray,
  handleCrudResult,
  handleDeleteById,
} from '../utils/route-helpers.js';
import { stmt } from '../cache.js';
import { validateTagChangeForDocument } from '../utils/taxonomy-guard.js';
import {
  createMentalModel,
  updateMentalModel,
  deleteMentalModel,
  getMentalModelWithRelations,
  listMentalModels,
  listMentalModelDimensions,
  listStandardDimensions,
  getMentalModelTags,
  addMentalModelTag,
  removeMentalModelTag,
  getMentalModelEntities,
  addMentalModelEntity,
  removeMentalModelEntity,
  batchUpdateMentalModelTags,
  batchUpdateMentalModelEntities,
  batchUpdateMentalModelConfig,
  validateEntityTemplateEligibility,
  deriveMentalModels,
  composeDerivedMentalModels,
  updateMentalModelEntityOverrides,
  deleteMentalModelEntityOverrides,
  batchUpdateMentalModelEntityOverrides,
  clearMentalModelEntityOverrides,
  addMentalModelEdgeEntityPair,
  removeMentalModelEdgeEntityPair,
  listMentalModelEdgeEntityPairs,
  normaliseRefreshMode,
  normaliseTagsMatchMode,
  normaliseMaxTokens,
  normaliseBudget,
  normaliseFactTypes,
  parseFactTypes,
  toDbBool,
  DEFAULT_MAX_TOKENS,
  DEFAULT_REFRESH_MODE,
  DEFAULT_TAGS_MATCH_MODE,
  DEFAULT_BUDGET,
  DEFAULT_BOOL,
} from '../db/crud/mental-models.js';
import { CONTEXTUAL_GRAPH_TEMPLATES } from '../db/ensure-schema.js';
const logger = createLogger('mental-models-route');
const router = Router();

const VALID_DERIVATION_SCOPES = new Set(['node', 'edge', 'none']);
const normaliseDerivationScope = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  const v = String(value).toLowerCase();
  return VALID_DERIVATION_SCOPES.has(v) ? v : null;
};

/* ═════════════ Helper: contextual-graph entity guard ═════════════ */
/* Only edge-scope templates are barred from node-entity attachment; node-scope
   templates accept mental_model_entities rows like standard (none-scope) ones. */
async function requireNonEdgeScopeTemplate(db, res, mmId, path, start) {
  const existing = await getMentalModelWithRelations(db, mmId);
  const scope = existing?.success ? (existing.data.mm_derivation_scope ?? 'none') : 'none';
  if (scope === 'edge') {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400,
      error: 'Edge-scope templates use edge-entity pair associations instead of node entities.',
      code: 'CONTEXTUAL_TEMPLATE_NO_ENTITIES',
      logger, method: 'POST', path, duration,
    });
    return false;
  }
  return true;
}

/* ─────────── DB → API transforms ─────────── */

const toApiTag = (dbRow) => ({
  id: dbRow.tag_id,
  name: dbRow.tag_name,
  generated_by: dbRow.tag_generated_by,
  created_at: dbRow.tag_created_at,
  updated_at: dbRow.tag_updated_at,
});

const toApiEntity = (dbRow) => ({
  id: dbRow.ent_id,
  type_id: dbRow.ent_type_id,
  type_name: dbRow.et_type_name,
  entity_id: dbRow.ent_entity_id,
  name: dbRow.ent_name,
  description: dbRow.ent_description,
  aliases: dbRow.ent_aliases || [],
  case_match: dbRow.ent_case_match,
  type_case_match: dbRow.type_case_match,
  generated_by: dbRow.ent_generated_by,
  created_at: dbRow.ent_created_at,
  updated_at: dbRow.ent_updated_at,
});

const toApiMentalModel = (dbRow) => ({
  id: dbRow.mm_id,
  ext_id: dbRow.mm_ext_id,
  name: dbRow.mm_name,
  source_query: dbRow.mm_source_query,
  viewp_description: dbRow.mm_viewp_description ?? null,
  viewp_meta: dbRow.mm_viewp_meta ?? null,
  refresh_after_consolidation: dbRow.mm_refresh_after_consolidation === 'true',
  refresh_mode: dbRow.mm_refresh_mode,
  exclude_all_mental_models: dbRow.mm_exclude_all_mental_models === 'true',
  exclude_mental_model_list: dbRow.mm_exclude_mental_model_list,
  max_tokens: dbRow.mm_max_tokens ?? DEFAULT_MAX_TOKENS,
  budget: dbRow.mm_budget ?? DEFAULT_BUDGET,
  fact_types: parseFactTypes(dbRow.mm_fact_types),
  tags_match_mode: dbRow.mm_tags_match_mode ?? DEFAULT_TAGS_MATCH_MODE,
  is_template: dbRow.mm_is_template === 'true',
  derivation_scope: dbRow.mm_derivation_scope ?? 'none',
  is_contextual_graph_role: (dbRow.mm_derivation_scope ?? 'none') !== 'none',
  tags: dbRow.mm_tags || [],
  entities: (dbRow.mm_entities || []).map((e) => ({
    ...e,
    overrides: e.overrides
      ? {
          refresh_mode: e.overrides.refresh_mode,
          refresh_after_consolidation:
            e.overrides.refresh_after_consolidation === null
              ? null
              : e.overrides.refresh_after_consolidation === 'true',
          exclude_all_mental_models:
            e.overrides.exclude_all_mental_models === null
              ? null
              : e.overrides.exclude_all_mental_models === 'true',
          max_tokens: e.overrides.max_tokens ?? null,
        }
      : undefined,
  })),
  created_at: dbRow.mm_created_at,
  updated_at: dbRow.mm_updated_at,
});

/**
 * @openapi
 * tags:
 *   name: MentalModels
 *   description: Mental model management
 */

/* ═══════════════════════════════════════════
   MENTAL MODELS
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /mentalmodels:
 *   get:
 *     summary: List all mental models
 *     tags: [MentalModels]
 *     responses:
 *       200:
 *         description: Array of mental models
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/MentalModel'
 */
router.get('/', async (req, res) => {
  const start = Date.now();
  const result = await listMentalModels(db, {
    limit: Number(req.query.limit) || 1000,
    offset: Number(req.query.offset) || 0,
  });
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiMentalModel) : null,
    logger,
    method: 'GET',
    path: '/mentalmodels',
    start,
  });
});

/**
 * @openapi
 * /mentalmodels/dimensions:
 *   get:
 *     summary: List distinct mental model dimensions
 *     tags: [MentalModels]
 *     responses:
 *       200:
 *         description: Array of dimension names
 */
router.get('/dimensions', async (req, res) => {
  const start = Date.now();
  const result = await listMentalModelDimensions(db);
  const dimensions = Array.isArray(result) ? result : (result.success ? result.data : []);
  sendResponse({ res, status: 200, data: dimensions, logger, method: 'GET', path: '/mentalmodels/dimensions', duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/dimensions/standard:
 *   get:
 *     summary: List canonical standard mental model dimensions
 *     tags: [MentalModels]
 *     responses:
 *       200:
 *         description: Array of dimension value/label pairs
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   value: { type: string }
 *                   label: { type: string }
 */
router.get('/dimensions/standard', async (req, res) => {
  const start = Date.now();
  const result = listStandardDimensions();
  sendResponse({ res, status: 200, data: result.data, logger, method: 'GET', path: '/mentalmodels/dimensions/standard', duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/roles/template:
 *   get:
 *     summary: List distinct system template roles
 *     tags: [MentalModels]
 *     responses:
 *       200:
 *         description: Array of role value/label pairs
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   value: { type: string }
 *                   label: { type: string }
 *                   derivation_scope: { type: string }
 */
router.get('/roles/template', async (req, res) => {
  const start = Date.now();
  const rows = db.prepare(`
    SELECT mm_ext_id AS value, mm_name AS label, COALESCE(mm_derivation_scope, 'none') AS derivation_scope
    FROM mental_models
    WHERE mm_is_template = 'true' AND mm_ext_id IS NOT NULL AND mm_ext_id != ''
    ORDER BY mm_name
  `).all();
  sendResponse({ res, status: 200, data: rows, logger, method: 'GET', path: '/mentalmodels/roles/template', duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/system-template-defaults:
 *   get:
 *     summary: Canonical defaults for system-owned contextual-graph templates
 *     tags: [MentalModels]
 *     responses:
 *       200:
 *         description: Array of canonical system template defaults
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   role: { type: string }
 *                   ext_id: { type: string }
 *                   name: { type: string }
 *                   source_query: { type: string }
 */
router.get('/system-template-defaults', async (req, res) => {
  const start = Date.now();
  const data = CONTEXTUAL_GRAPH_TEMPLATES.map((t) => ({
    role: t.role,
    ext_id: t.extId,
    name: t.name,
    source_query: t.sourceQuery,
  }));
  sendResponse({ res, status: 200, data, logger, method: 'GET', path: '/mentalmodels/system-template-defaults', duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/{id}:
 *   get:
 *     summary: Get a single mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Mental model found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/MentalModel'
 *       404:
 *         description: Mental model not found
 */
router.get('/:id', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}`;
  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;

  const result = await getMentalModelWithRelations(db, idCheck.id);

  if (!result || !result.success || !result.data) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 404, error: 'Mental model not found', code: 'NOT_FOUND', logger, method: 'GET', path, duration });
    return;
  }

  sendResponse({ res, status: 200, data: toApiMentalModel(result.data), logger, method: 'GET', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels:
 *   post:
 *     summary: Create a new mental model
 *     tags: [MentalModels]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ext_id]
 *             properties:
 *               ext_id: { type: string, description: 'External unique identifier' }
 *               name: { type: string, nullable: true }
 *               source_query: { type: string, nullable: true }
 *               refresh_after_consolidation: { type: boolean, default: false }
 *               refresh_mode: { type: string, enum: ['full', 'delta'], default: 'full' }
 *               exclude_all_mental_models: { type: boolean, default: false }
 *               exclude_mental_model_list: { type: string, nullable: true }
 *               max_tokens: { type: integer, minimum: 1, maximum: 8192, default: 2048 }
 *               budget: { type: string, enum: ['low', 'mid', 'high'], default: 'mid' }
 *               fact_types: { type: array, items: { type: string, enum: ['world', 'experience', 'observation'] }, nullable: true }
 *               tags_match_mode: { type: string, enum: ['all_strict', 'any_strict', 'all', 'any', 'exact'], default: 'any_strict' }
 *               dimension: { type: string, nullable: true }
 *               returns: { type: string, enum: ['json', 'narrative'], default: 'narrative' }
 *               concatenation: { type: string, enum: ['merge', 'compile'], default: 'compile' }
 *     responses:
 *       201:
 *         description: Mental model created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id: { type: integer }
 *       400:
 *         description: Validation error
 */
router.post('/', async (req, res) => {
  const start = Date.now();
  const path = '/mentalmodels';

  const extIdCheck = validateRequiredString({ req, res, field: 'ext_id', logger, path, start });
  if (!extIdCheck.valid) return;

  const body = req.body;

  const isTemplate = toDbBool(body.is_template);

  const eligibility = validateEntityTemplateEligibility({
    mm_is_template: isTemplate,
    mm_name: body.name,
    mm_ext_id: extIdCheck.value,
    mm_source_query: body.source_query,
  });

  if (!eligibility.valid) {
    const duration = Date.now() - start;
    return sendResponse({ res, status: 400, error: eligibility.error, code: eligibility.code, logger, method: 'POST', path, duration });
  }

  const result = await createMentalModel(db, {
    mm_ext_id: extIdCheck.value,
    mm_name: body.name ?? null,
    mm_source_query: body.source_query ?? null,
    mm_refresh_after_consolidation: toDbBool(body.refresh_after_consolidation) ?? DEFAULT_BOOL,
    mm_refresh_mode: normaliseRefreshMode(body.refresh_mode) ?? DEFAULT_REFRESH_MODE,
    mm_exclude_all_mental_models: toDbBool(body.exclude_all_mental_models) ?? DEFAULT_BOOL,
    mm_exclude_mental_model_list: body.exclude_mental_model_list ?? null,
    mm_tags_match_mode: normaliseTagsMatchMode(body.tags_match_mode) ?? DEFAULT_TAGS_MATCH_MODE,
    mm_is_template: isTemplate,
    mm_max_tokens: normaliseMaxTokens(body.max_tokens) ?? DEFAULT_MAX_TOKENS,
    mm_budget: normaliseBudget(body.budget) ?? DEFAULT_BUDGET,
    mm_fact_types: normaliseFactTypes(body.fact_types),
    mm_derivation_scope: normaliseDerivationScope(body.derivation_scope) ?? 'none',
    mm_viewp_description: body.viewp_description ?? null,
  });

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 201,
    successData: result.success ? { id: result.data } : null,
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /mentalmodels/{id}:
 *   put:
 *     summary: Update a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               ext_id: { type: string }
 *               name: { type: string, nullable: true }
 *               source_query: { type: string, nullable: true }
 *               refresh_after_consolidation: { type: boolean }
 *               refresh_mode: { type: string, enum: ['full', 'delta'] }
 *               exclude_all_mental_models: { type: boolean }
 *               exclude_mental_model_list: { type: string, nullable: true }
 *               max_tokens: { type: integer, minimum: 1, maximum: 8192 }
 *               budget: { type: string, enum: ['low', 'mid', 'high'] }
 *               fact_types: { type: array, items: { type: string, enum: ['world', 'experience', 'observation'] }, nullable: true }
 *               tags_match_mode: { type: string, enum: ['all_strict', 'any_strict', 'all', 'any', 'exact'] }
 *               dimension: { type: string, nullable: true }
 *               returns: { type: string, enum: ['json', 'narrative'] }
 *               concatenation: { type: string, enum: ['merge', 'compile'] }
 *     responses:
 *       200:
 *         description: Mental model updated
 *       400:
 *         description: Validation error
 *       404:
 *         description: Mental model not found
 */
router.put('/:id', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;

  if (Object.keys(req.body).length === 0) {
    return sendResponse({ res, status: 400, error: 'At least one field is required', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
  }

  const body = req.body;
  const data = {
    mm_ext_id: body.ext_id,
    mm_name: body.name,
    mm_source_query: body.source_query,
  };

  if (body.is_template !== undefined) {
    data.mm_is_template = toDbBool(body.is_template);
  }

  // Validate template eligibility against the merged future state.
  if (data.mm_is_template === 'true') {
    const existing = await getMentalModelWithRelations(db, idCheck.id);
    const row = existing?.success ? existing.data : null;
    const eligibility = validateEntityTemplateEligibility({
      mm_is_template: data.mm_is_template,
      mm_name: data.mm_name ?? row?.mm_name ?? null,
      mm_ext_id: data.mm_ext_id ?? row?.mm_ext_id ?? null,
      mm_source_query: data.mm_source_query ?? row?.mm_source_query ?? null,
    });
    if (!eligibility.valid) {
      const duration = Date.now() - start;
      return sendResponse({ res, status: 400, error: eligibility.error, code: eligibility.code, logger, method: 'PUT', path, duration });
    }
  }

  if (body.refresh_after_consolidation !== undefined) {
    data.mm_refresh_after_consolidation = toDbBool(body.refresh_after_consolidation);
  }
  if (body.derivation_scope !== undefined) {
    // Derivation scope is fixed at creation: switching it after the fact would
    // orphan attachment rows (node entities vs edge pairs live in different
    // tables) and flip the model between contextual-sync and standard handling.
    const existing = await getMentalModelWithRelations(db, idCheck.id);
    const currentScope = existing?.success ? (existing.data.mm_derivation_scope ?? 'none') : 'none';
    const requested = normaliseDerivationScope(body.derivation_scope);
    if (requested === null) {
      const duration = Date.now() - start;
      return sendResponse({ res, status: 400, error: 'derivation_scope must be one of: node, edge, none', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration });
    }
    if ((requested ?? 'none') !== currentScope) {
      const duration = Date.now() - start;
      return sendResponse({
        res,
        status: 409,
        error: `derivation_scope is immutable after creation (current: ${currentScope})`,
        code: 'SCOPE_IMMUTABLE',
        logger,
        method: 'PUT',
        path,
        duration,
      });
    }
    data.mm_derivation_scope = requested ?? 'none';
  }
  if (body.refresh_mode !== undefined) {
    data.mm_refresh_mode = normaliseRefreshMode(body.refresh_mode);
  }
  if (body.exclude_all_mental_models !== undefined) {
    data.mm_exclude_all_mental_models = toDbBool(body.exclude_all_mental_models);
  }
  if (body.exclude_mental_model_list !== undefined) {
    data.mm_exclude_mental_model_list = body.exclude_mental_model_list;
  }
  if (body.max_tokens !== undefined) {
    data.mm_max_tokens = normaliseMaxTokens(body.max_tokens);
  }
  if (body.budget !== undefined) {
    data.mm_budget = normaliseBudget(body.budget);
  }
  if (body.fact_types !== undefined) {
    data.mm_fact_types = normaliseFactTypes(body.fact_types);
  }
  if (body.tags_match_mode !== undefined) {
    data.mm_tags_match_mode = normaliseTagsMatchMode(body.tags_match_mode);
  }
  if (body.viewp_description !== undefined) {
    data.mm_viewp_description = body.viewp_description;
  }

  const result = await updateMentalModel(db, idCheck.id, data);

  // When template mode is disabled, clear all per-entity config overrides.
  // The entity associations themselves are managed separately and are left
  // intact; derived instances simply stop being generated.
  if (data.mm_is_template === 'false') {
    await clearMentalModelEntityOverrides(db, idCheck.id);
  }

  handleCrudResult({
    res, result, notFoundError: 'Mental model not found', successStatus: 200,
    successData: { success: true }, logger, method: 'PUT', path, start,
  });
});

router.delete('/:id', handleDeleteById({
  db, crudFn: deleteMentalModel, resourceName: 'mental model', logger, basePath: '/mentalmodels',
}));

/**
 * @openapi
 * /mentalmodels/{id}/derived:
 *   get:
 *     summary: Get derived mental models for an entity template
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Array of derived mental models (empty if not a template)
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/MentalModel'
 *       404:
 *         description: Mental model not found
 */
router.get('/:id/derived', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/derived`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;

  const result = await getMentalModelWithRelations(db, idCheck.id);

  if (!result || !result.success || !result.data) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 404, error: 'Mental model not found', code: 'NOT_FOUND', logger, method: 'GET', path, duration });
    return;
  }

  const template = toApiMentalModel(result.data);
  const derived = deriveMentalModels(template);
  const composed = await composeDerivedMentalModels(db, derived);
  sendResponse({ res, status: 200, data: composed, logger, method: 'GET', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/compose-preview:
 *   post:
 *     summary: Preview composed prompts for mental-model items
 *     tags: [MentalModels]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [items]
 *             properties:
 *               items:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     role: { type: string }
 *                     source_query: { type: string }
 *                     returns: { type: string }
 *     responses:
 *       200:
 *         description: Array of composed query results
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 results:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       composed_query: { type: string, nullable: true }
 *                       compose_error: { type: string, nullable: true }
 */
router.post('/compose-preview', async (req, res) => {
  const start = Date.now();
  const path = '/mentalmodels/compose-preview';
  const { items } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    sendResponse({ res, status: 400, error: 'items must be a non-empty array', code: 'VALIDATION_ERROR', logger, method: 'POST', path, duration: Date.now() - start });
    return;
  }
  const inputs = items.map((item) => ({
    returns: item.returns,
    source_query: item.source_query,
    model_ext_id: item.model_ext_id,
  }));
  const results = await composeMentalModelPromptBatch(db, inputs);
  sendResponse({ res, status: 200, data: { results }, logger, method: 'POST', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/{id}/entities/{entity_id}/overrides:
 *   put:
 *     summary: Update per-entity config overrides for a derived mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *       - in: path
 *         name: entity_id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refresh_mode: { type: string, enum: ['full', 'delta'] }
 *               refresh_after_consolidation: { type: boolean }
 *               exclude_all_mental_models: { type: boolean }
 *     responses:
 *       200:
 *         description: Overrides updated
 *       400:
 *         description: Validation error
 *       404:
 *         description: Mental model or entity association not found
 */
router.put('/:id/entities/:entity_id/overrides', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/entities/${req.params.entity_id}/overrides`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  if (!(await requireNonEdgeScopeTemplate(db, res, mmId, path, start))) return;

  const entityIdCheck = validateId({ req, res, paramName: 'entity_id', logger, path: `/mentalmodels/${mmId}/entities`, start });
  if (!entityIdCheck.valid) return;
  const entId = entityIdCheck.id;

  const body = req.body;
  const overrides = {};

  if (body.refresh_mode !== undefined && body.refresh_mode !== null) {
    overrides.refresh_mode = normaliseRefreshMode(body.refresh_mode);
  }
  if (body.refresh_after_consolidation !== undefined && body.refresh_after_consolidation !== null) {
    overrides.refresh_after_consolidation = body.refresh_after_consolidation === true;
  }
  if (body.exclude_all_mental_models !== undefined && body.exclude_all_mental_models !== null) {
    overrides.exclude_all_mental_models = body.exclude_all_mental_models === true;
  }
  if (body.max_tokens !== undefined && body.max_tokens !== null) {
    overrides.max_tokens = normaliseMaxTokens(body.max_tokens);
  }

  if (Object.keys(overrides).length === 0) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 400, error: 'At least one override field is required', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration });
    return;
  }

  const result = await updateMentalModelEntityOverrides(db, mmId, entId, overrides);

  if (result === null) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 404, error: 'Entity association not found', code: 'NOT_FOUND', logger, method: 'PUT', path, duration });
    return;
  }

  sendResponse({ res, status: 200, data: { success: true }, logger, method: 'PUT', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/{id}/entities/{entity_id}/overrides:
 *   delete:
 *     summary: Clear per-entity config overrides
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *       - in: path
 *         name: entity_id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Overrides cleared
 *       404:
 *         description: Entity association not found
 */
router.delete('/:id/entities/:entity_id/overrides', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/entities/${req.params.entity_id}/overrides`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  if (!(await requireNonEdgeScopeTemplate(db, res, mmId, path, start))) return;

  const entityIdCheck = validateId({ req, res, paramName: 'entity_id', logger, path: `/mentalmodels/${mmId}/entities`, start });
  if (!entityIdCheck.valid) return;
  const entId = entityIdCheck.id;

  const ok = await deleteMentalModelEntityOverrides(db, mmId, entId);

  if (!ok) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 404, error: 'Entity association not found', code: 'NOT_FOUND', logger, method: 'DELETE', path, duration });
    return;
  }

  sendResponse({ res, status: 200, data: { success: true }, logger, method: 'DELETE', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/{id}/entities/overrides:
 *   put:
 *     summary: Batch update per-entity config overrides for selected derived mental models
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               entity_ids:
 *                 type: array
 *                 items: { type: integer }
 *               overrides:
 *                 type: object
 *                 properties:
 *                   refresh_mode: { type: string, enum: ['full', 'delta'] }
 *                   refresh_after_consolidation: { type: boolean }
 *                   exclude_all_mental_models: { type: boolean }
 *     responses:
 *       200:
 *         description: Overrides updated
 *       400:
 *         description: Validation error
 */
router.put('/:id/entities/overrides', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/entities/overrides`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  if (!(await requireNonEdgeScopeTemplate(db, res, mmId, path, start))) return;

  const body = req.body;
  const entityIds = Array.isArray(body.entity_ids) ? body.entity_ids : [];
  if (entityIds.length === 0) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 400, error: 'entity_ids is required and must not be empty', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration });
    return;
  }

  const overrides = {};
  if (body.overrides?.refresh_mode !== undefined) {
    overrides.refresh_mode = normaliseRefreshMode(body.overrides.refresh_mode);
  }
  if (body.overrides?.refresh_after_consolidation !== undefined) {
    overrides.refresh_after_consolidation = body.overrides.refresh_after_consolidation === true;
  }
  if (body.overrides?.exclude_all_mental_models !== undefined) {
    overrides.exclude_all_mental_models = body.overrides.exclude_all_mental_models === true;
  }
  if (body.overrides?.max_tokens !== undefined) {
    overrides.max_tokens = normaliseMaxTokens(body.overrides.max_tokens);
  }

  if (Object.keys(overrides).length === 0) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 400, error: 'At least one override field is required', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration });
    return;
  }

  try {
    const result = await batchUpdateMentalModelEntityOverrides(db, mmId, entityIds, overrides);
    sendResponse({ res, status: 200, data: result, logger, method: 'PUT', path, duration: Date.now() - start });
  } catch (err) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 400, error: err.message, code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration });
  }
});

/* ═══════════════════════════════════════════
   TAGS
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /mentalmodels/{id}/tags:
 *   get:
 *     summary: Get tags associated with a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: List of tags
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Tag'
 *       404:
 *         description: Mental model not found
 */
router.get('/:id/tags', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/tags`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;

  const result = await getMentalModelTags(db, idCheck.id);

  handleCrudResult({
    res, result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiTag) : null,
    logger, method: 'GET', path, start,
  });
});

/**
 * @openapi
 * /mentalmodels/{id}/tags/add:
 *   post:
 *     summary: Add a tag to a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [id]
 *             properties:
 *               id: { type: integer, description: 'Tag ID to add' }
 *     responses:
 *       201:
 *         description: Tag added
 *       400:
 *         description: Validation error
 *       404:
 *         description: Mental model or tag not found
 */
router.post('/:id/tags/add', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/tags/add`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  const bodyIdCheck = validateBodyId({ req, res, field: 'id', logger, path, start });
  if (!bodyIdCheck.valid) return;
  const tagId = bodyIdCheck.id;

  // Taxonomy guard: reject taxonomy root tags (children only, as on documents).
  const getMmTagRows = (mmId) =>
    stmt(db, 'SELECT t.* FROM tags t JOIN mental_model_tags mmt ON t.tag_id = mmt.tag_id WHERE mmt.mm_id = ?').all(mmId);
  const violation = validateTagChangeForDocument(db, (d, sql) => stmt(d, sql), getMmTagRows, mmId, [tagId], [], 'model');
  if (violation.error) {
    sendResponse({
      res, status: 400,
      error: `Mental model ${mmId}: ${violation.error}`,
      code: 'TAXONOMY_CONFLICT',
      logger, method: 'POST', path, duration: Date.now() - start,
    });
    return;
  }

  const result = await addMentalModelTag(db, mmId, tagId);

  handleCrudResult({
    res, result,
    notFoundError: null,
    successStatus: 201,
    successData: { mental_model_id: mmId, tag_id: tagId },
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /mentalmodels/{id}/tags/remove:
 *   post:
 *     summary: Remove a tag from a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [id]
 *             properties:
 *               id: { type: integer, description: 'Tag ID to remove' }
 *     responses:
 *       200:
 *         description: Tag removed
 *       400:
 *         description: Validation error
 *       404:
 *         description: Tag not associated with mental model
 */
router.post('/:id/tags/remove', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/tags/remove`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  const bodyIdCheck = validateBodyId({ req, res, field: 'id', logger, path, start });
  if (!bodyIdCheck.valid) return;
  const tagId = bodyIdCheck.id;

  // Keep the tag set consistent after removal (e.g. no orphaned scope children).
  const getMmTagRows = (mmId) =>
    stmt(db, 'SELECT t.* FROM tags t JOIN mental_model_tags mmt ON t.tag_id = mmt.tag_id WHERE mmt.mm_id = ?').all(mmId);
  const violation = validateTagChangeForDocument(db, (d, sql) => stmt(d, sql), getMmTagRows, mmId, [], [tagId], 'model');
  if (violation.error) {
    sendResponse({
      res, status: 400,
      error: `Mental model ${mmId}: ${violation.error}`,
      code: 'TAXONOMY_CONFLICT',
      logger, method: 'POST', path, duration: Date.now() - start,
    });
    return;
  }

  const result = await removeMentalModelTag(db, mmId, tagId);

  handleCrudResult({
    res, result,
    notFoundError: 'Tag not associated with mental model',
    successStatus: 200,
    successData: { success: true },
    logger, method: 'POST', path, start,
  });
});

/* ═══════════════════════════════════════════
   ENTITIES
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /mentalmodels/{id}/entities:
 *   get:
 *     summary: Get entities associated with a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: List of entities
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Entity'
 *       404:
 *         description: Mental model not found
 */
router.get('/:id/entities', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/entities`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;

  const result = await getMentalModelEntities(db, idCheck.id);

  handleCrudResult({
    res, result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiEntity) : null,
    logger, method: 'GET', path, start,
  });
});

/**
 * @openapi
 * /mentalmodels/{id}/entities/add:
 *   post:
 *     summary: Add an entity to a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [id]
 *             properties:
 *               id: { type: integer, description: 'Entity ID to add' }
 *     responses:
 *       201:
 *         description: Entity added
 *       400:
 *         description: Validation error
 *       404:
 *         description: Mental model or entity not found
 */
router.post('/:id/entities/add', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/entities/add`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  if (!(await requireNonEdgeScopeTemplate(db, res, mmId, path, start))) return;

  const bodyIdCheck = validateBodyId({ req, res, field: 'id', logger, path, start });
  if (!bodyIdCheck.valid) return;
  const entId = bodyIdCheck.id;

  const result = await addMentalModelEntity(db, mmId, entId);

  handleCrudResult({
    res, result,
    notFoundError: null,
    successStatus: 201,
    successData: { mental_model_id: mmId, entity_id: entId },
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /mentalmodels/{id}/entities/remove:
 *   post:
 *     summary: Remove an entity from a mental model
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [id]
 *             properties:
 *               id: { type: integer, description: 'Entity ID to remove' }
 *     responses:
 *       200:
 *         description: Entity removed
 *       400:
 *         description: Validation error
 *       404:
 *         description: Entity not associated with mental model
 */
router.post('/:id/entities/remove', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/entities/remove`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  if (!(await requireNonEdgeScopeTemplate(db, res, mmId, path, start))) return;

  const bodyIdCheck = validateBodyId({ req, res, field: 'id', logger, path, start });
  if (!bodyIdCheck.valid) return;
  const entId = bodyIdCheck.id;

  const result = await removeMentalModelEntity(db, mmId, entId);

  handleCrudResult({
    res, result,
    notFoundError: 'Entity not associated with mental model',
    successStatus: 200,
    successData: { success: true },
    logger, method: 'POST', path, start,
  });
});

/* ═══════════════════════════════════════════
   EDGE-ENTITY PAIRS (edge-scope templates)
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /mentalmodels/{id}/edge-entities:
 *   get:
 *     summary: List exact (from, to) entity pairs attached to an edge-scope template
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: List of attached pairs
 */
router.get('/:id/edge-entities', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/edge-entities`;
  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const pairs = listMentalModelEdgeEntityPairs(db, idCheck.id);
  sendResponse({ res, status: 200, data: pairs.success ? pairs.data : [], logger, method: 'GET', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /mentalmodels/{id}/edge-entities/add:
 *   post:
 *     summary: Attach an exact (from, to) entity pair to an edge-scope template
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [from_ent_id, to_ent_id]
 *             properties:
 *               from_ent_id: { type: integer }
 *               to_ent_id: { type: integer }
 *     responses:
 *       201:
 *         description: Pair attached
 *       400:
 *         description: Validation error (wrong scope, unknown entity)
 */
router.post('/:id/edge-entities/add', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/edge-entities/add`;
  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  const fromCheck = validateBodyId({ req, res, field: 'from_ent_id', logger, path, start });
  if (!fromCheck.valid) return;
  const toCheck = validateBodyId({ req, res, field: 'to_ent_id', logger, path, start });
  if (!toCheck.valid) return;

  try {
    const result = addMentalModelEdgeEntityPair(db, mmId, fromCheck.id, toCheck.id);
    if (!result.success) {
      sendResponse({ res, status: 400, error: result.error, code: result.code || 'DATABASE_ERROR', logger, method: 'POST', path, duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 201, data: result.data, logger, method: 'POST', path, duration: Date.now() - start });
  } catch (err) {
    const status = err.code === 'ENTITY_NOT_FOUND' ? 400 : 400;
    sendResponse({ res, status, error: err.message, code: err.code || 'VALIDATION_ERROR', logger, method: 'POST', path, duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /mentalmodels/{id}/edge-entities/remove:
 *   post:
 *     summary: Remove an exact (from, to) entity pair from an edge-scope template
 *     tags: [MentalModels]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [from_ent_id, to_ent_id]
 *             properties:
 *               from_ent_id: { type: integer }
 *               to_ent_id: { type: integer }
 *     responses:
 *       200:
 *         description: Pair removed
 *       404:
 *         description: Pair not found
 */
router.post('/:id/edge-entities/remove', async (req, res) => {
  const start = Date.now();
  const path = `/mentalmodels/${req.params.id}/edge-entities/remove`;
  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/mentalmodels', start });
  if (!idCheck.valid) return;
  const mmId = idCheck.id;

  const fromCheck = validateBodyId({ req, res, field: 'from_ent_id', logger, path, start });
  if (!fromCheck.valid) return;
  const toCheck = validateBodyId({ req, res, field: 'to_ent_id', logger, path, start });
  if (!toCheck.valid) return;

  const removed = removeMentalModelEdgeEntityPair(db, mmId, fromCheck.id, toCheck.id);
  if (!removed.success || !removed.data) {
    sendResponse({ res, status: 404, error: 'Edge-entity pair not associated with mental model', code: 'NOT_FOUND', logger, method: 'POST', path, duration: Date.now() - start });
    return;
  }
  sendResponse({ res, status: 200, data: { success: true }, logger, method: 'POST', path, duration: Date.now() - start });
});

/* ═══════════════════════════════════════════
   BATCH
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /mentalmodels/batch/updatetags:
 *   post:
 *     summary: Batch add/remove tags across mental models
 *     tags: [MentalModels]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [mental_model_ids]
 *             properties:
 *               mental_model_ids:
 *                 type: array
 *                 items: { type: integer }
 *               tags_to_add:
 *                 type: array
 *                 items: { type: integer }
 *               tags_to_remove:
 *                 type: array
 *                 items: { type: integer }
 *     responses:
 *       200:
 *         description: Batch update summary
 */
router.post('/batch/updatetags', async (req, res) => {
  const start = Date.now();
  const path = '/mentalmodels/batch/updatetags';

  const mmIdsCheck = validateOptionalIdArray({ req, res, field: 'mental_model_ids', logger, path, start });
  if (!mmIdsCheck.valid) return;
  const mmIds = mmIdsCheck.ids;

  if (mmIds.length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'mental_model_ids must be a non-empty array', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  const tagsToAddCheck = validateOptionalIdArray({ req, res, field: 'tags_to_add', logger, path, start });
  if (!tagsToAddCheck.valid) return;
  const tagsToAdd = tagsToAddCheck.ids;

  const tagsToRemoveCheck = validateOptionalIdArray({ req, res, field: 'tags_to_remove', logger, path, start });
  if (!tagsToRemoveCheck.valid) return;
  const tagsToRemove = tagsToRemoveCheck.ids;

  if (tagsToAdd.length === 0 && tagsToRemove.length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'Must provide tags_to_add or tags_to_remove', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  // Taxonomy guard: mental models carry taxonomy CHILDREN only — root tags
  // (MODEL/REFERENCE/CHANGE) are rejected, matching the document rule. Scope
  // tags must not be orphans.
  const getMmTagRows = (mmId) =>
    stmt(db, 'SELECT t.* FROM tags t JOIN mental_model_tags mmt ON t.tag_id = mmt.tag_id WHERE mmt.mm_id = ?').all(mmId);
  for (const mmId of mmIds) {
    const violation = validateTagChangeForDocument(db, (d, sql) => stmt(d, sql), getMmTagRows, mmId, tagsToAdd, tagsToRemove, 'model');
    if (violation.error) {
      const duration = Date.now() - start;
      sendResponse({
        res, status: 400,
        error: `Mental model ${mmId}: ${violation.error}`,
        code: 'TAXONOMY_CONFLICT',
        logger, method: 'POST', path, duration,
      });
      return;
    }
  }

  const result = await batchUpdateMentalModelTags(db, mmIds, tagsToAdd, tagsToRemove);

  if (!result.success) {
    handleCrudResult({ res, result, notFoundError: null, successStatus: 200, logger, method: 'POST', path, start });
    return;
  }

  const { modelsUpdated, tagsAdded, tagsRemoved } = result.data;
  const duration = Date.now() - start;
  sendResponse({
    res, status: 200, data: {
      success: true,
      models_updated: modelsUpdated,
      tags_added: tagsAdded,
      tags_removed: tagsRemoved,
    },
    logger, method: 'POST', path, duration,
  });
});

/**
 * @openapi
 * /mentalmodels/batch/updateentities:
 *   post:
 *     summary: Batch add/remove entities across mental models
 *     tags: [MentalModels]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [mental_model_ids]
 *             properties:
 *               mental_model_ids:
 *                 type: array
 *                 items: { type: integer }
 *               entities_to_add:
 *                 type: array
 *                 items: { type: integer }
 *               entities_to_remove:
 *                 type: array
 *                 items: { type: integer }
 *     responses:
 *       200:
 *         description: Batch update summary
 */
router.post('/batch/updateentities', async (req, res) => {
  const start = Date.now();
  const path = '/mentalmodels/batch/updateentities';

  const mmIdsCheck = validateOptionalIdArray({ req, res, field: 'mental_model_ids', logger, path, start });
  if (!mmIdsCheck.valid) return;
  const mmIds = mmIdsCheck.ids;

  if (mmIds.length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'mental_model_ids must be a non-empty array', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  const entitiesToAddCheck = validateOptionalIdArray({ req, res, field: 'entities_to_add', logger, path, start });
  if (!entitiesToAddCheck.valid) return;
  const entitiesToAdd = entitiesToAddCheck.ids;

  const entitiesToRemoveCheck = validateOptionalIdArray({ req, res, field: 'entities_to_remove', logger, path, start });
  if (!entitiesToRemoveCheck.valid) return;
  const entitiesToRemove = entitiesToRemoveCheck.ids;

  if (entitiesToAdd.length === 0 && entitiesToRemove.length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'Must provide entities_to_add or entities_to_remove', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  for (const mmId of mmIds) {
    if (!(await requireNonEdgeScopeTemplate(db, res, mmId, path, start))) return;
  }

  const result = await batchUpdateMentalModelEntities(db, mmIds, entitiesToAdd, entitiesToRemove);

  if (!result.success) {
    handleCrudResult({ res, result, notFoundError: null, successStatus: 200, logger, method: 'POST', path, start });
    return;
  }

  const { modelsUpdated, entitiesAdded, entitiesRemoved } = result.data;
  const duration = Date.now() - start;
  sendResponse({
    res, status: 200, data: {
      success: true,
      models_updated: modelsUpdated,
      entities_added: entitiesAdded,
      entities_removed: entitiesRemoved,
    },
    logger, method: 'POST', path, duration,
  });
});

/**
 * @openapi
 * /mentalmodels/batch/updateconfig:
 *   post:
 *     summary: Batch update mental model configuration across mental models
 *     tags: [MentalModels]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [mental_model_ids]
 *             properties:
 *               mental_model_ids:
 *                 type: array
 *                 items: { type: integer }
 *               refresh_mode:
 *                 type: string
 *                 enum: ['full', 'delta']
 *               refresh_after_consolidation:
 *                 type: boolean
 *               exclude_all_mental_models:
 *                 type: boolean
 *               max_tokens:
 *                 type: integer
 *                 minimum: 1
 *                 maximum: 8192
 *               budget:
 *                 type: string
 *                 enum: ['low', 'mid', 'high']
 *               fact_types:
 *                 type: array
 *                 items: { type: string, enum: ['world', 'experience', 'observation'] }
 *               tags_match_mode:
 *                 type: string
 *                 enum: ['all_strict', 'any_strict', 'all', 'any']
 *     responses:
 *       200:
 *         description: Batch update summary
 */
router.post('/batch/updateconfig', async (req, res) => {
  const start = Date.now();
  const path = '/mentalmodels/batch/updateconfig';

  const mmIdsCheck = validateOptionalIdArray({ req, res, field: 'mental_model_ids', logger, path, start });
  if (!mmIdsCheck.valid) return;
  const mmIds = mmIdsCheck.ids;

  if (mmIds.length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'mental_model_ids must be a non-empty array', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  const body = req.body;
  const config = {};

  if (body.refresh_mode !== undefined && body.refresh_mode !== null) {
    config.refresh_mode = normaliseRefreshMode(body.refresh_mode);
  }
  if (body.refresh_after_consolidation !== undefined && body.refresh_after_consolidation !== null) {
    config.refresh_after_consolidation = body.refresh_after_consolidation === true;
  }
  if (body.exclude_all_mental_models !== undefined && body.exclude_all_mental_models !== null) {
    config.exclude_all_mental_models = body.exclude_all_mental_models === true;
  }
  if (body.max_tokens !== undefined && body.max_tokens !== null) {
    config.max_tokens = normaliseMaxTokens(body.max_tokens);
  }
  if (body.budget !== undefined && body.budget !== null) {
    config.budget = normaliseBudget(body.budget);
  }
  if (body.fact_types !== undefined && body.fact_types !== null) {
    config.fact_types = normaliseFactTypes(body.fact_types);
  }
  if (body.tags_match_mode !== undefined && body.tags_match_mode !== null) {
    config.tags_match_mode = normaliseTagsMatchMode(body.tags_match_mode);
  }

  if (Object.keys(config).length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'At least one config field is required', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  const result = await batchUpdateMentalModelConfig(db, mmIds, config);

  if (!result.success) {
    handleCrudResult({ res, result, notFoundError: null, successStatus: 200, logger, method: 'POST', path, start });
    return;
  }

  const { modelsUpdated, entitiesUpdated } = result.data;
  const duration = Date.now() - start;
  sendResponse({
    res, status: 200, data: {
      success: true,
      models_updated: modelsUpdated,
      entities_updated: entitiesUpdated,
    },
    logger, method: 'POST', path, duration,
  });
});

export default router;

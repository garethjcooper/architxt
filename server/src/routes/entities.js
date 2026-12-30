import { Router } from 'express';
import { db as singletonDb } from '../db/connection.js';
import { createLogger } from '../utils/logger.js';
import {
  handleDeleteById,
  sendResponse,
  validateId,
  validateBodyId,
  validateRequiredString,
  validateOptionalIdArray,
  validateIdArray,
  handleCrudResult
} from '../utils/route-helpers.js';
import {
  createEntityType,
  updateEntityType,
  deleteEntityType,
  getEntityType,
  listEntityTypes,
  normalizeLikeC4Shape,
} from '../db/crud/entity-types.js';
import {
  createEdgeType,
  updateEdgeType,
  deleteEdgeType,
  getEdgeType,
  listEdgeTypes,
  normalizeEdgeTypeName,
  normalizeDescription,
  normalizeArchimateRelationship,
} from '../db/crud/edge-types.js';
import { buildEdgeVocabularyFragment } from '../prompts/edge-vocabulary.js';
import {
  createEntity,
  updateEntity,
  deleteEntity,
  getEntityWithType,
  listEntitiesWithType,
  getEntityUsageCounts,
  batchUpdateEntityConfig,
  getNextEntityIdForType,
  findDocumentsForEntities,
  listEntitiesForDetection,
} from '../db/crud/entities.js';
import { getDocument } from '../db/crud/documents.js';
import { buildEntityHistogram } from '../services/entity-histogram.js';
import {
  buildEntityInfoMap,
  validateEntityInfoPayload,
} from '../services/entity-info.js';
import {
  resolveEntitiesFromText,
  groupResolvedEntities,
} from '../services/agent/entity-resolver.js';
import {
  createRelation,
  updateRelation,
  deleteRelation,
  listAllRelations,
  listRelations,
} from '../db/crud/entity-type-relations.js';
import {
  createEntityRelation,
  deleteEntityRelation,
  listAllEntityRelations,
  listIncomingForEntity,
  listOutgoingForEntity,
} from '../db/crud/entity-relations.js';

const logger = createLogger('entities-route');
const router = Router();

const getDb = (req) => req.app.locals.db || singletonDb;

/* ─────────── DB → API transforms ─────────── */

const toApiEntityType = (dbRow) => ({
  id: dbRow.et_id,
  type_name: dbRow.et_type_name,
  description: dbRow.et_description,
  id_label: dbRow.et_id_label,
  name_label: dbRow.et_name_label,
  case_match: dbRow.et_case_match,
  word_boundary_match: dbRow.et_word_boundary_match,
  uses_entity_id_pattern: dbRow.et_uses_entity_id_pattern === 1,
  id_format_prefix: dbRow.et_id_format_prefix,
  min_id_digits: dbRow.et_min_id_digits,
  id_separator: dbRow.et_id_separator ?? 'none',
  c4_element: dbRow.et_c4_element,
  archimate_element: dbRow.et_archimate_element,
  likec4_shape: dbRow.et_likec4_shape,
  created_at: dbRow.et_created_at,
  updated_at: dbRow.et_updated_at,
});

const toApiEdgeType = (dbRow) => ({
  id: dbRow.edt_id,
  type_name: dbRow.edt_type_name,
  description: dbRow.edt_description,
  c4_description: dbRow.edt_c4_description,
  archimate_relationship: dbRow.edt_archimate_relationship,
  created_at: dbRow.edt_created_at,
  updated_at: dbRow.edt_updated_at,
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
  type_case_match: dbRow.et_case_match,
  word_boundary_match: dbRow.ent_word_boundary_match,
  type_word_boundary_match: dbRow.et_word_boundary_match,
  type_uses_entity_id_pattern: dbRow.et_uses_entity_id_pattern === 1,
  type_id_format_prefix: dbRow.et_id_format_prefix,
  type_min_id_digits: dbRow.et_min_id_digits,
  type_id_separator: dbRow.et_id_separator ?? 'none',
  generated_by: dbRow.ent_generated_by,
  parent_entity_id: dbRow.parent_entity_id ?? null,
  parent_name: dbRow.parent_name ?? null,
  usage_count: dbRow.usage_count || 0,
  created_at: dbRow.ent_created_at,
  updated_at: dbRow.ent_updated_at,
});

/* ═══════════════════════════════════════════
   ENTITY TYPES
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /entities/types:
 *   get:
 *     summary: List all entity types
 *     tags: [Entities]
 *     responses:
 *       200:
 *         description: Array of entity types
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/EntityType'
 */
router.get('/types', async (req, res) => {
  const start = Date.now();
  const result = await listEntityTypes(getDb(req), { orderBy: 'et_type_name' });
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiEntityType) : null,
    logger,
    method: 'GET',
    path: '/entity-types',
    start,
  });
});

/**
 * @openapi
 * /entities/types:
 *   post:
 *     summary: Create a new entity type
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type_name]
 *             properties:
 *               type_name: { type: string }
 *               description: { type: string }
 *               id_label: { type: string }
 *               name_label: { type: string }
 *               case_match: { type: string, enum: ['insensitive', 'sensitive'], default: 'insensitive', description: 'Case matching rule for entity scan' }
 *               word_boundary_match: { type: string, enum: ['boundaries', 'no-boundaries'], default: 'boundaries', description: 'Word-boundary matching rule for entity scan' }
 *               uses_entity_id_pattern: { type: boolean, default: false, description: 'Whether entities of this type use a formatted entity id pattern' }
 *               id_format_prefix: { type: string, description: 'Alphanumeric prefix for formatted entity ids (e.g. APP)' }
 *               min_id_digits: { type: integer, default: 3, minimum: 1, maximum: 10, description: 'Minimum zero-padded digits in formatted entity ids' }
 *               id_separator: { type: string, enum: ['none', '-'], default: 'none', description: 'Separator between prefix and zero-padded entity id' }
 *               c4_element: { type: string, enum: [Person, SoftwareSystem, Container, Component], nullable: true, description: 'Optional C4 element type for entities of this type' }
 *               archimate_element: { type: string, enum: [BusinessActor, ApplicationComponent, ApplicationService, ApplicationInterface, DataObject], nullable: true, description: 'Optional ArchiMate element type for entities of this type' }
 *               likec4_shape: { type: string, enum: [rectangle, component, storage, cylinder, browser, mobile, person, queue, bucket, document, agent], nullable: true, description: 'Optional LikeC4 shape for the element kind of this entity type' }
 *     responses:
 *       201:
 *         description: Entity type created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id: { type: integer }
 *       400:
 *         description: Validation error
 */
router.post('/types', async (req, res) => {
  const start = Date.now();
  const path = '/entity-types';

  const nameCheck = validateRequiredString({ req, res, field: 'type_name', logger, path, start });
  if (!nameCheck.valid) return;

  let normalizedLikeC4Shape = null;
  if (req.body.likec4_shape !== undefined) {
    try {
      normalizedLikeC4Shape = normalizeLikeC4Shape(req.body.likec4_shape);
    } catch (err) {
      return sendResponse({
        res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
        logger, method: 'POST', path, duration: Date.now() - start,
      });
    }
  }

  const result = await createEntityType(getDb(req), {
    type_name: nameCheck.value,
    description: req.body.description || null,
    id_label: req.body.id_label || null,
    name_label: req.body.name_label || null,
    case_match: req.body.case_match || 'insensitive',
    word_boundary_match: req.body.word_boundary_match || 'boundaries',
    uses_entity_id_pattern: req.body.uses_entity_id_pattern,
    id_format_prefix: req.body.id_format_prefix,
    min_id_digits: req.body.min_id_digits,
    id_separator: req.body.id_separator,
    c4_element: req.body.c4_element,
    archimate_element: req.body.archimate_element,
    likec4_shape: normalizedLikeC4Shape,
  });

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 201,
    successData: result.success ? { id: result.data } : null,
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /entities/types/{id}:
 *   put:
 *     summary: Update an entity type
 *     tags: [Entities]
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
 *               type_name: { type: string }
 *               description: { type: string }
 *               id_label: { type: string }
 *               name_label: { type: string }
 *               case_match: { type: string, enum: ['insensitive', 'sensitive'] }
 *               word_boundary_match: { type: string, enum: ['boundaries', 'no-boundaries'] }
 *               uses_entity_id_pattern: { type: boolean, description: 'Whether entities of this type use a formatted entity id pattern' }
 *               id_format_prefix: { type: string, description: 'Alphanumeric prefix for formatted entity ids (e.g. APP)' }
 *               min_id_digits: { type: integer, minimum: 1, maximum: 10, description: 'Minimum zero-padded digits in formatted entity ids' }
 *               id_separator: { type: string, enum: ['none', '-'], description: 'Separator between prefix and zero-padded entity id' }
 *               c4_element: { type: string, enum: [Person, SoftwareSystem, Container, Component], nullable: true, description: 'Optional C4 element type for entities of this type' }
 *               archimate_element: { type: string, enum: [BusinessActor, ApplicationComponent, ApplicationService, ApplicationInterface, DataObject], nullable: true, description: 'Optional ArchiMate element type for entities of this type' }
 *               likec4_shape: { type: string, enum: [rectangle, component, storage, cylinder, browser, mobile, person, queue, bucket, document, agent], nullable: true, description: 'Optional LikeC4 shape for the element kind of this entity type' }
 *               relations: { type: array, description: 'When present, atomically replaces all relations touching this type (items without id are inserts; existing ids absent from the list are deleted). Omit to leave relations unchanged.', items: { type: object, required: [from_type_id, to_type_id, edge_type_id], properties: { from_type_id: { type: integer }, to_type_id: { type: integer }, edge_type_id: { type: integer }, cardinality: { type: string, default: 'many' }, required: { type: boolean, default: false } } } }
 *     responses:
 *       200:
 *         description: Entity type updated
 *       400:
 *         description: Validation error
 *       404:
 *         description: Entity type not found
 */
router.put('/types/:id', async (req, res) => {
  const start = Date.now();
  const path = `/entity-types/${req.params.id}`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/entity-types', start });
  if (!idCheck.valid) return;

  if (Object.keys(req.body).length === 0) {
    return sendResponse({ res, status: 400, error: 'At least one field is required', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
  }

  let normalizedLikeC4Shape;
  if (req.body.likec4_shape !== undefined) {
    try {
      normalizedLikeC4Shape = normalizeLikeC4Shape(req.body.likec4_shape);
    } catch (err) {
      return sendResponse({
        res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
        logger, method: 'PUT', path, duration: Date.now() - start,
      });
    }
  }

  const hasRelations = Array.isArray(req.body.relations);
  if (hasRelations) {
    for (const [i, rel] of req.body.relations.entries()) {
      if (!rel || typeof rel !== 'object') {
        return sendResponse({ res, status: 400, error: `relations[${i}] must be an object`, code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
      }
      for (const field of ['from_type_id', 'to_type_id', 'edge_type_id']) {
        if (!Number.isInteger(rel[field])) {
          return sendResponse({ res, status: 400, error: `relations[${i}].${field} must be an integer`, code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
        }
      }
    }
  }

  const db = getDb(req);
  const typeRow = getEntityType(db, idCheck.id);
  if (!typeRow.success || !typeRow.data) {
    return sendResponse({ res, status: 404, error: 'Entity type not found', code: 'NOT_FOUND', logger, method: 'PUT', path, duration: Date.now() - start });
  }
  const applyAll = () => {
    const updateResult = updateEntityType(db, idCheck.id, {
      type_name: req.body.type_name,
      description: req.body.description,
      id_label: req.body.id_label,
      name_label: req.body.name_label,
      case_match: req.body.case_match,
      word_boundary_match: req.body.word_boundary_match,
      uses_entity_id_pattern: req.body.uses_entity_id_pattern,
      id_format_prefix: req.body.id_format_prefix,
      min_id_digits: req.body.min_id_digits,
      id_separator: req.body.id_separator,
      c4_element: req.body.c4_element,
      archimate_element: req.body.archimate_element,
      likec4_shape: normalizedLikeC4Shape,
    });
    if (!updateResult.success) throw new Error(updateResult.error);

    if (hasRelations) {
      // Replace semantics: the submitted list is the full set of relations
      // touching this type. Delete existing ones absent from the list, then
      // upsert the submitted ones, all inside the same transaction.
      const existing = listRelations(db).data
        .filter((r) => r.etr_from_type_id === idCheck.id || r.etr_to_type_id === idCheck.id);
      const keepIds = new Set(req.body.relations.map((r) => r.id).filter((v) => Number.isInteger(v)));
      for (const old of existing) {
        if (!keepIds.has(old.etr_id)) {
          const del = deleteRelation(db, old.etr_id);
          if (!del.success) throw new Error(del.error);
        }
      }
      const existingIds = new Set(existing.map((r) => r.etr_id));
      for (const rel of req.body.relations) {
        // Kept rows (id present in the existing set) are unchanged — skip them
        // so the unique (from,to,edge) triple is not violated by a re-insert.
        if (Number.isInteger(rel.id) && existingIds.has(rel.id)) continue;
        const created = createRelation(db, {
          from_type_id: rel.from_type_id,
          to_type_id: rel.to_type_id,
          edge_type_id: rel.edge_type_id,
          cardinality: rel.cardinality,
          required: rel.required,
        });
        if (!created.success) throw new Error(created.error);
      }
    }
    return { ok: true };
  };

  if (hasRelations) {
    // Field update + relation replace in one transaction.
    try {
      db.exec('BEGIN IMMEDIATE');
      applyAll();
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      return sendResponse({ res, status: 400, error: err.message, code: 'DATABASE_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
    }
  } else {
    try {
      applyAll();
    } catch (err) {
      return sendResponse({ res, status: 400, error: err.message, code: 'DATABASE_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
    }
  }

  sendResponse({ res, status: 200, data: { success: true }, logger, method: 'PUT', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /entities/types/{id}:
 *   delete:
 *     summary: Delete an entity type
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Entity type deleted
 *       404:
 *         description: Entity type not found
 */
router.delete('/types/:id', handleDeleteById({
  db: getDb, crudFn: deleteEntityType, resourceName: 'entity type', logger, basePath: '/entity-types',
}));

/* ═══════════════════════════════════════════
   ENTITY TYPE RELATIONS
   ═══════════════════════════════════════════ */

const toApiRelation = (dbRow) => ({
  id: dbRow.etr_id,
  from_type_id: dbRow.etr_from_type_id,
  to_type_id: dbRow.etr_to_type_id,
  edge_type_id: dbRow.etr_edge_type_id,
  from_type_name: dbRow.from_type_name ?? null,
  to_type_name: dbRow.to_type_name ?? null,
  edge_type_name: dbRow.edge_type_name ?? null,
  cardinality: dbRow.etr_cardinality,
  required: dbRow.etr_required === 1,
  created_at: dbRow.etr_created_at,
});

/**
 * @openapi
 * /entities/type-relations:
 *   get:
 *     summary: List all entity type relations
 *     tags: [Entities]
 *     responses:
 *       200:
 *         description: Array of entity type relations
 */
router.get('/type-relations', async (req, res) => {
  const start = Date.now();
  const result = await listAllRelations(getDb(req));
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiRelation) : null,
    logger,
    method: 'GET',
    path: '/entity-type-relations',
    start,
  });
});

/**
 * @openapi
 * /entities/type-relations:
 *   post:
 *     summary: Create an entity type relation
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [from_type_id, to_type_id, edge_type_id]
 *             properties:
 *               from_type_id: { type: integer }
 *               to_type_id: { type: integer }
 *               edge_type_id: { type: integer }
 *               cardinality: { type: string, default: 'many' }
 *               required: { type: boolean, default: false }
 *     responses:
 *       201:
 *         description: Relation created
 *       400:
 *         description: Validation error
 */
router.post('/type-relations', async (req, res) => {
  const start = Date.now();
  const path = '/entity-type-relations';
  const fromCheck = validateBodyId({ req, res, field: 'from_type_id', logger, path, start });
  if (!fromCheck.valid) return;
  const toCheck = validateBodyId({ req, res, field: 'to_type_id', logger, path, start });
  if (!toCheck.valid) return;
  const edgeCheck = validateBodyId({ req, res, field: 'edge_type_id', logger, path, start });
  if (!edgeCheck.valid) return;

  const result = await createRelation(getDb(req), {
    from_type_id: fromCheck.id,
    to_type_id: toCheck.id,
    edge_type_id: edgeCheck.id,
    cardinality: req.body.cardinality,
    required: req.body.required,
  });

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 201,
    successData: result.success ? { id: result.data } : null,
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /entities/type-relations/{id}:
 *   put:
 *     summary: Update an entity type relation (cardinality/required)
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Relation updated
 *       404:
 *         description: Relation not found
 */
router.put('/type-relations/:id', async (req, res) => {
  const start = Date.now();
  const path = '/entity-type-relations';
  const idCheck = validateId({ req, res, logger, path, start });
  if (!idCheck.valid) return;

  const result = await updateRelation(getDb(req), idCheck.id, {
    cardinality: req.body.cardinality,
    required: req.body.required,
  });

  handleCrudResult({
    res, result, notFoundError: 'Relation not found', successStatus: 200,
    successData: { success: true }, logger, method: 'PUT', path, start,
  });
});

/**
 * @openapi
 * /entities/type-relations/{id}:
 *   delete:
 *     summary: Delete an entity type relation
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Relation deleted
 *       404:
 *         description: Relation not found
 */
router.delete('/type-relations/:id', handleDeleteById({
  db: getDb, crudFn: deleteRelation, resourceName: 'entity type relation', logger, basePath: '/entity-type-relations',
}));

/* ═══════════════════════════════════════════
   ENTITY RELATIONS (instance-level links)
   ═══════════════════════════════════════════ */

const toApiEntityRelation = (dbRow) => ({
  id: dbRow.erel_id,
  from_ent_id: dbRow.erel_from_ent_id,
  to_ent_id: dbRow.erel_to_ent_id,
  edge_type_id: dbRow.erel_edge_type_id,
  from_entity_id: dbRow.from_entity_id ?? null,
  from_entity_name: dbRow.from_entity_name ?? null,
  from_type_name: dbRow.from_type_name ?? null,
  to_entity_id: dbRow.to_entity_id ?? null,
  to_entity_name: dbRow.to_entity_name ?? null,
  to_type_name: dbRow.to_type_name ?? null,
  edge_type_name: dbRow.edge_type_name ?? null,
  created_at: dbRow.erel_created_at,
});

/**
 * @openapi
 * /entities/relations:
 *   get:
 *     summary: List all instance-level entity relations
 *     tags: [Entities]
 */
router.get('/relations', async (req, res) => {
  const start = Date.now();
  const result = await listAllEntityRelations(getDb(req));
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiEntityRelation) : null,
    logger,
    method: 'GET',
    path: '/entity-relations',
    start,
  });
});

/**
 * @openapi
 * /entities/relations:
 *   post:
 *     summary: Create an instance relation between two entities
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [from_ent_id, to_ent_id, edge_type_id]
 */
router.post('/relations', async (req, res) => {
  const start = Date.now();
  const path = '/entity-relations';
  const fromCheck = validateBodyId({ req, res, field: 'from_ent_id', logger, path, start });
  if (!fromCheck.valid) return;
  const toCheck = validateBodyId({ req, res, field: 'to_ent_id', logger, path, start });
  if (!toCheck.valid) return;
  const edgeCheck = validateBodyId({ req, res, field: 'edge_type_id', logger, path, start });
  if (!edgeCheck.valid) return;

  const result = await createEntityRelation(getDb(req), {
    from_ent_id: fromCheck.id,
    to_ent_id: toCheck.id,
    edge_type_id: edgeCheck.id,
  });

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 201,
    successData: result.success ? { id: result.data } : null,
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /entities/relations/{id}:
 *   delete:
 *     summary: Delete an instance relation
 *     tags: [Entities]
 */
router.delete('/relations/:id', handleDeleteById({
  db: getDb, crudFn: deleteEntityRelation, resourceName: 'entity relation', logger, basePath: '/entity-relations',
}));

/**
 * @openapi
 * /entities/{id}/relations:
 *   get:
 *     summary: List incoming and outgoing relations for an entity
 *     tags: [Entities]
 */
router.get('/:id/relations', async (req, res) => {
  const start = Date.now();
  const path = '/entity-relations';
  const idCheck = validateId({ req, res, logger, path, start });
  if (!idCheck.valid) return;
  const db = getDb(req);
  const [incoming, outgoing] = await Promise.all([
    listIncomingForEntity(db, idCheck.id),
    listOutgoingForEntity(db, idCheck.id),
  ]);
  const ok = incoming.success && outgoing.success;
  sendResponse({
    res,
    status: ok ? 200 : 500,
    ...(ok
      ? { data: { incoming: incoming.data.map(toApiEntityRelation), outgoing: outgoing.data.map(toApiEntityRelation) } }
      : { error: 'Failed to load relations', code: 'INTERNAL_ERROR' }),
    logger,
    method: 'GET',
    path,
    start,
  });
});

/**
 * @openapi
 * /entities/edge-types:
 *   get:
 *     summary: List all edge types
 *     tags: [Entities]
 *     responses:
 *       200:
 *         description: Array of edge types
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id: { type: integer }
 *                   type_name: { type: string }
 *                   description: { type: string, nullable: true }
 *                   c4_description: { type: string, nullable: true }
 *                   archimate_relationship: { type: string, nullable: true }
 */
router.get('/edge-types', async (req, res) => {
  const start = Date.now();
  const result = await listEdgeTypes(getDb(req), { orderBy: 'edt_type_name' });
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiEdgeType) : null,
    logger,
    method: 'GET',
    path: '/entity-edge-types',
    start,
  });
});

/**
 * @openapi
 * /entities/edge-types/prompt-preview:
 *   get:
 *     summary: Preview the generated edge vocabulary prompt fragment
 *     tags: [Entities]
 *     responses:
 *       200:
 *         description: Markdown edge vocabulary fragment
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 prompt: { type: string }
 */
router.get('/edge-types/prompt-preview', async (req, res) => {
  const start = Date.now();
  const prompt = buildEdgeVocabularyFragment(getDb(req));
  sendResponse({
    res,
    status: 200,
    data: { prompt },
    logger,
    method: 'GET',
    path: '/entity-edge-types/prompt-preview',
    duration: Date.now() - start,
  });
});

/**
 * @openapi
 * /entities/edge-types:
 *   post:
 *     summary: Create a new edge type
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type_name, description]
 *             properties:
 *               type_name: { type: string, description: 'Lowercase slug (letters, digits, hyphens)' }
 *               description: { type: string, description: 'Required human-readable description of the relationship' }
 *               c4_description: { type: string, description: 'Optional C4 relationship phrase' }
 *               archimate_relationship: { type: string, enum: [association, serving, used-by, composition, aggregation, assignment, realization, specialization, influence, triggering, flow, access], description: 'Optional ArchiMate relationship type' }
 *     responses:
 *       201:
 *         description: Edge type created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id: { type: integer }
 *       400:
 *         description: Validation error
 *       409:
 *         description: Edge type name already exists
 */
router.post('/edge-types', async (req, res) => {
  const start = Date.now();
  const path = '/entity-edge-types';

  const nameCheck = validateRequiredString({ req, res, field: 'type_name', logger, path, start });
  if (!nameCheck.valid) return;

  const descCheck = validateRequiredString({ req, res, field: 'description', logger, path, start });
  if (!descCheck.valid) return;

  let normalizedName;
  try {
    normalizedName = normalizeEdgeTypeName(nameCheck.value);
  } catch (err) {
    return sendResponse({
      res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration: Date.now() - start,
    });
  }

  let normalizedArchimate = null;
  if (req.body.archimate_relationship !== undefined && req.body.archimate_relationship !== null && String(req.body.archimate_relationship).trim() !== '') {
    try {
      normalizedArchimate = normalizeArchimateRelationship(req.body.archimate_relationship);
    } catch (err) {
      return sendResponse({
        res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
        logger, method: 'POST', path, duration: Date.now() - start,
      });
    }
  }

  const result = await createEdgeType(getDb(req), {
    type_name: normalizedName,
    description: descCheck.value,
    c4_description: req.body.c4_description || null,
    archimate_relationship: normalizedArchimate,
  });

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 201,
    successData: result.success ? { id: result.data } : null,
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /entities/edge-types/{id}:
 *   get:
 *     summary: Get an edge type by id
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Edge type
 *       404:
 *         description: Edge type not found
 */
router.get('/edge-types/:id', async (req, res) => {
  const start = Date.now();
  const path = `/entity-edge-types/${req.params.id}`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/entity-edge-types', start });
  if (!idCheck.valid) return;

  const result = await getEdgeType(getDb(req), idCheck.id);
  handleCrudResult({
    res, result, notFoundError: 'Edge type not found', successStatus: 200,
    successData: result.success && result.data ? toApiEdgeType(result.data) : null,
    logger, method: 'GET', path, start,
  });
});

/**
 * @openapi
 * /entities/edge-types/{id}:
 *   put:
 *     summary: Update an edge type
 *     tags: [Entities]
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
 *               type_name: { type: string }
 *               description: { type: string }
 *               c4_description: { type: string }
 *               archimate_relationship: { type: string, enum: [association, serving, used-by, composition, aggregation, assignment, realization, specialization, influence, triggering, flow, access] }
 *     responses:
 *       200:
 *         description: Edge type updated
 *       400:
 *         description: Validation error
 *       404:
 *         description: Edge type not found
 */
router.put('/edge-types/:id', async (req, res) => {
  const start = Date.now();
  const path = `/entity-edge-types/${req.params.id}`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/entity-edge-types', start });
  if (!idCheck.valid) return;

  if (Object.keys(req.body).length === 0) {
    return sendResponse({ res, status: 400, error: 'At least one field is required', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
  }

  let updateData = {
    description: req.body.description,
    c4_description: req.body.c4_description,
  };

  if (req.body.type_name !== undefined) {
    try {
      updateData.type_name = normalizeEdgeTypeName(req.body.type_name);
    } catch (err) {
      return sendResponse({
        res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
        logger, method: 'PUT', path, duration: Date.now() - start,
      });
    }
  }

  if (req.body.description !== undefined) {
    try {
      updateData.description = normalizeDescription(req.body.description);
    } catch (err) {
      return sendResponse({
        res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
        logger, method: 'PUT', path, duration: Date.now() - start,
      });
    }
  }

  if (req.body.archimate_relationship !== undefined) {
    try {
      updateData.archimate_relationship = normalizeArchimateRelationship(req.body.archimate_relationship);
    } catch (err) {
      return sendResponse({
        res, status: 400, error: err.message, code: 'VALIDATION_ERROR',
        logger, method: 'PUT', path, duration: Date.now() - start,
      });
    }
  }

  const result = await updateEdgeType(getDb(req), idCheck.id, updateData);

  handleCrudResult({
    res, result, notFoundError: 'Edge type not found', successStatus: 200,
    successData: { success: true }, logger, method: 'PUT', path, start,
  });
});

/**
 * @openapi
 * /entities/edge-types/{id}:
 *   delete:
 *     summary: Delete an edge type
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       204:
 *         description: Edge type deleted
 *       404:
 *         description: Edge type not found
 */
router.delete('/edge-types/:id', handleDeleteById({
  db: getDb, crudFn: deleteEdgeType, resourceName: 'edge type', logger, basePath: '/entity-edge-types',
}));

/**
 * @openapi
 * /entities/types/{id}/next-id:
 *   get:
 *     summary: Get the next formatted entity id for a type
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Next entity id or null if the type has no pattern
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 next_entity_id: { type: string, nullable: true }
 *       404:
 *         description: Entity type not found
 */
router.get('/types/:id/next-id', async (req, res) => {
  const start = Date.now();
  const path = `/entity-types/${req.params.id}/next-id`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/entity-types', start });
  if (!idCheck.valid) return;

  const typeResult = await getEntityType(getDb(req), idCheck.id);
  if (!typeResult.success || !typeResult.data) {
    sendResponse({ res, status: 404, error: 'Entity type not found', code: 'NOT_FOUND', logger, method: 'GET', path, duration: Date.now() - start });
    return;
  }

  const nextIdResult = await getNextEntityIdForType(getDb(req), typeResult.data, { excludeEntityId: req.query.exclude_entity_id });
  const nextId = nextIdResult.success ? nextIdResult.data : null;
  sendResponse({ res, status: 200, data: { next_entity_id: nextId }, logger, method: 'GET', path, duration: Date.now() - start });
});

/* ═══════════════════════════════════════════
   ENTITIES
   ═══════════════════════════════════════════ */

/**
 * @openapi
 * /entities:
 *   get:
 *     summary: List all entities
 *     tags: [Entities]
 *     responses:
 *       200:
 *         description: Array of entities with their type info
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Entity'
 */
router.get('/', async (req, res) => {
  // Add usage count (documents referencing each entity) in a single efficient query.
  // Uses the configured full-text document index to avoid full LIKE scans of doc_content.
  const start = Date.now();
  const listStart = Date.now();
  const result = await listEntitiesWithType(getDb(req));
  logger.info(`GET /entities listEntitiesWithType took ${Date.now() - listStart}ms`);

  if (result.success && result.data.length > 0) {
    const entIds = result.data.map((e) => e.ent_entity_id);
    const countStart = Date.now();
    const countResult = await getEntityUsageCounts(getDb(req), entIds);
    logger.info(`GET /entities getEntityUsageCounts took ${Date.now() - countStart}ms`);
    if (countResult.success) {
      result.data = result.data.map((ent) => ({
        ...ent,
        usage_count: countResult.data.get(ent.ent_entity_id) || 0,
      }));
    }
  }

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 200,
    successData: result.success ? result.data.map(toApiEntity) : null,
    logger, method: 'GET', path: '/entities', start,
  });
});

/**
 * @openapi
 * /entities/info:
 *   post:
 *     summary: Consolidated discoverable info for one or more entities
 *     description: |
 *       Read-only aggregation that returns, for each requested entity id, the
 *       contextual graph node, catalog metadata, system contextual refs,
 *       user-defined template-derived models, plain mental models, and edge
 *       contexts between any pair of requested entities. Optionally fetches
 *       the current Hindsight content for each referenced mental model.
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, entity_ids]
 *             properties:
 *               server_id:
 *                 type: integer
 *                 description: Server ID configured in Architxt
 *               bank_id:
 *                 type: string
 *                 description: Hindsight bank name
 *               entity_ids:
 *                 type: array
 *                 items: { type: string }
 *                 description: Contextual-graph node ids (e.g. "svc:SVC-AAG").
 *               include_content:
 *                 type: boolean
 *                 default: false
 *                 description: Fetch each mental model's content from Hindsight
  *              edge_ids:
  *                type: array
  *                items: { type: string }
  *                description: Optional edge ids to restrict edge-context models to only those edges
     responses:
       200:
 *         description: Consolidated entity info map
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 entities:
 *                   type: object
 *                   additionalProperties:
 *                     type: object
 *                 meta:
 *                   type: object
 *                 content:
 *                   type: object
 *                   nullable: true
 *       400:
 *         description: Validation error
 *       500:
 *         description: Internal error
 */
router.post('/info', async (req, res) => {
  const start = Date.now();
  const path = '/entities/info';

  const validation = validateEntityInfoPayload(req.body);
  if (!validation.valid) {
    sendResponse({
      res, status: 400, error: validation.error, code: validation.code,
      logger, method: 'POST', path, duration: Date.now() - start,
    });
    return;
  }

  const result = await buildEntityInfoMap(
    getDb(req),
    validation.serverId,
    validation.bankId,
    validation.entityIds,
    { includeContent: validation.includeContent, edgeIds: validation.edgeIds },
  );

  if (!result.success) {
    const status = result.code === 'VALIDATION_ERROR' ? 400 : 500;
    sendResponse({
      res, status, error: result.error, code: result.code || 'INTERNAL_ERROR',
      logger, method: 'POST', path, duration: Date.now() - start,
    });
    return;
  }

  sendResponse({
    res, status: 200, data: result.data, logger, method: 'POST', path,
    duration: Date.now() - start,
  });
});

/**
 * @openapi
 * /entities/{id}:
 *   get:
 *     summary: Get a single entity by ID
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Entity found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Entity'
 *       404:
 *         description: Entity not found
 */
router.get('/:id', async (req, res) => {
  const start = Date.now();
  const path = `/entities/${req.params.id}`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/entities', start });
  if (!idCheck.valid) return;

  const result = await getEntityWithType(getDb(req), idCheck.id);

  if (!result || !result.success || !result.data) {
    const duration = Date.now() - start;
    sendResponse({ res, status: 404, error: 'Entity not found', code: 'NOT_FOUND', logger, method: 'GET', path, duration });
    return;
  }

  sendResponse({ res, status: 200, data: toApiEntity(result.data), logger, method: 'GET', path, duration: Date.now() - start });
});

/**
 * @openapi
 * /entities:
 *   post:
 *     summary: Create a new entity
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type_id, entity_id, name]
 *             properties:
 *               type_id: { type: integer }
 *               entity_id: { type: string, description: 'External entity identifier (e.g. SYS-001)' }
 *               name: { type: string }
 *               description: { type: string }
 *               aliases: { type: array, items: { type: string } }
 *               generated_by: { type: string, enum: ['user', 'import'], default: 'user' }
 *               case_match: { type: string, enum: ['insensitive', 'sensitive'], default: 'insensitive', description: 'Case matching rule for entity scan' }
 *               word_boundary_match: { type: string, enum: ['boundaries', 'no-boundaries'], default: 'boundaries', description: 'Word-boundary matching rule for entity scan' }
 *     responses:
 *       201:
 *         description: Entity created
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
  const path = '/entities';

  const entityIdCheck = validateRequiredString({ req, res, field: 'entity_id', logger, path, start });
  if (!entityIdCheck.valid) return;

  const nameCheck = validateRequiredString({ req, res, field: 'name', logger, path, start });
  if (!nameCheck.valid) return;

  const typeIdCheck = validateBodyId({ req, res, field: 'type_id', logger, path, start });
  if (!typeIdCheck.valid) return;

  const result = await createEntity(getDb(req), {
    type_id: typeIdCheck.id,
    entity_id: entityIdCheck.value,
    name: nameCheck.value,
    description: req.body.description || null,
    aliases: Array.isArray(req.body.aliases) ? req.body.aliases : [],
    case_match: req.body.case_match,
    word_boundary_match: req.body.word_boundary_match,
    generated_by: req.body.generated_by || 'user',
    related_entity_id: req.body.related_entity_id ?? null,
    related_edge_type_id: req.body.related_edge_type_id ?? null,
  });

  handleCrudResult({
    res, result, notFoundError: null, successStatus: 201,
    successData: result.success ? { id: result.data } : null,
    logger, method: 'POST', path, start,
  });
});

/**
 * @openapi
 * /entities/{id}:
 *   put:
 *     summary: Update an entity
 *     tags: [Entities]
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
 *               type_id: { type: integer }
 *               entity_id: { type: string }
 *               name: { type: string }
 *               description: { type: string }
 *               aliases: { type: array, items: { type: string } }
 *               generated_by: { type: string, enum: ['user', 'import'] }
 *               case_match: { type: string, enum: ['insensitive', 'sensitive'] }
 *               word_boundary_match: { type: string, enum: ['boundaries', 'no-boundaries'] }
 *     responses:
 *       200:
 *         description: Entity updated
 *       400:
 *         description: Validation error
 *       404:
 *         description: Entity not found
 */
router.put('/:id', async (req, res) => {
  const start = Date.now();
  const path = `/entities/${req.params.id}`;

  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/entities', start });
  if (!idCheck.valid) return;

  if (Object.keys(req.body).length === 0) {
    return sendResponse({ res, status: 400, error: 'At least one field is required', code: 'VALIDATION_ERROR', logger, method: 'PUT', path, duration: Date.now() - start });
  }

  const result = await updateEntity(getDb(req), idCheck.id, {
    type_id: req.body.type_id,
    entity_id: req.body.entity_id,
    name: req.body.name,
    description: req.body.description,
    aliases: req.body.aliases,
    case_match: req.body.case_match,
    word_boundary_match: req.body.word_boundary_match,
    generated_by: req.body.generated_by,
    related_entity_id: req.body.related_entity_id,
    related_edge_type_id: req.body.related_edge_type_id,
  });

  handleCrudResult({
    res, result, notFoundError: 'Entity not found', successStatus: 200,
    successData: { success: true }, logger, method: 'PUT', path, start,
  });
});

/**
 * @openapi
 * /entities/{id}:
 *   delete:
 *     summary: Delete an entity
 *     tags: [Entities]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: Entity deleted
 *       404:
 *         description: Entity not found
 */
router.delete('/:id', handleDeleteById({
  db: getDb, crudFn: deleteEntity, resourceName: 'entity', logger, basePath: '/entities',
}));

/**
 * @openapi
 * /entities/batch/updateconfig:
 *   post:
 *     summary: Batch update entity configuration across entities
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [entity_ids]
 *             properties:
 *               entity_ids:
 *                 type: array
 *                 items: { type: integer }
 *               type_id:
 *                 type: integer
 *               case_match:
 *                 type: string
 *                 enum: ['insensitive', 'sensitive']
 *               word_boundary_match:
 *                 type: string
 *                 enum: ['boundaries', 'no-boundaries']
 *     responses:
 *       200:
 *         description: Batch update summary
 */
router.post('/batch/updateconfig', async (req, res) => {
  const start = Date.now();
  const path = '/entities/batch/updateconfig';

  const idsCheck = validateOptionalIdArray({ req, res, field: 'entity_ids', logger, path, start });
  if (!idsCheck.valid) return;
  const entityIds = idsCheck.ids;

  if (entityIds.length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'entity_ids must be a non-empty array', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  const config = {};
  if (req.body.type_id !== undefined && req.body.type_id !== null) {
    config.type_id = Number(req.body.type_id);
  }
  if (req.body.case_match !== undefined && req.body.case_match !== null) {
    config.case_match = req.body.case_match;
  }
  if (req.body.word_boundary_match !== undefined && req.body.word_boundary_match !== null) {
    config.word_boundary_match = req.body.word_boundary_match;
  }

  if (Object.keys(config).length === 0) {
    const duration = Date.now() - start;
    sendResponse({
      res, status: 400, error: 'At least one config field is required', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration,
    });
    return;
  }

  const result = await batchUpdateEntityConfig(getDb(req), entityIds, config);

  if (!result.success) {
    handleCrudResult({ res, result, notFoundError: null, successStatus: 200, logger, method: 'POST', path, start });
    return;
  }

  const { entitiesUpdated } = result.data;
  const duration = Date.now() - start;
  sendResponse({
    res, status: 200, data: { success: true, entities_updated: entitiesUpdated },
    logger, method: 'POST', path, duration,
  });
});

/**
 * @openapi
 * /entities/documents:
 *   post:
 *     summary: Find documents containing any of the provided entities
 *     description: Uses the full-text document index to return distinct documents whose content matches the entity ids, names, or aliases.
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [entity_ids]
 *             properties:
 *               entity_ids:
 *                 type: array
 *                 items: { type: integer }
 *               limit:
 *                 type: integer
 *                 default: 1000
 *     responses:
 *       200:
 *         description: List of matching documents
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id: { type: integer }
 *                   ext_id: { type: string, nullable: true }
 */
router.post('/documents', async (req, res) => {
  const start = Date.now();
  const path = '/entities/documents';

  const idsCheck = validateIdArray({ req, res, field: 'entity_ids', logger, path, start });
  if (!idsCheck.valid) return;

  const limit = parseInt(req.body.limit, 10) || undefined;
  const result = await findDocumentsForEntities(getDb(req), idsCheck.ids, { limit });

  if (!result.success) {
    handleCrudResult({ res, result, notFoundError: null, successStatus: 200, logger, method: 'POST', path, start });
    return;
  }

  const docs = (result.data || []).map((d) => ({
    id: d.id ?? d.doc_id,
    ext_id: d.ext_id ?? d.doc_ext_id,
    filename: d.filename ?? d.doc_filename,
  }));
  sendResponse({
    res, status: 200, data: docs,
    logger, method: 'POST', path, duration: Date.now() - start,
  });
});

/**
 * @openapi
 * /entities/resolve-from-text:
 *   post:
 *     summary: Resolve catalog entities mentioned in plain text
 *     description: |
 *       Deterministic, catalog-only entity resolution. Parses explicit
 *       [[Name (type:entity_id)]] references, scans clean text against entity
 *       names and aliases, and returns canonical references. No entities are
 *       created or modified.
 *     tags: [Entities]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text:
 *                 type: string
 *                 description: Text to scan for entity references
 *               scope:
 *                 type: string
 *                 description: Optional parent scope — db id or canonical "type:ENTITY-ID" (e.g. "a-sys:SYS-001"). When set, matches whose entity type has a required incoming relation are kept only if the scope entity is their parent or ancestor. Explicit [[...]] tags are never filtered.
 *     responses:
 *       200:
 *         description: Resolved entities
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 entities:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       db_id: { type: integer }
 *                       entity_id: { type: string }
 *                       name: { type: string }
 *                       type_name: { type: string }
 *                       canonical_reference: { type: string }
 *                       matched_text: { type: string }
 *                       from_tag: { type: boolean }
 *       400:
 *         description: Validation error
 */
router.post('/resolve-from-text', async (req, res) => {
  const start = Date.now();
  const path = '/entities/resolve-from-text';

  const textCheck = validateRequiredString({ req, res, field: 'text', logger, path, start });
  if (!textCheck.valid) return;

  const scope = req.body?.scope;
  if (scope !== undefined && scope !== null && typeof scope !== 'string' && typeof scope !== 'number') {
    sendResponse({
      res, status: 400, error: 'scope must be a string (canonical "type:ENTITY-ID") or a numeric db id', code: 'VALIDATION_ERROR',
      logger, method: 'POST', path, duration: Date.now() - start,
    });
    return;
  }

  const result = await resolveEntitiesFromText(getDb(req), textCheck.value, { scope });

  if (!result.success) {
    const status = result.code === 'VALIDATION_ERROR' ? 400 : 500;
    sendResponse({
      res, status, error: result.error, code: result.code,
      logger, method: 'POST', path, duration: Date.now() - start,
    });
    return;
  }

  const entities = groupResolvedEntities(result.data);

  sendResponse({
    res, status: 200, data: { entities },
    logger, method: 'POST', path, duration: Date.now() - start,
  });
});

// Value histogram across the lines of the given documents, with each value
// flagged when it already exists as an entity name or alias.
router.post('/histogram', async (req, res) => {
  const start = Date.now();
  const path = '/entities/histogram';
  const { options, maskTags } = req.body || {};

  const idCheck = validateIdArray({ req, res, field: 'documentIds', logger, path, start });
  if (!idCheck.valid) return;
  const ids = idCheck.ids;
  if (!ids.length) {
    sendResponse({ res, status: 400, error: 'documentIds must be a non-empty array', code: 'VALIDATION_ERROR', logger, method: 'POST', path, duration: Date.now() - start });
    return;
  }

  const db = getDb(req);
  const documents = [];
  for (const id of ids) {
    const docResult = await getDocument(db, id);
    const doc = docResult?.data ?? docResult;
    if (!doc) {
      sendResponse({ res, status: 404, error: `Document ${id} not found`, code: 'NOT_FOUND', logger, method: 'POST', path, duration: Date.now() - start });
      return;
    }
    documents.push({ docId: doc.doc_id, docName: doc.doc_filename || doc.doc_ext_id, content: doc.doc_content || '' });
  }

  const entitiesResult = await listEntitiesForDetection(db);
  const entities = entitiesResult?.data ?? entitiesResult;
  const histogram = buildEntityHistogram(documents, entities, options, maskTags === true);

  sendResponse({
    res, status: 200, data: histogram,
    logger, method: 'POST', path, duration: Date.now() - start,
  });
});

export default router;

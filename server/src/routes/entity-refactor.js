import { Router } from 'express';
import { db as singletonDb } from '../db/connection.js';
import { createLogger } from '../utils/logger.js';
import { sendResponse } from '../utils/route-helpers.js';
import { stmt } from '../cache.js';
import {
  getEntityRefactorImpact,
  removeEntitiesFromDocuments,
  replaceEntities,
  refactorEntityIdentityInDocs,
} from '../services/entity-refactor.js';

const router = Router();
const logger = createLogger('entity-refactor');
const getDb = (req) => req.app.locals.db || singletonDb;

function validateEntityIdArray({ req, res, field, logger, path, start }) {
  const arr = req.body[field];
  if (!Array.isArray(arr) || arr.length === 0 || arr.some((v) => typeof v !== 'string' || !v.trim())) {
    sendResponse({
      res, status: 400,
      error: `${field} must be a non-empty array of entity_id strings`,
      code: 'VALIDATION_ERROR', logger, method: req.method, path, duration: Date.now() - start,
    });
    return { valid: false };
  }
  return { valid: true, ids: arr.map((s) => s.trim()) };
}

function validateRequiredEntityId({ req, res, field, logger, path, start }) {
  const v = req.body[field];
  if (typeof v !== 'string' || !v.trim()) {
    sendResponse({
      res, status: 400,
      error: `${field} must be a non-empty entity_id string`,
      code: 'VALIDATION_ERROR', logger, method: req.method, path, duration: Date.now() - start,
    });
    return { valid: false };
  }
  return { valid: true, value: v.trim() };
}

/**
 * POST /api/v1/entities/refactor/preview
 * Read-only impact analysis for one or more source entities.
 * body: { source_ids: string[] }
 */
router.post('/refactor/preview', (req, res) => {
  const start = Date.now();
  const path = '/entities/refactor/preview';
  const check = validateEntityIdArray({ req, res, field: 'source_ids', logger, path, start });
  if (!check.valid) return;

  const impact = getEntityRefactorImpact(getDb(req), check.ids);
  sendResponse({ res, status: 200, data: impact, logger, method: 'POST', path, duration: Date.now() - start });
});

/**
 * POST /api/v1/entities/refactor/remove
 * Strip entity tags from all documents (keeping matched text), remove
 * junction rows, optionally delete catalog rows.
 * body: { source_ids: string[], delete_entities?: boolean, confirm_models?: boolean }
 */
router.post('/refactor/remove', (req, res) => {
  const start = Date.now();
  const path = '/entities/refactor/remove';
  const check = validateEntityIdArray({ req, res, field: 'source_ids', logger, path, start });
  if (!check.valid) return;

  const deleteEntities = req.body.delete_entities === true;
  if (deleteEntities) {
    const impact = getEntityRefactorImpact(getDb(req), check.ids);
    const hasModelRefs = impact.totals.mentalModelCount > 0 || impact.totals.relationCount > 0;
    if (hasModelRefs && req.body.confirm_models !== true) {
      sendResponse({
        res, status: 409,
        error: 'Entity is referenced by mental models or relations; resubmit with confirm_models=true to delete anyway',
        code: 'IMPACT_CONFLICT',
        data: impact,
        logger, method: 'POST', path, duration: Date.now() - start,
      });
      return;
    }
  }

  const result = removeEntitiesFromDocuments(getDb(req), check.ids, { deleteEntities });
  const docNames = stmt(getDb(req), 'SELECT doc_id, doc_ext_id, doc_filename FROM documents').all()
    .reduce((m, d) => m.set(d.doc_id, d.doc_filename || d.doc_ext_id || `doc ${d.doc_id}`), new Map());
  const perDoc = {
    updated: result.updated.map((u) => ({ ...u, name: docNames.get(u.doc_id) ?? `doc ${u.doc_id}` })),
    failed: result.failed.map((f) => ({ ...f, name: docNames.get(f.doc_id) ?? `doc ${f.doc_id}` })),
  };
  sendResponse({ res, status: 200, data: { success: true, ...result, updated: perDoc.updated, failed: perDoc.failed }, logger, method: 'POST', path, duration: Date.now() - start });
});

/**
 * POST /api/v1/entities/refactor/replace
 * Collapse one or more source entities into a target entity: rewrite tags
 * in place, swap junction rows, report coverage warnings.
 * body: { source_ids: string[], target_entity_id: string }
 */
router.post('/refactor/replace', (req, res) => {
  const start = Date.now();
  const path = '/entities/refactor/replace';
  const check = validateEntityIdArray({ req, res, field: 'source_ids', logger, path, start });
  if (!check.valid) return;
  const targetCheck = validateRequiredEntityId({ req, res, field: 'target_entity_id', logger, path, start });
  if (!targetCheck.valid) return;
  if (check.ids.includes(targetCheck.value)) {
    sendResponse({ res, status: 400, error: 'target_entity_id must not be one of the source_ids', code: 'VALIDATION_ERROR', logger, method: 'POST', path, duration: Date.now() - start });
    return;
  }

  const result = replaceEntities(getDb(req), check.ids, targetCheck.value, { harvestAliases: req.body.harvest_aliases === true });
  if (result.error) {
    sendResponse({ res, status: 404, error: result.error, code: result.code || 'NOT_FOUND', logger, method: 'POST', path, duration: Date.now() - start });
    return;
  }
  sendResponse({ res, status: 200, data: { success: true, ...result }, logger, method: 'POST', path, duration: Date.now() - start });
});

/**
 * POST /api/v1/entities/refactor/identity
 * In-situ rewrite of type:id inside document tags after the catalog row's
 * entity_id or type changed.
 * body: { from_entity_id: string, to_entity_id: string, to_type_name?: string }
 */
router.post('/refactor/identity', (req, res) => {
  const start = Date.now();
  const path = '/entities/refactor/identity';
  const fromCheck = validateRequiredEntityId({ req, res, field: 'from_entity_id', logger, path, start });
  if (!fromCheck.valid) return;
  const toCheck = validateRequiredEntityId({ req, res, field: 'to_entity_id', logger, path, start });
  if (!toCheck.valid) return;
  const toType = typeof req.body.to_type_name === 'string' && req.body.to_type_name.trim()
    ? req.body.to_type_name.trim()
    : undefined;

  const result = refactorEntityIdentityInDocs(getDb(req), fromCheck.value, { entityId: toCheck.value, entityType: toType });
  sendResponse({ res, status: 200, data: { success: true, ...result }, logger, method: 'POST', path, duration: Date.now() - start });
});

export default router;

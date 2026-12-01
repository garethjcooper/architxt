import { Router } from 'express';
import { db } from '../db/connection.js';
import { createLogger } from '../utils/logger.js';
import {
  sendResponse,
  handleCrudResult,
  validateRequiredString,
} from '../utils/route-helpers.js';
import {
  listViewGroupsByBank,
  getViewGroup,
  createViewGroup,
  updateViewGroup,
  deleteViewGroup,
  deleteAllViewGroupsByBank,
} from '../db/crud/view-groups.js';

const logger = createLogger('view-groups-route');
const router = Router({ mergeParams: true });

// DB → API transform
const toApiViewGroup = (dbRow) => ({
  id: dbRow.vgrp_id,
  server_id: dbRow.vgrp_server_id,
  bank_id: dbRow.vgrp_bank_id,
  name: dbRow.vgrp_name,
  description: dbRow.vgrp_description || null,
  created_at: dbRow.vgrp_created_at,
  updated_at: dbRow.vgrp_updated_at,
});

function requireBankParams(req, res, start, path) {
  const serverId = parseInt(req.params.serverId, 10);
  const bankId = req.params.bankId;
  if (Number.isNaN(serverId)) {
    const duration = Date.now() - start;
    sendResponse({
      res,
      status: 400,
      error: `Invalid server id: ${req.params.serverId}`,
      code: 'VALIDATION_ERROR',
      logger,
      method: req.method,
      path,
      duration,
    });
    return null;
  }
  if (!bankId) {
    const duration = Date.now() - start;
    sendResponse({
      res,
      status: 400,
      error: 'bank_id is required',
      code: 'VALIDATION_ERROR',
      logger,
      method: req.method,
      path,
      duration,
    });
    return null;
  }
  return { serverId, bankId };
}

/**
 * @openapi
 * /servers/{serverId}/banks/{bankId}/view-groups:
 *   get:
 *     summary: List view groups for a bank
 *     tags: [ViewGroups]
 */
router.get('/', async (req, res) => {
  const start = Date.now();
  const params = requireBankParams(req, res, start, `/banks/${req.params.bankId}/view-groups`);
  if (!params) return;
  const { serverId, bankId } = params;

  try {
    const result = await listViewGroupsByBank(db, { server_id: serverId, bank_id: bankId });
    handleCrudResult({
      res,
      result,
      notFoundError: null,
      successStatus: 200,
      successData: result.success ? result.data.map(toApiViewGroup) : null,
      logger,
      method: 'GET',
      path: `/banks/${bankId}/view-groups`,
      start,
    });
  } catch (err) {
    sendResponse({
      res,
      status: 500,
      error: err.message,
      code: 'DATABASE_ERROR',
      logger,
      method: 'GET',
      path: `/banks/${bankId}/view-groups`,
      duration: Date.now() - start,
    });
  }
});

/**
 * @openapi
 * /servers/{serverId}/banks/{bankId}/view-groups:
 *   post:
 *     summary: Create a view group
 *     tags: [ViewGroups]
 */
router.post('/', async (req, res) => {
  const start = Date.now();
  const params = requireBankParams(req, res, start, `/banks/${req.params.bankId}/view-groups`);
  if (!params) return;
  const { serverId, bankId } = params;

  const validation = validateRequiredString({
    req,
    res,
    field: 'name',
    logger,
    path: `/banks/${bankId}/view-groups`,
    start,
  });
  if (!validation.valid) return;
  const description = typeof req.body.description === 'string' ? req.body.description : undefined;

  try {
    const result = await createViewGroup(db, {
      server_id: serverId,
      bank_id: bankId,
      name: req.body.name,
      ...(description !== undefined ? { description } : {}),
    });
    if (!result.success) {
      sendResponse({
        res,
        status: 500,
        error: result.error || 'Failed to create view group',
        code: result.code || 'DATABASE_ERROR',
        logger,
        method: 'POST',
        path: `/banks/${bankId}/view-groups`,
        duration: Date.now() - start,
      });
      return;
    }
    sendResponse({
      res,
      status: 201,
      data: { id: result.data },
      logger,
      method: 'POST',
      path: `/banks/${bankId}/view-groups`,
      duration: Date.now() - start,
    });
  } catch (err) {
    sendResponse({
      res,
      status: 500,
      error: err.message,
      code: 'DATABASE_ERROR',
      logger,
      method: 'POST',
      path: `/banks/${bankId}/view-groups`,
      duration: Date.now() - start,
    });
  }
});

/**
 * @openapi
 * /servers/{serverId}/banks/{bankId}/view-groups/{groupId}:
 *   patch:
 *     summary: Update a view group (name and/or description)
 *     tags: [ViewGroups]
 */
router.patch('/:groupId', async (req, res) => {
  const start = Date.now();
  const params = requireBankParams(req, res, start, `/banks/${req.params.bankId}/view-groups/${req.params.groupId}`);
  if (!params) return;
  const { serverId, bankId } = params;
  const groupId = req.params.groupId;

  const hasName = typeof req.body.name === 'string';
  const hasDescription = typeof req.body.description === 'string';
  if (!hasName && !hasDescription) {
    const duration = Date.now() - start;
    sendResponse({
      res,
      status: 400,
      error: 'Provide name and/or description to update',
      code: 'VALIDATION_ERROR',
      logger,
      method: 'PATCH',
      path: `/banks/${bankId}/view-groups/${groupId}`,
      duration,
    });
    return;
  }
  if (hasName && !req.body.name.trim()) {
    const duration = Date.now() - start;
    sendResponse({
      res,
      status: 400,
      error: 'name must be a non-empty string',
      code: 'VALIDATION_ERROR',
      logger,
      method: 'PATCH',
      path: `/banks/${bankId}/view-groups/${groupId}`,
      duration,
    });
    return;
  }

  try {
    const existing = await getViewGroup(db, groupId);
    if (!existing.success || !existing.data || existing.data.vgrp_bank_id !== bankId || existing.data.vgrp_server_id !== serverId) {
      sendResponse({
        res,
        status: 404,
        error: 'View group not found',
        code: 'NOT_FOUND',
        logger,
        method: 'PATCH',
        path: `/banks/${bankId}/view-groups/${groupId}`,
        duration: Date.now() - start,
      });
      return;
    }

    const result = await updateViewGroup(db, groupId, {
      ...(hasName ? { vgrp_name: req.body.name } : {}),
      ...(hasDescription ? { vgrp_description: req.body.description } : {}),
    });
    if (result === null) {
      sendResponse({
        res,
        status: 404,
        error: 'View group not found',
        code: 'NOT_FOUND',
        logger,
        method: 'PATCH',
        path: `/banks/${bankId}/view-groups/${groupId}`,
        duration: Date.now() - start,
      });
      return;
    }

    const refreshed = await getViewGroup(db, groupId);
    sendResponse({
      res,
      status: 200,
      data: refreshed.success ? toApiViewGroup(refreshed.data) : null,
      logger,
      method: 'PATCH',
      path: `/banks/${bankId}/view-groups/${groupId}`,
      duration: Date.now() - start,
    });
  } catch (err) {
    sendResponse({
      res,
      status: 500,
      error: err.message,
      code: 'DATABASE_ERROR',
      logger,
      method: 'PATCH',
      path: `/banks/${bankId}/view-groups/${groupId}`,
      duration: Date.now() - start,
    });
  }
});

/**
 * @openapi
 * /servers/{serverId}/banks/{bankId}/view-groups/{groupId}:
 *   delete:
 *     summary: Delete a view group (its views are cascade-deleted too)
 *     tags: [ViewGroups]
 */
router.delete('/:groupId', async (req, res) => {
  const start = Date.now();
  const params = requireBankParams(req, res, start, `/banks/${req.params.bankId}/view-groups/${req.params.groupId}`);
  if (!params) return;
  const { serverId, bankId } = params;
  const groupId = req.params.groupId;

  try {
    const existing = await getViewGroup(db, groupId);
    if (!existing.success || !existing.data || existing.data.vgrp_bank_id !== bankId || existing.data.vgrp_server_id !== serverId) {
      sendResponse({
        res,
        status: 404,
        error: 'View group not found',
        code: 'NOT_FOUND',
        logger,
        method: 'DELETE',
        path: `/banks/${bankId}/view-groups/${groupId}`,
        duration: Date.now() - start,
      });
      return;
    }

    const result = await deleteViewGroup(db, groupId);
    sendResponse({
      res,
      status: result ? 204 : 404,
      data: null,
      logger,
      method: 'DELETE',
      path: `/banks/${bankId}/view-groups/${groupId}`,
      duration: Date.now() - start,
    });
  } catch (err) {
    sendResponse({
      res,
      status: 500,
      error: err.message,
      code: 'DATABASE_ERROR',
      logger,
      method: 'DELETE',
      path: `/banks/${bankId}/view-groups/${groupId}`,
      duration: Date.now() - start,
    });
  }
});

/**
 * @openapi
 * /servers/{serverId}/banks/{bankId}/view-groups:
 *   delete:
 *     summary: Delete all view groups for a bank (their views are cascade-deleted too)
 *     tags: [ViewGroups]
 */
router.delete('/', async (req, res) => {
  const start = Date.now();
  const params = requireBankParams(req, res, start, `/banks/${req.params.bankId}/view-groups`);
  if (!params) return;
  const { serverId, bankId } = params;

  try {
    const result = await deleteAllViewGroupsByBank(db, { server_id: serverId, bank_id: bankId });
    sendResponse({
      res,
      status: 200,
      data: result,
      logger,
      method: 'DELETE',
      path: `/banks/${bankId}/view-groups`,
      duration: Date.now() - start,
    });
  } catch (err) {
    sendResponse({
      res,
      status: 500,
      error: err.message,
      code: 'DATABASE_ERROR',
      logger,
      method: 'DELETE',
      path: `/banks/${bankId}/view-groups`,
      duration: Date.now() - start,
    });
  }
});

export default router;

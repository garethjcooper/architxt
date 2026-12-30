import { Router } from 'express';
import { createLogger } from '../utils/logger.js';
import { db } from '../db/connection.js';
import { listChanges, getChange, undoChange } from '../db/crud/change-log.js';
import { setActorContext } from '../db/crud/with-change-history.js';

const logger = createLogger('changes-route');
const router = Router();

// Shape a raw ch_* row into the API contract — no DB column names leak.
const toApiChange = (r) => ({
  id: r.ch_id,
  ts: r.ch_ts,
  table: r.ch_table,
  rowId: r.ch_row_id,
  op: r.ch_op,
  before: r.ch_before,
  after: r.ch_after,
  actor: r.ch_actor,
  actorRef: r.ch_actor_ref,
  batch: r.ch_batch,
  undoneBy: r.ch_undone_by,
});

/**
 * @openapi
 * /changes:
 *   get:
 *     summary: List change-log rows (append-only row-level history)
 *     description: |
 *       Newest-first rows from the capped change_log table. Query params:
 *       limit (1-500, default 100), offset, table, rowId, actor, batch.
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 100 }
 *       - in: query
 *         name: table
 *         schema: { type: string }
 *       - in: query
 *         name: rowId
 *         schema: { type: string }
 *       - in: query
 *         name: actor
 *         schema: { type: string, enum: [ui, mcp, sync, system] }
 *       - in: query
 *         name: batch
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Change rows, newest first
 */
router.get('/', (req, res) => {
  const q = req.query;
  const result = listChanges(db, {
    limit: q.limit != null ? Number(q.limit) : undefined,
    offset: q.offset != null ? Number(q.offset) : undefined,
    table: typeof q.table === 'string' ? q.table : undefined,
    rowId: q.rowId != null ? q.rowId : undefined,
    actor: typeof q.actor === 'string' ? q.actor : undefined,
    batch: q.batch != null ? q.batch : undefined,
  });
  if (!result.success) {
    logger.error('change list failed', { error: result.error });
    return res.status(500).json({ error: result.error });
  }
  const changes = result.data.map(toApiChange);
  res.json({ count: changes.length, changes });
});

router.get('/:id', (req, res) => {
  const result = getChange(db, req.params.id);
  if (!result.success) {
    logger.error('change get failed', { error: result.error });
    return res.status(500).json({ error: result.error });
  }
  if (!result.data) return res.status(404).json({ error: 'Change not found' });
  res.json(toApiChange(result.data));
});

/**
 * @openapi
 * /changes/{id}/undo:
 *   post:
 *     summary: Undo a change
 *     description: |
 *       Restores the row state captured in the change's before-image (deletes
 *       the row for an insert, re-inserts it for a delete), appends an
 *       op='undo' row, and marks the original as undone. The log is never
 *       rewritten. Idempotent-safe: undoing an already-undone row returns 409.
 *     responses:
 *       200:
 *         description: Undo applied
 *       404:
 *         description: Change not found
 *       409:
 *         description: Already undone or not undoable
 */
router.post('/:id/undo', (req, res) => {
  const result = undoChange(db, req.params.id);
  if (!result.success) {
    const msg = result.error ?? '';
    if (msg.includes('not found')) return res.status(404).json({ error: msg });
    if (msg.includes('already been undone') || msg.includes('Cannot undo')) {
      return res.status(409).json({ error: msg });
    }
    logger.error('undo failed', { error: msg });
    return res.status(500).json({ error: msg });
  }
  logger.info(`change ${result.data.undone} undone by change ${result.data.undoChangeId}`);
  res.json(result.data);
});

export default router;

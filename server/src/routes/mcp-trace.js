import { Router } from 'express';
import { createLogger } from '../utils/logger.js';
import { db } from '../db/connection.js';
import { listToolCalls, clearToolCalls } from '../db/crud/mcp-trace.js';

const logger = createLogger('mcp-trace-route');
const router = Router();

/**
 * @openapi
 * /mcp/trace:
 *   get:
 *     summary: List recent MCP tool calls (instrumentation trace)
 *     description: |
 *       Returns the newest rows from the capped mcp_tool_calls table — one row per
 *       MCP request with tool name, argument keys (never values), question preview,
 *       knobs, duration, status, isError, result size, a short result preview
 *       (first ~400 chars of the returned payload), and operation_id for async
 *       handles. Query params: limit (1-500, default 200), tool, method, client.
 *       Note: path is relative to the /api/v1 server base, so the full URL is
 *       /api/v1/mcp/trace.
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 200 }
 *       - in: query
 *         name: tool
 *         schema: { type: string }
 *       - in: query
 *         name: method
 *         schema: { type: string }
 *       - in: query
 *         name: client
 *         schema: { type: string }
 *         description: Filter by caller identity (x-architxt-client header value)
 *       - in: query
 *         name: session
 *         schema: { type: string }
 *         description: Filter by conversation label (x-session-id header value)
 *     responses:
 *       200:
 *         description: Trace rows, newest first
 *   delete:
 *     summary: Clear the MCP tool-call trace
 *     description: Deletes all rows from the capped mcp_tool_calls table.
 *     responses:
 *       200:
 *         description: Confirmation with the number of rows removed
 */
router.get('/trace', (req, res) => {
  const limit = req.query.limit != null ? Number(req.query.limit) : undefined;
  const result = listToolCalls(db, {
    limit,
    tool: typeof req.query.tool === 'string' ? req.query.tool : undefined,
    method: typeof req.query.method === 'string' ? req.query.method : undefined,
    client: typeof req.query.client === 'string' ? req.query.client : undefined,
    session: typeof req.query.session === 'string' ? req.query.session : undefined,
  });
  if (!result.success) {
    logger.error('mcp trace list failed', { error: result.error });
    return res.status(500).json({ error: result.error });
  }
  const calls = result.data.map((r) => ({
    ...r,
    mtc_arg_keys: r.mtc_arg_keys ? JSON.parse(r.mtc_arg_keys) : null,
    mtc_params: r.mtc_params ? JSON.parse(r.mtc_params) : null,
  }));
  res.json({ count: calls.length, calls });
});

router.delete('/trace', (req, res) => {
  const result = clearToolCalls(db);
  if (!result.success) {
    logger.error('mcp trace clear failed', { error: result.error });
    return res.status(500).json({ error: result.error });
  }
  logger.info(`MCP trace cleared (${result.data.cleared} rows)`);
  res.json({ cleared: result.data.cleared });
});

export default router;

import { Router } from 'express';
import { mcpHandler, mcpManageHandler } from '../mcp/server.js';
import { db } from '../db/connection.js';
import { recordToolCall as _record, updateToolCall } from '../db/crud/mcp-trace.js';
import { actorContext, setActorContext } from '../db/crud/with-change-history.js';
import { summarizeToolResult } from '../utils/result-preview.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('mcp-route');

/**
 * Per-request actor context for change_log: the mtc_id of the tool call being
 * served, so change rows join to the MCP trace. Set after the trace INSERT,
 * read by CRUD wrappers via withChangeHistory.
 */
export const mcpActorContext = actorContext; // shared ALS: /mcp writes join mcp trace via mtc_id
// Best-effort trace write; never throws into request handling.
const traceToolCall = (row) => {
  try { return _record(db, row); } catch { /* tracing must not break requests */ }
};

// Best-effort trace completion of a pre-inserted row; never throws.
const traceToolCallUpdate = (database, mtcId, fields) => {
  try { updateToolCall(database, mtcId, fields); } catch { /* tracing must not break requests */ }
};

/**
 * Build a stateless MCP endpoint router (2026-07-28 Streamable HTTP).
 * Must be mounted before the SPA catch-all in index.js.
 * The 2026-07-28 era is POST-only; non-POST requests get a JSON-RPC 405
 * instead of falling through to the SPA's text/html catch-all.
 */
const buildMcpRouter = (handler, label) => {
  const router = Router();
  router.all('/', async (req, res) => {
    if (req.method !== 'POST') {
      logger.info(`MCP ${req.method} ${label} -> 405 (${Date.now()}ms)`);
      return res.status(405).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Method not allowed. The 2026-07-28 MCP endpoint is POST-only.' },
      });
    }
    const headers = { ...req.headers };
    // SEP-2243: standardise header casing for the SDK's header router.
    headers['mcp-protocol-version'] = req.headers['mcp-protocol-version'];
    // SEP-2243 cross-check requires Mcp-Name to mirror params.name for tools/call.
    // Some clients send the method name ("tools/call") instead of the tool name; align
    // the header with the body so the request passes validation.
    if (req.body?.method === 'tools/call' && typeof req.body?.params?.name === 'string') {
      headers['mcp-name'] = req.body.params.name;
    }
    const webRequest = new Request(`http://${req.headers.host}${req.originalUrl}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(req.body),
    });
    const method = headers['mcp-method'];
    const tool = headers['mcp-name'] ?? req.body?.params?.name ?? req.body?.params?.uri ?? '';
    const args = req.body?.params?.arguments ?? {};
    // Caller identity for trace correlation. MCP 2026-07-28 is stateless (no
    // session id), so correlate via a custom header the host config sends
    // (mcp_servers.<name>.headers), falling back to a per-request vendor _meta
    // key if the client provides one. Absent -> null (unattributed).
    const client = typeof headers['x-architxt-client'] === 'string' && headers['x-architxt-client']
      ? headers['x-architxt-client'].slice(0, 120)
      : typeof req.body?.params?._meta?.['architxt/caller'] === 'string'
        ? req.body.params._meta['architxt/caller'].slice(0, 120)
        : null;
    // Conversation correlation label (not a credential): caller supplies it per
    // request via the x-session-id header or params._meta['architxt/session'].
    // MCP 2026-07-28 is stateless, so this is the app-level session handle.
    const session = typeof headers['x-session-id'] === 'string' && headers['x-session-id']
      ? headers['x-session-id'].slice(0, 120)
      : typeof req.body?.params?._meta?.['architxt/session'] === 'string'
        ? req.body.params._meta['architxt/session'].slice(0, 120)
        : null;
    const start = Date.now();
    let status = 0;
    // Pre-insert the trace row so the mtc_id is known before the tool runs;
    // change_log rows written by CRUD wrappers then join to it via ch_actor_ref.
    const traceResult = traceToolCall({
      method: method ?? '', tool: `${label}:${tool}`,
      argKeys: method === 'tools/call' ? Object.keys(args) : undefined,
      params: method === 'tools/call' && args && typeof args === 'object'
        ? Object.fromEntries(Object.entries(args).filter(([, v]) =>
            typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
        : undefined,
      client,
      session,
    });
    const mtcId = traceResult?.success ? traceResult.data : null;
    // ALS context is the primary channel; the module-level fallback covers
    // any path where ALS propagation is unavailable.
    const actorCtx = { actor: 'mcp', actorRef: mtcId != null ? String(mtcId) : null };
    try {
      const webResponse = await mcpActorContext.run(actorCtx, () => handler.fetch(webRequest));
      status = webResponse.status;
      res.status(webResponse.status);
      webResponse.headers.forEach((value, key) => res.setHeader(key, value));
      const buf = Buffer.from(await webResponse.arrayBuffer());
      // Log isError tool results so silent tool failures are visible too.
      let toolNote = '';
      let isError = false;
      let operationId = null;
      let resultPreview = null;
      if (method === 'tools/call') {
        try {
          const parsed = JSON.parse(buf.toString('utf8'));
          if (parsed?.result?.isError) { toolNote = ' [tool isError]'; isError = true; }
          // JSON-RPC-level error (e.g. -32601 Method not found for removed-era
          // methods like ping) — counts as an error even though HTTP was 200.
          if (parsed?.error) { toolNote = ` [rpc ${parsed.error.code}]`; isError = true; }
          const text = parsed?.result?.content?.[0]?.text;
          if (text) {
            resultPreview = summarizeToolResult(tool, text);
            const payload = JSON.parse(text);
            if (typeof payload?.operation_id === 'string') operationId = payload.operation_id;
            // get_operation answers nest the polled op under "operation" — capture that too,
            // so the UI can group consecutive polls for the same operation.
            if (tool === 'get_operation' && typeof payload?.operation?.pop_operation_id === 'string') {
              operationId = payload.operation.pop_operation_id;
            }
          }
        } catch { /* non-JSON body */ }
      } else {
        resultPreview = buf.toString('utf8').slice(0, 400);
        // Non-tools/call methods (ping, tools/list, initialize, ...): a JSON-RPC
        // error envelope still means the call failed (e.g. ping on 2026-07-28,
        // which removed the method -> -32601 at HTTP 200/404).
        try {
          const parsed = JSON.parse(buf.toString('utf8'));
          if (parsed?.error) { toolNote = ` [rpc ${parsed.error.code}]`; isError = true; }
        } catch { /* non-JSON body */ }
      }
      logger.info(`MCP ${label} ${method ?? 'unknown'} ${tool} -> ${status}${toolNote} (${Date.now() - start}ms)`);
      // Uniform params column: every scalar arg of every tool call, as JSON.
      // ask's knobs are recorded with their EFFECTIVE (defaulted) values so the
      // trace shows what was actually used, not just what was requested.
      const params = method === 'tools/call' && args && typeof args === 'object'
        ? Object.fromEntries(Object.entries(args).filter(([, v]) =>
            typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
        : undefined;
      if (tool === 'ask' && params) {
        params.budget = typeof args.budget === 'string' ? args.budget : 'low';
        params.mode = args.mode === 'shallow' ? 'shallow' : 'deep';
        params.max_tokens = typeof args.max_tokens === 'number' ? args.max_tokens : 4096;
      }
      // Complete the pre-inserted trace row with the outcome (duration, status,
      // result preview, ...). The row was already inserted before the handler
      // ran so change_log rows could reference its mtc_id.
      if (mtcId != null) {
        traceToolCallUpdate(db, mtcId, {
          preview: typeof args.question === 'string' ? args.question.slice(0, 160)
            : typeof args.query === 'string' ? args.query.slice(0, 160)
            : null,
          params,
          durationMs: Date.now() - start,
          status,
          isError,
          resultBytes: buf.length,
          resultPreview,
          operationId,
        });
      } else {
      traceToolCall({
        method: method ?? '',
        tool: `${label}:${tool}`,
        argKeys: method === 'tools/call' ? Object.keys(args) : undefined,
        preview: typeof args.question === 'string' ? args.question.slice(0, 160)
          : typeof args.query === 'string' ? args.query.slice(0, 160)
          : null,
        params,
        durationMs: Date.now() - start,
        status,
        isError,
        resultBytes: buf.length,
        resultPreview,
        operationId,
        client,
        session,
      });
      }
      res.send(buf);
    } catch (err) {
      status = 500;
      logger.error(`MCP ${label} ${method ?? 'unknown'} ${tool} threw (${Date.now() - start}ms)`, { error: err.message });
      traceToolCall({ method: method ?? '', tool: `${label}:${tool}`, durationMs: Date.now() - start, status, isError: true });
      res.status(500).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32603, message: err.message } });
    } finally {
      setActorContext(null); // don't leak the mcp actor into later REST requests
    }
  });
  return router;
};

// Query surface: POST /mcp. Manage surface: POST /mcp/manage.
export const mcpRoute = buildMcpRouter(mcpHandler, 'query');
export const mcpManageRoute = buildMcpRouter(mcpManageHandler, 'manage');

export default mcpRoute;

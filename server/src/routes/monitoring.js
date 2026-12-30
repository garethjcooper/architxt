import { Router } from 'express';
import { db } from '../db/connection.js';
import { config } from '../config.js';
import { listServers } from '../db/crud/servers.js';
import { listDocuments } from '../db/crud/documents.js';
import { listAllPending } from '../db/crud/pending-operations.js';
import { listToolCalls } from '../db/crud/mcp-trace.js';
import { healthCheck as hindsightHealthCheck } from '../services/hindsight/health.js';
import { probeConsolidationStatus } from '../services/hindsight/consolidation.js';
import { healthCheck as doclingHealthCheck } from '../services/docling/client.js';
import { healthCheck as gotenbergHealthCheck } from '../services/gotenberg/client.js';
import { isServiceAvailable as architxtRepoAvailable } from '../services/architxt-repo/client.js';

const router = Router();

// Match the 5s timeout used by the individual service clients.
const HEALTH_TIMEOUT_MS = 5000;

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);

const checkHttpHealth = async (url) => {
  const start = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return { ok: res.ok, ms: Date.now() - start, url };
  } catch (err) {
    return { ok: false, ms: Date.now() - start, url, error: err.message };
  }
};

/**
 * @openapi
 * /monitoring/overview:
 *   get:
 *     summary: System monitoring overview
 *     description: |
 *       Aggregates health of the architxt server, external services (docling-serve,
 *       Gotenberg, architxt-repo, each configured Hindsight server), internal
 *       daemons, and queue/operation counts. Also returns the newest MCP trace rows
 *       for live caller monitoring. All external checks run in parallel with a
 *       5s timeout each; a failing check degrades only its own entry.
 *     responses:
 *       200:
 *         description: Monitoring overview
 */
router.get('/overview', async (req, res) => {
  const startedAt = Date.now();

  // --- services (external, parallel) ---
  const serviceChecks = await Promise.all([
    withTimeout(doclingHealthCheck(), HEALTH_TIMEOUT_MS).then((ok) => ({
      name: 'docling-serve', url: config.docling.serviceUrl,
      ok: ok === true, detail: ok === true ? 'ok' : 'unreachable', ms: null,
    })),
    withTimeout(gotenbergHealthCheck(), HEALTH_TIMEOUT_MS).then((ok) => ({
      name: 'gotenberg', url: config.gotenberg.url,
      ok: ok === true, detail: ok === true ? 'ok' : 'unreachable', ms: null,
    })),
    withTimeout(architxtRepoAvailable(), HEALTH_TIMEOUT_MS).then((ok) => ({
      name: 'architxt-repo', url: config.architxtRepo.serviceUrl,
      ok: ok === true, detail: ok === true ? 'ok' : 'unreachable', ms: null,
    })),
  ]);

  // Hindsight health — one entry per configured server row.
  const serversResult = listServers(db, {});
  const servers = serversResult.success ? (serversResult.data ?? []) : [];
  const hindsightChecks = await Promise.all(
    servers.map(async (s) => {
      const r = await withTimeout(hindsightHealthCheck(s.svr_id), HEALTH_TIMEOUT_MS);
      return {
        name: `hindsight (server ${s.svr_id}${s.svr_name ? ` — ${s.svr_name}` : ''})`,
        url: null,
        ok: r?.healthy === true,
        detail: r?.healthy ? (r?.version ? `v${r.version}` : 'ok') : (r?.error ?? 'unhealthy'),
      };
    })
  );

  // --- internal server ---
  const self = await checkHttpHealth(`http://127.0.0.1:${config.server.port}/health`);

  // --- daemons (spawned as child processes of this server) ---
  const daemonState = req.app.locals.daemonState ?? {};
  const daemons = [
    { name: 'extract daemon', spawned: daemonState.extract?.spawned ?? false, running: daemonState.extract?.running ?? false, pid: daemonState.extract?.pid ?? null },
    { name: 'hindsight poll daemon', spawned: daemonState.hindsightPoll?.spawned ?? false, running: daemonState.hindsightPoll?.running ?? false, pid: daemonState.hindsightPoll?.pid ?? null },
    { name: 'contextual graph sync daemon', spawned: daemonState.contextualGraphSync?.spawned ?? false, running: daemonState.contextualGraphSync?.running ?? false, pid: daemonState.contextualGraphSync?.pid ?? null },
  ];

  // --- queues / counts (local DB, cheap) ---
  const processingDocs = listDocuments(db, { status: 'processing_extract', limit: 1 }).data?.length ?? 0;
  const processingCount = (() => {
    try {
      const r = db.prepare("SELECT COUNT(*) AS c FROM documents WHERE doc_status = 'processing_extract'").get();
      return r?.c ?? 0;
    } catch { return 0; }
  })();
  const pendingOps = listAllPending(db);
  const pendingCount = pendingOps.success ? (pendingOps.data?.length ?? 0) : 0;
  // Hindsight-side consolidation jobs (pending+processing per server/bank),
  // probed live (10s server-side TTL cache). Failures degrade to null.
  const consolidationProbe = await withTimeout(probeConsolidationStatus(), HEALTH_TIMEOUT_MS * 2)
    .then((r) => r ?? null)
    .catch(() => null);
  // Fetch 200 rows — displayed "rows" count collapsed poll runs, so one row
  // can stand for many raw calls (e.g. get_operation ×18).
  const TRACE_WINDOW = 200;
  const mcpCalls = listToolCalls(db, { limit: TRACE_WINDOW });
  const calls = mcpCalls.success ? mcpCalls.data : [];
  const mcpStats = {
    total_rows_kept: calls.length < TRACE_WINDOW ? calls.length : null, // null = at/over the window; cap is 5000
    last_24h: calls.filter((c) => new Date(c.mtc_ts).getTime() >= Date.now() - 86400000).length,
    errors: calls.filter((c) => c.mtc_is_error).length,
  };

  res.json({
    server: { status: 'ok', env: config.server.env, version: req.app.locals.version ?? null, uptime_s: Math.round(process.uptime()) },
    self_check: self,
    services: [...serviceChecks, ...hindsightChecks],
    mcp_endpoint: { query: '/mcp', manage: '/mcp/manage', protocol: '2026-07-28 POST-only' },
    daemons,
    queues: { documents_processing: processingCount || processingDocs, pending_operations: pendingCount },
    hindsight_consolidation: consolidationProbe,
    mcp_trace: { stats: mcpStats, calls: calls.map((r) => ({ ...r, mtc_arg_keys: r.mtc_arg_keys ? JSON.parse(r.mtc_arg_keys) : null, mtc_params: r.mtc_params ? JSON.parse(r.mtc_params) : null })) },
    checked_at: new Date().toISOString(),
    duration_ms: Date.now() - startedAt,
  });
});

export default router;

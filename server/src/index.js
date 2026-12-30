import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fork } from 'child_process';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { createLogger } from './utils/logger.js';
import { db, closeDatabase } from './db/connection.js';
import { ensureDefaultHindsightServer } from './services/hindsight/seed.js';
import documentsRoute from './routes/documents.js';
import traceProfilesRoute from './routes/trace-profiles.js';
import contextsRoute from './routes/contexts.js';
import tagsRoute from './routes/tags.js';
import serversRoute from './routes/servers.js';
import metadataRoute from './routes/metadata.js';
import hindsightRoute from './routes/hindsight.js';
import entitiesRoute from './routes/entities.js';
import entityRefactorRoute from './routes/entity-refactor.js';
import configRoute from './routes/config.js';
import mentalModelsRoute from './routes/mental-models.js';
import directivesRoute from './routes/directives.js';
import researchRoute from './routes/research.js';
import contextualGraphRoute from './routes/contextual-graph.js';
import bankSettingsRoute from './routes/bank-settings.js';
import viewsRoute from './routes/views.js';
import viewGroupsRoute from './routes/view-groups.js';
import mcpRoute, { mcpManageRoute } from './routes/mcp.js';
import { authMiddleware } from './middleware/auth.js';
import mcpTraceRoute from './routes/mcp-trace.js';
import changesRoute from './routes/changes.js';
import { actorContext, setActorContext } from './db/crud/with-change-history.js';
import monitoringRoute from './routes/monitoring.js';
import swaggerSpecs, { swaggerUi } from './swagger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logger = createLogger('server');

// Resolve version and commit for startup banner
let pkgVersion = '0.0.0';
let commitHash = 'unknown';
try {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  pkgVersion = pkg.version;
} catch { /* ignore */ }
try {
  commitHash = execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..', '..'), encoding: 'utf-8' }).trim();
} catch { /* ignore */ }

// Daemon state
let daemon = null;
let hindsightPollDaemon = null;
let contextualGraphSyncDaemon = null;
let daemonRestartTimer = null;
let hindsightPollRestartTimer = null;
let contextualGraphSyncRestartTimer = null;
const DAEMON_RESTART_DELAY_MS = 5000;


/**
 * Spawn the extract daemon as a child process
 * Controlled by SPAWN_EXTRACT_DAEMON env var (default: true)
 */
function spawnDaemon() {
  if (!config.daemon.spawnExtract) {
    logger.info('Daemon spawning disabled via SPAWN_EXTRACT_DAEMON=false');
    return null;
  }

  const daemonPath = path.join(__dirname, 'daemons', 'extract-daemon.js');
  const child = fork(daemonPath, [], {
    stdio: 'inherit',
    env: process.env
  });

  logger.info('Daemon spawned', { pid: child.pid, path: daemonPath });

  app.locals.daemonState.extract = { spawned: true, running: true, pid: child.pid };

  child.on('exit', (code, signal) => {
    logger.warn('Daemon exited', { code, signal, pid: child.pid });

    app.locals.daemonState.extract = { spawned: true, running: false, pid: null };

    // Clear reference if this was the current daemon
    if (daemon === child) {
      daemon = null;
    }

    // Restart unless we're shutting down
    if (code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGINT') {
      logger.info(`Daemon restart scheduled in ${DAEMON_RESTART_DELAY_MS}ms`);
      daemonRestartTimer = setTimeout(() => {
        daemon = spawnDaemon();
      }, DAEMON_RESTART_DELAY_MS);
    }
  });

  child.on('error', (err) => {
    logger.error('Daemon error', { error: err.message, pid: child.pid });
  });

  return child;
}

/**
 * Spawn the Hindsight poll daemon as a child process
 * Controlled by SPAWN_HINDSIGHT_POLL_DAEMON env var (default: true)
 */
function spawnHindsightPollDaemon() {
  if (!config.daemon.spawnHindsightPoll) {
    logger.info('Hindsight poll daemon spawning disabled via SPAWN_HINDSIGHT_POLL_DAEMON=false');
    return null;
  }

  const daemonPath = path.join(__dirname, 'daemons', 'hindsight-poll', 'poll-daemon.js');
  const child = fork(daemonPath, [], {
    stdio: 'inherit',
    env: process.env,
  });

  logger.info('Hindsight poll daemon spawned', { pid: child.pid, path: daemonPath });

  app.locals.daemonState.hindsightPoll = { spawned: true, running: true, pid: child.pid };

  child.on('exit', (code, signal) => {
    logger.warn('Hindsight poll daemon exited', { code, signal, pid: child.pid });

    app.locals.daemonState.hindsightPoll = { spawned: true, running: false, pid: null };

    if (hindsightPollDaemon === child) {
      hindsightPollDaemon = null;
    }

    if (code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGINT') {
      logger.info(`Hindsight poll daemon restart scheduled in ${DAEMON_RESTART_DELAY_MS}ms`);
      hindsightPollRestartTimer = setTimeout(() => {
        hindsightPollDaemon = spawnHindsightPollDaemon();
      }, DAEMON_RESTART_DELAY_MS);
    }
  });

  child.on('error', (err) => {
    logger.error('Hindsight poll daemon error', { error: err.message, pid: child.pid });
  });

  return child;
}

/**
 * Spawn the contextual-graph sync daemon as a child process
 * Controlled by config.contextualGraph.sync_daemon.enabled (default: false)
 */
function spawnContextualGraphSyncDaemon() {
  if (!config.contextualGraph?.sync_daemon?.enabled) {
    logger.info('Contextual-graph sync daemon disabled via config');
    return null;
  }

  const daemonPath = path.join(__dirname, 'daemons', 'contextual-graph-sync-daemon.js');
  const child = fork(daemonPath, [], {
    stdio: 'inherit',
    env: process.env,
  });

  logger.info('Contextual-graph sync daemon spawned', { pid: child.pid, path: daemonPath });

  app.locals.daemonState.contextualGraphSync = { spawned: true, running: true, pid: child.pid };

  child.on('exit', (code, signal) => {
    logger.warn('Contextual-graph sync daemon exited', { code, signal, pid: child.pid });

    app.locals.daemonState.contextualGraphSync = { spawned: true, running: false, pid: null };

    if (contextualGraphSyncDaemon === child) {
      contextualGraphSyncDaemon = null;
    }

    if (code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGINT') {
      logger.info(`Contextual-graph sync daemon restart scheduled in ${DAEMON_RESTART_DELAY_MS}ms`);
      contextualGraphSyncRestartTimer = setTimeout(() => {
        contextualGraphSyncDaemon = spawnContextualGraphSyncDaemon();
      }, DAEMON_RESTART_DELAY_MS);
    }
  });

  child.on('error', (err) => {
    logger.error('Contextual-graph sync daemon error', { error: err.message, pid: child.pid });
  });

  return child;
}

/**
 * Stop a specific daemon by child process ref
 */
function stopChildDaemon(child, name, signal = 'SIGTERM') {
  if (!child) return Promise.resolve();

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      logger.warn(`${name} did not exit cleanly, forcing`);
      child.kill('SIGKILL');
    }, 10000);

    child.on('exit', () => {
      clearTimeout(timeout);
      resolve();
    });

    child.kill(signal);
  });
}

/**
 * Gracefully stop all daemons
 */
function stopDaemon(signal = 'SIGTERM') {
  // Clear pending restart timers so daemons don't respawn during shutdown
  if (daemonRestartTimer) {
    clearTimeout(daemonRestartTimer);
    daemonRestartTimer = null;
  }
  if (hindsightPollRestartTimer) {
    clearTimeout(hindsightPollRestartTimer);
    hindsightPollRestartTimer = null;
  }
  if (contextualGraphSyncRestartTimer) {
    clearTimeout(contextualGraphSyncRestartTimer);
    contextualGraphSyncRestartTimer = null;
  }
  const promises = [
    stopChildDaemon(daemon, 'Extract daemon', signal),
    stopChildDaemon(hindsightPollDaemon, 'Hindsight poll daemon', signal),
    stopChildDaemon(contextualGraphSyncDaemon, 'Contextual-graph sync daemon', signal),
  ];
  return Promise.all(promises);
}

// Make config available to routes
const app = express();
app.locals.config = config;
// Daemon liveness (child processes spawned below); read by /api/v1/monitoring.
app.locals.daemonState = {
  extract: { spawned: false, running: false, pid: null },
  hindsightPoll: { spawned: false, running: false, pid: null },
  contextualGraphSync: { spawned: false, running: false, pid: null },
};
app.locals.version = { version: pkgVersion, commit: commitHash };

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Attribute REST writes to actor 'ui' in change_log: assign a request id and
// run each request under that actor context (module-level fallback for
// non-ALS paths; MCP path overrides via its own ALS context).
app.use((req, res, next) => {
  const reqId = randomUUID();
  req.requestId = reqId;
  const ctx = { actor: 'ui', actorRef: reqId };
  // ALS is authoritative within this request's async scope; the module-level
  // fallback covers non-async stragglers. Cleared on response finish.
  setActorContext(ctx);
  res.on('finish', () => setActorContext(null));
  actorContext.run(ctx, next);
});

// Optional bearer auth (ARCHITXT_API_KEY). Off when unset (local dev).
// /health stays open for liveness probes.
app.use('/api/v1', authMiddleware);
app.use('/mcp', authMiddleware);

// Routes
app.use('/api/v1/documents', documentsRoute);
app.use('/api/v1/trace-profiles', traceProfilesRoute);
app.use('/api/v1/contexts', contextsRoute);
app.use('/api/v1/tags', tagsRoute);
app.use('/api/v1/servers', serversRoute);
app.use('/api/v1/metadata', metadataRoute);
app.use('/api/v1/hindsight', hindsightRoute);
app.use('/api/v1/entities', entitiesRoute);
app.use('/api/v1/entities', entityRefactorRoute);
app.use('/api/v1/config', configRoute);
app.use('/api/v1/mentalmodels', mentalModelsRoute);
app.use('/api/v1/directives', directivesRoute);
app.use('/api/v1/research', researchRoute);
app.use('/api/v1/contextual-graph', contextualGraphRoute);
app.use('/api/v1/bank-settings', bankSettingsRoute);
app.use('/api/v1/servers/:serverId/banks/:bankId/views', viewsRoute);
app.use('/api/v1/servers/:serverId/banks/:bankId/view-groups', viewGroupsRoute);

// Stateless MCP endpoints (2026-07-28 spec) — must precede the SPA catch-all below.
// Query surface on /mcp; instance administration (health, documents) on /mcp/manage.
app.use('/mcp', mcpRoute);
app.use('/mcp/manage', mcpManageRoute);
app.use('/api/v1/mcp', mcpTraceRoute);
app.use('/api/v1/changes', changesRoute);
app.use('/api/v1/monitoring', monitoringRoute);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Swagger UI
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpecs));

// Serve static UI files (production build output from ui/dist/)
const uiDistPath = path.join(__dirname, '../../ui/dist');

// Pre-empt express.static for extensionless UI routes.
// Next.js static export creates flat .html files (documents.html, tags.html, …).
// express.static sees the matching directory (documents/) and redirects to /documents/,
// which then 404s because there's no index.html inside. We serve the .html file directly.
app.get('/:page', (req, res, next) => {
  const htmlPath = path.join(uiDistPath, `${req.params.page}.html`);
  if (fs.existsSync(htmlPath)) {
    return res.sendFile(htmlPath);
  }
  next();
});

app.use(express.static(uiDistPath));

// SPA fallback: serve index.html for any non-API route that didn't match above
app.get('*', (req, res) => {
  res.sendFile(path.join(uiDistPath, 'index.html'));
});

// Global error handler: catch anything that escapes route try/catch blocks and
// return JSON with enough detail for debugging. Must be the last middleware.
app.use((err, req, res, _next) => {
  logger.error('Unhandled route error', {
    method: req.method,
    path: req.path,
    error: err.message,
    stack: err.stack,
  });
  if (res.headersSent) {
    return;
  }
  res.status(500).json({
    error: err.message || 'Internal server error',
    code: err.code || 'INTERNAL_ERROR',
    path: req.path,
  });
});

// Start server
const server = app.listen(config.server.port, config.server.host, async () => {
  const baseUrl = `http://${config.server.host}:${config.server.port}`;
  const uiAvailable = fs.existsSync(uiDistPath);
  logger.info(`architxt server running at ${baseUrl}`);
  logger.info(`API docs (Swagger): ${baseUrl}/api-docs`);
  logger.info(`Version: ${pkgVersion} (commit: ${commitHash})`);
  if (uiAvailable) {
    logger.info(`UI serving from: ui/dist/ → ${baseUrl}`);
  } else {
    logger.warn(`UI not found: ui/dist/ missing`);
  }

  // Optionally auto-register a default Hindsight server + bank on startup.
  // This is fire-and-forget: the API is up even if Hindsight isn't reachable yet.
  try {
    const seedResult = await ensureDefaultHindsightServer(db);
    if (seedResult.seeded && seedResult.bank) {
      logger.info('Default Hindsight bank ready', {
        bank: seedResult.bank,
        serverId: seedResult.id,
      });
    } else if (seedResult.seeded) {
      logger.info('Default Hindsight server ready', { serverId: seedResult.id });
    }
  } catch (err) {
    logger.error('Failed to seed default Hindsight server', { error: err.message });
  }

  // Spawn daemons after server starts and optional Hindsight seed completes
  daemon = spawnDaemon();
  hindsightPollDaemon = spawnHindsightPollDaemon();
  contextualGraphSyncDaemon = spawnContextualGraphSyncDaemon();
});

// Allow long-running Hindsight research calls (e.g. reflect, dry-run extract) to
// wait for LLM completion. Node defaults: requestTimeout=300s, headersTimeout=60s.
// Bump both to match the 15-minute UI proxy and Hindsight client timeout.
server.requestTimeout = 900000;
server.headersTimeout = 120000;

// Graceful shutdown
let isShuttingDown = false;
const gracefulShutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`${signal} received, stopping daemons first...`);

  // Stop daemons before closing server
  await stopDaemon(signal);

  // If server never started (e.g. startup error), just exit
  if (!server || !server.listening) {
    logger.info('Server was not listening, closing DB and exiting');
    closeDatabase();
    process.exit(1);
  }

  logger.info('Daemon stopped, closing HTTP server...');

  server.close((err) => {
    if (err) {
      logger.error('Error closing server:', err);
      process.exit(1);
    }

    logger.info('HTTP server closed');

    // Close database connection
    closeDatabase();
    process.exit(0);
  });

  // Force exit after 10s if graceful shutdown hangs
  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Catch unhandled errors to prevent hard crashes that orphan daemon children
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { error: err.message, stack: err.stack });
  gracefulShutdown('SIGTERM');
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled rejection', { reason: reason?.message ?? reason, stack: reason?.stack });
  gracefulShutdown('SIGTERM');
});

export default app;

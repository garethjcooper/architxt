/**
 * architxt-repo Service Client
 *
 * HTTP client for architxt-repo (external Node service, Forgejo
 * team-oc/architxt-repo). Sends a repository path or remote git URI; the
 * service analyzes the repo deterministically and returns the graph report
 * as markdown tables, the external surface, and an optional LLM explanation.
 *
 * Environment: ARCHITXT_REPO_SERVICE_URL=http://localhost:5002
 * API: POST /v1/analyze { repo, maxFiles?, explain? }
 *   -> { structured, surface, blocks, edges, explanation, stats }
 *      GET /healthz -> { ok: true }
 */

import { createLogger } from '../../utils/logger.js';
import { config } from '../../config.js';

const logger = createLogger('architxt-repo-client');

const SERVICE_URL = () => config.architxtRepo?.serviceUrl || 'http://localhost:5002';
const TIMEOUT_MS = () => config.architxtRepo?.timeoutMs || 600_000;

/**
 * Analyze a repository via architxt-repo.
 *
 * @param {string} repoUri - Local path, file:// URI, or remote git URI (the service clones remote URIs into its cache)
 * @param {Object} [options] - { maxFiles, explain }
 * @param {AbortSignal} [signal] - Optional AbortSignal to cancel the request
 * @returns {Promise<{structured: string|null, surface: Object|null, blocks: Array, edges: Array, explanation: string|null, stats: Object}>}
 */
export async function analyzeRepository(repoUri, options = {}, signal = null) {
  if (!repoUri || typeof repoUri !== 'string') {
    throw new Error('repo (string) is required');
  }

  const url = `${SERVICE_URL()}/v1/analyze`;
  const startedAt = Date.now();

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS());

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: repoUri, ...options }),
      signal: controller.signal,
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || `architxt-repo request failed (${res.status})`);
      err.status = res.ok ? 502 : res.status;
      throw err;
    }

    logger.info('Repository analyzed via architxt-repo', {
      repo: repoUri,
      durationMs: Date.now() - startedAt,
      files: data.stats?.files ?? 0,
      links: data.stats?.links ?? 0,
    });

    return {
      repo: data.repo ?? null,
      structured: data.structured ?? null,
      surface: data.surface ?? null,
      blocks: Array.isArray(data.blocks) ? data.blocks : [],
      edges: Array.isArray(data.edges) ? data.edges : [],
      explanation: typeof data.explanation === 'string' ? data.explanation : data.explanation?.text ?? null,
      stats: data.stats || {},
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`architxt-repo request timed out or was aborted after ${TIMEOUT_MS()}ms`);
    }
    logger.error('architxt-repo request failed', { repo: repoUri, error: err.message });
    throw err;
  } finally {
    clearTimeout(timeout);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Lightweight health check against the service.
 * @returns {Promise<boolean>}
 */
export async function isServiceAvailable() {
  try {
    const res = await fetch(`${SERVICE_URL()}/healthz`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}

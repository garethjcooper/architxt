/**
 * Hindsight Service Client - Mental Model Operations
 *
 * List mental models in a bank. Callers that need `reflect_response` for
 * structured output should pass `detail: 'full'`.
 */

import { createLogger } from '../../utils/logger.js';
import { getServerConfig } from './config.js';
import { createPendingOperation, findByOperationId } from '../../db/crud/pending-operations.js';
import { db } from '../../db/connection.js';

const logger = createLogger('hindsight-mental-models-client');

const DEFAULT_TIMEOUT_MS = 30000;

function buildHeaders(serverConfig) {
  const headers = { 'Content-Type': 'application/json' };
  if (serverConfig.apiKey) {
    headers['Authorization'] = `Bearer ${serverConfig.apiKey}`;
  }
  return headers;
}

function fetchWithTimeout(url, fetchOptions, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...fetchOptions, signal: controller.signal }).finally(() => clearTimeout(timeoutId));
}

const VALID_DETAIL_LEVELS = new Set(['metadata', 'content', 'full']);

/**
 * List mental models in a bank - GET {server_url}/v1/default/banks/{bank_id}/mental-models
 *
 * @param {number} serverId - Server ID from servers table
 * @param {string} bankId - Bank identifier
 * @param {Object} [options] - Query options
 * @param {number} [options.limit] - Max results
 * @param {number} [options.offset] - Skip N results
 * @param {string} [options.detail] - 'metadata' | 'content' | 'full' (default 'content')
 * @param {number} [options.timeoutMs] - Fetch timeout in milliseconds (default 30000)
 * @returns {Promise<{success: boolean, mentalModels?: Array, total?: number, error?: string}>}
 */
/**
 * Delete a mental model from Hindsight - DELETE {server_url}/v1/default/banks/{bank_id}/mental-models/{ext_id}
 *
 * @param {number} serverId
 * @param {string} bankId
 * @param {string} extId
 * @param {Object} [options]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{success: boolean, error?: string}>}
 */
export async function deleteMentalModel(serverId, bankId, extId, options = {}) {
  const configResult = await getServerConfig(serverId);
  if (!configResult.success) return configResult;
  if (!bankId) return { success: false, error: 'bankId is required' };
  if (!extId) return { success: false, error: 'extId is required' };

  const { serviceUrl } = configResult.config;
  const url = `${serviceUrl}/v1/default/banks/${encodeURIComponent(bankId)}/mental-models/${encodeURIComponent(extId)}`;

  try {
    const response = await fetchWithTimeout(url, {
      method: 'DELETE',
      headers: buildHeaders(configResult.config),
    }, options.timeoutMs);

    // Hindsight returns 204 on success; treat 404 as success (already gone).
    if (!response.ok && response.status !== 404) {
      const errorText = await response.text();
      logger.error('Hindsight deleteMentalModel failed', { serverId, bankId, extId, status: response.status, error: errorText });
      return { success: false, error: `HTTP ${response.status}: ${errorText}` };
    }

    logger.info('Hindsight deleteMentalModel OK', { serverId, bankId, extId, status: response.status });
    return { success: true };
  } catch (error) {
    logger.error('Hindsight deleteMentalModel error', { serverId, bankId, extId, error: error.message });
    return { success: false, error: error.message };
  }
}

/**
 * Refresh a mental model - POST {server_url}/v1/default/banks/{bank_id}/mental-models/{mental_model_id}/refresh
 *
 * This is a long-running async operation. The Hindsight response contains an
 * operation_id which is tracked in pending_operations for the existing poll daemon.
 *
 * @param {number} serverId - Server ID from servers table
 * @param {string} bankId - Bank identifier
 * @param {string} mentalModelId - Mental model id on Hindsight
 * @returns {Promise<{success: boolean, operationId?: string, status?: string, popId?: number|null, error?: string}>}
 */
export async function refreshMentalModel(serverId, bankId, mentalModelId) {
  const configResult = await getServerConfig(serverId);
  if (!configResult.success) return configResult;
  if (!bankId) return { success: false, error: 'bankId is required' };
  if (!mentalModelId) return { success: false, error: 'mentalModelId is required' };

  const { serviceUrl } = configResult.config;
  const url = `${serviceUrl}/v1/default/banks/${encodeURIComponent(bankId)}/mental-models/${encodeURIComponent(mentalModelId)}/refresh`;

  try {
    const response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: buildHeaders(configResult.config),
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('Hindsight refreshMentalModel failed', { serverId, bankId, mentalModelId, status: response.status, error: errorText });
      return { success: false, error: `HTTP ${response.status}: ${errorText}` };
    }

    const data = await response.json();
    logger.info('Hindsight refreshMentalModel OK', { serverId, bankId, mentalModelId, operationId: data.operation_id, status: data.status });

    // Track long-running refresh so the existing poll daemon monitors it.
    // If this operation_id was already tracked by a preceding push, reuse it
    // to avoid duplicate pending rows.
    const existing = findByOperationId(db, data.operation_id);
    if (existing?.success && existing.data) {
      return {
        success: true,
        operationId: data.operation_id,
        status: data.status,
        popId: existing.data.pop_id ?? null,
      };
    }

    const pendingResult = createPendingOperation(db, {
      pop_operation_id: data.operation_id,
      pop_server_id: serverId,
      pop_bank_id: bankId,
      pop_ext_id: mentalModelId,
      pop_action: 'mental_model_refresh',
      pop_status: data.status || 'pending',
    });
    if (!pendingResult.success) {
      logger.warn('Failed to track mental-model refresh operation', { serverId, bankId, mentalModelId, operationId: data.operation_id, error: pendingResult.error });
    }

    return {
      success: true,
      operationId: data.operation_id,
      status: data.status,
      popId: pendingResult.success ? pendingResult.data : null,
    };
  } catch (error) {
    logger.error('Hindsight refreshMentalModel error', { serverId, bankId, mentalModelId, error: error.message });
    return { success: false, error: error.message };
  }
}

export async function listMentalModels(serverId, bankId, options = {}) {
  const configResult = await getServerConfig(serverId);
  if (!configResult.success) return configResult;
  if (!bankId) return { success: false, error: 'bankId is required' };

  const { serviceUrl } = configResult.config;
  const queryParams = new URLSearchParams();
  const detail = VALID_DETAIL_LEVELS.has(options.detail) ? options.detail : 'content';
  queryParams.set('detail', detail);
  if (options.limit !== undefined) queryParams.append('limit', options.limit);
  if (options.offset !== undefined) queryParams.append('offset', options.offset);

  const queryString = queryParams.toString();
  const url = `${serviceUrl}/v1/default/banks/${encodeURIComponent(bankId)}/mental-models${queryString ? '?' + queryString : ''}`;

  try {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: buildHeaders(configResult.config),
    }, options.timeoutMs);

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('Hindsight listMentalModels failed', { serverId, bankId, status: response.status, error: errorText });
      return { success: false, error: `HTTP ${response.status}: ${errorText}` };
    }

    const body = await response.json();

    // Contract: Hindsight returns { items: MentalModel[], limit, offset, total }
    if (!body || typeof body !== 'object' || !Array.isArray(body.items)) {
      logger.error('Unexpected Hindsight listMentalModels response', {
        serverId, bankId, url,
        keys: body ? Object.keys(body) : null,
        type: typeof body,
      });
      return { success: false, error: `Unexpected response: expected { items: MentalModel[] }, got ${typeof body}` };
    }

    const mentalModels = body.items;
    logger.info('Hindsight listMentalModels OK', { serverId, bankId, url, count: mentalModels.length, total: body.total });
    return { success: true, mentalModels, total: body.total ?? mentalModels.length };
  } catch (error) {
    logger.error('Hindsight listMentalModels error', { serverId, bankId, error: error.message });
    return { success: false, error: error.message };
  }
}

/**
 * List ALL mental models in a bank by paging through Hindsight's 1000-item cap.
 *
 * Hindsight rejects limit > 1000 with HTTP 422. Some builds also cap or lie in
 * body.total, so we page until a page returns no new items (with a safety cap)
 * instead of trusting body.total.
 *
 * @param {number} serverId
 * @param {string} bankId
 * @param {Object} [options]
 * @param {string} [options.detail] - 'metadata' | 'content' | 'full' (default 'content')
 * @param {number} [options.timeoutMs] - Per-page fetch timeout (default 30000)
 * @returns {Promise<{success: boolean, mentalModels?: Array, total?: number, error?: string}>}
 */
export async function listAllMentalModels(serverId, bankId, options = {}) {
  const pageSize = 1000;
  const maxPages = 100; // hard safety cap at 100k models
  const allModels = [];
  const seenIds = new Set();

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const offset = pageIndex * pageSize;
    const page = await listMentalModels(serverId, bankId, { ...options, limit: pageSize, offset });
    if (!page.success) {
      logger.error('Hindsight listAllMentalModels page failed', { serverId, bankId, offset, error: page.error });
      return { success: false, error: `Failed to fetch mental models page at offset ${offset}: ${page.error}` };
    }

    const pageModels = page.mentalModels || [];
    const firstId = pageModels[0]?.id ?? null;
    const lastId = pageModels[pageModels.length - 1]?.id ?? null;
    const newModels = pageModels.filter((mm) => {
      if (!mm.id || seenIds.has(mm.id)) return false;
      seenIds.add(mm.id);
      return true;
    });

    logger.info('Hindsight listAllMentalModels page', {
      serverId,
      bankId,
      offset,
      limit: pageSize,
      returned: pageModels.length,
      newIds: newModels.length,
      total: page.total,
      firstId,
      lastId,
      duplicateIds: pageModels.length - newModels.length,
    });

    allModels.push(...newModels);

    // Stop when a page is empty or when every item in it was already seen.
    // Do not trust body.total because some Hindsight builds cap total at 1000
    // alongside the limit cap, which makes total a lie for larger banks.
    if (pageModels.length === 0 || newModels.length === 0) {
      logger.info('Hindsight listAllMentalModels complete', { serverId, bankId, pages: pageIndex + 1, total: page.total, fetched: allModels.length });
      return { success: true, mentalModels: allModels, total: allModels.length };
    }
  }

  logger.warn('Hindsight listAllMentalModels hit safety cap', { serverId, bankId, maxPages, fetched: allModels.length });
  return { success: true, mentalModels: allModels, total: allModels.length };
}

const VALID_TAGS_MATCH_MODES = new Set(['any', 'all', 'any_strict', 'all_strict', 'exact']);
export const SEARCH_MENTAL_MODELS_MAX_LIMIT = 50;

/**
 * Build the query string for the mental-model search endpoint.
 * Pure helper (exported for tests) — no fetch, no server config.
 *
 * @param {Object} options
 * @param {string} options.q - Search query (required, min length 1)
 * @param {number} [options.limit] - Max results; clamped to 1..50 (upstream trims >50, 422 below 1)
 * @param {string[]} [options.tags] - Only return mental models carrying these tags
 * @param {string} [options.tags_match] - any|all|any_strict|all_strict|exact (default 'any')
 * @param {string} [options.tagGroups] - JSON-encoded compound tag filter, passed through verbatim
 * @returns {{ok: true, params: URLSearchParams} | {ok: false, error: string}}
 */
export function buildMentalModelSearchParams(options = {}) {
  const q = typeof options.q === 'string' ? options.q.trim() : '';
  if (!q) return { ok: false, error: 'q is required and must be a non-empty string' };

  const params = new URLSearchParams();
  params.set('q', q);

  let limit = Number(options.limit);
  if (!Number.isFinite(limit)) limit = 10;
  limit = Math.min(Math.max(Math.trunc(limit), 1), SEARCH_MENTAL_MODELS_MAX_LIMIT);
  params.set('limit', String(limit));

  if (options.tags !== undefined && options.tags !== null) {
    if (!Array.isArray(options.tags) || options.tags.some((t) => typeof t !== 'string' || t === '')) {
      return { ok: false, error: 'tags must be an array of non-empty strings' };
    }
    for (const tag of options.tags) params.append('tags', tag);
  }

  const tagsMatch = options.tags_match ?? 'any';
  if (!VALID_TAGS_MATCH_MODES.has(tagsMatch)) {
    return { ok: false, error: `tags_match must be one of ${[...VALID_TAGS_MATCH_MODES].join('|')}, got '${tagsMatch}'` };
  }
  params.set('tags_match', tagsMatch);

  if (options.tag_groups !== undefined && options.tag_groups !== null && options.tag_groups !== '') {
    if (typeof options.tag_groups !== 'string') return { ok: false, error: 'tag_groups must be a JSON-encoded string' };
    params.set('tag_groups', options.tag_groups);
  }

  return { ok: true, params };
}

/**
 * Hybrid search over a bank's mental models (Hindsight 1.3.2+) -
 * GET {server_url}/v1/default/banks/{bank_id}/mental-models/search?q=...&limit=...&tags=...&tags_match=...&tag_groups=...
 *
 * BM25 + vector, RRF-fused, no reranker. Returns ranked hits:
 * { results: [{ id, name, source_query, snippet, score, updated_at }], total }.
 *
 * @param {number} serverId - Server ID from servers table
 * @param {string} bankId - Bank identifier
 * @param {Object} options - See buildMentalModelSearchParams
 * @param {number} [options.timeoutMs] - Fetch timeout in milliseconds (default 30000)
 * @returns {Promise<{success: boolean, results?: Array, total?: number, error?: string}>}
 */
export async function searchMentalModels(serverId, bankId, options = {}) {
  const configResult = await getServerConfig(serverId);
  if (!configResult.success) return configResult;
  if (!bankId) return { success: false, error: 'bankId is required' };

  const built = buildMentalModelSearchParams(options);
  if (!built.ok) return { success: false, error: built.error };

  const { serviceUrl } = configResult.config;
  const url = `${serviceUrl}/v1/default/banks/${encodeURIComponent(bankId)}/mental-models/search?${built.params.toString()}`;

  try {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: buildHeaders(configResult.config),
    }, options.timeoutMs);

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('Hindsight searchMentalModels failed', { serverId, bankId, status: response.status, error: errorText });
      return { success: false, error: `HTTP ${response.status}: ${errorText}` };
    }

    const body = await response.json();

    // Contract (openapi 1.3.2): { results: MentalModelSearchResult[], total: number }
    if (!body || typeof body !== 'object' || !Array.isArray(body.results) || typeof body.total !== 'number') {
      logger.error('Unexpected Hindsight searchMentalModels response', {
        serverId, bankId, url,
        keys: body ? Object.keys(body) : null,
        type: typeof body,
      });
      return { success: false, error: `Unexpected response: expected { results: MentalModelSearchResult[], total: number }, got ${typeof body}` };
    }

    logger.info('Hindsight searchMentalModels OK', { serverId, bankId, url, count: body.results.length, total: body.total });
    return { success: true, results: body.results, total: body.total };
  } catch (error) {
    logger.error('Hindsight searchMentalModels error', { serverId, bankId, error: error.message });
    return { success: false, error: error.message };
  }
}

/**
 * Get a single mental model by external id - GET {server_url}/v1/default/banks/{bank_id}/mental-models/{ext_id}
 *
 * @param {number} serverId - Server ID from servers table
 * @param {string} bankId - Bank identifier
 * @param {string} extId - Mental model external id
 * @param {Object} [options] - Query options
 * @param {string} [options.detail] - 'metadata' | 'content' | 'full' (default 'content')
 * @param {number} [options.timeoutMs] - Fetch timeout in milliseconds (default 30000)
 * @returns {Promise<{success: boolean, mentalModel?: object, error?: string}>}
 */
export async function getMentalModel(serverId, bankId, extId, options = {}) {
  const configResult = await getServerConfig(serverId);
  if (!configResult.success) return configResult;
  if (!bankId) return { success: false, error: 'bankId is required' };
  if (!extId) return { success: false, error: 'extId is required' };

  const { serviceUrl } = configResult.config;
  const queryParams = new URLSearchParams();
  const detail = VALID_DETAIL_LEVELS.has(options.detail) ? options.detail : 'content';
  queryParams.set('detail', detail);

  const queryString = queryParams.toString();
  const url = `${serviceUrl}/v1/default/banks/${encodeURIComponent(bankId)}/mental-models/${encodeURIComponent(extId)}${queryString ? '?' + queryString : ''}`;

  try {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: buildHeaders(configResult.config),
    }, options.timeoutMs);

    if (!response.ok) {
      const errorText = await response.text();
      logger.error('Hindsight getMentalModel failed', { serverId, bankId, extId, status: response.status, error: errorText });
      return { success: false, error: `HTTP ${response.status}: ${errorText}` };
    }

    const mentalModel = await response.json();
    logger.info('Hindsight getMentalModel OK', { serverId, bankId, extId, url });
    return { success: true, mentalModel };
  } catch (error) {
    logger.error('Hindsight getMentalModel error', { serverId, bankId, extId, error: error.message });
    return { success: false, error: error.message };
  }
}

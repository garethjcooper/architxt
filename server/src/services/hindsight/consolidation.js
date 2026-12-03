/**
 * Consolidation probe.
 *
 * Answers "is any consolidation job running on a given Hindsight server?"
 * by listing each bank's operations filtered to type=consolidation with
 * status pending|processing. Results are cached briefly (CONSOLIDATION_TTL_MS)
 * so the 5s top-bar poll and the `/hindsight/consolidation-status` endpoint
 * don't hammer every bank on every tick.
 */
import { createLogger } from '../../utils/logger.js';
import { listServers } from '../../db/crud/servers.js';
import { db } from '../../db/connection.js';
import { listBanks, listOperations } from './index.js';

const logger = createLogger('hindsight-consolidation');

// Hindsight caps `limit` at 100; we only need the total, so ask for 1 row.
const PROBE_LIMIT = 1;
export const CONSOLIDATION_TTL_MS = 10000;

let cache = { at: 0, data: null };

/**
 * Probe one server: list its banks, then per bank count pending + processing
 * consolidation operations.
 * @returns {Promise<{server_id, name, base_url, ok, error?, banks: Array<{bank_id, pending, processing, total}>}>}
 */
async function probeServer(server) {
  const banksResult = await listBanks(server.svr_id);
  if (!banksResult.success) {
    return { server_id: server.svr_id, name: server.svr_name, base_url: server.svr_base_url, ok: false, error: banksResult.error, banks: [] };
  }
  const banks = (banksResult.banks || []).filter((b) => b.name).map((b) => b.name);
  const probed = await Promise.all(
    banks.map(async (bankId) => {
      const pending = await listOperations(server.svr_id, bankId, { type: 'consolidation', status: 'pending', limit: PROBE_LIMIT });
      const processing = await listOperations(server.svr_id, bankId, { type: 'consolidation', status: 'processing', limit: PROBE_LIMIT });
      if (!pending.success || !processing.success) {
        return { bank_id: bankId, pending: 0, processing: 0, total: 0, error: pending.error || processing.error };
      }
      const p = pending.total ?? 0;
      const r = processing.total ?? 0;
      return { bank_id: bankId, pending: p, processing: r, total: p + r };
    })
  );
  return { server_id: server.svr_id, name: server.svr_name, base_url: server.svr_base_url, ok: true, banks: probed };
}

/**
 * Probe all configured Hindsight servers for running consolidation jobs.
 * Cached for CONSOLIDATION_TTL_MS; pass { fresh: true } to bypass the cache.
 * @param {{fresh?: boolean}} [opts]
 */
export async function probeConsolidationStatus({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && cache.data && now - cache.at < CONSOLIDATION_TTL_MS) {
    return cache.data;
  }
  const serversResult = listServers(db, {});
  const servers = serversResult.success ? (serversResult.data ?? []) : [];
  const result = {
    checked_at: new Date().toISOString(),
    servers: await Promise.all(servers.map((s) => probeServer(s))),
  };
  cache = { at: now, data: result };
  logger.debug('Consolidation probe complete', {
    servers: result.servers.map((s) => ({
      server_id: s.server_id,
      ok: s.ok,
      consolidating: s.banks.filter((b) => b.total > 0).length,
    })),
  });
  return result;
}

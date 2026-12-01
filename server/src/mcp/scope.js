import { stmt } from '../cache.js';

/**
 * Resolve MCP scope (server_id, bank_id) for tools that query Hindsight.
 *
 * Resolution order:
 *  1. Explicit args win.
 *  2. If omitted, fall back to the server flagged svr_mcp_default=1 and its
 *     svr_mcp_default_bank (bank name).
 *  3. If no default is configured, return a structured error listing what is
 *     available so the caller can self-correct.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{server_id?: number|null, bank_id?: string|null}} args
 * @returns {{ok: true, server_id: number, bank_id: string|null}
 *          | {ok: false, error: string, servers: Array}}
 */
export function resolveMcpScope(db, args = {}) {
  const { server_id, bank_id } = args;

  // bank_id is optional for server-scoped endpoints (e.g. chunks); only an
  // explicit bank_id or a configured default counts as "resolved".
  if (server_id != null && (bank_id != null && bank_id !== '')) {
    return { ok: true, server_id, bank_id };
  }

  const defaultServer = stmt(db, 'SELECT svr_id, svr_name, svr_mcp_default_bank FROM servers WHERE svr_mcp_default = 1 ORDER BY svr_id LIMIT 1').get();

  if (!defaultServer) {
    const servers = stmt(db, 'SELECT svr_id AS id, svr_name AS name FROM servers ORDER BY svr_id').all();
    return {
      ok: false,
      error: 'No server_id/bank_id given and no MCP default configured (servers.svr_mcp_default). Pass explicit server_id and bank_id, or set an MCP default server.',
      servers,
    };
  }

  const resolvedServerId = server_id ?? defaultServer.svr_id;
  const resolvedBank = bank_id ?? defaultServer.svr_mcp_default_bank ?? null;

  // Bank may legitimately be null for server-scoped calls (chunks endpoint).
  if (!resolvedBank && bank_id !== undefined) {
    return { ok: true, server_id: resolvedServerId, bank_id: null };
  }
  if (!resolvedBank) {
    return {
      ok: false,
      error: `MCP default server ${defaultServer.svr_id} has no svr_mcp_default_bank set. Pass an explicit bank_id or configure svr_mcp_default_bank.`,
      servers: [{ id: defaultServer.svr_id, name: defaultServer.svr_name }],
    };
  }

  return { ok: true, server_id: resolvedServerId, bank_id: resolvedBank };
}

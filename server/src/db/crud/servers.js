import { createBaseCrud } from '../base.js';
import { stmt } from '../../cache.js';
import { requireString, dbExec } from '../../utils/db-helpers.js';
import { validateContextualGraphBanks } from '../../services/contextual-graph/server-bank-config.js';

const TABLE = 'servers';
const PK = 'svr_id';
const JSON_FIELDS = ['svr_contextual_graph_banks'];  // Stored as JSON array

// Use base for generic operations with integer primary key
const base = createBaseCrud(TABLE, PK, JSON_FIELDS, { pkType: 'integer' });

// Export generated base functions
export const getServer = base.get;
export const listServers = base.list;
export const deleteServer = base.del;

/**
 * Create server - expects DB field names from route layer
 * @param {Object} db - Database connection
 * @param {Object} data - Must have svr_base_url, optional svr_name, svr_api_key, svr_api_version
 */
export const createServer = (db, data) => dbExec(() => {
  // Route layer already validated API fields and translated to DB names
  const baseUrl = data.svr_base_url;
  
  // This should already be validated by route layer
  if (!baseUrl) throw new Error('Internal: svr_base_url is required');
  
  const sql = `INSERT INTO ${TABLE} (svr_base_url, svr_name, svr_api_key, svr_api_version, svr_contextual_graph_banks, svr_mcp_default, svr_mcp_default_bank) VALUES (?, ?, ?, ?, ?, ?, ?)`;
  const mcpDefault = data.svr_mcp_default ? 1 : 0;
  const result = stmt(db, sql).run(
    baseUrl,
    data.svr_name || null,
    data.svr_api_key || null,
    data.svr_api_version || null,
    data.svr_contextual_graph_banks !== undefined ? JSON.stringify(data.svr_contextual_graph_banks) : null,
    mcpDefault,
    data.svr_mcp_default_bank || null
  );

  // Only one server can be the MCP default
  if (mcpDefault) {
    stmt(db, `UPDATE ${TABLE} SET svr_mcp_default = 0 WHERE ${PK} != ?`).run(result.lastInsertRowid);
  }

  return result.lastInsertRowid;
}, 'servers.create');

/**
 * Update server - expects DB field names from route layer
 * @param {Object} db - Database connection
 * @param {number} id - Server ID (INTEGER primary key)
 * @param {Object} data - Fields to update (svr_base_url, svr_name, svr_api_key, svr_api_version)
 * @returns {Promise<{success: true, data: boolean}|{success: false, error: string, code: string}>}
 */
export const updateServer = (db, id, data) => dbExec(() => {
  // Build dynamic update based on provided fields
  const updates = [];
  const values = [];
  
  if (data.svr_base_url !== undefined) {
    requireString('svr_base_url', data.svr_base_url);
    updates.push('svr_base_url = ?');
    values.push(data.svr_base_url);
  }
  
  if (data.svr_name !== undefined) {
    updates.push('svr_name = ?');
    values.push(data.svr_name || null);
  }
  
  if (data.svr_api_key !== undefined) {
    updates.push('svr_api_key = ?');
    values.push(data.svr_api_key || null);
  }
  
  if (data.svr_api_version !== undefined) {
    updates.push('svr_api_version = ?');
    values.push(data.svr_api_version || null);
  }
  
  if (data.svr_contextual_graph_banks !== undefined) {
    const validated = validateContextualGraphBanks(data.svr_contextual_graph_banks, db);
    if (!validated.success) {
      throw new Error(validated.error);
    }
    updates.push('svr_contextual_graph_banks = ?');
    values.push(JSON.stringify(validated.data));
  }

  if (data.svr_mcp_default !== undefined) {
    updates.push('svr_mcp_default = ?');
    values.push(data.svr_mcp_default ? 1 : 0);
  }

  if (data.svr_mcp_default_bank !== undefined) {
    updates.push('svr_mcp_default_bank = ?');
    values.push(data.svr_mcp_default_bank || null);
  }

  if (updates.length === 0) {
    throw new Error('No fields to update');
  }

  updates.push('svr_updated_at = CURRENT_TIMESTAMP');
  values.push(id);

  const sql = `UPDATE ${TABLE} SET ${updates.join(', ')} WHERE ${PK} = ?`;
  const result = stmt(db, sql).run(...values);

  // Only one server can be the MCP default
  if (data.svr_mcp_default) {
    stmt(db, `UPDATE ${TABLE} SET svr_mcp_default = 0 WHERE ${PK} != ?`).run(id);
  }
  
  // Return null if no row was updated (not found), true otherwise
  return result.changes > 0 ? true : null;
}, 'servers.update');

import { z } from 'zod';
import { db } from '../../db/connection.js';
import { errorResult } from '../helpers.js';
import { listSessionsByServerBank, listStepsForSession, getSession, updateSession, deleteSessionWithSteps, createSession } from '../../db/crud/research.js';
import { resolveMcpScope } from '../scope.js';

export function registerResearchTools(server) {
  server.registerTool(
    'list_sessions',
    {
      description: 'COST 0 · local read · ms. List research sessions (workspaces) in the resolved scope, newest first: id, title, status, scope entity ids, created/updated. Use before save_curated_page to pick the workspace session_id — or to confirm which session a curated page lives in. Omit server_id/bank_id to use the MCP default scope.',
      inputSchema: {
        status: z.enum(['active', 'closed', 'archived']).optional().describe('Filter by session status (default: all)'),
        limit: z.number().int().min(1).max(100).optional().describe('Max rows (default 50)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ status, limit, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const listed = listSessionsByServerBank(db, scope.server_id, scope.bank_id);
      const rows = Array.isArray(listed?.data ?? listed) ? (listed.data ?? listed) : [];
      const items = rows
        .filter((s) => !status || s.rs_status === status)
        .slice(0, limit ?? 50)
        .map((s) => ({
          id: s.rs_id,
          title: s.rs_title,
          status: s.rs_status,
          ...(s.rs_description ? { description: s.rs_description } : {}),
          scope_entity_ids: s.rs_scope_entity_ids ?? [],
          created_at: s.rs_created_at,
          updated_at: s.rs_updated_at,
        }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: items.length, server_id: scope.server_id, bank_id: scope.bank_id, sessions: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'create_session',
    {
      description: 'COST 0 · local write · ms. Create a new research session (workspace) in the resolved scope and return its id — pass that id as session_id to save_curated_page. Minimal input: a title. Optional scope_entity_ids attaches graph entities to the session scope.',
      inputSchema: {
        title: z.string().min(1).describe('Session (workspace) title'),
        description: z.string().optional().describe('Optional free-text description'),
        scope_entity_ids: z.array(z.string().min(1)).optional().describe('Optional graph entity ids to scope the session to'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ title, description, scope_entity_ids, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const created = createSession(db, {
        rs_title: title.trim(),
        rs_description: description ?? null,
        rs_server_id: scope.server_id,
        rs_bank_id: scope.bank_id,
        rs_viewpoint_ids: [],
        rs_scope_entity_ids: scope_entity_ids ?? null,
        rs_status: 'active',
      });
      if (!created.success) return errorResult(created.error || 'createSession failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'created', session: { id: created.data, title: title.trim(), server_id: scope.server_id, bank_id: scope.bank_id } }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'update_session',
    {
      description: 'COST 0 · local write · ms. Patch a research session (workspace) in the resolved scope — the same updates the UI performs: rename it and/or set its description (pass empty string to clear). PARTIAL update: only supplied fields are written. Status/scope changes (archive/restore) are parked until the UI exposes them via MCP. The session must exist in the resolved scope.',
      inputSchema: {
        session_id: z.number().int().describe('Session id as returned by create_session / list_sessions'),
        title: z.string().min(1).optional().describe('New session (workspace) title'),
        description: z.string().optional().describe('New session description; pass empty string to clear'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ session_id, title, description, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const existing = getSession(db, session_id);
      const row = existing?.data ?? existing;
      if (!row || row.rs_server_id !== scope.server_id || row.rs_bank_id !== scope.bank_id) {
        return errorResult(`session ${session_id} not found in resolved scope (server ${scope.server_id}, bank ${scope.bank_id})`);
      }
      const updates = {};
      if (title !== undefined) updates.rs_title = title.trim();
      if (description !== undefined) updates.rs_description = description.trim() || null;
      if (Object.keys(updates).length === 0) return errorResult('No fields to update (supply title and/or description)');
      const updated = updateSession(db, session_id, updates);
      if (!updated?.success) return errorResult(updated?.error || 'updateSession failed');
      const refreshedR = getSession(db, session_id);
      const refreshed = refreshedR?.data ?? refreshedR;
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'updated', session: { id: session_id, title: refreshed.rs_title, ...(refreshed.rs_description ? { description: refreshed.rs_description } : {}) } }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'delete_session',
    {
      description: 'COST 0 · local write · ms. Permanently delete a research session (workspace) and cascade-delete its steps, chats and curated pages — the same irreversible delete the UI confirms with "This action cannot be undone". Requires confirm: true; without it the call is rejected and nothing is deleted. The session must exist in the resolved scope. There is no archive/restore via MCP (parked for UI parity) — deletion is final.',
      inputSchema: {
        session_id: z.number().int().describe('Session id as returned by create_session / list_sessions'),
        confirm: z.boolean().describe('Must be true to permanently delete the session and all its steps/chats/pages'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ session_id, confirm, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      if (confirm !== true) {
        return errorResult('delete_session is permanent (cascades steps, chats, curated pages). Pass confirm: true to proceed.');
      }
      const existing = getSession(db, session_id);
      const row = existing?.data ?? existing;
      if (!row || row.rs_server_id !== scope.server_id || row.rs_bank_id !== scope.bank_id) {
        return errorResult(`session ${session_id} not found in resolved scope (server ${scope.server_id}, bank ${scope.bank_id})`);
      }
      const steps = listStepsForSession(db, session_id);
      const stepRows = Array.isArray(steps?.data ?? steps) ? (steps.data ?? steps) : [];
      const deleted = deleteSessionWithSteps(db, session_id);
      if (!deleted?.success) return errorResult(deleted?.error || 'deleteSessionWithSteps failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'deleted', session: { id: session_id, title: row.rs_title }, cascaded_steps: stepRows.length }, null, 2) }],
      };
    },
  );
}

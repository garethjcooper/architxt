'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import { subscribeChanges, startChangeMonitor } from '@/lib/use-change-monitor';

/**
 * Global toast feedback for external (MCP) changes. Subscribes to the
 * change-log monitor — the single source of truth for "something changed" —
 * and toasts each NEW change-log row with actor='mcp', worded by ch_op
 * (insert/update/delete). Read/polling MCP tools never write log rows, so
 * they are silent by construction; UI's own writes (actor='ui') are not
 * toasted.
 */
const TABLE_LABEL: Record<string, string> = {
  entities: 'Entity',
  views: 'View',
  view_groups: 'View group',
  entity_relations: 'Entity relation',
  research_sessions: 'Session',
  research_steps: 'Page',
};

function rowLabel(table: string, after: Record<string, unknown> | null, before: Record<string, unknown> | null, rowId: string): string {
  // research_steps are only interesting to the toast reader when they are
  // curated pages — reflect/discover steps are transient work, not
  // workspace content worth a toast.
  const src = after ?? before;
  if (table === 'research_steps' && src && src.rstep_action_type && src.rstep_action_type !== 'curated_page') {
    return '';
  }
  if (src) {
    const name = src.rs_title ?? src.rstep_intent_text ?? src.rstep_title ?? src.name ?? src.label ?? src.title;
    if (typeof name === 'string' && name) return `“${name}”`;
  }
  if (table === 'research_sessions') return `Session ${rowId.slice(0, 12)}…`;
  if (table === 'research_steps') return `Page ${rowId.slice(0, 12)}…`;
  return `${TABLE_LABEL[table] ?? table} ${rowId.slice(0, 12)}…`;
}

export function McpEventToasts() {
  useEffect(() => {
    startChangeMonitor();
    return subscribeChanges((e) => {
      if (e.type !== 'new') return;
      for (const c of e.changes) {
        if (c.actor !== 'mcp') continue;
        if (c.op === 'undo') continue; // undo rows describe a revert, not a fresh change
        const label = rowLabel(c.table, c.after, c.before, c.rowId);
        if (!label) continue;
        if (c.op === 'insert') toast.success(`${label} added`);
        else if (c.op === 'delete') toast.warning(`${label} removed`);
        else toast.info(`${label} updated`);
      }
    });
  }, []);

  return null;
}

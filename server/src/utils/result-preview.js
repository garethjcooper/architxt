// Builds a compact, human-readable preview of an MCP tool result for the
// mcp_tool_calls trace table. List envelopes ({count, <key>: [...]}) become
// "count=N <key>: name (id), …"; single-object payloads show a headline
// field; completed get_operation results summarize the settled envelope
// (sections + narrative head); anything else falls back to the raw text
// head. Capped at 400 chars.

const LIST_KEYS = [
  'entities', 'nodes', 'edges', 'paths', 'servers', 'banks', 'documents',
  'edge_types', 'entity_types', 'mental_models', 'templates', 'operations',
  'chunks', 'items',
];

const itemLabel = (it) => {
  if (it == null) return 'null';
  if (typeof it !== 'object') return String(it).slice(0, 60);
  const name = it.name ?? it.title ?? null;
  const id = it.id ?? it.ext_id ?? it.operation_id ?? null;
  if (name && id) return `${String(name).slice(0, 40)} (${String(id).slice(0, 40)})`;
  const head = String(name ?? id ?? JSON.stringify(it).slice(0, 60));
  return head.slice(0, 60);
};

// Summarize a settled operation result: get_operation answers nest it under
// operation.pop_result.data.envelope (narrative(s)/graph/tables/diagrams).
const summarizeSettledResult = (payload, tool) => {
  const op = payload?.operation;
  if (op?.pop_status !== 'completed') return null;
  const env = op.pop_result?.data?.envelope;
  if (!env || typeof env !== 'object') return null;
  const parts = [];
  const narrative = env.narrative ?? (Array.isArray(env.narratives) ? env.narratives.join(' ') : '');
  if (narrative) {
    const head = String(narrative).replace(/\s+/g, ' ').trim().slice(0, 120);
    parts.push(`narrative: "${head}…"`);
  }
  const g = env.graph;
  if (g && (g.nodes?.length || g.edges?.length)) parts.push(`graph ${g.nodes?.length ?? 0}n/${g.edges?.length ?? 0}e`);
  if (Array.isArray(env.tables) && env.tables.length) parts.push(`${env.tables.length} tables`);
  if (Array.isArray(env.diagrams) && env.diagrams.length) parts.push(`${env.diagrams.length} diagrams`);
  if (!parts.length) return null;
  return `${tool} completed — ${parts.join(' · ')}`.slice(0, 400);
};

export const summarizeToolResult = (tool, text) => {
  const raw = typeof text === 'string' ? text : '';
  try {
    const payload = JSON.parse(raw);
    if (payload && typeof payload === 'object') {
      const settled = summarizeSettledResult(payload, tool);
      if (settled) return settled;
      for (const key of LIST_KEYS) {
        const arr = payload[key];
        if (Array.isArray(arr)) {
          const shown = arr.slice(0, 8).map(itemLabel).join(', ');
          const more = arr.length > 8 ? `, … +${arr.length - 8} more` : '';
          return `count=${payload.count ?? arr.length} ${key}: ${shown}${more}`.slice(0, 400);
        }
      }
      const head = payload.operation_id ?? payload.status ?? payload.summary ?? payload.title ?? payload.name ?? null;
      if (head != null) return `${tool}: ${String(head)}`.slice(0, 400);
    }
  } catch { /* not JSON — fall through to raw head */ }
  return raw.slice(0, 400);
};

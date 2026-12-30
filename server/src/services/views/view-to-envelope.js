// Server-side port of the UI view -> UnifiedEnvelope conversion
// (ui/lib/graph/view-to-envelope.ts, view-to-mermaid.ts, view-edges.ts).
// MCP cannot import UI code, so the canonicalisation rules (ref_id as public
// node id, edge endpoint resolution through ref_id, canonical graph shared by
// graph+table output, mermaid bundling) are duplicated here and must stay in
// sync with the UI modules.

const DIRECTION_MAP = {
  DOWN: 'TB', UP: 'BT', LEFT: 'RL', RIGHT: 'LR',
  TB: 'TB', TD: 'TB', BT: 'BT', RL: 'RL', LR: 'LR',
};

const RESERVED = new Set([
  'flowchart', 'graph', 'subgraph', 'end', 'direction', 'style', 'classDef', 'class',
  'linkStyle', 'click', 'call', 'tooltip', 'loop', 'alt', 'else', 'opt', 'par',
  'and', 'break', 'critical', 'option', 'over', 'rect', 'newlines', 'comment',
]);

function safeNodeId(id) {
  let sanitized = String(id ?? '').replace(/[^a-zA-Z0-9_]/g, '_');
  if (!sanitized || /^[0-9]/.test(sanitized)) sanitized = `n_${sanitized || 'x'}`;
  if (RESERVED.has(sanitized)) sanitized = `n_${sanitized}`;
  return sanitized;
}

function truncateLabel(label, max = 28) {
  const s = String(label ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function isCanonicalEdge(e) {
  return (
    e.id?.startsWith('hindsight-') ||
    e.properties?.provenance?.source === 'hindsight' ||
    e.edge_type === 'hindsight'
  );
}

function pickRepresentative(group) {
  return group.find((e) => e.edge_type) || group[0];
}

/** Group parallel view edges for visual bundling (port of ui view-edges.ts). */
export function bundleViewEdges(edges, mode) {
  const contextualPairs = new Set(
    edges.filter((e) => !isCanonicalEdge(e)).map((e) => `${e.source}|${e.target}`),
  );
  const keepCanonical = (e) => {
    if (!isCanonicalEdge(e)) return true;
    return !contextualPairs.has(`${e.source}|${e.target}`);
  };

  if (mode === 'all') {
    return edges.filter(keepCanonical).map((e) => ({
      ...e, bundledEdges: [], bundledCount: 1, bidirectional: false, canonicalOnly: isCanonicalEdge(e),
    }));
  }

  if (mode === 'full') {
    const filtered = edges.filter(keepCanonical);
    const groups = new Map();
    for (const e of filtered) {
      const pair = `${e.source}|${e.target}`;
      const list = groups.get(pair) || [];
      list.push(e);
      groups.set(pair, list);
    }
    const result = [];
    for (const [, group] of groups) {
      const representative = pickRepresentative(group);
      const directions = new Set(group.map((e) => `${e.source}|${e.target}`));
      result.push({
        ...representative,
        bundledEdges: group.filter((e) => e.id !== representative.id),
        bundledCount: group.length,
        bidirectional: directions.size > 1,
        canonicalOnly: group.every(isCanonicalEdge),
      });
    }
    return result;
  }

  // 'byType'
  const groups = new Map();
  for (const e of edges) {
    const key = `${e.source}|${e.target}|${e.edge_type || ''}`;
    const list = groups.get(key) || [];
    list.push(e);
    groups.set(key, list);
  }
  const result = [];
  for (const [key, group] of groups) {
    const pair = key.split('|').slice(0, 2).join('|');
    const canonicalOnly = group.every(isCanonicalEdge);
    if (canonicalOnly && contextualPairs.has(pair)) continue;
    const representative = pickRepresentative(group);
    const directions = new Set(group.map((e) => `${e.source}|${e.target}`));
    result.push({
      ...representative,
      bundledEdges: group.filter((e) => e.id !== representative.id),
      bundledCount: group.length,
      bidirectional: directions.size > 1,
      canonicalOnly,
    });
  }
  return result;
}

function mermaidNodeId(node) {
  return safeNodeId(node.ref_id || node.entity_id || node.id);
}

function quotedLabel(label) {
  return `"${String(label).replace(/"/g, '\\"')}"`;
}

function nodeLabel(node) {
  return truncateLabel(node.label || node.name || node.text || node.id, 28);
}

function edgeTypeLabel(edge, nodeById) {
  const count = edge.bundledCount || 1;
  const base = edge.label || edge.edge_type;
  const needsFallback =
    count === 1 &&
    (!base || edge.canonicalOnly || edge.edge_type === 'hindsight' || (edge.id && edge.id.startsWith('hindsight-')));
  if (needsFallback) {
    const sourceLabel = nodeById.get(edge.source)?.label || nodeById.get(edge.source)?.name || edge.source;
    const targetLabel = nodeById.get(edge.target)?.label || nodeById.get(edge.target)?.name || edge.target;
    return `${sourceLabel} → ${targetLabel}`;
  }
  if (count > 1) {
    const bundledTypes = (edge.bundledEdges || []).map((e) => e.edge_type);
    const allTypes = new Set([edge.edge_type, ...bundledTypes].filter(Boolean));
    const commonType = allTypes.size === 1 ? Array.from(allTypes)[0] : undefined;
    if (edge.bidirectional) return commonType ? `${commonType} ↔ ${count}` : `↔ ${count}`;
    return commonType ? `${commonType} × ${count}` : `×${count}`;
  }
  return base;
}

/** Convert view nodes/edges into a Mermaid flowchart source (port of ui view-to-mermaid.ts). */
export function viewToMermaid(nodes, edges, options = {}) {
  const { direction = 'TB', title, showEdgeLabels = true } = options;
  const flowchartDirection = DIRECTION_MAP[direction] ?? 'TB';
  const nodeSet = new Set(nodes.map((n) => n.id));
  const visibleEdges = edges.filter((e) => nodeSet.has(e.source) && nodeSet.has(e.target));

  const lines = [];
  if (title && String(title).trim()) {
    lines.push('---');
    lines.push(`title: ${String(title).trim()}`);
    lines.push('config:');
    lines.push('  layout: elk');
    lines.push('---');
  }
  lines.push(`flowchart ${flowchartDirection}`);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const mermaidIdByNodeId = new Map(nodes.map((n) => [n.id, mermaidNodeId(n)]));

  for (const node of nodes) {
    lines.push(`    ${mermaidNodeId(node)}[${quotedLabel(nodeLabel(node))}]`);
  }
  for (const edge of visibleEdges) {
    const fromId = mermaidIdByNodeId.get(edge.source) ?? safeNodeId(edge.source);
    const toId = mermaidIdByNodeId.get(edge.target) ?? safeNodeId(edge.target);
    const label = showEdgeLabels ? edgeTypeLabel(edge, nodeById) : undefined;
    const arrow = label ? `-.${quotedLabel(label)}.->` : '-->';
    lines.push(`    ${fromId} ${arrow} ${toId}`);
  }
  return lines.join('\n').trim();
}

function viewNodeToGraphNode(node) {
  return {
    id: node.ref_id || node.id,
    name: node.name || node.label || node.text || node.id,
    label: node.label || node.name || node.text || '',
    type: node.entity_type || node.type || 'entity',
    properties: node.properties,
  };
}

function resolveGraphNodeId(nodeById, viewId) {
  return nodeById.get(viewId)?.ref_id || viewId;
}

function collectEvidence(items) {
  const ids = new Set();
  for (const item of items) {
    const evidence = item?.properties?.evidence;
    if (Array.isArray(evidence)) for (const id of evidence) if (id) ids.add(String(id));
  }
  return Array.from(ids);
}

function viewEdgeToGraphEdge(edge, nodeById) {
  return {
    id: edge.id,
    from: resolveGraphNodeId(nodeById, edge.source),
    to: resolveGraphNodeId(nodeById, edge.target),
    type: edge.edge_type || edge.type || '',
    label: edge.label || '',
    detail: edge.properties?.detail || '',
    properties: edge.properties,
    evidence: Array.isArray(edge.properties?.evidence) ? edge.properties.evidence : [],
  };
}

/** Rows for the nodes/edges tables (port of ui graphToTableRows, fixed columns). */
function graphToTableRows(graph) {
  const nodeColumns = ['id', 'type', 'label', 'name'];
  const edgeColumns = ['from_name', 'to_name', 'from', 'to', 'type', 'label', 'detail', 'properties', 'evidence'];
  const nodeRows = graph.nodes.map((n) => ({
    id: n.id, type: n.type || '', label: n.label || '', name: n.name || '',
  }));
  const edgeRows = graph.edges.map((e) => {
    const src = graph.nodes.find((n) => n.id === e.from);
    const tgt = graph.nodes.find((n) => n.id === e.to);
    return {
      from_name: src?.name || '',
      to_name: tgt?.name || '',
      from: e.from,
      to: e.to,
      type: e.type || '',
      label: e.label || '',
      detail: e.detail || '',
      properties: e.properties ? JSON.stringify(e.properties) : '',
      evidence: Array.isArray(e.evidence) ? e.evidence.join(', ') : '',
    };
  });
  return { nodeColumns, edgeColumns, nodeRows, edgeRows };
}

/**
 * Build a standard UnifiedEnvelope subset from a stored view row
 * ({ view_name, view_graph, view_layout }). The canonical graph is computed
 * once and reused for both 'graph' and 'table' formats, matching the UI's
 * buildEventsForFormats behaviour.
 */
export function viewToEnvelope(view, options = {}) {
  const {
    direction,
    title,
    showEdgeLabels = true,
    edgeMergeMode = 'full',
    diagramName = view.view_name || 'View diagram',
    graphName = view.view_name || 'View graph',
    formats = ['flowchart'],
  } = options;

  const dir = direction
    ?? (view.view_layout?.algorithm === 'elk' ? view.view_layout?.direction : undefined)
    ?? 'TB';

  const nodes = view.view_graph?.nodes || [];
  const edges = view.view_graph?.edges || [];

  const includeFlowchart = formats.includes('flowchart');
  const includeGraph = formats.includes('graph');
  const includeTable = formats.includes('table');

  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  const diagramEvidence = [...collectEvidence(nodes), ...collectEvidence(edges)];

  const diagrams = [];
  if (includeFlowchart) {
    const bundledEdges = bundleViewEdges(edges, edgeMergeMode);
    diagrams.push({
      name: diagramName,
      type: 'flowchart',
      content: viewToMermaid(nodes, bundledEdges, { direction: dir, title: title ?? view.view_name, showEdgeLabels }),
      evidence: diagramEvidence,
    });
  }

  const graph = includeGraph || includeTable
    ? {
        name: graphName,
        nodes: nodes.map(viewNodeToGraphNode),
        edges: edges.map((e) => viewEdgeToGraphEdge(e, nodeById)),
      }
    : { name: '', nodes: [], edges: [] };

  const tables = [];
  if (includeTable && (graph.nodes.length > 0 || graph.edges.length > 0)) {
    const { nodeRows, edgeRows } = graphToTableRows(graph);
    const graphEvidence = Array.from(new Set(graph.edges.flatMap((e) => e.evidence ?? [])));
    if (nodeRows.length > 0) {
      tables.push({ name: `${graphName} nodes`, columns: ['id', 'type', 'label', 'name'], rows: nodeRows, evidence: graphEvidence });
    }
    if (edgeRows.length > 0) {
      tables.push({
        name: `${graphName} edges`,
        columns: ['from_name', 'to_name', 'from', 'to', 'type', 'label', 'detail', 'properties', 'evidence'],
        rows: edgeRows,
        evidence: graphEvidence,
      });
    }
  }

  return { narratives: [], graph, tables, diagrams };
}

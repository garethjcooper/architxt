import ELK from 'elkjs/lib/elk.bundled.js';

const elk = new ELK();

const ALGORITHMS = {
  layered: 'layered',
  stress: 'stress',
  mrtree: 'mrtree',
  radial: 'radial',
  force: 'force',
};

/**
 * Compute node positions for a view graph with ELK.
 * Mirrors the UI's auto-layout mapping (view-editor runAutoLayout), keeping
 * only the stable knobs: algorithm, direction, spacing, edgeRouting.
 *
 * @param {{nodes: Array<{id: string}>, edges: Array<{id: string, source: string, target: string}>}} graph
 * @param {{algorithm?: string, direction?: string, nodeSpacing?: number, layerSpacing?: number, edgeRouting?: string}} opts
 * @returns {Promise<Record<string, {x: number, y: number}>>} positions keyed by node id
 */
export async function computeViewLayout(graph, opts = {}) {
  const algorithm = ALGORITHMS[opts.algorithm] ?? 'layered';
  const direction = ['DOWN', 'UP', 'LEFT', 'RIGHT'].includes(opts.direction) ? opts.direction : 'DOWN';
  const edgeRouting = ['ORTHOGONAL', 'POLYLINE', 'SPLINES'].includes(opts.edgeRouting) ? opts.edgeRouting : 'ORTHOGONAL';
  const nodeSpacing = Number.isFinite(opts.nodeSpacing) ? opts.nodeSpacing : 40;
  const layerSpacing = Number.isFinite(opts.layerSpacing) ? opts.layerSpacing : 60;

  const children = (graph.nodes ?? []).map((n) => ({ id: n.id, width: 160, height: 60 }));
  const edges = (graph.edges ?? []).map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }));

  const layoutOptions = {
    'elk.algorithm': algorithm,
    'elk.direction': direction,
    'elk.spacing.nodeNode': String(nodeSpacing),
    'elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
  };
  if (algorithm === 'layered') {
    layoutOptions['elk.layered.edgeRouting'] = edgeRouting;
    layoutOptions['elk.layered.spacing.edgeEdgeBetweenLayers'] = '20';
    layoutOptions['elk.layered.spacing.edgeNodeBetweenLayers'] = '20';
  }

  const elkGraph = { id: 'root', layoutOptions, children, edges };
  const layout = await elk.layout(elkGraph);

  const positions = {};
  for (const child of layout.children ?? []) {
    positions[child.id] = { x: child.x ?? 0, y: child.y ?? 0 };
  }
  return positions;
}

import { listServers } from '../../db/crud/servers.js';
import { getNode, upsertNode, listEdges, upsertEdge } from '../../db/crud/contextual-graph.js';
import { getManagedBanks } from './server-bank-config.js';
import { buildNodeId } from './identity.js';

function now() {
  return new Date().toISOString();
}

/**
 * Mark the working-graph node (and its incident edges) for a deleted catalog
 * entity as stale in every managed bank of every server, so the Views entity
 * palette and view sync both exclude it. The node id is resolved the same way
 * the skeleton importer resolves canonical entities: `<type>:<entity_id>`.
 *
 * Best-effort: never throws; returns how many nodes/edges were marked.
 *
 * @param {Object} db
 * @param {{ ent_entity_id: string, et_type_name?: string|null }} entity - catalog row (pre-delete)
 * @returns {{ nodes: number, edges: number }}
 */
export function markGraphNodesStaleForEntity(db, entity) {
  const result = { nodes: 0, edges: 0 };
  if (!entity?.ent_entity_id) return result;

  const nodeId = buildNodeId({
    label: entity.ent_entity_id,
    canonicalId: entity.ent_entity_id,
    typeLabel: entity.et_type_name || null,
  });

  const serversResult = listServers(db);
  const servers = serversResult.success ? serversResult.data || [] : [];

  for (const server of servers) {
    const serverId = server.svr_id;
    for (const bank of getManagedBanks(server)) {
      const bankId = bank.bank_id;
      if (!bankId) continue;

      const nodeResult = getNode(db, serverId, bankId, nodeId);
      if (nodeResult.success && nodeResult.data) {
        const labels = nodeResult.data.labels || nodeResult.data.cgn_labels || [];
        if (!labels.includes('stale')) {
          const properties = nodeResult.data.properties || nodeResult.data.cgn_properties || {};
          upsertNode(db, serverId, bankId, nodeId, labels.concat('stale'), properties);
          result.nodes += 1;
        }
      }

      const edgesResult = listEdges(db, serverId, bankId, { limit: 10000 });
      if (!edgesResult.success) continue;
      for (const edge of edgesResult.data || []) {
        const edgeId = edge.cge_id ?? edge.id;
        const sourceId = edge.cge_source_id ?? edge.source_id;
        const targetId = edge.cge_target_id ?? edge.target_id;
        if (sourceId !== nodeId && targetId !== nodeId) continue;
        const properties = edge.cge_properties ?? edge.properties ?? {};
        const labels = Array.isArray(properties.labels) ? properties.labels : [];
        if (labels.includes('stale')) continue;
        const newProperties = { ...properties, labels: labels.concat('stale'), updated_at: now() };
        upsertEdge(db, serverId, bankId, edgeId, sourceId, targetId, edge.cge_type ?? edge.type ?? null, newProperties);
        result.edges += 1;
      }
    }
  }
  return result;
}

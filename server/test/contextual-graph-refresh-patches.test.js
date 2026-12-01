import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { upsertNode, getNode } from '../src/db/crud/contextual-graph.js';
import { refreshContextualGraphPatches, extractModelRefsFromDb } from '../src/services/contextual-graph/refresh-patches.js';
import { contentHash } from '../src/services/contextual-graph/normalize-model-output.js';
import { createTemplateRole } from '../src/db/crud/template-roles.js';
import { clearCache } from '../src/cache.js';

function createDb() {
  clearCache();
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  db.prepare('INSERT INTO servers (svr_name, svr_base_url) VALUES (?, ?)').run('Test', 'http://hindsight');
  return db;
}

describe('refreshContextualGraphPatches', () => {
  let db;
  const serverId = 1;
  const bankId = 'bank-1';

  beforeEach(() => {
    db = createDb();
  });

  function mentalModelWithContent(extId, content) {
    const structuredOutput = typeof content === 'string' ? JSON.parse(content) : content;
    return {
      id: extId,
      content,
      reflect_response: { structured_output: structuredOutput },
    };
  }

  it('returns early when no model_refs exist', async () => {
    const result = await refreshContextualGraphPatches(db, serverId, bankId);
    assert.equal(result.success, true);
    assert.equal(result.stats.matched, 0);
  });

  it('extracts model refs from nodes', () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      provenance: {
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: 'oldhash' }],
      },
    });

    const refs = extractModelRefsFromDb(db, serverId, bankId);
    assert.equal(refs.has('entity-summary-svc-AAC'), true);
    const scope = refs.get('entity-summary-svc-AAC');
    assert.equal(scope.type, 'node');
    assert.equal(scope.id, 'svc-AAC');
  });

  it('applies output when content hash changes', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: 'oldhash', fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const newContent = JSON.stringify({ narratives: [{ narrative: 'Updated summary.' }], graph: { nodes: [], edges: [] }, tables: [],
      diagrams: [] });
    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('entity-summary-svc-AAC', newContent)],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, {
      listAllMentalModels: injectedList,
    });
    assert.equal(result.success, true);
    // Node-scoped models no longer persist summary, so there's no structural
    // divergence; the ref metadata is refreshed without a full apply.
    assert.equal(result.stats.applied, 0);
    assert.equal(result.stats.skippedUnchanged, 1);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.summary, undefined);
    const storedHash = node.properties.provenance.model_refs[0].content_hash;
    assert.notEqual(storedHash, 'oldhash');

    // Regression: the stored hash must match the hash of the canonical structured
    // output so the next refresh does not treat identical content as changed.
    assert.equal(storedHash, contentHash(newContent));
  });

  it('skips application when content hash is unchanged and applied content exists', async () => {
    const content = JSON.stringify({ narratives: [{ narrative: 'Same summary.' }], graph: { nodes: [], edges: [] }, tables: [],
      diagrams: [] });
    const hash = contentHash(content);

    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: hash, fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('entity-summary-svc-AAC', content)],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.skippedUnchanged, 1);
    assert.equal(result.stats.applied, 0);

    // Regression: the stored hash must equal the canonical content hash so the
    // next refresh skips correctly.
    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.provenance.model_refs[0].content_hash, contentHash(content));
  });

  it('skips application on second refresh when content has not changed', async () => {
    const content = JSON.stringify({ narratives: [{ narrative: 'Stable summary.' }], graph: { nodes: [], edges: [] }, tables: [],
      diagrams: [] });
    const hash = contentHash(content);

    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: hash, fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('entity-summary-svc-AAC', content)],
    });

    // First refresh: should skip as unchanged.
    let result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.skippedUnchanged, 1);
    assert.equal(result.stats.applied, 0);

    // Second refresh with the same content: must still skip as unchanged.
    result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.skippedUnchanged, 1);
    assert.equal(result.stats.applied, 0);
  });

  it('supports dry-run without applying', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: 'oldhash', fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('entity-summary-svc-AAC', JSON.stringify({ narratives: [{ narrative: 'Updated.' }], graph: { nodes: [], edges: [] }, tables: [],
      diagrams: [] }))],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, { dryRun: true, listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.applied, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.summary, undefined);
  });

  it('does not re-apply node-scoped model when content hash is unchanged', async () => {
    const content = JSON.stringify({ narratives: [{ narrative: 'Same summary.' }], graph: { nodes: [], edges: [] }, tables: [],
      diagrams: [] });
    const hash = contentHash(content);

    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      // No summary applied yet, even though a content hash was recorded.
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: hash, fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('entity-summary-svc-AAC', content)],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.skippedUnchanged, 1);
    assert.equal(result.stats.applied, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.summary, undefined);
  });

  it('detects edge divergence for edge-ctx models attached to endpoint nodes', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], { display_name: 'Billing Service' });
    upsertNode(db, serverId, bankId, 'svc-AAD', ['active'], { display_name: 'Payment Service' });
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'edge-ctx-svc-AAC|svc-AAD', role: 'sys_edge_context', scope: { source_id: 'svc-AAC', target_id: 'svc-AAD' }, content_hash: 'oldhash', fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const newContent = JSON.stringify({
      narratives: [],
      graph: {
        nodes: [],
        edges: [{ from: 'svc-AAC', to: 'svc-AAD', type: 'sends', label: 'usage data', detail: 'sends usage', evidence: ['m1'] }],
      },
      tables: [],
      diagrams: [],
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('edge-ctx-svc-AAC|svc-AAD', newContent)],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.applied, 1);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.provenance.model_refs[0].last_refresh_status, 'ok');
  });

  it('re-applies edge-ctx models when the generated edge set changes', async () => {
    // Attach the edge-ctx model ref to an endpoint node (the same way the UI
    // attaches edge-context models to the source node of the selected edge).
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['active'], { display_name: 'RatingSys', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAB', ['active'], { display_name: 'AcmeCore', provenance: { source: 'hindsight' } });
    upsertNode(db, serverId, bankId, 'a-com:COM-AAA', ['active'], {
      display_name: 'RatingSys',
      provenance: {
        source: 'hindsight',
        model_refs: [{
          ext_id: 'edge-ctx-acmecore-ratingsys',
          role: 'sys_edge_context',
          scope: { source_id: 'a-com:COM-AAA', target_id: 'a-com:COM-AAB' },
          content_hash: 'oldhash',
          fetched_at: '2026-01-01T00:00:00Z',
          attached_at: '2026-01-01T00:00:00Z',
        }],
      },
    });

    const firstContent = JSON.stringify({
      narratives: [],
      graph: {
        name: 'Edge Context AcmeCore - RatingSys',
        nodes: [
          { id: 'a-com:COM-AAA', name: 'RatingSys' },
          { id: 'a-com:COM-AAB', name: 'AcmeCore' },
          { id: 'a-com:COM-AAE', name: 'fusesys' },
        ],
        edges: [
          { from: 'a-com:COM-AAA', to: 'a-com:COM-AAB', type: 'sends', label: 'rental feed', detail: 'rental feed detail', evidence: ['e1'] },
          { from: 'a-com:COM-AAA', to: 'a-com:COM-AAB', type: 'sends', label: 'usage data', detail: 'usage data detail', evidence: ['e2'] },
          { from: 'a-com:COM-AAA', to: 'a-com:COM-AAB', type: 'calls', label: 'account merge', detail: 'account merge detail', evidence: ['e3'] },
        ],
      },
      tables: [],
      diagrams: [],
    });

    const secondContent = JSON.stringify({
      narratives: [],
      graph: {
        name: 'Edge Context AcmeCore - RatingSys',
        nodes: [
          { id: 'a-com:COM-AAA', name: 'RatingSys' },
          { id: 'a-com:COM-AAB', name: 'AcmeCore' },
          { id: 'a-com:COM-AAF', name: 'IME' },
        ],
        edges: [
          { from: 'a-com:COM-AAA', to: 'a-com:COM-AAB', type: 'sends', label: 'usage data', detail: 'usage data detail v2', evidence: ['e2'] },
          { from: 'a-com:COM-AAA', to: 'a-com:COM-AAB', type: 'sends', label: 'rental feed', detail: 'rental feed detail', evidence: ['e1'] },
          { from: 'a-com:COM-AAA', to: 'a-com:COM-AAF', type: 'sends', label: 'rated charging', detail: 'RatingSys sends rated charging to IME', evidence: ['e4'] },
          { from: 'a-com:COM-AAF', to: 'a-com:COM-AAB', type: 'sends', label: 'rated charging', detail: 'IME forwards rated charging to AcmeCore', evidence: ['e4'] },
        ],
      },
      tables: [],
      diagrams: [],
    });

    let currentContent = firstContent;
    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('edge-ctx-acmecore-ratingsys', currentContent)],
    });

    // First refresh: apply the initial edge set.
    let result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.applied, 1);

    const listEdges = (await import('../src/db/crud/contextual-graph.js')).listEdges;
    const firstEdges = listEdges(db, serverId, bankId, { limit: 1000 }).data;
    assert.ok(firstEdges.some((e) => e.cge_source_id === 'a-com:COM-AAA' && e.cge_target_id === 'a-com:COM-AAB' && e.cge_type === 'calls'));
    assert.equal(firstEdges.length, 3);

    // Second refresh: the model output has changed (new IME edges, dropped calls
    // edge). The old code could miss this when an existing parallel edge matched
    // one of the new edges.
    currentContent = secondContent;
    result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.applied, 1);

    // COM-AAF is emitted by the model but is not a skeleton-imported node, so
    // its two edges are skipped as out-of-scope and the node is not created.
    const secondEdges = listEdges(db, serverId, bankId, { limit: 1000 }).data;
    assert.equal(secondEdges.length, 2);
    assert.ok(!secondEdges.some((e) => e.cge_properties.label === 'rated charging'));
    assert.ok(!secondEdges.some((e) => e.cge_type === 'calls'));
    assert.equal(result.stats.skippedOutOfScopeEdges, 2);

    const imeNode = (await import('../src/db/crud/contextual-graph.js')).getNode(db, serverId, bankId, 'a-com:COM-AAF');
    assert.ok(!imeNode.success || !imeNode.data);
  });

  it('skips newly deployed models and marks them pending_build', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    // Return empty content: if the model were fetched normally this would throw.
    const injectedList = async () => ({
      success: true,
      mentalModels: [{ id: 'entity-summary-svc-AAC', content: '' }],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, {
      listAllMentalModels: injectedList,
      newlyDeployedExtIds: ['entity-summary-svc-AAC'],
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.skippedBuilding, 1);
    assert.equal(result.stats.applied, 0);
    assert.equal(result.stats.failed, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    const ref = node.properties.provenance.model_refs[0];
    assert.equal(ref.last_refresh_status, 'pending_build');
    assert.equal(ref.content_hash, undefined);
  });

  it('skips models with no reflect_response as pending_build instead of failing', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [{ id: 'entity-summary-svc-AAC', name: 'Entity summary: Billing Service' }],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, {
      listAllMentalModels: injectedList,
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.skippedBuilding, 1);
    assert.equal(result.stats.applied, 0);
    assert.equal(result.stats.failed, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    const ref = node.properties.provenance.model_refs[0];
    assert.equal(ref.last_refresh_status, 'pending_build');
    assert.equal(ref.content_hash, undefined);
  });

  it('queues a refresh for models with reflect_response but no structured_output', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [{ id: 'entity-summary-svc-AAC', name: 'Entity summary: Billing Service', reflect_response: { content: 'old markdown output' } }],
    });

    let queuedExtId = null;
    const injectedRefresh = async (srv, bank, extId) => {
      queuedExtId = extId;
      return { success: true, status: 'pending' };
    };

    const result = await refreshContextualGraphPatches(db, serverId, bankId, {
      listAllMentalModels: injectedList,
      refreshMentalModel: injectedRefresh,
    });

    assert.equal(result.success, true);
    assert.equal(queuedExtId, 'entity-summary-svc-AAC');
    assert.equal(result.stats.rerunRequested, 1);
    assert.equal(result.stats.rerunPending, 1);
    assert.equal(result.stats.skippedPendingRerun, 1);
    assert.equal(result.stats.applied, 0);
    assert.equal(result.stats.failed, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    const ref = node.properties.provenance.model_refs[0];
    assert.equal(ref.last_refresh_status, 'pending_refresh');
    assert.equal(ref.content_hash, undefined);
  });

  it('strips local refs when the remote mental model is missing and skips newly deployed models', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [
          { ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: 'oldhash', attached_at: '2026-01-01T00:00:00Z' },
          { ext_id: 'entity-summary-svc-AAD', role: 'sys_entity_summary', scope: { node_id: 'svc-AAD' }, content_hash: 'oldhash2', attached_at: '2026-01-01T00:00:00Z' },
        ],
      },
    });

    upsertNode(db, serverId, bankId, 'svc-AAD', ['active'], {
      display_name: 'Payment Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [
          { ext_id: 'entity-summary-svc-AAD', role: 'sys_entity_summary', scope: { node_id: 'svc-AAD' }, content_hash: 'oldhash2', attached_at: '2026-01-01T00:00:00Z' },
        ],
      },
    });

    // Only svc-AAC exists in Hindsight; svc-AAD is missing because it was just
    // deleted by the user.
    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('entity-summary-svc-AAC', JSON.stringify({ narratives: [{ narrative: 'Same summary.' }], graph: { nodes: [], edges: [] }, tables: [], diagrams: [] }))],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, {
      listAllMentalModels: injectedList,
      newlyDeployedExtIds: ['entity-summary-svc-AAC'],
    });

    assert.equal(result.success, true);
    assert.equal(result.stats.strippedMissingRemote, 1);
    assert.equal(result.stats.skippedBuilding, 1);
    assert.equal(result.stats.applied, 0);
    assert.equal(result.stats.failed, 0);

    // svc-AAC ref is preserved because it is newly deployed.
    const node1 = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node1.properties.provenance.model_refs.length, 2);
    assert.ok(node1.properties.provenance.model_refs.some((r) => r.ext_id === 'entity-summary-svc-AAC'));

    // svc-AAD ref is stripped because the remote model is gone.
    const node2 = getNode(db, serverId, bankId, 'svc-AAD').data;
    assert.equal(node2.properties.provenance?.model_refs?.length ?? 0, 0);
  });

  it('fails models with malformed structured_output', async () => {
    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'entity-summary-svc-AAC', role: 'sys_entity_summary', scope: { node_id: 'svc-AAC' }, content_hash: 'oldhash', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const injectedList = async () => ({
      success: true,
      mentalModels: [{ id: 'entity-summary-svc-AAC', content: 'not valid json', reflect_response: { structured_output: 'not an object' } }],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    assert.equal(result.stats.failed, 1);
    assert.equal(result.stats.applied, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.provenance.model_refs[0].content_hash, 'oldhash');
  });

  it('applies output for a custom node-scoped template role', async () => {
    createTemplateRole(db, { role_id: 'software_tech_stack', display_name: 'Software Tech Stack', derivation_scope: 'node' });

    upsertNode(db, serverId, bankId, 'svc-AAC', ['active'], {
      display_name: 'Billing Service',
      provenance: {
        source: 'contextual-graph',
        model_refs: [{ ext_id: 'software-tech-stack-svc-AAC', role: 'software_tech_stack', scope: { node_id: 'svc-AAC' }, content_hash: 'oldhash', fetched_at: '2026-01-01T00:00:00Z', attached_at: '2026-01-01T00:00:00Z' }],
      },
    });

    const newContent = JSON.stringify({ narratives: [{ narrative: 'Node.js, PostgreSQL, Redis.' }], graph: { nodes: [], edges: [] }, tables: [],
      diagrams: [] });
    const injectedList = async () => ({
      success: true,
      mentalModels: [mentalModelWithContent('software-tech-stack-svc-AAC', newContent)],
    });

    const result = await refreshContextualGraphPatches(db, serverId, bankId, { listAllMentalModels: injectedList });
    assert.equal(result.success, true);
    // Node-scoped models no longer persist summary, so no structural divergence;
    // ref metadata is refreshed without a full apply.
    assert.equal(result.stats.applied, 0);
    assert.equal(result.stats.failed, 0);

    const node = getNode(db, serverId, bankId, 'svc-AAC').data;
    assert.equal(node.properties.summary, undefined);
    const ref = node.properties.provenance.model_refs[0];
    assert.equal(ref.role, 'software_tech_stack');
    assert.equal(ref.last_refresh_status, 'ok');
  });
});

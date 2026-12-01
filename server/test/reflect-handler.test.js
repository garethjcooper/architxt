import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { handleReflect } from '../src/services/research/handlers/reflect.js';

function buildEnvelope({ narrative = '', narrative_name = '', nodes = [], edges = [] } = {}) {
  const narratives = narrative ? [{ narrative_name, narrative }] : [];
  return { narratives, graph: { nodes, edges }, tables: [], diagrams: [] };
}

const REFLECT_STRUCT_WITH_GRAPH = buildEnvelope({
  narrative: 'Here is the analysis.',
  nodes: [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
  ],
  edges: [
    { from: 'a', to: 'b', type: 'calls', label: 'links to', detail: 'Alpha calls Beta.', evidence: ['mem-abc123'] },
  ],
});

const REFLECT_STRUCT_NO_GRAPH = buildEnvelope({ narrative: 'Just a plain text response with no graph data.', nodes: [], edges: [] });

function createTestDb() {
  const file = path.join(process.cwd(), `tmp/test-reflect-handler-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

function cleanupTestDb(db, file) {
  db.close();
  fs.unlinkSync(file);
}

describe('reflect handler', () => {
  let db;
  let file;

  before(() => {
    ({ db, file } = createTestDb());
  });

  after(() => {
    cleanupTestDb(db, file);
  });

  function makeReflectFn(structuredOutput) {
    return async () => ({
      success: true,
      data: { structured_output: structuredOutput },
    });
  }

  it('extracts graph from contextual envelope when present', async () => {
    const result = await handleReflect(1, 'bank', 'test query', {
      reflectFn: makeReflectFn(REFLECT_STRUCT_WITH_GRAPH),
    }, db);

    assert.equal(result.success, true);
    assert.ok(result.graph);
    assert.equal(Array.isArray(result.graph), false);
    assert.equal(result.graph.nodes.length, 2);
    assert.equal(result.graph.edges.length, 1);
    assert.equal(result.graph.nodes[0].id, 'a');
    assert.equal(result.graph.nodes[0].name, 'Alpha');
    assert.equal(result.graph.edges[0].evidence.length, 1);
    assert.equal(result.graph.edges[0].evidence[0], 'mem-abc123');
  });

  it('returns empty graph when envelope graph is empty', async () => {
    const result = await handleReflect(1, 'bank', 'test query', {
      reflectFn: makeReflectFn(REFLECT_STRUCT_NO_GRAPH),
    }, db);

    assert.equal(result.success, true);
    assert.ok(result.graph);
    assert.equal(result.graph.nodes.length, 0);
    assert.equal(result.graph.edges.length, 0);
    assert.ok(result.narratives[0]?.narrative.includes('Just a plain text response with no graph data.'));
  });

  it('composes the generic template by default and requests a structured response schema', async () => {
    let capturedBody = null;
    const reflectFn = async (body) => {
      capturedBody = body;
      return { success: true, data: { text: 'ok', structured_output: { narratives: [{ narrative_name: '', narrative: 'ok' }], graph: { nodes: [], edges: [] }, tables: [], diagrams: [] } } };
    };

    await handleReflect(1, 'bank', 'test query', { reflectFn }, db, 'test query');

    assert.ok(capturedBody);
    assert.ok(capturedBody.query.includes('test query'));
    assert.ok(!capturedBody.query.includes('{{ARCHITXT_TOPIC}}'));
    assert.ok(capturedBody.query.includes('## Topic'));
    assert.deepEqual(capturedBody.response_schema, (await import('../src/services/contextual-graph/unified-response-schema.js')).UNIFIED_RESPONSE_SCHEMA);
    const edgeSchema = capturedBody.response_schema.properties.graph.properties.edges.items;
    assert.ok(edgeSchema.required.includes('evidence'), 'edge schema should require evidence');
  });

  it('parses #graph directive from raw query for composition', async () => {
    let capturedQuery = null;
    const reflectFn = async (body) => {
      capturedQuery = body.query;
      return { success: true, data: { structured_output: { narratives: [], graph: { nodes: [], edges: [] }, tables: [], diagrams: [] } } };
    };

    await handleReflect(1, 'bank', 'CRM, ERP', {
      reflectFn,
      section_focus: { graph: 'CRM, ERP' },
    }, db, '#graph\nCRM, ERP\n#end');

    assert.ok(capturedQuery);
    assert.ok(capturedQuery.includes('Active output sections: `graph`'));
    assert.ok(capturedQuery.includes('## Topic\n\nCRM, ERP'));
  });

  it('returns narrative and graph for generic template', async () => {
    let capturedQuery = null;
    const reflectFn = async (body) => {
      capturedQuery = body.query;
      return { success: true, data: { structured_output: REFLECT_STRUCT_WITH_GRAPH } };
    };

    const result = await handleReflect(1, 'bank', 'test query', { reflectFn }, db);

    assert.ok(capturedQuery);
    assert.ok(capturedQuery.includes('## Topic'));
    assert.equal(result.success, true);
    assert.equal(result.narratives[0]?.narrative, 'Here is the analysis.');
    assert.equal(result.graph.nodes.length, 2);
  });

  it('succeeds with empty narrative when diagrams are returned', async () => {
    const reflectFn = async (body) => ({
      success: true,
      data: {
        structured_output: {
          narratives: [],
          graph: { nodes: [], edges: [] },
          tables: [],
          diagrams: [{
            name: 'AcmeCore and RatingSys Dataflow',
            type: 'erDiagram',
            content: 'erDiagram\n    ratingsys --o{ AcmeCore : \"sends usage data\"',
          }],
        },
      },
    });

    const result = await handleReflect(1, 'bank', 'test1 (erDiagram)', {
      reflectFn,
      section_focus: { diagram: [{ name: 'test1', type: 'erDiagram', content: 'show the relationship...' }] },
    }, db);

    assert.equal(result.success, true);
    assert.equal(result.narratives.length, 0);
    assert.equal(result.diagrams.length, 1);
    assert.equal(result.diagrams[0].type, 'erDiagram');
  });

  it('still requires narrative when narrative section was requested', async () => {
    const reflectFn = async (body) => ({
      success: true,
      data: {
        structured_output: {
          narratives: [],
          graph: { nodes: [], edges: [] },
          tables: [],
          diagrams: [],
        },
      },
    });

    const result = await handleReflect(1, 'bank', 'test query', {
      reflectFn,
      section_focus: { narrative: 'explain impact' },
    }, db);

    assert.equal(result.success, false);
    assert.equal(result.code, 'INVALID_REFLECT_RESPONSE');
  });

  it('scrubs returned narrative when narrative was not requested', async () => {
    const reflectFn = async (body) => ({
      success: true,
      data: {
        structured_output: {
          narrative: 'The model should not have written this.',
          graph: { nodes: [], edges: [] },
          tables: [],
          diagrams: [{
            name: 'AcmeCore and RatingSys Dataflow',
            type: 'erDiagram',
            content: 'erDiagram\n    ratingsys --o{ AcmeCore : \"sends usage data\"',
          }],
        },
      },
    });

    const result = await handleReflect(1, 'bank', 'test1 (erDiagram)', {
      reflectFn,
      section_focus: { diagram: [{ name: 'test1', type: 'erDiagram', content: 'show the relationship...' }] },
    }, db);

    assert.equal(result.success, true);
    assert.ok(!result.narratives[0]?.narrative.includes('The model should not have written this.'));
    assert.equal(result.diagrams.length, 1);
  });

  it('fails fast without db', async () => {
    const result = await handleReflect(1, 'bank', 'test query', {
      reflectFn: makeReflectFn(REFLECT_STRUCT_NO_GRAPH),
    });

    assert.equal(result.success, false);
    assert.equal(result.code, 'MISSING_DB');
  });
});

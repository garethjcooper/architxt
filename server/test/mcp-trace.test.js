import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { clearCache } from '../src/cache.js';
import { recordToolCall, listToolCalls, traceToolCall, clearToolCalls } from '../src/db/crud/mcp-trace.js';
import { summarizeToolResult } from '../src/utils/result-preview.js';

function freshDb() {
  clearCache(); // stmt cache is keyed by SQL only — fresh in-memory db needs a clear
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE mcp_tool_calls (
    mtc_id INTEGER PRIMARY KEY AUTOINCREMENT,
    mtc_ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
    mtc_method TEXT NOT NULL,
    mtc_tool TEXT NOT NULL,
    mtc_arg_keys TEXT,
    mtc_preview TEXT,
    mtc_params TEXT,
    mtc_budget TEXT,
    mtc_mode TEXT,
    mtc_max_tokens INTEGER,
    mtc_duration_ms INTEGER,
    mtc_status INTEGER,
    mtc_is_error INTEGER DEFAULT 0 NOT NULL,
    mtc_result_bytes INTEGER,
    mtc_result_preview TEXT,
    mtc_operation_id TEXT,
    mtc_client TEXT,
    mtc_session TEXT
  )`);
  return db;
}

describe('mcp-trace crud', () => {
  let db;
  beforeEach(() => { db = freshDb(); });

  it('records a tool call and lists it newest-first', () => {
    recordToolCall(db, { method: 'tools/call', tool: 'ask', argKeys: ['question', 'budget'], preview: 'summarize AcmeCore', budget: 'low', mode: 'deep', maxTokens: 4096, durationMs: 55, status: 200, isError: false, resultBytes: 812, resultPreview: '{"count":1,"items":[{"id":"COM-AAB"', operationId: 'mcp-ask-1' });
    recordToolCall(db, { method: 'tools/call', tool: 'health', durationMs: 3, status: 200 });
    const listed = listToolCalls(db, {});
    assert.equal(listed.success, true);
    assert.equal(listed.data.length, 2);
    assert.equal(listed.data[0].mtc_tool, 'health'); // newest first
    assert.equal(listed.data[1].mtc_tool, 'ask');
    assert.equal(listed.data[1].mtc_operation_id, 'mcp-ask-1');
    assert.equal(listed.data[1].mtc_mode, 'deep');
    assert.match(listed.data[1].mtc_result_preview, /COM-AAB/);
  });

  it('records uniform mtc_params (JSON of scalar args) for any tool', () => {
    recordToolCall(db, { method: 'tools/call', tool: 'ask', argKeys: ['question', 'budget', 'mode'], preview: 'q', params: { budget: 'low', mode: 'deep', max_tokens: 4096, async: false } });
    recordToolCall(db, { method: 'tools/call', tool: 'get_entity_graph', params: { detail: 'skeleton', min_weight: 20, limit: 50 } });
    const listed = listToolCalls(db, {});
    const graph = listed.data.find((r) => r.mtc_tool === 'get_entity_graph');
    assert.deepEqual(JSON.parse(graph.mtc_params), { detail: 'skeleton', min_weight: 20, limit: 50 });
    const ask = listed.data.find((r) => r.mtc_tool === 'ask');
    assert.equal(JSON.parse(ask.mtc_params).mode, 'deep');
  });

  it('filters by tool and caps limit', () => {
    for (let i = 0; i < 5; i++) recordToolCall(db, { method: 'tools/call', tool: 'get_operation', durationMs: 1, status: 200 });
    const rec = recordToolCall(db, { method: 'tools/call', tool: 'ask', durationMs: 50, status: 200 });
    assert.equal(rec.success, true);
    const onlyAsk = listToolCalls(db, { tool: 'ask' });
    assert.equal(onlyAsk.success, true);
    assert.equal(onlyAsk.data.length, 1);
    assert.equal(onlyAsk.data[0].mtc_tool, 'ask');
    const capped = listToolCalls(db, { limit: 2 });
    assert.equal(capped.data.length, 2);
  });

  it('records and filters by caller identity (mtc_client)', () => {
    recordToolCall(db, { method: 'tools/call', tool: 'search_entities', durationMs: 5, status: 200, client: 'hermes-nathan' });
    recordToolCall(db, { method: 'tools/call', tool: 'search_entities', durationMs: 4, status: 200, client: 'hermes-cli' });
    recordToolCall(db, { method: 'tools/call', tool: 'health', durationMs: 1, status: 200 }); // unattributed
    const only = listToolCalls(db, { client: 'hermes-nathan' });
    assert.equal(only.success, true);
    assert.equal(only.data.length, 1);
    assert.equal(only.data[0].mtc_client, 'hermes-nathan');
    const all = listToolCalls(db, {});
    assert.equal(all.data.filter((r) => r.mtc_client === null).length, 1);
  });

  it('traceToolCall never throws on a broken db', () => {
    const broken = new Database(':memory:'); // no table
    assert.doesNotThrow(() => traceToolCall(broken, { method: 'tools/call', tool: 'health' }));
  });

  it('clearToolCalls deletes all rows and reports the count', () => {
    recordToolCall(db, { method: 'tools/call', tool: 'ask', durationMs: 50, status: 200 });
    recordToolCall(db, { method: 'tools/call', tool: 'health', durationMs: 2, status: 200 });
    const cleared = clearToolCalls(db);
    assert.equal(cleared.success, true);
    assert.equal(cleared.data.cleared, 2);
    assert.equal(listToolCalls(db, {}).data.length, 0);
  });
});

describe('summarizeToolResult', () => {
  it('summarizes list envelopes as count + item labels', () => {
    const text = JSON.stringify({ count: 2, entities: [{ id: 'a-com:COM-AAB', name: 'AcmeCore', labels: ['a-com'] }, { id: 'a-com:COM-AAW', name: 'FuseSys', labels: [] }] });
    const s = summarizeToolResult('search_entities', text);
    assert.equal(s, 'count=2 entities: AcmeCore (a-com:COM-AAB), FuseSys (a-com:COM-AAW)');
  });

  it('truncates long lists with a +N more suffix', () => {
    const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, name: `Node${i}` }));
    const s = summarizeToolResult('get_entity_graph', JSON.stringify({ count: 12, nodes }));
    assert.match(s, /^count=12 nodes: Node0 \(n0\)/);
    assert.match(s, /\+4 more$/);
    assert.ok(s.length <= 400);
  });

  it('shows a headline field for single-object payloads', () => {
    assert.equal(summarizeToolResult('get_operation', JSON.stringify({ operation_id: 'mcp-ask-1', status: 'completed' })), 'get_operation: mcp-ask-1');
    assert.equal(summarizeToolResult('ask', JSON.stringify({ operation_id: 'mcp-ask-2', status: 'running' })), 'ask: mcp-ask-2');
  });

  it('summarizes a completed get_operation envelope (sections + narrative head)', () => {
    const text = JSON.stringify({
      operation: {
        pop_status: 'completed',
        pop_operation_id: 'mcp-ask-1',
        pop_result: { data: { envelope: {
          narrative: '## Role of AcmeCore\n\nAcmeCore is the customer management system and initiates billing.',
          graph: { nodes: [{ id: 'a-com:COM-AAB' }], edges: [{ id: 'e1' }, { id: 'e2' }] },
          tables: [{ title: 'Integrations' }],
          diagrams: [],
        } } },
      },
    });
    const s = summarizeToolResult('get_operation', text);
    assert.match(s, /^get_operation completed — narrative: "## Role of AcmeCore AcmeCore is the customer/);
    assert.match(s, /graph 1n\/2e/);
    assert.match(s, /1 tables/);
    assert.ok(!/diagrams/.test(s)); // empty sections are omitted
    assert.ok(s.length <= 400);
  });

  it('ignores non-completed operations (running polls keep the raw preview path)', () => {
    const text = JSON.stringify({ operation: { pop_status: 'running', pop_operation_id: 'mcp-ask-1' } });
    const s = summarizeToolResult('get_operation', text);
    assert.ok(!s.startsWith('get_operation completed'));
  });

  it('falls back to the raw head for non-JSON', () => {
    assert.equal(summarizeToolResult('health', 'not json at all'), 'not json at all');
    const long = 'x'.repeat(500);
    assert.equal(summarizeToolResult('health', long).length, 400);
  });
});

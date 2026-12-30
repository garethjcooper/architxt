import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { clearCache } from '../src/cache.js';
import { recordToolCall, listToolCalls } from '../src/db/crud/mcp-trace.js';
import { authMiddleware } from '../src/middleware/auth.js';
import { config } from '../src/config.js';

function freshDb() {
  clearCache();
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

describe('mtc_session correlation', () => {
  it('records and filters by session label', () => {
    const db = freshDb();
    recordToolCall(db, { method: 'tools/call', tool: 'ask', session: 'conv-1' });
    recordToolCall(db, { method: 'tools/call', tool: 'health', session: 'conv-2' });
    recordToolCall(db, { method: 'tools/call', tool: 'ask' }); // unattributed
    const r = listToolCalls(db, { session: 'conv-1' });
    assert.equal(r.success, true);
    assert.equal(r.data.length, 1);
    assert.equal(r.data[0].mtc_session, 'conv-1');
    const all = listToolCalls(db, {});
    assert.equal(all.data.length, 3);
  });
});

const mockRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};

describe('authMiddleware', () => {
  it('passes when no key configured', () => {
    let called = false;
    authMiddleware({ headers: {}, path: '/api/v1/x', method: 'GET' }, mockRes(), () => { called = true; });
    assert.equal(called, true);
  });

  it('rejects without bearer token and accepts with correct one', () => {
    const orig = config.server.apiKey;
    config.server.apiKey = 'test-secret';
    try {
      let called = false;
      const res1 = mockRes();
      authMiddleware({ headers: {}, path: '/mcp', method: 'POST' }, res1, () => { called = true; });
      assert.equal(called, false);
      assert.equal(res1.statusCode, 401);

      called = false;
      const res2 = mockRes();
      authMiddleware({ headers: { authorization: 'Bearer wrong' } }, res2, () => { called = true; });
      assert.equal(called, false);
      assert.equal(res2.statusCode, 401);

      called = false;
      authMiddleware({ headers: { authorization: 'Bearer test-secret' } }, mockRes(), () => { called = true; });
      assert.equal(called, true);
    } finally {
      config.server.apiKey = orig;
    }
  });
});

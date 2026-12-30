import { describe, it, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { ensureDefaultHindsightServer } from '../src/services/hindsight/seed.js';
import { clearCache } from '../src/cache.js';

const cleanups = [];
after(() => { for (const d of cleanups) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

const realFetch = globalThis.fetch;
const savedEnv = {};
beforeEach(() => {
  // The shared stmt() cache keys on SQL text only — a stale statement bound to
  // a previously closed temp DB breaks later cruds in the same process, so
  // clear it before each test (this is the known multi-DB test-harness quirk,
  // not app behaviour).
  clearCache();
  for (const k of ['ARCHITXT_HINDSIGHT_DEFAULT_URL', 'ARCHITXT_HINDSIGHT_DEFAULT_BANK']) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  // Stub the Hindsight bank API — the seed only needs a 200/409.
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '' });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of Object.keys(savedEnv)) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'architxt-hindsight-seed-'));
  cleanups.push(dir);
  const db = new Database(path.join(dir, 'test.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return db;
}

describe('ensureDefaultHindsightServer MCP default seeding (fresh-install only)', () => {
  it('no env URL → nothing seeded, no defaults touched', async () => {
    const db = tempDb();
    try {
      const res = await ensureDefaultHindsightServer(db);
      assert.equal(res.seeded, false);
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM servers').get().c, 0);
    } finally { db.close(); }
  });

  it('fresh install with URL+BANK → auto server becomes MCP default with default bank', async () => {
    process.env.ARCHITXT_HINDSIGHT_DEFAULT_URL = 'http://hindsight:8888';
    process.env.ARCHITXT_HINDSIGHT_DEFAULT_BANK = 'architxt';
    const db = tempDb();
    try {
      const res = await ensureDefaultHindsightServer(db);
      assert.equal(res.seeded, true);
      const row = db.prepare('SELECT svr_mcp_default d, svr_mcp_default_bank b FROM servers WHERE svr_id = ?').get(res.id);
      assert.equal(row.d, 1);
      assert.equal(row.b, 'architxt');
    } finally { db.close(); }
  });

  it('user already has a default server → auto server is created WITHOUT the default flag', async () => {
    process.env.ARCHITXT_HINDSIGHT_DEFAULT_URL = 'http://hindsight:8888';
    process.env.ARCHITXT_HINDSIGHT_DEFAULT_BANK = 'architxt';
    const db = tempDb();
    try {
      // Simulate a user-set default on their own server.
      db.prepare("INSERT INTO servers (svr_base_url, svr_name, svr_mcp_default, svr_mcp_default_bank) VALUES ('http://mine:9', 'user-srv', 1, 'userbank')").run();
      const res = await ensureDefaultHindsightServer(db);
      assert.equal(res.seeded, true);
      const auto = db.prepare('SELECT svr_mcp_default d, svr_mcp_default_bank b FROM servers WHERE svr_id = ?').get(res.id);
      assert.equal(auto.d, 0, 'auto server must not steal the default');
      assert.equal(auto.b, null);
      // User's default is untouched.
      const user = db.prepare("SELECT svr_mcp_default d, svr_mcp_default_bank b FROM servers WHERE svr_base_url = 'http://mine:9'").get();
      assert.equal(user.d, 1);
      assert.equal(user.b, 'userbank');
    } finally { db.close(); }
  });

  it('URL set but no BANK → server created, not MCP default', async () => {
    process.env.ARCHITXT_HINDSIGHT_DEFAULT_URL = 'http://hindsight:8888';
    const db = tempDb();
    try {
      const res = await ensureDefaultHindsightServer(db);
      assert.equal(res.seeded, true);
      const row = db.prepare('SELECT svr_mcp_default d, svr_mcp_default_bank b FROM servers WHERE svr_id = ?').get(res.id);
      assert.equal(row.d, 0);
      assert.equal(row.b, null);
    } finally { db.close(); }
  });
});

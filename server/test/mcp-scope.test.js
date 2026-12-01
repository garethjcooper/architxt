import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { resolveMcpScope } from '../src/mcp/scope.js';

function makeDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-scope-')), 'test.db');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

describe('resolveMcpScope', () => {
  let db, file;
  before(() => {
    ({ db, file } = makeDb());
    db.prepare("INSERT INTO servers (svr_base_url, svr_name, svr_mcp_default, svr_mcp_default_bank) VALUES (?, ?, 1, ?)").run('http://hindsight-a', 'default-srv', 'main');
    db.prepare("INSERT INTO servers (svr_base_url, svr_name) VALUES (?, ?)").run('http://hindsight-b', 'other-srv');
  });
  after(() => {
    db.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('explicit server_id and bank_id win over defaults', () => {
    const r = resolveMcpScope(db, { server_id: 2, bank_id: 'other-bank' });
    assert.deepEqual(r, { ok: true, server_id: 2, bank_id: 'other-bank' });
  });

  it('falls back to svr_mcp_default server and svr_mcp_default_bank when args omitted', () => {
    const r = resolveMcpScope(db, {});
    assert.deepEqual(r, { ok: true, server_id: 1, bank_id: 'main' });
  });

  it('explicit bank_id overrides the default bank but keeps default server', () => {
    const r = resolveMcpScope(db, { bank_id: 'explicit-bank' });
    assert.deepEqual(r, { ok: true, server_id: 1, bank_id: 'explicit-bank' });
  });

  it('returns structured error listing servers when no default configured', () => {
    db.prepare('UPDATE servers SET svr_mcp_default = 0').run();
    const r = resolveMcpScope(db, {});
    assert.equal(r.ok, false);
    assert.match(r.error, /no MCP default/i);
    assert.ok(Array.isArray(r.servers) && r.servers.length === 2);
    db.prepare("UPDATE servers SET svr_mcp_default = 1 WHERE svr_id = 1").run();
  });

  it('returns structured error when default server lacks a default bank', () => {
    db.prepare('UPDATE servers SET svr_mcp_default_bank = NULL WHERE svr_id = 1').run();
    const r = resolveMcpScope(db, {});
    assert.equal(r.ok, false);
    assert.match(r.error, /svr_mcp_default_bank/);
    db.prepare("UPDATE servers SET svr_mcp_default_bank = 'main' WHERE svr_id = 1").run();
  });
});

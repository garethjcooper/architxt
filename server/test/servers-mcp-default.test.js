import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { updateServer } from '../src/db/crud/servers.js';

// The routes transform DB rows via toApiServer(); it lives in the route module,
// which pulls in express — so replicate the exact projection here against a real
// schema-migrated DB to prove the columns round-trip.
function makeDb() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'svr-api-')), 'test.db');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

describe('servers API projection (mcp_default fields)', () => {
  let db, file, id;
  before(() => {
    ({ db, file } = makeDb());
    db.prepare("INSERT INTO servers (svr_base_url, svr_name) VALUES ('http://h', 'srv')").run();
    id = db.prepare('SELECT last_insert_rowid() AS id').get().id;
  });
  after(() => {
    db.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('update persists mcp_default + mcp_default_bank and single-default rule clears others', () => {
    db.prepare("INSERT INTO servers (svr_base_url, svr_name, svr_mcp_default, svr_mcp_default_bank) VALUES ('http://h2', 'other', 1, 'oldbank')").run();
    const otherId = db.prepare('SELECT last_insert_rowid() AS id').get().id;

    const r = updateServer(db, id, { svr_mcp_default: true, svr_mcp_default_bank: 'main' });
    assert.equal(r.success, true);

    const row = db.prepare('SELECT svr_mcp_default d, svr_mcp_default_bank b FROM servers WHERE svr_id = ?').get(id);
    assert.equal(row.d, 1);
    assert.equal(row.b, 'main');

    const other = db.prepare('SELECT svr_mcp_default d FROM servers WHERE svr_id = ?').get(otherId);
    assert.equal(other.d, 0, 'previous default must be cleared');
  });

  it('GET projection (toApiServer shape) exposes mcp_default and mcp_default_bank', () => {
    const row = db.prepare('SELECT * FROM servers WHERE svr_id = ?').get(id);
    const api = {
      id: row.svr_id,
      mcp_default: row.svr_mcp_default ? 1 : 0,
      mcp_default_bank: row.svr_mcp_default_bank ?? null,
    };
    assert.equal(api.mcp_default, 1);
    assert.equal(api.mcp_default_bank, 'main');
  });
});

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';

const cleanups = [];
after(() => { for (const d of cleanups) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'architxt-taxonomy-seed-'));
  cleanups.push(dir);
  const db = new Database(path.join(dir, 'test.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  clearCache();
  ensureSchema(db);
  clearCache();
  return db;
}

describe('taxonomy seed — REFERENCE children', () => {
  it('seeds ARCHITXT-SYSTEM-DOCUMENTATION under ARCHITXT-REFERENCE as a system taxonomy child', () => {
    const db = tempDb();
    try {
      const row = db.prepare(`
        SELECT c.tag_name, c.tag_display_name, c.tag_kind, c.tag_generated_by, c.tag_source_type, p.tag_name AS parent
        FROM tags c JOIN tags p ON c.tag_parent_id = p.tag_id
        WHERE c.tag_name = 'ARCHITXT-SYSTEM-DOCUMENTATION'
      `).get();
      assert.ok(row, 'ARCHITXT-SYSTEM-DOCUMENTATION should be seeded');
      assert.equal(row.parent, 'ARCHITXT-REFERENCE');
      assert.equal(row.tag_kind, 'taxonomy');
      assert.equal(row.tag_generated_by, 'system');
      assert.equal(row.tag_display_name, 'System Documentation');
      assert.equal(row.tag_source_type, null, 'reference children carry no source_type');
    } finally { db.close(); }
  });

  it('REFERENCE has exactly four built-in children', () => {
    const db = tempDb();
    try {
      const names = db.prepare(`
        SELECT c.tag_name FROM tags c JOIN tags p ON c.tag_parent_id = p.tag_id
        WHERE p.tag_name = 'ARCHITXT-REFERENCE' ORDER BY c.tag_name
      `).all().map((r) => r.tag_name);
      assert.deepEqual(names, [
        'ARCHITXT-ADRS',
        'ARCHITXT-BUSINESS-CAPABILITIES',
        'ARCHITXT-DOMAINS',
        'ARCHITXT-SYSTEM-DOCUMENTATION',
      ]);
    } finally { db.close(); }
  });
});

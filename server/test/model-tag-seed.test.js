import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { ensureSeedData } from '../src/db/ensure-seed.js';

const cleanups = [];
after(() => { for (const d of cleanups) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'architxt-model-tag-'));
  cleanups.push(dir);
  const file = path.join(dir, 'test.db');
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  ensureSeedData(db);
  return db;
}

const TEMPLATE_EXT_IDS = [
  'edge-ctx-{source-id}|{target-id}',
  'entity-capabilities-{entity-id}',
  'entity-summary-{entity-id}',
];

describe('ARCHITXT-MODEL children seed tags on contextual-graph templates', () => {
  it('links all ARCHITXT-MODEL children (no root) to all three system templates after init', () => {
    const db = tempDb();
    try {
      const modelTag = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-MODEL'`).get();
      assert.ok(modelTag, 'ARCHITXT-MODEL taxonomy tag should be seeded');
      const childIds = db.prepare(`SELECT tag_id FROM tags WHERE tag_parent_id = ?`).all(modelTag.tag_id).map((r) => r.tag_id);
      assert.ok(childIds.length > 0, 'ARCHITXT-MODEL should have seeded children');
      // Root must NOT be linked
      const rootLinks = db.prepare(`
        SELECT mm_ext_id FROM mental_models mm
        JOIN mental_model_tags mmt ON mmt.mm_id = mm.mm_id
        WHERE mmt.tag_id = ? AND mm.mm_is_template = 'true'
      `).all(modelTag.tag_id);
      assert.equal(rootLinks.length, 0, 'root tag must not be linked to templates');
      // Every child linked to every template
      for (const tagId of childIds) {
        const links = db.prepare(`
          SELECT mm_ext_id FROM mental_models mm
          JOIN mental_model_tags mmt ON mmt.mm_id = mm.mm_id
          WHERE mmt.tag_id = ? AND mm.mm_is_template = 'true'
          ORDER BY mm_ext_id
        `).all(tagId).map((r) => r.mm_ext_id);
        assert.deepEqual(links.sort(), TEMPLATE_EXT_IDS);
      }
    } finally { db.close(); }
  });

  it('is idempotent — re-running the tag step does not duplicate links', () => {
    const db = tempDb();
    try {
      const modelTag = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-MODEL'`).get();
      const childIds = db.prepare(`SELECT tag_id FROM tags WHERE tag_parent_id = ?`).all(modelTag.tag_id).map((r) => r.tag_id);
      const linkStmt = db.prepare(`INSERT OR IGNORE INTO mental_model_tags (mm_id, tag_id) VALUES (?, ?)`);
      const templateIds = db.prepare(`SELECT mm_id FROM mental_models WHERE mm_is_template = 'true'`).all();
      for (const row of templateIds) for (const tagId of childIds) linkStmt.run(row.mm_id, tagId);
      const count = db.prepare(`
        SELECT COUNT(*) AS c FROM mental_model_tags mmt
        JOIN mental_models mm ON mm.mm_id = mmt.mm_id
        JOIN tags t ON t.tag_id = mmt.tag_id
        WHERE t.tag_parent_id = ? AND mm.mm_is_template = 'true'
      `).get(modelTag.tag_id).c;
      assert.equal(count, childIds.length * 3);
    } finally { db.close(); }
  });

  it('does NOT tag templates on an existing (upgraded) database', () => {
    const db = tempDb();
    try {
      const modelTag = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-MODEL'`).get();
      // User "wins": simulate an install where the links were removed/changed.
      db.prepare(`DELETE FROM mental_model_tags WHERE tag_id IN (SELECT tag_id FROM tags WHERE tag_parent_id = ?)`).run(modelTag.tag_id);
      // Re-running ensureSchema on an already-initialised DB takes the
      // additive-migration branch, which must not re-add the links. (The re-run
      // throws the known pre-existing `UNIQUE constraint failed: tags.tag_name`
      // from non-idempotent tag seeding — identical on the v0.5.6 baseline —
      // so we tolerate it and assert on the state afterwards.)
      try { ensureSchema(db); } catch (err) {
        assert.match(String(err.message), /UNIQUE constraint failed: tags\.tag_name/);
      }
      const count = db.prepare(`
        SELECT COUNT(*) AS c FROM mental_model_tags mmt
        JOIN mental_models mm ON mm.mm_id = mmt.mm_id
        JOIN tags t ON t.tag_id = mmt.tag_id
        WHERE t.tag_parent_id = ? AND mm.mm_is_template = 'true'
      `).get(modelTag.tag_id).c;
      assert.equal(count, 0, 'upgrade path must not overwrite user-changed template tags');
    } finally { db.close(); }
  });

  it('boot prunes taxonomy root tags from existing mental models', () => {
    const db = tempDb();
    try {
      const modelTag = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-MODEL'`).get();
      const mm = db.prepare(`SELECT mm_id FROM mental_models WHERE mm_is_template = 'true' LIMIT 1`).get();
      db.prepare(`INSERT OR IGNORE INTO mental_model_tags (mm_id, tag_id) VALUES (?, ?)`).run(mm.mm_id, modelTag.tag_id);
      // Re-run ensureSchema (additive branch) — tolerate the known pre-existing
      // tag-seeding UNIQUE error, then assert the root link is gone.
      try { ensureSchema(db); } catch (err) {
        assert.match(String(err.message), /UNIQUE constraint failed: tags\.tag_name/);
      }
      const remaining = db.prepare(`SELECT COUNT(*) AS c FROM mental_model_tags WHERE mm_id = ? AND tag_id = ?`).get(mm.mm_id, modelTag.tag_id).c;
      assert.equal(remaining, 0, 'root tag must be pruned from mental models at boot');
    } finally { db.close(); }
  });
});

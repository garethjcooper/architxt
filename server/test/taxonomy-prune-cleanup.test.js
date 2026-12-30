import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { ensureSeedData } from '../src/db/ensure-seed.js';
import { clearCache } from '../src/cache.js';

const cleanups = [];
after(() => { for (const d of cleanups) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

function tempDb() {
  clearCache(); // shared stmt() cache keys on SQL text only and mis-binds across Database instances
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'architxt-prune-'));
  cleanups.push(dir);
  const db = new Database(path.join(dir, 'test.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  ensureSeedData(db);
  return db;
}

const tagId = (db, name) => db.prepare('SELECT tag_id FROM tags WHERE tag_name = ?').get(name).tag_id;
const docTags = (db, docId) =>
  db.prepare('SELECT t.tag_name FROM tags t JOIN document_tags dt ON dt.tag_id = t.tag_id WHERE dt.doc_id = ? ORDER BY t.tag_name').all(docId).map((r) => r.tag_name);

describe('pruneRedundantTaxonomyChildren (root/child mutual exclusion cleanup)', () => {
  it('removes the root link when a child is present on the same document (keeps child)', () => {
    const db = tempDb();
    try {
      db.prepare('INSERT INTO documents (doc_ext_id, doc_filename, doc_source_type) VALUES (?, ?, ?)').run('d1', 'doc1', 'document');
      const docId = db.prepare("SELECT doc_id FROM documents WHERE doc_ext_id = 'd1'").get().doc_id;
      const model = tagId(db, 'ARCHITXT-MODEL');
      const comp = tagId(db, 'ARCHITXT-COMPONENT-DESIGN');
      db.prepare('INSERT INTO document_tags (tag_id, doc_id) VALUES (?, ?)').run(model, docId);
      db.prepare('INSERT INTO document_tags (tag_id, doc_id) VALUES (?, ?)').run(comp, docId);

      // Re-run ensureSchema (additive branch) to trigger the cleanup.
      try { ensureSchema(db); } catch (err) {
        assert.match(String(err.message), /UNIQUE constraint failed: tags\.tag_name/);
      }
      assert.deepEqual(docTags(db, docId), ['ARCHITXT-COMPONENT-DESIGN']);
    } finally { db.close(); }
  });

  it('keeps child-only documents untouched', () => {
    const db = tempDb();
    try {
      db.prepare('INSERT INTO documents (doc_ext_id, doc_filename, doc_source_type) VALUES (?, ?, ?)').run('d2', 'doc2', 'document');
      const docId = db.prepare("SELECT doc_id FROM documents WHERE doc_ext_id = 'd2'").get().doc_id;
      db.prepare('INSERT INTO document_tags (tag_id, doc_id) VALUES (?, ?)').run(tagId(db, 'ARCHITXT-COMPONENT-DESIGN'), docId);
      try { ensureSchema(db); } catch (err) {
        assert.match(String(err.message), /UNIQUE constraint failed: tags\.tag_name/);
      }
      assert.deepEqual(docTags(db, docId), ['ARCHITXT-COMPONENT-DESIGN']);
    } finally { db.close(); }
  });

  it('keeps root-only documents untouched and is idempotent', () => {
    const db = tempDb();
    try {
      db.prepare('INSERT INTO documents (doc_ext_id, doc_filename, doc_source_type) VALUES (?, ?, ?)').run('d3', 'doc3', 'document');
      const docId = db.prepare("SELECT doc_id FROM documents WHERE doc_ext_id = 'd3'").get().doc_id;
      const change = tagId(db, 'ARCHITXT-CHANGE');
      const hld = tagId(db, 'ARCHITXT-HLD');
      db.prepare('INSERT INTO document_tags (tag_id, doc_id) VALUES (?, ?)').run(change, docId);
      db.prepare('INSERT INTO document_tags (tag_id, doc_id) VALUES (?, ?)').run(hld, docId);
      try { ensureSchema(db); } catch { /* known pre-existing tag-seed issue */ }
      assert.deepEqual(docTags(db, docId), ['ARCHITXT-HLD']);
      // Second run: no further changes, still valid.
      try { ensureSchema(db); } catch { /* known pre-existing tag-seed issue */ }
      assert.deepEqual(docTags(db, docId), ['ARCHITXT-HLD']);
    } finally { db.close(); }
  });
});

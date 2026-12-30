import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';

test('restart does not re-add MODEL tags to a CHANGE document', () => {
  const file = path.join(process.cwd(), `tmp/backfill-repro-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  ensureSchema(db); // first boot: seeds taxonomy

  // Simulate doc 189: a CHANGE doc whose legacy doc_source_type is still 'document'
  db.prepare(`INSERT INTO documents (doc_ext_id, doc_content, doc_status, doc_source_type, doc_generated_by)
              VALUES ('FIAD_display', 'x', 'uploaded', 'document', 'user')`).run();
  const docId = db.prepare(`SELECT doc_id FROM documents WHERE doc_ext_id = 'FIAD_display'`).get().doc_id;
  const changeRoot = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-CHANGE'`).get().tag_id;
  const hld = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-HLD'`).get().tag_id;
  db.prepare(`INSERT INTO document_tags (doc_id, tag_id) VALUES (?, ?)`).run(docId, changeRoot);
  db.prepare(`INSERT INTO document_tags (doc_id, tag_id) VALUES (?, ?)`).run(docId, hld);

  // second boot (restart)
  ensureSchema(db);

  const names = db.prepare(`SELECT t.tag_name FROM tags t JOIN document_tags dt ON t.tag_id = dt.tag_id WHERE dt.doc_id = ? AND t.tag_kind = 'taxonomy'`).all(docId).map(r => r.tag_name);
  assert.deepEqual(names.sort(), ['ARCHITXT-CHANGE', 'ARCHITXT-HLD']);
  db.close();
  fs.rmSync(file, { force: true });
});

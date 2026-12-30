import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { validateDocumentTaxonomy, validateTagChangeForDocument } from '../src/utils/taxonomy-guard.js';

const root = (name, id = 1) => ({ tag_id: id, tag_name: name, kind: 'taxonomy', tag_parent_name: null });
const child = (name, parent, id = 2) => ({ tag_id: id, tag_name: name, kind: 'taxonomy', tag_parent_name: parent });
const scope = (name, id = 3) => ({ tag_id: id, tag_name: name, kind: 'scope', tag_parent_name: null });
const plain = (name, id = 4) => ({ tag_id: id, tag_name: name, kind: null, tag_parent_name: null });

test('root alone is valid', () => {
  assert.equal(validateDocumentTaxonomy([root('ARCHITXT-REFERENCE'), scope('ARCHITXT-SCOPE-X')]), null);
});

test('child alone is valid (root NOT required — mutual exclusion instead)', () => {
  assert.equal(validateDocumentTaxonomy([child('ARCHITXT-SYSTEM-DOCUMENTATION', 'ARCHITXT-REFERENCE')]), null);
});

test('multiple children of the same root combine (siblings OK)', () => {
  const rows = [
    child('ARCHITXT-SYSTEM-DOCUMENTATION', 'ARCHITXT-REFERENCE', 10),
    child('ARCHITXT-API-REFERENCE', 'ARCHITXT-REFERENCE', 11),
  ];
  assert.equal(validateDocumentTaxonomy(rows), null);
});

test('root combined with its child is rejected (mutual exclusion)', () => {
  const rows = [
    root('ARCHITXT-REFERENCE', 1),
    child('ARCHITXT-SYSTEM-DOCUMENTATION', 'ARCHITXT-REFERENCE', 2),
  ];
  const err = validateDocumentTaxonomy(rows);
  assert.match(err, /cannot be combined with its children/);
});

test('model + change roots conflict', () => {
  const rows = [
    root('ARCHITXT-MODEL', 1),
    root('ARCHITXT-CHANGE', 3),
  ];
  const err = validateDocumentTaxonomy(rows);
  assert.match(err, /Conflicting taxonomy roots/);
});

test('child from another root conflicts with a present root', () => {
  const rows = [root('ARCHITXT-MODEL', 1), child('ARCHITXT-HLD', 'ARCHITXT-CHANGE', 2)];
  assert.match(validateDocumentTaxonomy(rows), /another root/);
});

test('children from multiple roots without a root are rejected', () => {
  const rows = [
    child('ARCHITXT-COMPONENT-DESIGN', 'ARCHITXT-MODEL', 10),
    child('ARCHITXT-HLD', 'ARCHITXT-CHANGE', 11),
  ];
  assert.match(validateDocumentTaxonomy(rows), /multiple roots/);
});

test('plain and scope tags never violate taxonomy rules', () => {
  assert.equal(validateDocumentTaxonomy([plain('foo'), scope('ARCHITXT-SCOPE-Y')]), null);
  assert.equal(validateDocumentTaxonomy([]), null);
});

// Regression: validateTagChangeForDocument must accept a row-returning
// getDocTags(docId) function (as the routes pass) — not a stmt with .all().
test('validateTagChangeForDocument works with row-returning getDocTags and a real db', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE tags (tag_id INTEGER PRIMARY KEY, tag_name TEXT, tag_kind TEXT, tag_parent_id INTEGER, tag_source_type TEXT);
           CREATE TABLE document_tags (doc_id INTEGER NOT NULL, tag_id INTEGER NOT NULL);`);
  db.prepare('INSERT INTO tags VALUES (1, ?, ?, NULL, NULL)').run('ARCHITXT-MODEL', 'taxonomy');
  db.prepare('INSERT INTO tags VALUES (2, ?, ?, 1, ?)').run('ARCHITXT-COMPONENT-DESIGN', 'taxonomy', 'document');
  db.prepare('INSERT INTO tags VALUES (3, ?, ?, NULL, NULL)').run('ARCHITXT-CHANGE', 'taxonomy');
  db.prepare('INSERT INTO tags VALUES (4, ?, ?, 3, ?)').run('ARCHITXT-HLD', 'taxonomy', 'document');
  db.prepare('INSERT INTO document_tags VALUES (10, 2)').run(); // doc currently has the MODEL child only

  const getDocTags = (docId) =>
    db.prepare('SELECT t.* FROM tags t JOIN document_tags dt ON t.tag_id = dt.tag_id WHERE dt.doc_id = ?').all(docId);
  const stmtFn = (d, sql) => d.prepare(sql);

  // Adding CHANGE root + HLD child on top of the MODEL child: children from
  // multiple roots (MODEL child + CHANGE child) -> blocked in document mode.
  const bad = validateTagChangeForDocument(db, stmtFn, getDocTags, 10, [3, 4], []);
  assert.ok(bad.error && /cannot be combined with its children|multiple roots|another root/i.test(bad.error));

  // Adding the MODEL root while the MODEL child is present violates mutual exclusion
  const rootPlusChild = validateTagChangeForDocument(db, stmtFn, getDocTags, 10, [1], []);
  assert.ok(rootPlusChild.error && /cannot be combined with its children/.test(rootPlusChild.error));

  // Swapping child for its root in one call is allowed (child removed, root added)
  const swap = validateTagChangeForDocument(db, stmtFn, getDocTags, 10, [1], [2]);
  assert.deepEqual(swap, { ok: true });

  // No-op is fine
  const ok = validateTagChangeForDocument(db, stmtFn, getDocTags, 10, [], []);
  assert.deepEqual(ok, { ok: true });

  db.close();
});

// Mental-model mode: taxonomy ROOT tags are rejected (children only, same as
// documents); children of any root may mix, as may scope tags.
test('model mode: taxonomy roots rejected, children of any root allowed', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE tags (tag_id INTEGER PRIMARY KEY, tag_name TEXT, tag_kind TEXT, tag_parent_id INTEGER, tag_source_type TEXT);
           CREATE TABLE mm_tags (mm_id INTEGER NOT NULL, tag_id INTEGER NOT NULL);`);
  db.prepare('INSERT INTO tags VALUES (1, ?, ?, NULL, NULL)').run('ARCHITXT-MODEL', 'taxonomy');
  db.prepare('INSERT INTO tags VALUES (2, ?, ?, 1, ?)').run('ARCHITXT-COMPONENT-DESIGN', 'taxonomy', 'document');
  db.prepare('INSERT INTO tags VALUES (3, ?, ?, NULL, NULL)').run('ARCHITXT-CHANGE', 'taxonomy');
  db.prepare('INSERT INTO tags VALUES (4, ?, ?, 3, ?)').run('ARCHITXT-HLD', 'taxonomy', 'document');
  db.prepare('INSERT INTO tags VALUES (5, ?, ?, NULL, NULL)').run('ARCHITXT-REFERENCE', 'taxonomy');
  const getTags = (id) =>
    db.prepare('SELECT t.* FROM tags t JOIN mm_tags mmt ON t.tag_id = mmt.tag_id WHERE mmt.mm_id = ?').all(id);
  const stmtFn = (d, sql) => d.prepare(sql);
  // Model currently has the CHANGE child only
  db.prepare('INSERT INTO mm_tags VALUES (20, 4)').run();
  // Adding a MODEL child is fine (children of any root may mix)
  const mixed = validateTagChangeForDocument(db, stmtFn, getTags, 20, [2], [], 'model');
  assert.deepEqual(mixed, { ok: true });
  // Adding any taxonomy ROOT is rejected
  const addModelRoot = validateTagChangeForDocument(db, stmtFn, getTags, 20, [1], [], 'model');
  assert.ok(addModelRoot.error && /root tags are not allowed/i.test(addModelRoot.error));
  const addChangeRoot = validateTagChangeForDocument(db, stmtFn, getTags, 20, [3], [], 'model');
  assert.ok(addChangeRoot.error && /root tags are not allowed/i.test(addChangeRoot.error));
  // A pre-existing root on the model also fails validation (e.g. on removal of something else)
  db.prepare('INSERT INTO mm_tags VALUES (20, 5)').run();
  const existingRoot = validateTagChangeForDocument(db, stmtFn, getTags, 20, [], [], 'model');
  assert.ok(existingRoot.error && /root tags are not allowed/i.test(existingRoot.error));
  // Removing the offending root clears the violation
  const removeRoot = validateTagChangeForDocument(db, stmtFn, getTags, 20, [], [5], 'model');
  assert.deepEqual(removeRoot, { ok: true });
  db.close();
});

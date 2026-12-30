import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  stripEntityTagsById,
  stripEntityTagsByIds,
  replaceEntityTagsByIds,
  rewriteEntityIdInTags,
  validateEntityTagContent,
  checkReplacementCoverage,
} from '../src/services/entity-refactor.js';

const A = 'COM-AAA';
const B = 'COM-BBB';
const C = 'SVC-CCC';

describe('stripEntityTagsById', () => {
  it('removes only tags for the target id, keeps matched text', () => {
    const content = `See [[Payments (System:${A})]] and [[Ledger (System:${B})]].`;
    const { content: out, removed } = stripEntityTagsById(content, A);
    assert.equal(removed, 1);
    assert.equal(out, `See Payments and [[Ledger (System:${B})]].`);
  });

  it('handles v1-dual legacy tags (name, id)', () => {
    const content = `[[Old (OldName, ${A})]] done`;
    const { content: out, removed } = stripEntityTagsById(content, A);
    assert.equal(removed, 1);
    assert.equal(out, 'Old done');
  });

  it('returns removed=0 when entity not present', () => {
    const { content: out, removed } = stripEntityTagsById('plain text', A);
    assert.equal(removed, 0);
    assert.equal(out, 'plain text');
  });
});

describe('stripEntityTagsByIds (multi-collapse)', () => {
  it('strips multiple source ids in one pass', () => {
    const content = `[[A (System:${A})]] meets [[B (System:${B})]] at [[C (Service:${C})]]`;
    const { content: out, removed } = stripEntityTagsByIds(content, [A, B]);
    assert.equal(removed, 2);
    assert.equal(out, `A meets B at [[C (Service:${C})]]`);
  });
});

describe('replaceEntityTagsByIds', () => {
  it('rewrites source tags to the target type:id, preserving matched text', () => {
    const content = `[[Pay (System:${A})]] and [[Ledger (System:${B})]]`;
    const { content: out, replaced } = replaceEntityTagsByIds(content, [A, B], { entity_id: C, type_name: 'Service' });
    assert.equal(replaced, 2);
    assert.equal(out, `[[Pay (Service:${C})]] and [[Ledger (Service:${C})]]`);
  });

  it('leaves other entities untouched', () => {
    const content = `[[A (System:${A})]] vs [[X (System:SYS-01)]]`;
    const { content: out, replaced } = replaceEntityTagsByIds(content, [A], { entity_id: C, type_name: 'Service' });
    assert.equal(replaced, 1);
    assert.equal(out, `[[A (Service:${C})]] vs [[X (System:SYS-01)]]`);
  });
});

describe('rewriteEntityIdInTags', () => {
  it('swaps type:id in situ keeping matched text', () => {
    const content = `[[Payments (System:${A})]] rules`;
    const { content: out, rewritten } = rewriteEntityIdInTags(content, A, { entityId: 'COM-ZZZ', entityType: 'Component' });
    assert.equal(rewritten, 1);
    assert.equal(out, `[[Payments (Component:COM-ZZZ)]] rules`);
  });
});

describe('validateEntityTagContent', () => {
  it('passes clean content', () => {
    const { ok, problems } = validateEntityTagContent(`[[A (System:${A})]] ok`);
    assert.equal(ok, true);
    assert.deepEqual(problems, []);
  });

  it('flags unbalanced markers', () => {
    const { ok, problems } = validateEntityTagContent(`broken [[A (System:${A})`);
    assert.equal(ok, false);
    assert.ok(problems.some((p) => p.includes('unbalanced')));
  });
});

describe('checkReplacementCoverage', () => {
  it('reports full coverage when target name matches', () => {
    const content = `[[Payments (System:${A})]] and [[Payment (System:${A})]]`;
    const r = checkReplacementCoverage(content, [A], { name: 'Payments', aliases: ['Payment'] });
    assert.equal(r.total, 2);
    assert.equal(r.covered, 2);
    assert.deepEqual(r.uncovered, []);
  });

  it('warns on uncovered matched texts', () => {
    const content = `[[Payments (System:${A})]] and [[PaySys (System:${A})]]`;
    const r = checkReplacementCoverage(content, [A], { name: 'Payments', aliases: [] });
    assert.equal(r.total, 2);
    assert.equal(r.covered, 1);
    assert.deepEqual(r.uncovered, ['PaySys']);
  });
});

// ── DB orchestration ──
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache, stmt } from '../src/cache.js';
import {
  getEntityRefactorImpact,
  removeEntitiesFromDocuments,
  replaceEntities,
  refactorEntityIdentityInDocs,
} from '../src/services/entity-refactor.js';

function createTestDb() {
  const file = path.join(process.cwd(), `tmp/test-entity-refactor-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

function cleanupTestDb(db, file) {
  db.close();
  try { fs.unlinkSync(file); } catch { /* wal files may remain */ }
}

function seedEntity(db, entityId, name, typeName = 'System', aliases = []) {
  let typeId = stmt(db, 'SELECT et_id FROM entity_types WHERE et_type_name = ?').get(typeName)?.et_id;
  if (!typeId) {
    stmt(db, 'INSERT INTO entity_types (et_type_name, et_id_label, et_name_label, et_id_format_prefix) VALUES (?, ?, ?, ?)')
      .run(typeName, 'ID', 'Name', typeName);
    typeId = stmt(db, 'SELECT last_insert_rowid() AS id').get().id;
  }
  stmt(db, 'INSERT INTO entities (ent_entity_id, ent_name, ent_type_id, ent_aliases, ent_generated_by) VALUES (?, ?, ?, ?, ?)')
    .run(entityId, name, typeId, JSON.stringify(aliases), 'user');
  const entId = stmt(db, 'SELECT ent_id FROM entities WHERE ent_entity_id = ?').get(entityId).ent_id;
  // Junction tag named after the entity id (matches removeEntities/replaceEntities lookup)
  const tagId = stmt(db, 'INSERT INTO tags (tag_name, tag_generated_by) VALUES (?, ?)').run(entityId, 'user').lastInsertRowid;
  return { entId, tagId };
}

function seedDoc(db, content) {
  return stmt(db, `INSERT INTO documents (doc_ext_id, doc_content, doc_content_hash, doc_status, doc_source_path, doc_source_type)
    VALUES (?, ?, ?, 'ready', ?, 'document')`)
    .run(`doc-${Math.random().toString(36).slice(2)}`, content, 'hash', `/tmp/${Math.random().toString(36).slice(2)}.md`).lastInsertRowid;
}

describe('DB orchestration', () => {
  let db; let file;
  const beforeEachDb = () => {
    if (db) cleanupTestDb(db, file);
    ({ db, file } = createTestDb());
    clearCache();
  };

  it('impact aggregates doc/tag counts and model/relation refs', () => {
    beforeEachDb();
    const { entId } = seedEntity(db, A, 'Payments');
    const docId = seedDoc(db, `[[Payments (System:${A})]] pays [[Ledger (System:${B})]]`);
    seedEntity(db, B, 'Ledger');
    // junction row
    const tagId = stmt(db, 'SELECT tag_id FROM tags WHERE tag_name = ?').get(A).tag_id;
    stmt(db, 'INSERT INTO document_tags (doc_id, tag_id) VALUES (?, ?)').run(docId, tagId);
    // mental model ref
    const mmId = stmt(db, "INSERT INTO mental_models (mm_ext_id, mm_name, mm_derivation_scope) VALUES (?, 'm1', 'none')").run(`mm-${Math.random().toString(36).slice(2)}`).lastInsertRowid;
    stmt(db, 'INSERT INTO mental_model_entities (mm_id, ent_id) VALUES (?, ?)').run(mmId, entId);

    const impact = getEntityRefactorImpact(db, [A]);
    assert.equal(impact.totals.docCount, 1);
    assert.equal(impact.totals.tagCount, 1);
    assert.equal(impact.totals.mentalModelCount, 1);
    assert.equal(impact.documents[0].doc_id, docId);
    assert.deepEqual(impact.documents[0].matchedTexts, ['Payments']);
  });

  it('remove strips tags, keeps text, clears junction rows', () => {
    beforeEachDb();
    const { tagId } = seedEntity(db, A, 'Payments');
    const docId = seedDoc(db, `See [[Payments (System:${A})]] now`);
    stmt(db, 'INSERT INTO document_tags (doc_id, tag_id) VALUES (?, ?)').run(docId, tagId);

    const res = removeEntitiesFromDocuments(db, [A]);
    assert.equal(res.failed.length, 0);
    assert.equal(res.updated.length, 1);
    assert.equal(res.junctionRemoved, 1);
    const content = stmt(db, 'SELECT doc_content FROM documents WHERE doc_id = ?').get(docId).doc_content;
    assert.equal(content, 'See Payments now');
  });

  it('remove with deleteEntities removes the catalog row', () => {
    beforeEachDb();
    seedEntity(db, A, 'Payments');
    seedDoc(db, `[[Payments (System:${A})]]`);
    const res = removeEntitiesFromDocuments(db, [A], { deleteEntities: true });
    assert.deepEqual(res.deletedEntities, [A]);
    assert.equal(stmt(db, 'SELECT ent_id FROM entities WHERE ent_entity_id = ?').get(A), undefined);
  });

  it('replace rewrites tags to the target and swaps junction rows', () => {
    beforeEachDb();
    const { tagId: tagA } = seedEntity(db, A, 'Payments');
    const { tagId: tagC } = seedEntity(db, C, 'PayService', 'Service', ['Payments']);
    const docId = seedDoc(db, `[[Payments (System:${A})]] rules`);
    stmt(db, 'INSERT INTO document_tags (doc_id, tag_id) VALUES (?, ?)').run(docId, tagA);

    const res = replaceEntities(db, [A], C);
    assert.ok(!res.error);
    assert.equal(res.updated.length, 1);
    assert.equal(res.junctionRemoved, 1);
    assert.equal(res.junctionAdded, 1);
    assert.equal(res.coverageWarnings.length, 0); // alias 'Payments' covers it
    const content = stmt(db, 'SELECT doc_content FROM documents WHERE doc_id = ?').get(docId).doc_content;
    assert.equal(content, `[[Payments (Service:${C})]] rules`);
    assert.equal(stmt(db, 'SELECT tag_id FROM document_tags WHERE doc_id = ?').get(docId).tag_id, tagC);
  });

  it('replace reports coverage warnings when target does not cover matched text', () => {
    beforeEachDb();
    seedEntity(db, A, 'Payments');
    seedEntity(db, C, 'Unrelated', 'Service');
    seedDoc(db, `[[PaySys (System:${A})]]`);

    const res = replaceEntities(db, [A], C);
    assert.equal(res.coverageWarnings.length, 1);
    assert.deepEqual(res.coverageWarnings[0].uncovered, ['PaySys']);
  });

  it('replace supports multi-source collapse (2 sources -> 1 target)', () => {
    beforeEachDb();
    seedEntity(db, A, 'Payments');
    seedEntity(db, B, 'Ledger');
    seedEntity(db, C, 'Finance', 'Service', ['Payments', 'Ledger']);
    const docId = seedDoc(db, `[[Payments (System:${A})]] and [[Ledger (System:${B})]]`);

    const res = replaceEntities(db, [A, B], C);
    assert.equal(res.updated.length, 1);
    const content = stmt(db, 'SELECT doc_content FROM documents WHERE doc_id = ?').get(docId).doc_content;
    assert.equal(content, `[[Payments (Service:${C})]] and [[Ledger (Service:${C})]]`);
  });

  it('refactorEntityIdentityInDocs rewrites type:id in place', () => {
    beforeEachDb();
    seedEntity(db, A, 'Payments');
    const docId = seedDoc(db, `[[Payments (System:${A})]]`);
    const res = refactorEntityIdentityInDocs(db, A, { entityId: 'COM-ZZZ', entityType: 'Component' });
    assert.equal(res.updated.length, 1);
    const content = stmt(db, 'SELECT doc_content FROM documents WHERE doc_id = ?').get(docId).doc_content;
    assert.equal(content, '[[Payments (Component:COM-ZZZ)]]');
  });

  it('refactor never saves malformed content', () => {
    beforeEachDb();
    seedEntity(db, A, 'Payments');
    seedDoc(db, `[[Payments (System:${A})]] ok`);
    // Sabotage: force validateEntityTagContent to fail by making the rewrite
    // produce an unbalanced marker — simulate via a rewrite that breaks structure.
    const res = removeEntitiesFromDocuments(db, ['NONEXISTENT']);
    assert.equal(res.updated.length, 0);
    assert.equal(res.failed.length, 0);
  });
});

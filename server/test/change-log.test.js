import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { recordChange, listChanges, getChange, markUndone } from '../src/db/crud/change-log.js';
import { createContext, updateContext, deleteContext } from '../src/db/crud/contexts.js';
import { batchUpdateDocumentContext, deleteDocument } from '../src/db/crud/documents.js';
import { setActorContext } from '../src/db/crud/with-change-history.js';

function createTestDb() {
  clearCache();
  const file = path.join(process.cwd(), `tmp/test-change-log-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

describe('change_log schema', () => {
  let db, file;
  beforeEach(() => ({ db, file } = createTestDb()));
  afterEach(() => { db.close(); fs.unlinkSync(file); });

  it('creates the change_log table with expected columns', () => {
    const cols = db.prepare(`PRAGMA table_info(change_log)`).all().map((c) => c.name);
    for (const c of ['ch_id', 'ch_ts', 'ch_table', 'ch_row_id', 'ch_op', 'ch_before', 'ch_after', 'ch_actor', 'ch_actor_ref', 'ch_batch', 'ch_undone_by']) {
      assert.ok(cols.includes(c), `missing column ${c}`);
    }
  });
});

describe('recordChange / listChanges / getChange', () => {
  let db, file;
  beforeEach(() => ({ db, file } = createTestDb()));
  afterEach(() => { db.close(); fs.unlinkSync(file); });

  it('records an insert with before=null', () => {
    const r = recordChange(db, { table: 'entities', rowId: 7, op: 'insert', after: { ent_id: 7, ent_name: 'X' } }, { actor: 'mcp', actorRef: '42' });
    assert.equal(r.success, true);
    const row = getChange(db, r.data).data;
    assert.equal(row.ch_op, 'insert');
    assert.equal(row.ch_before, null);
    assert.deepEqual(row.ch_after, { ent_id: 7, ent_name: 'X' });
    assert.equal(row.ch_actor, 'mcp');
    assert.equal(row.ch_actor_ref, '42');
  });

  it('records an update with before and after, and lists newest first', () => {
    recordChange(db, { table: 'views', rowId: 'v1', op: 'update', before: { name: 'a' }, after: { name: 'b' } }, { actor: 'ui' });
    const r2 = recordChange(db, { table: 'views', rowId: 'v1', op: 'update', before: { name: 'b' }, after: { name: 'c' } }, { actor: 'ui', batch: 'b1' });
    const list = listChanges(db, { table: 'views', rowId: 'v1' }).data;
    assert.ok(Array.isArray(list));
    assert.equal(list.length, 2);
    assert.equal(list[0].ch_id, r2.data); // newest first
    assert.equal(list[0].ch_batch, 'b1');
  });

  it('records a delete with after=null and stringifies numeric rowId', () => {
    const r = recordChange(db, { table: 'entities', rowId: 9, op: 'delete', before: { ent_id: 9 } }, { actor: 'sync' });
    const row = getChange(db, r.data).data;
    assert.equal(row.ch_op, 'delete');
    assert.equal(row.ch_after, null);
    assert.equal(row.ch_row_id, '9');
    assert.equal(row.ch_actor, 'sync');
  });

  it('filters by actor and batch', () => {
    recordChange(db, { table: 't', rowId: '1', op: 'insert', after: {} }, { actor: 'mcp', batch: 'bb' });
    recordChange(db, { table: 't', rowId: '2', op: 'insert', after: {} }, { actor: 'ui', batch: 'bb' });
    recordChange(db, { table: 't', rowId: '3', op: 'insert', after: {} }, { actor: 'ui' });
    assert.equal(listChanges(db, { actor: 'mcp' }).data.length, 1);
    assert.equal(listChanges(db, { batch: 'bb' }).data.length, 2);
    assert.equal(listChanges(db, { actor: 'ui', batch: 'bb' }).data.length, 1);
  });

  it('rejects invalid op and actor', () => {
    const badOp = recordChange(db, { table: 't', rowId: '1', op: 'explode' }, {});
    assert.equal(badOp.success, false);
    const badActor = recordChange(db, { table: 't', rowId: '1', op: 'insert' }, { actor: 'hacker' });
    assert.equal(badActor.success, false);
  });

  it('defaults actor to system', () => {
    const r = recordChange(db, { table: 't', rowId: '1', op: 'insert', after: {} });
    assert.equal(getChange(db, r.data).data.ch_actor, 'system');
  });

  it('markUndone links rows', () => {
    const r1 = recordChange(db, { table: 't', rowId: '1', op: 'update', before: { a: 1 }, after: { a: 2 } }, { actor: 'mcp' });
    const r2 = recordChange(db, { table: 't', rowId: '1', op: 'undo', before: { a: 2 }, after: { a: 1 } }, { actor: 'ui', undoneBy: r1.data });
    assert.equal(r2.success, true);
    assert.equal(markUndone(db, r1.data, r2.data).data, true);
    assert.equal(getChange(db, r1.data).data.ch_undone_by, r2.data);
    assert.equal(getChange(db, r2.data).data.ch_op, 'undo');
  });
});

describe('withChangeHistory', () => {
  let db, file;
  beforeEach(() => ({ db, file } = createTestDb()));
  afterEach(() => { db.close(); fs.unlinkSync(file); });

  it('captures before/after on create+update and joins actor ctx', async () => {
    const { setActorContext } = await import('../src/db/crud/with-change-history.js');
    const { createEntity, updateEntity } = await import('../src/db/crud/entities.js');
    const { listChanges } = await import('../src/db/crud/change-log.js');
    db.prepare('INSERT OR IGNORE INTO entity_types (et_type_name, et_id_label, et_name_label) VALUES (?, ?, ?)').run('a-sys', 'ID', 'Name');
    const typeId = db.prepare('SELECT et_id FROM entity_types WHERE et_type_name = ?').get('a-sys').et_id;
    const created = createEntity(db, { type_id: typeId, entity_id: 'SYS-999', name: 'Thing' }, { actor: 'mcp', actorRef: '7' });
    assert.equal(created.success, true);
    const newEntId = created.data;
    const ins = listChanges(db, { table: 'entities', rowId: String(newEntId) }).data;
    assert.equal(ins.length, 1);
    assert.equal(ins[0].ch_op, 'insert');
    assert.equal(ins[0].ch_before, null);
    assert.equal(ins[0].ch_actor, 'mcp');
    assert.equal(ins[0].ch_actor_ref, '7');
    assert.equal(ins[0].ch_after.ent_name, 'Thing');

    setActorContext({ actor: 'ui', batch: 'b1' });
    const upd = updateEntity(db, newEntId, { name: 'Renamed' });
    assert.equal(upd.success, true);
    const rows = listChanges(db, { table: 'entities', rowId: String(newEntId) }).data;
    assert.equal(rows.length, 2);
    const updRow = rows.find((r) => r.ch_op === 'update');
    assert.equal(updRow.ch_before.ent_name, 'Thing');
    assert.equal(updRow.ch_after.ent_name, 'Renamed');
    assert.equal(updRow.ch_actor, 'ui');
    assert.equal(updRow.ch_batch, 'b1');
    setActorContext(null);
  });

  it('captures the deleted row on delete', async () => {
    const { createEntity, deleteEntity } = await import('../src/db/crud/entities.js');
    const { listChanges } = await import('../src/db/crud/change-log.js');
    db.prepare('INSERT OR IGNORE INTO entity_types (et_type_name, et_id_label, et_name_label) VALUES (?, ?, ?)').run('a-sys', 'ID', 'Name');
    const typeId = db.prepare('SELECT et_id FROM entity_types WHERE et_type_name = ?').get('a-sys').et_id;
    const created = createEntity(db, { type_id: typeId, entity_id: 'SYS-998', name: 'Doomed' });
    const del = deleteEntity(db, created.data, { actor: 'ui' });
    assert.equal(del.success, true);
    const rows = listChanges(db, { table: 'entities', rowId: String(created.data) }).data;
    const delRow = rows.find((r) => r.ch_op === 'delete');
    assert.equal(delRow.ch_before.ent_name, 'Doomed');
    assert.equal(delRow.ch_after, null);
    assert.equal(delRow.ch_actor, 'ui');
  });
});

describe('documents/contexts change-history wrapping', () => {
  let db, file;
  beforeEach(() => {
    // Earlier suites may leak a module-level actor fallback (setActorContext);
    // clear it so these rows attribute to the explicit ctx passed below.
    setActorContext(null);
    ({ db, file } = createTestDb());
  });
  afterEach(() => { db.close(); fs.unlinkSync(file); });

  const seedDoc = () => {
    const id = db.prepare(`INSERT INTO documents (doc_source_path, doc_status) VALUES (?, 'uploaded')`).run(`/tmp/t-${Date.now()}.md`).lastInsertRowid;
    return Number(id);
  };

  it('createContext/updateContext/deleteContext record change_log rows (actor mcp)', () => {
    const created = createContext(db, { ctxt_desc: 'glow-test-ctx', ctxt_generated_by: 'user' }, { actor: 'mcp', actorRef: '99' });
    assert.equal(created.success, true);
    const ctxId = created.data;
    assert.equal(updateContext(db, ctxId, { ctxt_desc: 'glow-test-ctx-2' }, { actor: 'mcp', actorRef: '99' }).success, true);
    assert.equal(deleteContext(db, ctxId, { actor: 'mcp', actorRef: '99' }).success, true);
    const rows = listChanges(db, { table: 'contexts', rowId: String(ctxId) }).data;
    assert.deepEqual(rows.map((r) => r.ch_op).sort(), ['delete', 'insert', 'update']);
    assert.ok(rows.every((r) => r.ch_actor === 'mcp' && r.ch_actor_ref === '99'));
  });

  it('batchUpdateDocumentContext records one update row per changed doc', () => {
    const docA = seedDoc();
    const docB = seedDoc();
    const ctx = createContext(db, { ctxt_desc: 'glow-doc-ctx', ctxt_generated_by: 'user' }).data;
    const res = batchUpdateDocumentContext(db, [docA, docB], ctx);
    assert.equal(res.success, true);
    assert.equal(res.data.docsUpdated, 2);
    const rows = listChanges(db, { table: 'documents' }).data;
    const changed = rows.filter((r) => r.ch_op === 'update' && Number(r.ch_row_id) === docA || Number(r.ch_row_id) === docB);
    assert.equal(changed.length, 2);
    assert.ok(changed.every((r) => r.ch_after.ctxt_id === ctx));
    // Re-setting the same context records nothing (no-op rows skipped).
    batchUpdateDocumentContext(db, [docA], ctx);
    assert.equal(listChanges(db, { table: 'documents', rowId: String(docA) }).data.filter((r) => r.ch_op === 'update').length, 1);
  });

  it('deleteDocument records a delete row with before-image', () => {
    const docId = seedDoc();
    const res = deleteDocument(db, docId, { actor: 'mcp' });
    assert.equal(res.success, true);
    const row = listChanges(db, { table: 'documents', rowId: String(docId) }).data.find((r) => r.ch_op === 'delete');
    assert.ok(row);
    assert.equal(row.ch_after, null);
    assert.equal(row.ch_before.doc_id, docId);
  });
});

describe('undoChange', () => {
  let db, file;
  beforeEach(() => ({ db, file } = createTestDb()));
  afterEach(() => { db.close(); fs.unlinkSync(file); });

  const setup = async () => {
    const { createEntity, updateEntity, deleteEntity } = await import('../src/db/crud/entities.js');
    const { listChanges } = await import('../src/db/crud/change-log.js');
    db.prepare('INSERT OR IGNORE INTO entity_types (et_type_name, et_id_label, et_name_label) VALUES (?, ?, ?)').run('a-sys', 'ID', 'Name');
    const typeId = db.prepare('SELECT et_id FROM entity_types WHERE et_type_name = ?').get('a-sys').et_id;
    const created = createEntity(db, { type_id: typeId, entity_id: 'SYS-777', name: 'Original' }, { actor: 'ui' });
    return { createEntity, updateEntity, deleteEntity, listChanges, entId: created.data };
  };

  it('undoes an update by restoring ch_before and appends an undo row', async () => {
    const { updateEntity, listChanges, entId } = await setup();
    const { undoChange, getChange } = await import('../src/db/crud/change-log.js');
    updateEntity(db, entId, { name: 'Changed' }, { actor: 'ui' });
    const updRow = listChanges(db, { table: 'entities', rowId: String(entId) }).data.find((r) => r.ch_op === 'update');
    const res = undoChange(db, updRow.ch_id, { actor: 'ui' });
    assert.equal(res.success, true);
    const name = db.prepare('SELECT ent_name FROM entities WHERE ent_id = ?').get(entId).ent_name;
    assert.equal(name, 'Original');
    assert.equal(getChange(db, updRow.ch_id).data.ch_undone_by, res.data.undoChangeId);
    assert.equal(getChange(db, res.data.undoChangeId).data.ch_op, 'undo');
    // Second undo must refuse.
    const again = undoChange(db, updRow.ch_id, { actor: 'ui' });
    assert.equal(again.success, false);
  });

  it('undoes an insert by deleting the row', async () => {
    const { listChanges, entId } = await setup();
    const { undoChange } = await import('../src/db/crud/change-log.js');
    const insRow = listChanges(db, { table: 'entities', rowId: String(entId) }).data.find((r) => r.ch_op === 'insert');
    const res = undoChange(db, insRow.ch_id, { actor: 'mcp' });
    assert.equal(res.success, true);
    assert.equal(db.prepare('SELECT 1 FROM entities WHERE ent_id = ?').get(entId), undefined);
  });

  it('undoes a delete by re-inserting ch_before', async () => {
    const { deleteEntity, listChanges, entId } = await setup();
    const { undoChange } = await import('../src/db/crud/change-log.js');
    deleteEntity(db, entId, { actor: 'ui' });
    const delRow = listChanges(db, { table: 'entities', rowId: String(entId) }).data.find((r) => r.ch_op === 'delete');
    const res = undoChange(db, delRow.ch_id, { actor: 'ui' });
    assert.equal(res.success, true);
    const row = db.prepare('SELECT ent_name FROM entities WHERE ent_id = ?').get(entId);
    assert.equal(row.ent_name, 'Original');
  });
});

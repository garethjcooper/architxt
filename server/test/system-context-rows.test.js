import assert from 'node:assert';
import { describe, it } from 'node:test';
import {
  SYSTEM_TRACE_CONTEXT_TEXT,
  SYSTEM_REPOSITORY_CONTEXT_TEXT,
  SYSTEM_CONTEXT_BY_SOURCE_TYPE,
  systemContextForSourceType,
  stripSystemContextPreamble,
  applySystemTraceContext,
} from '../src/services/trace/system-context.js';

describe('system context rows (seeded contexts table)', () => {
  it('seeds system context rows on a fresh DB and backfills doc_system_ctxt_id', async () => {
    const { default: Database } = await import('better-sqlite3');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { ensureSchema } = await import('../src/db/ensure-schema.js');
    const { clearCache } = await import('../src/cache.js');
    const { createDocument } = await import('../src/db/crud/documents.js');

    const file = path.join(process.cwd(), `tmp/test-system-ctx-rows-${Date.now()}.db`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    ensureSchema(db);

    try {
      clearCache();
      const sysRows = db.prepare(`SELECT ctxt_id, ctxt_generated_by FROM contexts WHERE ctxt_generated_by = 'system' ORDER BY ctxt_id`).all();
      assert.equal(sysRows.length, 2, 'exactly two system context rows seeded');

      const traceRow = db.prepare(`SELECT ctxt_id FROM contexts WHERE ctxt_desc = ?`).get(SYSTEM_TRACE_CONTEXT_TEXT);
      const repoRow = db.prepare(`SELECT ctxt_id FROM contexts WHERE ctxt_desc = ?`).get(SYSTEM_REPOSITORY_CONTEXT_TEXT);
      assert.ok(traceRow && repoRow);

      // Idempotent: re-run does not duplicate rows.
      ensureSchema(db);
      const sysRows2 = db.prepare(`SELECT ctxt_id FROM contexts WHERE ctxt_generated_by = 'system'`).all();
      assert.equal(sysRows2.length, 2);

      // Fresh doc without system FK — backfill picks it up from source type.
      const traceId = createDocument(db, { doc_source_path: '/tmp/t.log', doc_source_type: 'trace', doc_status: 'processed' });
      assert.ok(traceId.success);
      ensureSchema(db); // re-run backfill
      const t = db.prepare(`SELECT doc_system_ctxt_id FROM documents WHERE doc_id = ?`).get(traceId.data);
      assert.equal(t.doc_system_ctxt_id, traceRow.ctxt_id);

      const plainId = createDocument(db, { doc_source_path: '/tmp/d.pdf', doc_source_type: 'document', doc_status: 'processed' });
      assert.ok(plainId.success);
      ensureSchema(db);
      const p = db.prepare(`SELECT doc_system_ctxt_id FROM documents WHERE doc_id = ?`).get(plainId.data);
      assert.equal(p.doc_system_ctxt_id, null, 'plain documents have no system context');
    } finally {
      db.close();
      fs.unlinkSync(file);
      fs.rmSync(path.join(process.cwd(), `tmp/test-system-ctx-rows-${path.basename(file, '.db')}.db-wal`), { force: true });
      fs.rmSync(path.join(process.cwd(), `tmp/test-system-ctx-rows-${path.basename(file, '.db')}.db-shm`), { force: true });
    }
  });
});

describe('stripSystemContextPreamble', () => {
  it('strips the trace preamble and returns the user part', () => {
    const combined = `${SYSTEM_TRACE_CONTEXT_TEXT}\n\n---\n\nmy context`;
    const r = stripSystemContextPreamble(combined);
    assert.equal(r.hasSystem, true);
    assert.equal(r.user, 'my context');
  });

  it('returns null user when only the system text is present', () => {
    const r = stripSystemContextPreamble(SYSTEM_REPOSITORY_CONTEXT_TEXT);
    assert.equal(r.hasSystem, true);
    assert.equal(r.user, null);
  });

  it('passes through a plain user context unchanged', () => {
    const r = stripSystemContextPreamble('just a user context');
    assert.equal(r.hasSystem, false);
    assert.equal(r.user, 'just a user context');
  });

  it('handles null/empty input', () => {
    assert.deepEqual(stripSystemContextPreamble(null), { user: null, hasSystem: false });
    assert.deepEqual(stripSystemContextPreamble('   '), { user: null, hasSystem: false });
  });
});

describe('systemContextForSourceType', () => {
  it('maps trace and repository, returns null for document', () => {
    assert.equal(systemContextForSourceType('trace').text, SYSTEM_TRACE_CONTEXT_TEXT);
    assert.equal(systemContextForSourceType('repository').text, SYSTEM_REPOSITORY_CONTEXT_TEXT);
    assert.equal(systemContextForSourceType('document'), null);
    assert.equal(systemContextForSourceType(null), null);
    assert.equal(Object.keys(SYSTEM_CONTEXT_BY_SOURCE_TYPE).sort().join(','), 'repository,trace');
  });
});

describe('applySystemTraceContext still prepends for push/read paths', () => {
  it('prepends system text ahead of user text', () => {
    const out = applySystemTraceContext('user ctx', 'trace');
    assert.ok(out.startsWith(SYSTEM_TRACE_CONTEXT_TEXT));
    assert.ok(out.includes('user ctx'));
  });
});

describe('pull sets doc_system_ctxt_id from taxonomy tag source type', () => {
  it('new pulled doc with ARCHITXT-TRACE tag gets the system-trace row; user ctxt_id keeps only the user part', async () => {
    const { default: Database } = await import('better-sqlite3');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { ensureSchema } = await import('../src/db/ensure-schema.js');
    const { clearCache } = await import('../src/cache.js');
    const { getOrCreateTagByName } = await import('../src/db/crud/tags.js');
    const { addDocumentTag } = await import('../src/db/crud/document-tags.js');
    const { getDocument } = await import('../src/db/crud/documents.js');

    const file = path.join(process.cwd(), `tmp/test-pull-sysctx-${Date.now()}.db`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    ensureSchema(db);

    try {
      clearCache();
      const traceTag = getOrCreateTagByName(db, 'ARCHITXT-TRACE', 'system');
      assert.ok(traceTag.success);

      // Simulate what pull does for a new doc: derive source type from tags,
      // resolve system row, strip preamble from combined context.
      const tagNames = ['ARCHITXT-TRACE'];
      const rows = db.prepare(
        `SELECT tag_source_type FROM tags WHERE tag_name IN (${tagNames.map(() => '?').join(',')})
         AND tag_kind = 'taxonomy' AND tag_parent_id IS NOT NULL
         AND tag_source_type IN ('document','trace','repository')`
      ).all(...tagNames);
      assert.equal(rows[0].tag_source_type, 'trace');

      const sysRow = db.prepare(`SELECT ctxt_id FROM contexts WHERE ctxt_desc = ? AND ctxt_generated_by = 'system'`).get(SYSTEM_TRACE_CONTEXT_TEXT);
      assert.ok(sysRow, 'system-trace row seeded');

      const combined = `${SYSTEM_TRACE_CONTEXT_TEXT}\n\n---\n\nuser pulled ctx`;
      const cleaned = stripSystemContextPreamble(combined).user;
      assert.equal(cleaned, 'user pulled ctx');

      const { createDocument } = await import('../src/db/crud/documents.js');
      const ctxId = db.prepare(`INSERT INTO contexts (ctxt_desc, ctxt_generated_by) VALUES ('user pulled ctx', 'import')`).run().lastInsertRowid;
      const doc = createDocument(db, {
        doc_ext_id: 'ext-pull-1', doc_status: 'processed', doc_source_type: 'trace',
        doc_system_ctxt_id: sysRow.ctxt_id, doc_source_path: 'placeholder',
        ctxt_id: ctxId,
      });
      assert.ok(doc.success);
      addDocumentTag(db, doc.data, traceTag.data);
      const got = getDocument(db, doc.data);
      assert.ok(got.success);
      const userCtx = db.prepare(`SELECT ctxt_id, ctxt_generated_by FROM contexts WHERE ctxt_desc = 'user pulled ctx'`).get();
      assert.ok(userCtx, 'user context row created by pull (preamble stripped)');
      assert.equal(got.data.doc_context.id, userCtx.ctxt_id, 'user context id preserved');
      assert.ok(!got.data.doc_context.description.startsWith(SYSTEM_TRACE_CONTEXT_TEXT), 'doc_context shows user-only context; system preamble excluded');
      assert.ok(got.data.doc_context.description.includes('user pulled ctx'));
    } finally {
      db.close();
      fs.unlinkSync(file);
      fs.rmSync(path.join(process.cwd(), `tmp/test-pull-sysctx-${path.basename(file, '.db')}.db-wal`), { force: true });
      fs.rmSync(path.join(process.cwd(), `tmp/test-pull-sysctx-${path.basename(file, '.db')}.db-shm`), { force: true });
    }
  });
});

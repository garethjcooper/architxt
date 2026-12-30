import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { clearCache } from '../src/cache.js';
import { createEntityType } from '../src/db/crud/entity-types.js';
import { createEntity } from '../src/db/crud/entities.js';
import { resolveEntitiesFromText, groupResolvedEntities } from '../src/services/agent/entity-resolver.js';

function createTestDb() {
  const file = path.join(process.cwd(), `tmp/test-entity-resolver-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

function cleanupTestDb(db, file) {
  db.close();
  fs.unlinkSync(file);
}

function createEntityRow(db, typeId, entityId, name, aliases = [], caseMatch = null, wordBoundaryMatch = null) {
  return createEntity(db, {
    type_id: typeId,
    entity_id: entityId,
    name,
    description: null,
    aliases,
    case_match: caseMatch,
    word_boundary_match: wordBoundaryMatch,
    generated_by: 'user',
  });
}

function createEntityTypeRow(db, typeName, overrides = {}) {
  return createEntityType(db, {
    type_name: typeName,
    description: null,
    id_label: `${typeName} ID`,
    name_label: `${typeName} Name`,
    case_match: 'insensitive',
    word_boundary_match: 'boundaries',
    ...overrides,
  });
}

describe('resolveEntitiesFromText', () => {
  let db;
  let file;

  beforeEach(() => {
    if (db) cleanupTestDb(db, file);
    ({ db, file } = createTestDb());
    clearCache();
  });

  it('returns an empty array when the catalog is empty', async () => {
    const result = await resolveEntitiesFromText(db, 'What about App-1 and the user service?');
    assert.equal(result.success, true);
    assert.deepEqual(result.data, []);
  });

  it('resolves explicit [[Name (type:entity_id)]] tags', async () => {
    const type = createEntityTypeRow(db, 'svc');
    const typeId = type.data;
    createEntityRow(db, typeId, 'SVC-AAC', 'User Service');

    const result = await resolveEntitiesFromText(db, 'We should update [[User Service (svc:SVC-AAC)]] first.');
    assert.equal(result.success, true);
    assert.equal(result.data.length, 1);

    const resolved = result.data[0];
    assert.equal(resolved.entity_id, 'SVC-AAC');
    assert.equal(resolved.name, 'User Service');
    assert.equal(resolved.type_name, 'svc');
    assert.equal(resolved.fromTag, true);
    assert.equal(resolved.matchedText, 'User Service');

    const grouped = groupResolvedEntities(result.data);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].canonical_reference, '[[User Service (svc:SVC-AAC)]]');
    assert.equal(grouped[0].from_tag, true);
  });

  it('scans clean text for entity names and aliases', async () => {
    const type = createEntityTypeRow(db, 'app');
    const typeId = type.data;
    createEntityRow(db, typeId, 'APP-005', 'Payment App', ['checkout', 'payments']);

    const result = await resolveEntitiesFromText(db, 'The checkout is down because payments is unavailable.');
    assert.equal(result.success, true);
    assert.equal(result.data.length, 2);

    const grouped = groupResolvedEntities(result.data);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].entity_id, 'APP-005');
    assert.equal(grouped[0].name, 'Payment App');
    assert.equal(grouped[0].type_name, 'app');
    assert.equal(grouped[0].from_tag, false);
  });

  it('merges tag and scan matches for the same entity', async () => {
    const type = createEntityTypeRow(db, 'svc');
    const typeId = type.data;
    createEntityRow(db, typeId, 'SVC-AAL', 'Order Service');

    const result = await resolveEntitiesFromText(db, 'The [[Order Service (svc:SVC-AAL)]] and order service both need work.');
    assert.equal(result.success, true);

    const grouped = groupResolvedEntities(result.data);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].from_tag, true);
    assert.equal(grouped[0].ranges.length, 2);
  });

  it('respects per-entity word boundary override', async () => {
    const type = createEntityTypeRow(db, 'svc');
    const typeId = type.data;
    createEntityRow(db, typeId, 'SVC-AAM', 'Auth', [], 'insensitive', 'no-boundaries');

    const result = await resolveEntitiesFromText(db, 'authentication and authorization flow');
    assert.equal(result.success, true);
    assert.equal(result.data.length, 2);

    const grouped = groupResolvedEntities(result.data);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].entity_id, 'SVC-AAM');
  });

  it('ignores unknown tags and does not invent entities', async () => {
    const type = createEntityTypeRow(db, 'svc');
    const typeId = type.data;
    createEntityRow(db, typeId, 'SVC-AAN', 'Known Service');

    const result = await resolveEntitiesFromText(db, '[[Unknown Service (svc:SVC-AAO)]] and Known Service are both listed.');
    assert.equal(result.success, true);
    assert.equal(result.data.length, 1);

    const grouped = groupResolvedEntities(result.data);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].entity_id, 'SVC-AAN');
  });

  it('returns validation error for empty text', async () => {
    const result = await resolveEntitiesFromText(db, '');
    assert.equal(result.success, false);
    assert.equal(result.code, 'VALIDATION_ERROR');
  });

  it('resolves exact entity_id tokens in free text', async () => {
    const type = createEntityTypeRow(db, 'com');
    const typeId = type.data;
    createEntityRow(db, typeId, 'COM-AAA', 'Billing Component');

    const result = await resolveEntitiesFromText(db, 'Tell me about COM-AAA and also SVC-AUD-001.');
    assert.equal(result.success, true);
    assert.equal(result.data.length, 1);

    const resolved = result.data[0];
    assert.equal(resolved.entity_id, 'COM-AAA');
    assert.equal(resolved.name, 'Billing Component');
    assert.equal(resolved.type_name, 'com');
    assert.equal(resolved.matchedText, 'COM-AAA');
    assert.equal(resolved.fromTag, false);
  });
});
describe('resolveEntitiesFromText scope filtering', () => {
  let db;
  let file;

  beforeEach(() => {
    if (db) cleanupTestDb(db, file);
    ({ db, file } = createTestDb());
    clearCache();
  });

  function seedScopeWorld() {
    // types: sys (Software System), int (App Interface)
    const sysTypeId = createEntityTypeRow(db, 'sys').data;
    const intTypeId = createEntityTypeRow(db, 'int').data;
    const exposesId = db.prepare("SELECT edt_id FROM edge_types WHERE edt_type_name = 'exposes'").get().edt_id;
    // required relation: sys -[exposes]-> int
    db.prepare(`INSERT INTO entity_type_relations (etr_from_type_id, etr_to_type_id, etr_edge_type_id, etr_cardinality, etr_required)
                VALUES (?, ?, ?, 'many', 1)`).run(sysTypeId, intTypeId, exposesId);
    // two systems, each exposing its own health route (same alias, different parents — allowed)
    const sysA = createEntity(db, { type_id: sysTypeId, entity_id: 'SYS-001', name: 'Alpha System', aliases: [], generated_by: 'user' }).data;
    const sysB = createEntity(db, { type_id: sysTypeId, entity_id: 'SYS-002', name: 'Beta System', aliases: [], generated_by: 'user' }).data;
    const intA = createEntity(db, { type_id: intTypeId, entity_id: 'INT-001', name: 'Alpha Health', aliases: ['/api/v1/health'], generated_by: 'user', related_entity_id: sysA, related_edge_type_id: exposesId }).data;
    const intB = createEntity(db, { type_id: intTypeId, entity_id: 'INT-002', name: 'Beta Health', aliases: ['/api/v1/health'], generated_by: 'user', related_entity_id: sysB, related_edge_type_id: exposesId }).data;
    return { sysTypeId, intTypeId, exposesId, sysA, sysB, intA, intB };
  }

  it('returns all cross-scope matches without scope (ambiguous preserved)', async () => {
    seedScopeWorld();
    const result = await resolveEntitiesFromText(db, 'The /api/v1/health endpoint is down');
    assert.equal(result.success, true);
    const ids = result.data.map((m) => m.entity_id).sort();
    assert.deepEqual(ids, ['INT-001', 'INT-002']);
  });

  it('filters to in-scope parent when scope is a db id', async () => {
    const { sysA } = seedScopeWorld();
    const result = await resolveEntitiesFromText(db, 'The /api/v1/health endpoint is down', { scope: sysA });
    assert.equal(result.success, true);
    assert.deepEqual(result.data.map((m) => m.entity_id), ['INT-001']);
    assert.equal(result.data[0].parent_entity_id, 'SYS-001');
    assert.equal(result.data[0].parent_name, 'Alpha System');
  });

  it('accepts canonical "type:ENTITY-ID" scope and filters to that parent', async () => {
    seedScopeWorld();
    const result = await resolveEntitiesFromText(db, 'The /api/v1/health endpoint is down', { scope: 'sys:SYS-002' });
    assert.equal(result.success, true);
    assert.deepEqual(result.data.map((m) => m.entity_id), ['INT-002']);
  });

  it('never filters explicit [[...]] tags even when out of scope', async () => {
    const { sysA } = seedScopeWorld();
    const result = await resolveEntitiesFromText(db, 'See [[Beta Health (int:INT-002)]] for details', { scope: sysA });
    assert.equal(result.success, true);
    assert.deepEqual(result.data.map((m) => m.entity_id), ['INT-002']);
    assert.equal(result.data[0].fromTag, true);
  });

  it('returns validation error for unknown scope', async () => {
    seedScopeWorld();
    const result = await resolveEntitiesFromText(db, 'hello /api/v1/health', { scope: 'sys:SYS-999' });
    assert.equal(result.success, false);
    assert.equal(result.code, 'VALIDATION_ERROR');
  });

  it('grouped output carries parent fields', async () => {
    const { sysA } = seedScopeWorld();
    const result = await resolveEntitiesFromText(db, 'The /api/v1/health endpoint is down', { scope: sysA });
    const grouped = groupResolvedEntities(result.data);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].parent_entity_id, 'SYS-001');
    assert.equal(grouped[0].parent_name, 'Alpha System');
  });
});

describe('parent-scoped name uniqueness', () => {
  let db;
  let file;

  beforeEach(() => {
    if (db) cleanupTestDb(db, file);
    ({ db, file } = createTestDb());
    clearCache();
  });

  function seedTwoSystems() {
    const sysTypeId = createEntityTypeRow(db, 'sys').data;
    const intTypeId = createEntityTypeRow(db, 'int').data;
    const exposesId = db.prepare("SELECT edt_id FROM edge_types WHERE edt_type_name = 'exposes'").get().edt_id;
    db.prepare(`INSERT INTO entity_type_relations (etr_from_type_id, etr_to_type_id, etr_edge_type_id, etr_cardinality, etr_required)
                VALUES (?, ?, ?, 'many', 1)`).run(sysTypeId, intTypeId, exposesId);
    const sysA = createEntity(db, { type_id: sysTypeId, entity_id: 'SYS-001', name: 'Alpha System', aliases: [], generated_by: 'user' }).data;
    const sysB = createEntity(db, { type_id: sysTypeId, entity_id: 'SYS-002', name: 'Beta System', aliases: [], generated_by: 'user' }).data;
    return { sysTypeId, intTypeId, exposesId, sysA, sysB };
  }

  it('allows the same entity name under different parents', () => {
    const { intTypeId, exposesId, sysA, sysB } = seedTwoSystems();
    const r1 = createEntity(db, { type_id: intTypeId, entity_id: 'INT-001', name: '/api/v1/health', aliases: [], generated_by: 'user', related_entity_id: sysA, related_edge_type_id: exposesId });
    const r2 = createEntity(db, { type_id: intTypeId, entity_id: 'INT-002', name: '/api/v1/health', aliases: [], generated_by: 'user', related_entity_id: sysB, related_edge_type_id: exposesId });
    assert.equal(r1.success, true, r1.error);
    assert.equal(r2.success, true, r2.error);
  });

  it('still rejects the same name under the SAME parent', () => {
    const { intTypeId, exposesId, sysA } = seedTwoSystems();
    createEntity(db, { type_id: intTypeId, entity_id: 'INT-001', name: '/api/v1/health', aliases: [], generated_by: 'user', related_entity_id: sysA, related_edge_type_id: exposesId });
    const dup = createEntity(db, { type_id: intTypeId, entity_id: 'INT-002', name: '/api/v1/health', aliases: [], generated_by: 'user', related_entity_id: sysA, related_edge_type_id: exposesId });
    assert.equal(dup.success, false);
    assert.match(dup.error, /Duplicate name/);
  });

  it('still rejects duplicate names globally for unscoped types', () => {
    const svcTypeId = createEntityTypeRow(db, 'svc').data;
    const r1 = createEntity(db, { type_id: svcTypeId, entity_id: 'SVC-001', name: 'User Service', aliases: [], generated_by: 'user' });
    const r2 = createEntity(db, { type_id: svcTypeId, entity_id: 'SVC-002', name: 'User Service', aliases: [], generated_by: 'user' });
    assert.equal(r1.success, true);
    assert.equal(r2.success, false);
  });
});

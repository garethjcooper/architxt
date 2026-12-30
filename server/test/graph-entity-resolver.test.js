import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { clearCache } from '../src/cache.js';
import { ensureSchema } from '../src/db/ensure-schema.js';
import { createEntityType, listEntityTypes } from '../src/db/crud/entity-types.js';
import { createEntity } from '../src/db/crud/entities.js';
import {
  resolveGraphEntities,
  resolveTextEntitiesToGraphNodes,
  rewriteEdgeEndpoints,
} from '../src/services/graph-entity-resolver.js';

function getTestDb() {
  clearCache();
  const file = path.join(process.cwd(), `tmp/test-graph-entity-resolver-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return { db, file };
}

describe('graph-entity-resolver', () => {
  let db;
  let file;

  beforeEach(() => {
    ({ db, file } = getTestDb());
  });

  afterEach(() => {
    db.close();
    try { fs.unlinkSync(file); } catch {}
  });

  describe('resolveGraphEntities', () => {
    it('resolves raw ids, names, and aliases to canonical ids', async () => {
      // a-com is not seeded on fresh installs (renamed to a-sys/a-con on
      // feat/v057), so create it here for this test.
      const type = createEntityType(db, {
        type_name: 'a-com',
        description: null,
        id_label: 'a-com ID',
        name_label: 'a-com Name',
        case_match: 'insensitive',
        word_boundary_match: 'boundaries',
      });
      assert.equal(type.success, true, type.error);
      const typeId = type.data;

      createEntity(db, {
        type_id: typeId,
        entity_id: 'COM-AAV',
        name: 'Demo System',
        aliases: ['DM'],
      });
      createEntity(db, {
        type_id: typeId,
        entity_id: 'COM-AAB',
        name: 'Resource Order',
        aliases: [],
      });

      const result = await resolveGraphEntities(db, [
        { id: 'DM' },
        { id: 'COM-AAB' },
      ]);

      assert.equal(result.success, true, result.error);
      assert.equal(result.nodes.length, 2);
      assert.deepEqual(
        result.nodes.map((n) => n.canonical_id).sort(),
        ['a-com:COM-AAB', 'a-com:COM-AAV']
      );

      assert.equal(result.aliases['dm'], 'a-com:COM-AAV');
      assert.equal(result.aliases['demo system'], 'a-com:COM-AAV');
      assert.equal(result.aliases['com-aav'], 'a-com:COM-AAV');
      assert.equal(result.aliases['com-aab'], 'a-com:COM-AAB');
    });
  });

  describe('rewriteEdgeEndpoints', () => {
    it('rewrites endpoints using normalized alias keys', () => {
      const edges = [
        { from: 'OM', to: 'COM-AAB', label: 'status' },
        { from: 'Demo System', to: 'a-com:COM-AAB', label: 'create' },
        { from: 'Unknown', to: 'COM-AAB', label: 'orphan' },
      ];

      const aliases = {
        om: 'a-com:COM-AAV',
        'demo system': 'a-com:COM-AAV',
        'com-AAB': 'a-com:COM-AAB',
        'a-com:com-aab': 'a-com:COM-AAB',
      };

      const rewritten = rewriteEdgeEndpoints(edges, aliases);

      assert.equal(rewritten[0].from, 'a-com:COM-AAV');
      assert.equal(rewritten[0].to, 'a-com:COM-AAB');
      assert.equal(rewritten[0].label, 'status');

      assert.equal(rewritten[1].from, 'a-com:COM-AAV');
      assert.equal(rewritten[1].to, 'a-com:COM-AAB');

      assert.equal(rewritten[2].from, 'Unknown');
      assert.equal(rewritten[2].to, 'a-com:COM-AAB');
    });

    it('is case-insensitive and ignores extra whitespace', () => {
      const edges = [{ from: '  OM  ', to: 'com-AAB' }];
      const aliases = { OM: 'a-com:COM-AAV', 'COM-AAB': 'a-com:COM-AAB' };

      const rewritten = rewriteEdgeEndpoints(edges, aliases);

      assert.equal(rewritten[0].from, 'a-com:COM-AAV');
      assert.equal(rewritten[0].to, 'a-com:COM-AAB');
    });
  });

  describe('resolveTextEntitiesToGraphNodes', () => {
    it('returns canonical graph-node shape for entities mentioned in text', async () => {
      // a-com is not seeded on fresh installs (renamed to a-sys/a-con on
      // feat/v057); create it here for this test.
      const type = createEntityType(db, {
        type_name: 'a-com',
        description: null,
        id_label: 'a-com ID',
        name_label: 'a-com Name',
        case_match: 'insensitive',
        word_boundary_match: 'boundaries',
      });
      assert.equal(type.success, true, type.error);
      const typeId = type.data;

      createEntity(db, {
        type_id: typeId,
        entity_id: 'COM-AAV',
        name: 'Demo System',
        aliases: ['DM'],
      });
      createEntity(db, {
        type_id: typeId,
        entity_id: 'COM-AAB',
        name: 'Resource Order',
        aliases: [],
      });

      const result = await resolveTextEntitiesToGraphNodes(db, 'Demo System creates a Resource Order.');

      assert.equal(result.success, true, result.error);
      assert.equal(result.nodes.length, 2);
      const ids = result.nodes.map((n) => n.canonical_id).sort();
      assert.deepEqual(ids, ['a-com:COM-AAB', 'a-com:COM-AAV']);
      assert.ok(result.nodes.every((n) => n.db_id && n.entity_id && n.canonical_reference));
    });
  });
});

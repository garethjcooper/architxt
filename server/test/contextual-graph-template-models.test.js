import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ensureSchema } from '../src/db/ensure-schema.js';
import {
  deriveEntitySummaryModel,
  deriveEntityCapabilitiesModel,
  deriveEdgeContextModel,
  templateExtIdMatches,
} from '../src/services/contextual-graph/template-models.js';
import { clearCache } from '../src/cache.js';

function createDb() {
  clearCache();
  const db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  ensureSchema(db);
  return db;
}

describe('contextual graph template models', () => {
  let db;

  beforeEach(() => {
    db = createDb();
  });

  it('seeds the four system templates on schema creation', () => {
    const rows = db.prepare(`
      SELECT mm_ext_id, mm_name, mm_derivation_scope
      FROM mental_models
      WHERE mm_is_template = 'true'
      ORDER BY mm_ext_id
    `).all();

    assert.equal(rows.length, 3);
    const extIds = rows.map((r) => r.mm_ext_id);
    assert.ok(extIds.includes('entity-summary-{entity-id}'));
    assert.ok(extIds.includes('entity-capabilities-{entity-id}'));
    assert.ok(extIds.includes('edge-ctx-{source-id}|{target-id}'));
    assert.ok(!extIds.includes('discover-{seed-id}'), 'discovery seed template is no longer seeded');

    const summary = rows.find((r) => r.mm_ext_id === 'entity-summary-{entity-id}');
    assert.equal(summary.mm_derivation_scope, 'node');
    assert.ok(summary.mm_name.includes('{entity-name}'));

    const capabilities = rows.find((r) => r.mm_ext_id === 'entity-capabilities-{entity-id}');
    assert.equal(capabilities.mm_derivation_scope, 'node');
    assert.ok(capabilities.mm_ext_id.includes('{entity-id}'));
  });

  it('derives an entity-summary model from a node', async () => {
    const spec = await deriveEntitySummaryModel(db, { id: 'svc-AAC', displayName: 'Billing Service' });

    assert.equal(spec.ext_id, 'entity-summary-svc-AAC');
    assert.equal(spec.name, 'Entity summary: Billing Service');
    assert.equal(spec.model_ext_id, 'entity-summary-{entity-id}');
    assert.ok(spec.source_query.includes('svc-AAC'));
    assert.ok(spec.source_query.includes('Billing Service'));
    assert.equal(spec.refresh_mode, 'delta');
    assert.equal(spec.refresh_after_consolidation, true);
    assert.equal(spec.exclude_all_mental_models, true);
    assert.equal(spec.max_tokens, 8192);
    assert.equal(spec.tags_match_mode, 'any_strict');
  });

  it('derives an entity-capabilities model from a node', async () => {
    const spec = await deriveEntityCapabilitiesModel(db, { id: 'svc-AAC', displayName: 'Billing Service' });

    assert.equal(spec.ext_id, 'entity-capabilities-svc-AAC');
    assert.equal(spec.name, 'Entity capabilities: Billing Service');
    assert.equal(spec.model_ext_id, 'entity-capabilities-{entity-id}');
    assert.ok(spec.source_query.includes('svc-AAC'));
    assert.ok(spec.source_query.includes('Billing Service'));
    assert.equal(spec.refresh_mode, 'delta');
    assert.equal(spec.exclude_all_mental_models, true);
    assert.equal(spec.max_tokens, 8192);
    assert.equal(spec.tags_match_mode, 'any_strict');
  });

  it('derives an edge context model from source and target nodes', async () => {
    const spec = await deriveEdgeContextModel(
      db,
      { id: 'svc-AAC', displayName: 'Billing Service' },
      { id: 'svc-AAD', displayName: 'Payment API' }
    );

    assert.equal(spec.ext_id, 'edge-ctx-svc-AAC|svc-AAD');
    assert.equal(spec.name, 'Edge context: Billing Service ↔ Payment API');
    assert.equal(spec.model_ext_id, 'edge-ctx-{source-id}|{target-id}');
    assert.ok(spec.source_query.includes('svc-AAC'));
    assert.ok(spec.source_query.includes('Payment API'));
    assert.equal(spec.refresh_mode, 'delta');
    assert.equal(spec.exclude_all_mental_models, true);
    assert.equal(spec.max_tokens, 8192);
    assert.equal(spec.tags_match_mode, 'any_strict');
  });

  it('no longer seeds or derives a discover model — the seed template was removed', async () => {
    const rows = db.prepare(`
      SELECT mm_ext_id FROM mental_models WHERE mm_ext_id = 'discover-{seed-id}'
    `).all();
    assert.equal(rows.length, 0, 'discover-{seed-id} template must not be seeded');
  });

  it('system templates carry all ARCHITXT-MODEL children (no root tag)', () => {
    const rows = db.prepare(`
      SELECT m.mm_id
      FROM mental_models m
      WHERE m.mm_is_template = 'true'
        AND m.mm_ext_id LIKE '%{%'
    `).all();
    assert.ok(rows.length > 0);
    // expected set = direct children of ARCHITXT-MODEL only (root is not allowed on models)
    const expected = db.prepare(`
      SELECT t.tag_name FROM tags t
      WHERE t.tag_parent_id = (SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-MODEL')
    `).all().map((r) => r.tag_name).sort();
    assert.ok(!expected.includes('ARCHITXT-MODEL'));
    for (const { mm_id } of rows) {
      const tagNames = db.prepare(`
        SELECT t.tag_name FROM mental_model_tags mmt JOIN tags t ON t.tag_id = mmt.tag_id WHERE mmt.mm_id = ?
      `).all(mm_id).map((r) => r.tag_name).sort();
      assert.deepEqual(tagNames, expected, `system template ${mm_id} should carry ARCHITXT-MODEL children only, got ${tagNames}`);
    }
  });

  describe('templateExtIdMatches', () => {
    it('matches derived instances of mid-id and leading placeholders', () => {
      assert.equal(templateExtIdMatches('edge-ctx-{source-id}|{target-id}', 'edge-ctx-a-com:COM-002|a-com:COM-001'), true);
      assert.equal(templateExtIdMatches('entity-summary-{entity-id}', 'entity-summary-a-com:COM-002'), true);
      assert.equal(templateExtIdMatches('{entity-id}-Billing-Issues', 'a-com:COM-002-Billing-Issues'), true);
      assert.equal(templateExtIdMatches('{entity-id}-Security-Concerns', 'a-com:COM-002-Security-Concerns'), true);
    });

    it('matches the template ext_id itself and rejects non-instances', () => {
      assert.equal(templateExtIdMatches('{entity-id}-Billing-Issues', '{entity-id}-Billing-Issues'), true);
      assert.equal(templateExtIdMatches('{entity-id}-Billing-Issues', 'a-com:COM-002-Billing-Issues-Extra'), false);
      assert.equal(templateExtIdMatches('{entity-id}-Billing-Issues', 'other-Billing-Issues'), true, 'any non-empty value can fill the leading placeholder');
      assert.equal(templateExtIdMatches('{entity-id}-Billing-Issues', 'Billing-Issues'), false);
      assert.equal(templateExtIdMatches('{entity-id}-Billing-Issues', '-Billing-Issues'), false, 'placeholder must be replaced by a non-empty value');
      assert.equal(templateExtIdMatches('edge-ctx-{source-id}|{target-id}', 'edge-ctx-a|b'), true);
      assert.equal(templateExtIdMatches('no-placeholder', 'no-placeholder'), true);
      assert.equal(templateExtIdMatches('no-placeholder', 'no-placeholder-x'), false);
    });
  });
});

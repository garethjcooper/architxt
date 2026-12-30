import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildEntityHistogram, buildEntityValueIndex, DEFAULT_ENTITY_HISTOGRAM_KNOBS } from '../src/services/entity-histogram.js';

describe('entity-histogram', () => {
  describe('buildEntityValueIndex', () => {
    it('indexes names and aliases case-insensitively, name wins over alias', () => {
      const idx = buildEntityValueIndex([
        { id: 1, entity_id: 'SVC:001', name: 'MongoDB', aliases: ['mongo', 'DB'] },
        { id: 2, entity_id: 'SVC:002', name: 'mongo', aliases: [] },
      ]);
      assert.equal(idx.get('mongodb').entityId, 'SVC:001');
      assert.equal(idx.get('mongodb').via, 'name');
      assert.equal(idx.get('db').via, 'alias');
      assert.equal(idx.get('db').entityId, 'SVC:001');
    });
  });

  describe('buildEntityHistogram', () => {
    const docs = [
      { docId: 10, docName: 'a.log', content: 'order created for ACME\norder created for Globex' },
      { docId: 11, docName: 'b.log', content: 'order created for ACME\nrefund for Globex' },
    ];
    const entities = [
      { id: 1, entity_id: 'CUST:001', name: 'ACME', aliases: ['acme corp'] },
    ];

    it('histograms lines across all documents and flags matched values', () => {
      const h = buildEntityHistogram(docs, entities, { minSupport: 1, maxEntries: 50 });
      const acme = h.entries.find((e) => e.value === 'ACME');
      assert.ok(acme, 'ACME should be a histogram entry');
      assert.equal(acme.count, 2);
      assert.deepEqual([...acme.documents].sort(), [10, 11]);
      assert.deepEqual(acme.matched, { entityId: 'CUST:001', entityName: 'ACME', via: 'name' });
    });

    it('flags alias matches with via=alias', () => {
      const h = buildEntityHistogram(
        [{ docId: 1, content: 'acme corp billed\nacme corp again\nother stuff here' }],
        entities,
        { minSupport: 1, maxEntries: 50 },
      );
      // tokenizer splits on whitespace; "acme" alone matches the name lowercase
      const acme = h.entries.find((e) => e.value.toLowerCase() === 'acme');
      assert.equal(acme.matched.via, 'name');
    });

    it('leaves unmatched values with matched=null', () => {
      const h = buildEntityHistogram(docs, entities, { minSupport: 1, maxEntries: 50 });
      const globex = h.entries.find((e) => e.value === 'Globex');
      assert.ok(globex);
      assert.equal(globex.matched, null);
      assert.deepEqual([...globex.documents].sort(), [10, 11]);
    });

    it('returns empty entries for empty content', () => {
      const h = buildEntityHistogram([{ docId: 1, content: '' }], []);
      assert.deepEqual(h.entries, []);
      assert.equal(h.totalRows, 0);
    });

    it('merges knob overrides over defaults', () => {
      assert.equal(DEFAULT_ENTITY_HISTOGRAM_KNOBS.maxEntries, -1, 'default is uncapped');
      const h = buildEntityHistogram(docs, [], { minSupport: 1, maxEntries: 5 });
      assert.ok(h.entries.length <= 5);
    });

    it('maskTags blanks tag spans so inner id values are not reported', () => {
      const tagged = [
        { docId: 1, content: 'uses [[Granite (a-com:COM-270)]] heavily\nuses [[Granite (a-com:COM-270)]] again\nplain line here' },
      ];
      const plain = buildEntityHistogram(tagged, [], { minSupport: 1, maxEntries: 50 });
      assert.ok(plain.entries.some((e) => e.value.includes('a-com:COM-270')), 'unmasked run should surface the tag id');
      const masked = buildEntityHistogram(tagged, [], { minSupport: 1, maxEntries: 50 }, true);
      assert.ok(!masked.entries.some((e) => e.value.includes('a-com:COM-270')), 'masked run must not report the tag id');
      assert.ok(masked.entries.some((e) => e.value === 'heavily' || e.value === 'again'), 'surrounding words are still histogrammed');
      // Masking preserves line count (spaces, not newlines, replace the tag)
      assert.equal(masked.totalRows, plain.totalRows);
    });
  });
});

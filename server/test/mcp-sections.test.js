import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSectionId, sectionHash, canonicalJson, indexEnvelopeSections, verifySectionId, countSections } from '../src/mcp/sections.js';

test('section ids are deterministic and include kind prefix', () => {
  const payload = { narrative_name: 'A', narrative: 'hello', evidence: ['mem-1'] };
  const id1 = makeSectionId('narrative', 0, payload);
  const id2 = makeSectionId('narrative', 0, payload);
  assert.equal(id1, id2);
  assert.match(id1, /^n0-[a-f0-9]{8}$/);
  // key order must not affect the hash
  const reordered = { evidence: ['mem-1'], narrative: 'hello', narrative_name: 'A' };
  assert.equal(makeSectionId('narrative', 0, reordered), id1);
});

test('different content yields different hash', () => {
  const a = makeSectionId('narrative', 0, { narrative: 'a', evidence: [] });
  const b = makeSectionId('narrative', 0, { narrative: 'b', evidence: [] });
  assert.notEqual(a, b);
});

test('verifySectionId accepts matching payload and rejects tampered', () => {
  const payload = { name: 'T', columns: ['x'], rows: [], evidence: ['m1'] };
  const id = makeSectionId('table', 2, payload);
  assert.equal(verifySectionId(id, 'table', { id, ...payload }).ok, true);
  const tampered = { id, ...payload, rows: [{ x: 1 }] };
  const res = verifySectionId(id, 'table', tampered);
  assert.equal(res.ok, false);
  assert.match(res.reason, /hash mismatch/);
  assert.equal(verifySectionId(id, 'diagram', { id, ...payload }).ok, false);
  assert.equal(verifySectionId('bogus', 'table', payload).ok, false);
});

test('evidence is excluded from the hash: caller may curate evidence freely', () => {
  const base = { narrative_name: 'N', narrative: 'text', evidence: ['mem-a'] };
  const id = makeSectionId('narrative', 0, base);
  // same content, different evidence -> same id, verify passes
  const curated = { id, narrative_name: 'N', narrative: 'text', evidence: ['mem-x', 'mem-y'] };
  assert.equal(verifySectionId(id, 'narrative', curated).ok, true);
  // evidence shape is still validated
  assert.equal(verifySectionId(id, 'narrative', { ...curated, evidence: ['ok', 5] }).ok, false);
  // but content changes still break the ref
  assert.equal(verifySectionId(id, 'narrative', { ...curated, narrative: 'changed' }).ok, false);
});

test('indexEnvelopeSections stamps all sections and returns flat index', () => {
  const envelope = {
    narratives: [{ narrative_name: 'N', narrative: 'text', evidence: ['e1'] }],
    graph: { name: 'G', nodes: [{ id: 'a', name: 'A' }], edges: [] },
    tables: [{ name: 'T', columns: ['c'], rows: [], evidence: [] }],
    diagrams: [{ name: 'D', type: 'flowchart', content: 'flowchart LR\n a-->b', evidence: [] }],
  };
  const { envelope: stamped, sections } = indexEnvelopeSections(envelope);
  assert.equal(sections.length, 4);
  assert.deepEqual(sections.map((s) => s.kind).sort(), ['diagram', 'graph', 'narrative', 'table']);
  assert.match(stamped.narratives[0].id, /^n0-/);
  assert.match(stamped.graph.id, /^g0-/);
  // verify each stamped id round-trips
  assert.equal(verifySectionId(stamped.narratives[0].id, 'narrative', stamped.narratives[0]).ok, true);
  assert.equal(verifySectionId(stamped.graph.id, 'graph', stamped.graph).ok, true);
});

test('canonicalJson sorts object keys', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
  assert.equal(sectionHash({ x: 1 }), sectionHash({ x: 1 }));
});

test('countSections tallies the flat index per kind', () => {
  const envelope = {
    narratives: [{ narrative_name: 'N', narrative: 'text', evidence: [] }],
    graph: { name: 'G', nodes: [], edges: [] },
    tables: [],
    diagrams: [{ name: 'D', type: 'flowchart', content: 'flowchart LR\n a-->b', evidence: [] }],
  };
  const { sections } = indexEnvelopeSections(envelope);
  assert.deepEqual(countSections(sections), { narrative: 1, graph: 1, table: 0, diagram: 1 });
  assert.deepEqual(countSections([]), { narrative: 0, graph: 0, table: 0, diagram: 0 });
});

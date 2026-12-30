/**
 * Unit tests for the taxonomy pill cascade used by the Scope builder dialog
 * (models mode). The cascade logic is duplicated here verbatim from
 * ui/components/scope-builder-dialog.tsx — keep them in sync.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Mirror of the live DB taxonomy tree shape (ids from server/database/architxt.db)
const tree = [
  { id: 1, name: 'ARCHITXT-MODEL', children: [{ id: 2 }, { id: 3 }, { id: 4 }] },
  { id: 5, name: 'ARCHITXT-REFERENCE', children: [{ id: 6 }, { id: 7 }, { id: 8 }] },
  { id: 9, name: 'ARCHITXT-CHANGE', children: [{ id: 10 }, { id: 11 }, { id: 12 }, { id: 13 }] },
];

const parentIdOf = (id) => {
  for (const base of tree) {
    if (base.id === id) return null;
    for (const c of base.children) if (c.id === id) return base.id;
  }
  return null;
};
const childIdsOf = (id) => {
  const base = tree.find((b) => b.id === id);
  return base ? base.children.map((c) => c.id) : [];
};

const cascadeTaxonomy = (items, changedId, nextState) => {
  const applied = new Map();
  applied.set(changedId, nextState);
  if (nextState === 'common') {
    let cur = parentIdOf(changedId);
    while (cur !== null) { applied.set(cur, 'common'); cur = parentIdOf(cur); }
  } else if (nextState === 'none') {
    const stack = [...childIdsOf(changedId)];
    while (stack.length) {
      const cid = stack.pop();
      applied.set(cid, 'none');
      stack.push(...childIdsOf(cid));
    }
  }
  return items.map((p) => (applied.has(p.id) ? { ...p, currentState: applied.get(p.id) } : p));
};

const mk = (states) =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((id) => ({ id, currentState: states[id] ?? 'none' }));
const st = (items) => Object.fromEntries(items.map((p) => [p.id, p.currentState]));

test('removing CHANGE turns off its children only — REFERENCE subtree untouched', () => {
  const before = mk({ 5: 'common', 6: 'common', 9: 'common', 13: 'common' });
  const after = st(cascadeTaxonomy(before, 9, 'none'));
  // CHANGE + all its children off
  assert.equal(after[9], 'none');
  for (const c of [10, 11, 12, 13]) assert.equal(after[c], 'none', `child ${c} should be off`);
  // REFERENCE root and its children must stay exactly as they were
  assert.equal(after[5], 'common');
  assert.equal(after[6], 'common');
  assert.equal(after[7], 'none');
  assert.equal(after[8], 'none');
});

test('adding a child forces its root on', () => {
  const before = mk({ 9: 'common' });
  const after = st(cascadeTaxonomy(before, 13, 'common'));
  assert.equal(after[13], 'common');
  assert.equal(after[9], 'common');
  assert.equal(after[5], 'none');
});

test('adding a root does not force children on', () => {
  const after = st(cascadeTaxonomy(mk({}), 9, 'common'));
  assert.equal(after[9], 'common');
  for (const c of [10, 11, 12, 13]) assert.equal(after[c], 'none');
});

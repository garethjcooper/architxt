import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';

const { findPathsInGraph, PATH_SEARCH_MAX_VISITS } = await import('../src/mcp/server.js');

// Tiny synthetic graph:
//   A -> B (e1), B -> D (e2)          short path A->D is A->B->D (len 2)
//   A -> C (e3), C -> E (e4), E -> D (e5)   long path A->C->E->D (len 3)
//   D -> A (e6)                       reverse edge: directed search A->D cannot use it, "any" can
const nodes = ['A', 'B', 'C', 'D', 'E'].map((id) => ({ cgn_id: id }));
const edges = [
  { cge_id: 'e1', cge_source_id: 'A', cge_target_id: 'B', cge_type: 'syncs' },
  { cge_id: 'e2', cge_source_id: 'B', cge_target_id: 'D', cge_type: 'syncs' },
  { cge_id: 'e3', cge_source_id: 'A', cge_target_id: 'C', cge_type: 'notifies' },
  { cge_id: 'e4', cge_source_id: 'C', cge_target_id: 'E', cge_type: 'syncs' },
  { cge_id: 'e5', cge_source_id: 'E', cge_target_id: 'D', cge_type: 'syncs' },
  { cge_id: 'e6', cge_source_id: 'D', cge_target_id: 'A', cge_type: 'syncs' },
];

describe('findPathsInGraph shortest (default, unchanged behavior)', () => {
  it('finds the cheapest path first', () => {
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, maxPaths: 5 });
    assert.ok(paths.length >= 1);
    assert.equal(paths[0].length, 2);
    assert.deepEqual(paths[0].hops.map((h) => h.edge.cge_id), ['e1', 'e2']);
  });

  it('respects max_depth', () => {
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 1, maxPaths: 5 });
    assert.equal(paths.length, 0);
  });

  it('directed mode does not traverse against the arrow', () => {
    // D -> A exists (e6); with direction=directed there is no path D->...->A? A is reachable from D directly. Use A<-D: from A to ... can't go to D via e6.
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, direction: 'directed' });
    assert.ok(paths.every((p) => !p.hops.some((h) => h.edge.cge_id === 'e6')));
  });

  it('direction=any can traverse edges backwards', () => {
    // from D to nothing outgoing except e6 D->A... use from=B to=A: B->D->A uses e6 forward. For "any" proof: A to E is forward. Pick target unreachable directed: none here; instead assert "any" finds same paths plus allows e6 in reverse: from A, e6 reversed gives A->D direct (len 1)
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, direction: 'any' });
    assert.ok(paths.some((p) => p.length === 1 && p.hops[0].edge.cge_id === 'e6'), 'any-direction should use the reversed e6 as a 1-hop path');
  });
});

describe('findPathsInGraph longest mode', () => {
  it('returns the longest simple path first', () => {
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, maxPaths: 10, mode: 'longest' });
    assert.ok(paths.length >= 1);
    assert.equal(paths[0].length, 3);
    assert.deepEqual(paths[0].hops.map((h) => h.edge.cge_id), ['e3', 'e4', 'e5']);
    // sorted longest first
    const lengths = paths.map((p) => p.length);
    assert.deepEqual(lengths, [...lengths].sort((a, b) => b - a));
  });

  it('never repeats a node within a path (simple paths only)', () => {
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, maxPaths: 50, mode: 'longest' });
    for (const p of paths) {
      const ids = [p.hops[0].from, ...p.hops.map((h) => h.to)];
      assert.equal(new Set(ids).size, ids.length);
    }
  });

  it('respects max_paths cap', () => {
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, maxPaths: 1, mode: 'longest' });
    assert.equal(paths.length, 1);
  });

  it('edge_types filter applies in longest mode', () => {
    const paths = findPathsInGraph(nodes, edges, ['A'], ['D'], { maxDepth: 4, maxPaths: 10, mode: 'longest', edgeTypes: ['notifies'] });
    // only e3 is 'notifies' and it dead-ends at C -> no path to D
    assert.equal(paths.length, 0);
  });
});

describe('PATH_SEARCH_MAX_VISITS safety cap', () => {
  it('is exported and positive', () => {
    assert.ok(Number.isInteger(PATH_SEARCH_MAX_VISITS) && PATH_SEARCH_MAX_VISITS > 0);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';

const {
  buildMentalModelSearchParams,
  SEARCH_MENTAL_MODELS_MAX_LIMIT,
} = await import('../../../src/services/hindsight/mental-models.js');

describe('buildMentalModelSearchParams', () => {
  it('requires a non-empty q', () => {
    assert.equal(buildMentalModelSearchParams({}).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: '' }).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: '   ' }).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: 42 }).ok, false);
  });

  it('sets q and default limit 10', () => {
    const built = buildMentalModelSearchParams({ q: 'refund policy' });
    assert.equal(built.ok, true);
    assert.equal(built.params.get('q'), 'refund policy');
    assert.equal(built.params.get('limit'), '10');
    assert.equal(built.params.get('tags_match'), 'any');
  });

  it('trims the query', () => {
    const built = buildMentalModelSearchParams({ q: '  refunds  ' });
    assert.equal(built.params.get('q'), 'refunds');
  });

  it('clamps limit into 1..50', () => {
    assert.equal(SEARCH_MENTAL_MODELS_MAX_LIMIT, 50);
    assert.equal(buildMentalModelSearchParams({ q: 'x', limit: 0 }).params.get('limit'), '1');
    assert.equal(buildMentalModelSearchParams({ q: 'x', limit: -5 }).params.get('limit'), '1');
    assert.equal(buildMentalModelSearchParams({ q: 'x', limit: 999 }).params.get('limit'), '50');
    assert.equal(buildMentalModelSearchParams({ q: 'x', limit: 7.9 }).params.get('limit'), '7');
    assert.equal(buildMentalModelSearchParams({ q: 'x', limit: 'banana' }).params.get('limit'), '10');
  });

  it('appends repeated tags params', () => {
    const built = buildMentalModelSearchParams({ q: 'x', tags: ['team', 'user:kate'] });
    assert.deepEqual(built.params.getAll('tags'), ['team', 'user:kate']);
  });

  it('rejects malformed tags', () => {
    assert.equal(buildMentalModelSearchParams({ q: 'x', tags: 'team' }).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: 'x', tags: [''] }).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: 'x', tags: [1] }).ok, false);
  });

  it('validates tags_match enum and omits tags when not provided', () => {
    assert.equal(buildMentalModelSearchParams({ q: 'x', tags_match: 'all_strict' }).params.get('tags_match'), 'all_strict');
    assert.equal(buildMentalModelSearchParams({ q: 'x', tags_match: 'bogus' }).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: 'x' }).params.has('tags'), false);
  });

  it('passes tag_groups through verbatim and requires a string', () => {
    const groups = '[{"or":[{"tags":["team"]}]}]';
    const built = buildMentalModelSearchParams({ q: 'x', tag_groups: groups });
    assert.equal(built.params.get('tag_groups'), groups);
    assert.equal(buildMentalModelSearchParams({ q: 'x', tag_groups: [] }).ok, false);
    assert.equal(buildMentalModelSearchParams({ q: 'x', tag_groups: '' }).params.has('tag_groups'), false);
  });
});

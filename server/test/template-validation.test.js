import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateScopeBasedTemplate,
  extractScopeTemplatePrefix,
  buildScopeTemplateValue,
  getScopeTemplateInstructions,
} from '../src/services/contextual-graph/template-validation.js';

describe('template-validation', () => {
  it('rejects unknown derivation scopes', () => {
    const result = validateScopeBasedTemplate({
      scope: 'graph',
      extId: 'x-{entity-id}',
      name: 'x {entity-name}',
      sourceQuery: '{entity-name} {entity-id}',
    });
    assert.equal(result.valid, false);
    assert.ok(result.errors[0].includes('graph'));
  });

  it('validates node scope format and query placeholders', () => {
    const ok = validateScopeBasedTemplate({
      scope: 'node',
      extId: 'node-role-{entity-id}',
      name: 'Node Role {entity-name}',
      sourceQuery: '{entity-name} and {entity-id}',
    });
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.errors, []);

    const bad = validateScopeBasedTemplate({
      scope: 'node',
      extId: 'node-role-bad',
      name: 'Bad',
      sourceQuery: 'no placeholders',
    });
    assert.equal(bad.valid, false);
    assert.equal(bad.errors.length, 4);
  });

  it('validates edge scope format and query placeholders', () => {
    const ok = validateScopeBasedTemplate({
      scope: 'edge',
      extId: 'edge-role-{source-id}|{target-id}',
      name: 'Edge Role {source-name} <-> {target-name}',
      sourceQuery: '{source-name} {source-id} {target-name} {target-id}',
    });
    assert.equal(ok.valid, true);

    const missing = validateScopeBasedTemplate({
      scope: 'edge',
      extId: 'edge-role-{source-id}|{target-id}',
      name: 'Edge Role {source-name} <-> {target-name}',
      sourceQuery: '{source-name} {source-id} {target-name}',
    });
    assert.equal(missing.valid, false);
    assert.ok(missing.errors.some((e) => e.includes('{target-id}')));
  });

  it('validates seed scope format and query placeholders', () => {
    const ok = validateScopeBasedTemplate({
      scope: 'seed',
      extId: 'seed-role-{seed-id}',
      name: 'Seed Role {seed-name}',
      sourceQuery: '{seed-id} {seed-name}',
    });
    assert.equal(ok.valid, true);

    const badName = validateScopeBasedTemplate({
      scope: 'seed',
      extId: 'seed-role-{seed-id}',
      name: 'Seed Role',
      sourceQuery: '{seed-id} {seed-name}',
    });
    assert.equal(badName.valid, false);
    assert.ok(badName.errors.some((e) => e.includes('Name must be')));
  });

  it('extracts and rebuilds prefixes', () => {
    assert.equal(extractScopeTemplatePrefix('node', 'extId', 'prefix-{entity-id}'), 'prefix');
    assert.equal(extractScopeTemplatePrefix('node', 'name', 'Prefix {entity-name}'), 'Prefix');
    assert.equal(buildScopeTemplateValue('edge', 'extId', 'abc'), 'abc-{source-id}|{target-id}');
    assert.equal(buildScopeTemplateValue('seed', 'name', 'Seed'), 'Seed {seed-name}');
    assert.ok(getScopeTemplateInstructions('node').includes('{entity-name}'));
  });
});

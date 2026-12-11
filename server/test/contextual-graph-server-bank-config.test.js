import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRestrictions, DEFAULT_AUTO_RESTRICTIONS } from '../src/services/contextual-graph/server-bank-config.js';

test('resolveRestrictions', async (t) => {
  await t.test('auto bank without deploy restriction deploys nothing by default', () => {
    const result = resolveRestrictions({ mode: 'auto', restriction: {} });
    assert.deepEqual(result.deploy.allowed_models, []);
    assert.equal(result.deploy.max_models_per_run, DEFAULT_AUTO_RESTRICTIONS.deploy.max_models_per_run);
  });

  await t.test('auto bank with explicit empty allowed_models deploys nothing', () => {
    const result = resolveRestrictions({
      mode: 'auto',
      restriction: { deploy: { allowed_models: [] } },
    });
    assert.deepEqual(result.deploy.allowed_models, []);
    assert.equal(result.deploy.max_models_per_run, DEFAULT_AUTO_RESTRICTIONS.deploy.max_models_per_run);
  });

  await t.test('auto bank with explicit allowed_models deploys only those models', () => {
    const result = resolveRestrictions({
      mode: 'auto',
      restriction: { deploy: { allowed_models: ['entity-summary-{entity-id}'] } },
    });
    assert.deepEqual(result.deploy.allowed_models, ['entity-summary-{entity-id}']);
  });

  await t.test('manual bank without restriction gets empty restrictions', () => {
    const result = resolveRestrictions({ mode: 'manual', restriction: {} });
    assert.deepEqual(result.deploy.allowed_models, undefined);
    assert.deepEqual(result.import, {});
    assert.deepEqual(result.deploy, {});
  });

  await t.test('manual bank with explicit allowed_models deploys only those models', () => {
    const result = resolveRestrictions({
      mode: 'manual',
      restriction: { deploy: { allowed_models: ['entity-summary-{entity-id}'] } },
    });
    assert.deepEqual(result.deploy.allowed_models, ['entity-summary-{entity-id}']);
  });

  await t.test('legacy allowed_model_types is normalized to allowed_models', () => {
    const result = resolveRestrictions({
      mode: 'manual',
      restriction: { deploy: { allowed_model_types: ['sys_entity_summary'] } },
    });
    assert.deepEqual(result.deploy.allowed_models, ['sys_entity_summary']);
  });

  await t.test('import restrictions merge over defaults', () => {
    const result = resolveRestrictions({
      mode: 'auto',
      restriction: { import: { top_k_nodes: 5 } },
    });
    assert.equal(result.import.top_k_nodes, 5);
    assert.equal(result.import.min_weight, DEFAULT_AUTO_RESTRICTIONS.import.min_weight);
  });
});

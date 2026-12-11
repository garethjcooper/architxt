import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { ensureSchema } from '../src/db/ensure-schema.js';
import {
  composeMentalModelPrompt,
  formatFocusVariable,
  buildConditionalFragments,
} from '../src/prompts/template-service.js';
import { validateEntityTemplateEligibility } from '../src/db/crud/mental-models.js';
import { clearCache } from '../src/cache.js';

const NON_CONTEXTUAL_MODES = [
  'generic',
];

describe('buildConditionalFragments', () => {
  it('includes narrative fragment by default when no directives are present', () => {
    const fragments = buildConditionalFragments({ narrative: [{ content: 'hello' }] });
    assert.deepEqual(fragments, ['output-format-narrative-contextual.md']);
  });

  it('omits narrative fragment when only structured sections are active', () => {
    const fragments = buildConditionalFragments({ graph: [{ content: 'A --> B' }] });
    assert.ok(!fragments.includes('output-format-narrative-contextual.md'));
  });

  it('includes narrative fragment when narrative is explicitly active alongside other sections', () => {
    const fragments = buildConditionalFragments({
      narrative: [{ content: 'summarize' }],
      graph: [{ content: 'A --> B' }],
    });
    assert.ok(fragments.includes('output-format-narrative-contextual.md'));
    assert.ok(fragments.includes('output-format-graph-contextual.md'));
  });

  it('includes all diagram fragments when type is not specified', () => {
    const fragments = buildConditionalFragments({ diagram: [{ name: 'D', content: 'A --> B' }] });
    assert.ok(fragments.includes('output-format-diagram-contextual.md'));
    assert.ok(fragments.includes('output-format-diagram-flowchart.md'));
    assert.ok(fragments.includes('output-format-diagram-er.md'));
    assert.ok(fragments.includes('output-format-diagram-sequence.md'));
  });

  it('includes only the requested diagram type fragment', () => {
    const fragments = buildConditionalFragments({ diagram: [{ name: 'D', type: 'erDiagram', content: 'A ||--|| B : data' }] });
    assert.ok(fragments.includes('output-format-diagram-contextual.md'));
    assert.ok(fragments.includes('output-format-diagram-er.md'));
    assert.ok(!fragments.includes('output-format-diagram-flowchart.md'));
    assert.ok(!fragments.includes('output-format-diagram-sequence.md'));
  });

  it('treats graph as unknown diagram type', () => {
    const fragments = buildConditionalFragments({ diagram: [{ name: 'D', type: 'graph', content: 'A --> B' }] });
    assert.ok(!fragments.includes('output-format-diagram-flowchart.md'));
    assert.ok(fragments.includes('output-format-diagram-contextual.md'));
    assert.equal(fragments.filter((f) => f.startsWith('output-format-diagram-')).length, 1);
  });

  it('ignores unknown diagram types', () => {
    const fragments = buildConditionalFragments({ diagram: [{ name: 'D', type: 'fakeDiagram', content: 'A' }] });
    assert.ok(fragments.includes('output-format-diagram-contextual.md'));
    assert.ok(!fragments.includes('output-format-diagram-flowchart.md'));
  });

  it('deduplicates fragments for multiple matching types', () => {
    const fragments = buildConditionalFragments({
      diagram: [
        { name: 'A', type: 'flowchart', content: 'A --> B' },
        { name: 'B', type: 'flowchart', content: 'C --> D' },
      ],
    });
    const flowchartFragments = fragments.filter((f) => f === 'output-format-diagram-flowchart.md');
    assert.equal(flowchartFragments.length, 1);
  });
});

describe('composeMentalModelPrompt', () => {
  it('includes the rendered topic in every non-contextual built-in template', async () => {
    const file = path.join(process.cwd(), `tmp/test-compose-prompt-${Date.now()}.db`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      ensureSchema(db);

      const topic = 'What are the architectural capabilities for ExampleSystem (COM-AAA)?';
      for (const mode of NON_CONTEXTUAL_MODES) {
        const prompt = await composeMentalModelPrompt(db, mode, topic);
        assert.ok(
          prompt.includes(topic),
          `composed prompt for ${mode} should include the topic`,
        );
        assert.ok(
          !prompt.includes('{{ARCHITXT_TOPIC}}'),
          `composed prompt for ${mode} should not contain unsubstituted ARCHITXT_TOPIC placeholder`,
        );
      }
    } finally {
      db.close();
      fs.unlinkSync(file);
    }
  });

  it('composes sys_entity_capabilities from the #table-name directive, not a hardcoded table name', async () => {
    const file = path.join(process.cwd(), `tmp/test-compose-capabilities-${Date.now()}.db`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    clearCache();
    const db = new Database(file);
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      ensureSchema(db);

      const topic = [
        '[[RatingSys (Company:COM-AAA)]].',
        '#table',
        '#table-name Capabilities',
        'Return the major architectural capabilities of the entity with columns: name, responsibility, purpose, business_capability_mapping, evidence.',
        '#end',
      ].join('\n');

      const prompt = await composeMentalModelPrompt(db, 'sys_entity_capabilities', topic);
      assert.ok(
        prompt.includes('Capabilities'),
        'composed prompt should include the #table-name value in the output directive',
      );
      assert.ok(
        !prompt.includes('table named "capabilities"'),
        'composed prompt should not hardcode the old capabilities table name in the body',
      );
      assert.ok(
        prompt.includes('### Table generation rules'),
        'composed prompt should include the shared output-format-table-contextual.md fragment',
      );
      assert.ok(
        !prompt.includes('{{ARCHITXT_TABLE_FOCUS}}'),
        'ARCHITXT_TABLE_FOCUS placeholder should be substituted',
      );
    } finally {
      db.close();
      fs.unlinkSync(file);
    }
  });
});

describe('formatFocusVariable', () => {
  it('preserves entity labels but strips bracket tags in diagram focus', () => {
    const result = formatFocusVariable([
      {
        name: 'System [[RatingSys (Company:COM-AAA)]] context',
        type: 'flowchart',
        content: 'Show [[RatingSys (Company:COM-AAA)]] generating reports',
      },
    ]);
    assert.ok(!result.includes('[['), 'result should not contain entity bracket tags');
    assert.ok(!result.includes('(Company:COM-AAA)'), 'result should strip parenthetical IDs');
    assert.ok(!result.includes('(COM-AAA)'), 'result should strip any parenthetical ID');
    assert.ok(result.includes('System'), 'result should keep non-entity words');
    assert.ok(result.includes('RatingSys'), 'result should preserve entity label');
    assert.ok(result.includes('context'), 'result should keep non-entity words');
    assert.ok(result.includes('generating reports'), 'result should keep directive content words');
  });

  it('strips entity tags and parenthetical IDs from table and narrative focus too', () => {
    const table = formatFocusVariable([{ name: '[[CRM (App:APP-001)]]', content: 'List [[CRM (App:APP-001)]] fields' }]);
    assert.ok(!table.includes('[['));
    assert.ok(!table.includes('(App:APP-001)'));
    assert.ok(table.includes('CRM'));

    const narrative = formatFocusVariable('Summarize [[CRM (App:APP-001)]] capabilities');
    assert.ok(!narrative.includes('[['));
    assert.ok(!narrative.includes('(App:APP-001)'));
    assert.ok(narrative.includes('CRM'));
    assert.ok(narrative.includes('capabilities'));
  });
});

describe('validateEntityTemplateEligibility', () => {
  it('accepts legacy entity placeholders', () => {
    const result = validateEntityTemplateEligibility({
      mm_is_template: 'true',
      mm_name: 'Summary for {entity-name}',
      mm_ext_id: 'summary-{entity-id}',
      mm_derivation_scope: 'node',
      mm_source_query: 'Summarize {entity-name}',
    });
    assert.equal(result.valid, true);
  });

  it('accepts contextual-graph placeholders', () => {
    const result = validateEntityTemplateEligibility({
      mm_is_template: 'true',
      mm_name: 'Edge context: {source-name} ↔ {target-name}',
      mm_ext_id: 'edge-ctx-{source-id}|{target-id}',
      mm_derivation_scope: 'edge',
      mm_source_query: 'Describe {source-name} and {target-name}',
    });
    assert.equal(result.valid, true);
  });

  it('rejects templates with no supported placeholders', () => {
    const result = validateEntityTemplateEligibility({
      mm_is_template: 'true',
      mm_name: 'Static name',
      mm_ext_id: 'static-id',
      mm_derivation_scope: 'node',
      mm_source_query: 'Static query',
    });
    assert.equal(result.valid, false);
    assert.equal(result.code, 'VALIDATION_ERROR');
  });

  it('does not validate non-templates', () => {
    const result = validateEntityTemplateEligibility({
      mm_is_template: 'false',
      mm_name: 'Static name',
      mm_ext_id: 'static-id',
      mm_source_query: '',
    });
    assert.equal(result.valid, true);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseAql,
  toSectionFocus,
  parseReferences,
  parseEntityReferences,
  parseEdgeReferences,
  stripReferences,
  renderAqlTokens,
  MERMAID_DIAGRAM_TYPES,
} from './index.js';

describe('parseAql', () => {
  it('parses a plain query with intent text', () => {
    const q = parseAql('What is the impact of AcmeCore on Billing?');
    assert.equal(q.intentText, 'What is the impact of AcmeCore on Billing?');
    assert.deepEqual(q.blocks, []);
    assert.equal(q.errors, undefined);
    const focus = toSectionFocus(q);
    assert.equal(focus.sectionFocus.narrative, 'What is the impact of AcmeCore on Billing?');
  });

  it('parses a graph block', () => {
    const q = parseAql('#graph\nCRM, Billing\n#end');
    assert.equal(q.intentText, '');
    const focus = toSectionFocus(q);
    assert.equal(focus.intentText, 'CRM, Billing');
    assert.equal(focus.sectionFocus.graph.length, 1);
    assert.equal(focus.sectionFocus.graph[0].content, 'CRM, Billing');
    assert.equal(q.blocks.length, 1);
    assert.equal(q.blocks[0].kind, 'graph');
    assert.equal(q.blocks[0].body, 'CRM, Billing');
    assert.equal(q.errors, undefined);
  });

  it('parses a graph block with name', () => {
    const q = parseAql('#graph\n#graph-name "Integration flows"\nCRM, Billing\n#end');
    assert.equal(q.blocks.length, 1);
    assert.equal(q.blocks[0].kind, 'graph');
    assert.equal(q.blocks[0].name, 'Integration flows');
    assert.equal(q.blocks[0].body, 'CRM, Billing');
    const focus = toSectionFocus(q);
    assert.equal(focus.sectionFocus.graph.length, 1);
    assert.equal(focus.sectionFocus.graph[0].name, 'Integration flows');
    assert.equal(focus.sectionFocus.graph[0].content, 'CRM, Billing');
  });

  it('parses a narrative block with name', () => {
    const q = parseAql('#narrative\n#narrative-name Summary\nDescribe the impact.\n#end');
    assert.equal(q.blocks.length, 1);
    assert.equal(q.blocks[0].kind, 'narrative');
    assert.equal(q.blocks[0].name, 'Summary');
    assert.equal(q.blocks[0].body, 'Describe the impact.');
    const focus = toSectionFocus(q);
    assert.equal(focus.sectionFocus.narrative.length, 1);
    assert.equal(focus.sectionFocus.narrative[0].name, 'Summary');
    assert.equal(focus.sectionFocus.narrative[0].content, 'Describe the impact.');
  });

  it('keeps intent text outside blocks', () => {
    const q = parseAql('compare current and desired state\n#graph\nCRM\n#end');
    assert.equal(q.intentText, 'compare current and desired state');
    const focus = toSectionFocus(q);
    assert.equal(focus.intentText, 'compare current and desired state');
    assert.equal(focus.sectionFocus.graph[0].content, 'CRM');
  });

  it('parses a table block with name', () => {
    const q = parseAql('#table\n#table-name Dependencies\nlist upstream relationships\n#end');
    assert.equal(q.blocks.length, 1);
    assert.equal(q.blocks[0].kind, 'table');
    assert.equal(q.blocks[0].name, 'Dependencies');
    assert.equal(q.blocks[0].body, 'list upstream relationships');
    const focus = toSectionFocus(q);
    assert.equal(focus.intentText, 'Dependencies');
    assert.equal(focus.sectionFocus.table[0].name, 'Dependencies');
  });

  it('parses multiple narrative blocks', () => {
    const q = parseAql(`#narrative
#narrative-name "Extract Daemon Capabilities"
Describe the capabilities of the Extract Daemon component.
#end

#narrative
#narrative-name "Docling Capabilities"
Describe the capabilities of the Docling component.
#end

#diagram
#diagram-name "Docling and Extract Daemon Interactions"
#diagram-type flowchart
Show a diagram of the interactions between Docling and Extract Daemon, including data flow direction and type.
#end`);

    assert.equal(q.blocks.length, 3);
    const focus = toSectionFocus(q);
    assert.equal(focus.sectionFocus.narrative.length, 2);
    assert.equal(focus.sectionFocus.narrative[0].name, 'Extract Daemon Capabilities');
    assert.equal(focus.sectionFocus.narrative[1].name, 'Docling Capabilities');
    assert.equal(focus.sectionFocus.diagram.length, 1);
    assert.equal(focus.sectionFocus.diagram[0].name, 'Docling and Extract Daemon Interactions');
  });

  it('parses a diagram block with quoted name and type', () => {
    const q = parseAql('#diagram\n#diagram-name "Entity lifecycle"\n#diagram-type sequenceDiagram\nAlice->>Bob: Hello\n#end');
    assert.equal(q.blocks.length, 1);
    assert.equal(q.blocks[0].kind, 'diagram');
    assert.equal(q.blocks[0].name, 'Entity lifecycle');
    assert.equal(q.blocks[0].type, 'sequenceDiagram');
    assert.equal(q.blocks[0].body, 'Alice->>Bob: Hello');
    const focus = toSectionFocus(q);
    assert.equal(focus.intentText, 'Entity lifecycle (sequenceDiagram)');
  });

  it('returns errors for unclosed blocks', () => {
    const q = parseAql('#graph\nCRM');
    assert.ok(q.errors);
    assert.ok(q.errors.some((e) => /Unclosed/.test(e.message)));
  });

  it('returns errors for unknown directives', () => {
    const q = parseAql('#graph\n#foo bar\n#end');
    assert.ok(q.errors);
    assert.ok(q.errors.some((e) => /Unknown directive/.test(e.message)));
  });

  it('returns errors for disallowed sub-directive keys', () => {
    const q = parseAql('#graph\n#table-name T\n#end');
    assert.ok(q.errors);
    assert.ok(q.errors.some((e) => /not allowed/.test(e.message)));
  });

  it('returns errors for unmatched #end', () => {
    const q = parseAql('#end');
    assert.ok(q.errors);
    assert.ok(q.errors.some((e) => /No opening directive/.test(e.message)));
  });

  it('returns errors for unknown diagram type', () => {
    const q = parseAql('#diagram\n#diagram-type notARealDiagram\n#end');
    assert.ok(q.errors);
    assert.ok(q.errors.some((e) => /Unknown diagram type/.test(e.message)));
  });

  it('allows quoted empty name', () => {
    const q = parseAql('#table\n#table-name ""\ncontent\n#end');
    assert.equal(q.blocks[0].name, '');
    assert.equal(q.errors, undefined);
  });

  it('returns an error for multiple graph blocks', () => {
    const q = parseAql(`#graph
CRM, Billing
#end
#graph
ERP, Shipping
#end`);
    assert.ok(q.errors);
    assert.ok(q.errors.some((e) => /Only one #graph block is allowed/.test(e.message)));
    assert.equal(q.errors.length, 1);
  });
});

describe('parseReferences', () => {
  it('finds entity references', () => {
    const refs = parseEntityReferences('[[AcmeCore (Company:COM-AAB)]] and [[Billing]]');
    assert.equal(refs.length, 2);
    assert.equal(refs[0].kind, 'entity');
    assert.equal(refs[0].label, 'AcmeCore');
    assert.equal(refs[0].type, 'Company');
    assert.equal(refs[0].id, 'COM-AAB');
    assert.equal(refs[1].kind, 'entity');
    assert.equal(refs[1].id, 'Billing');
    assert.equal(refs[1].type, null);
  });

  it('finds edge references', () => {
    const refs = parseEdgeReferences('[[AcmeCore — depends-on → Billing]]');
    assert.equal(refs.length, 1);
    assert.equal(refs[0].kind, 'edge');
    assert.equal(refs[0].from, 'AcmeCore');
    assert.equal(refs[0].edgeLabel, 'depends-on');
    assert.equal(refs[0].to, 'Billing');
  });

  it('strips reference markup', () => {
    assert.equal(stripReferences('[[AcmeCore (Company:COM-AAB)]]'), 'AcmeCore');
    assert.equal(stripReferences('[[AcmeCore — depends-on → Billing]]'), 'AcmeCore — depends-on → Billing');
  });
});

describe('renderAqlTokens', () => {
  it('emits directive tokens', () => {
    const tokens = renderAqlTokens('#diagram\n#diagram-name Foo\n#end');
    const directives = tokens.filter((t) => t.kind === 'directive');
    assert.equal(directives.length, 3);
    assert.equal(directives[0].keyword, 'diagram');
    assert.equal(directives[1].keyword, 'diagram-name');
    assert.equal(directives[1].value, 'Foo');
    assert.equal(directives[2].keyword, 'end');
  });
});

describe('MERMAID_DIAGRAM_TYPES', () => {
  it('contains expected diagram types and excludes block', () => {
    assert.ok(MERMAID_DIAGRAM_TYPES.includes('sequenceDiagram'));
    assert.ok(MERMAID_DIAGRAM_TYPES.includes('flowchart'));
    assert.ok(MERMAID_DIAGRAM_TYPES.includes('erDiagram'));
    assert.ok(!MERMAID_DIAGRAM_TYPES.includes('block'));
    assert.ok(!MERMAID_DIAGRAM_TYPES.includes('swimlane-beta'));
    assert.ok(!MERMAID_DIAGRAM_TYPES.includes('gitGraph'));
    assert.ok(!MERMAID_DIAGRAM_TYPES.includes('notARealDiagram'));
  });
});

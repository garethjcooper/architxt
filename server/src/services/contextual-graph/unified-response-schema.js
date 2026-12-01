/**
 * Unified contextual-graph response schema.
 *
 * Used for any Hindsight call whose output should be parsed into the standard
 * contextual-graph envelope: narrative + graph + tables + diagrams. This schema
 * is shared by the Reflect handler and by mental-model create/update payloads
 * so every contextual-graph-producing call path has the same contract.
 */

export const UNIFIED_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    narratives: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          narrative_name: { type: 'string' },
          narrative: { type: 'string' },
          evidence: { type: 'array', items: { type: 'string' } },
        },
        required: ['narrative', 'evidence'],
      },
    },
    graph: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        nodes: { type: 'array' },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              type: { type: 'string' },
              label: { type: 'string' },
              detail: { type: 'string' },
              properties: {
                type: 'object',
                properties: {
                  dataObjects: { type: 'array', items: { type: 'string' } },
                  protocol: { type: 'string' },
                  format: { type: 'string' },
                  frequency: { type: 'string' },
                  intermediaries: { type: 'array', items: { type: 'string' } },
                  reliability: { type: 'string' },
                  auth: { type: 'string' },
                  encryption: { type: 'string' },
                },
              },
              evidence: { type: 'array', items: { type: 'string' } },
            },
            required: ['from', 'to', 'type', 'label', 'detail', 'evidence'],
          },
        },
      },
      required: ['name', 'nodes', 'edges'],
    },
    tables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          columns: { type: 'array', items: { type: 'string' } },
          rows: { type: 'array' },
          evidence: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'columns', 'rows', 'evidence'],
      },
    },
    diagrams: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string' },
          content: { type: 'string' },
          evidence: { type: 'array', items: { type: 'string' } },
        },
        required: ['name', 'type', 'content', 'evidence'],
      },
    },
  },
  required: ['narratives', 'graph', 'tables', 'diagrams'],
};

/**
 * True if the given schema object looks like the unified contextual-graph
 * envelope. Useful for debug logging or for deciding whether a stored schema
 * needs to be refreshed.
 */
export function isUnifiedResponseSchema(schema) {
  if (!schema || schema.type !== 'object') return false;
  const required = new Set(schema.required || []);
  return (
    required.has('narratives') &&
    required.has('graph') &&
    required.has('tables') &&
    required.has('diagrams')
  );
}

/** Top-level envelope section kinds, in schema-required order. */
export const ENVELOPE_SECTION_KINDS = UNIFIED_RESPONSE_SCHEMA.required;

/**
 * Human/agent-readable description of the envelope, DERIVED from
 * UNIFIED_RESPONSE_SCHEMA so the caller-facing text can never drift from the
 * schema the LLM is actually asked to produce. Callers use this (and the
 * per-result `sections` index) to learn which section kinds an answer contains.
 */
export function describeUnifiedResponseSchema() {
  const props = UNIFIED_RESPONSE_SCHEMA.properties;
  const lines = [
    '# UnifiedEnvelope — the output shape of the ask tool and of mental models',
    '',
    'Every contextual-graph-producing call (the ask tool, mental-model',
    'templates) returns the same four top-level keys. Unrequested sections are',
    'present but empty.',
    '',
    `The four section KINDS are exactly: ${ENVELOPE_SECTION_KINDS.map((k) => `\`${k}\``).join(', ')}.`,
    '`narratives`, `tables` and `diagrams` are ARRAYS and may hold multiple items',
    '(ids n0-, n1-, … / t0-, t1-, … / d0-, d1-, …); `graph` is a SINGLE object',
    '(always exactly one, id g0-…). Ask a result\'s top-level `sections` index (or',
    '`section_counts`) to see which kinds came back non-empty and how many.',
    '',
    'envelope = {',
  ];
  for (const kind of ENVELOPE_SECTION_KINDS) {
    const p = props[kind];
    if (p.type === 'array') {
      const itemProps = Object.keys(p.items?.properties ?? {});
      lines.push(`  ${kind}: [ { ${itemProps.join(', ')} } ],`);
    } else {
      const itemProps = Object.keys(p.properties ?? {});
      lines.push(`  ${kind}: { ${itemProps.join(', ')} },`);
    }
  }
  lines.push('}');
  return lines.join('\n');
}

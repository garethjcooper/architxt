import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { AQL_GRAMMAR_TEXT, ENVELOPE_SCHEMA_TEXT, WORKFLOW_TEXT, MERMAID_SYNTAX_INDEX_TEXT, getMermaidSyntaxText } from './aql.js';
import { DIAGRAM_TYPE_TO_FRAGMENT } from '../prompts/template-service.js';
import { createLogger } from '../utils/logger.js';
import { registerMetaTools, registerGraphTools, registerLadderTools, registerArtifactTools, registerAskTools, registerResearchTools, registerViewTools, registerCuratedTools, registerEvidenceTools, registerManageTools } from './tools/index.js';

// Re-exported for existing tests (mcp-graph-paths.test.js imports both from here).
export { findPathsInGraph, PATH_SEARCH_MAX_VISITS } from './helpers.js';

const logger = createLogger('mcp');

const SERVER_VERSION = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'),
).version;
/**
 * Build a fresh McpServer per request (stateless 2026-07-28 pattern:
 * no protocol session, no shared mutable state between calls).
 *
 * Two surfaces share serverInfo.name "architxt" so hosts disambiguate via
 * their own config key, not via the product name:
 *  - createQueryMcpServer  → POST /mcp         (query/knowledge surface)
 *  - createManageMcpServer → POST /mcp/manage  (instance administration)
 */
function buildServer(instructions) {
  return new McpServer(
    {
      name: 'architxt',
      version: SERVER_VERSION,
    },
    { instructions },
  );
}

/**
 * Query surface (POST /mcp): the cost-aware answer ladder over the context
 * graph, stored context artifacts, evidence, and the async ask tool.
 * Tool registrations live in ./tools/* — one module per domain.
 */
export function createQueryMcpServer() {
  const server = buildServer([
    'COST-AWARE LADDER — every tool description starts with a COST token. Always climb cheapest-first:',
    'COST 0 local DB reads (ms) → COST 0 storage GETs (no LLM) → COST 0 ladder-1 bank probes (search_content keywords / ask_initial question, seconds, PARALLEL-SAFE) → ask mode="shallow" (COST 2 · seconds) → ask mode="deep" (COST 3 · 40-90s · blocking).',
    'LADDER 1 = search_entities ∥ search_content ∥ ask_initial: fire them in ONE parallel block (wall clock = slowest ≈ seconds). ask is SYNCHRONOUS by default: the call blocks and returns the envelope inline, so its cost is paid at the call site. NEVER put ask in a parallel block with cheaper tiers. (async=true exists only as an escape hatch for clients that cannot block; prefer the default.)',
    'Answer workflow: Phase A = ladder 1 (parallel) → get_entity_graph/find_paths → list_context_artifacts → get_context_artifact (+ evidence grounding via get_memory/resolve_memory_evidence). Then DECIDE: if enough, answer now and never call ask. Only if not: Phase B = ONE ask aimed at the named gaps, shallow before deep; never a second ask without asking the user. Full text: architxt://workflow resource.',
    'Instance administration (health, ingested documents) lives on the SEPARATE POST /mcp/manage endpoint — do not look for it here.',
  ].join('\n'));

  registerMetaTools(server);
  registerGraphTools(server);
  registerLadderTools(server);
  registerArtifactTools(server);
  registerAskTools(server);
  registerResearchTools(server);
  registerViewTools(server);
  registerCuratedTools(server);
  registerEvidenceTools(server);

  server.registerResource(
    'aql-grammar',
    'aql://grammar',
    { title: 'AQL grammar', mimeType: 'text/plain', description: 'Compact reference for AQL — the bespoke query language of this architxt server — used by the ask tool.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: AQL_GRAMMAR_TEXT }] }),
  );

  server.registerResource(
    'unified-envelope',
    'architxt://envelope',
    { title: 'UnifiedEnvelope schema', mimeType: 'text/plain', description: 'Output shape of the ask tool and mental models: narratives, graph, tables, diagrams, and how evidence IDs trace back to source memories.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: ENVELOPE_SCHEMA_TEXT }] }),
  );

  server.registerResource(
    'answer-workflow',
    'architxt://workflow',
    { title: 'Answer workflow', mimeType: 'text/plain', description: 'The cost-aware answer ladder: COST-0 local reads and storage GETs first, an exit decision, then at most one targeted ask (shallow before deep), and ask the user before any deeper analysis.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: WORKFLOW_TEXT }] }),
  );

  // Per-type Mermaid syntax resources. Each body is the shared prompt fragment
  // (output-format-diagram-<type>.md) loaded verbatim at read time — the same
  // text the LLM is prompted with, so the two surfaces cannot drift apart.
  server.registerResource(
    'mermaid-syntax-index',
    'architxt://mermaid',
    { title: 'Mermaid syntax index', mimeType: 'text/plain', description: 'Index of per-diagram-type Mermaid syntax resources (architxt://mermaid/<type>). Read one when authoring or validating a diagram of that type via #diagram-type.' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: MERMAID_SYNTAX_INDEX_TEXT }] }),
  );
  for (const type of Object.keys(DIAGRAM_TYPE_TO_FRAGMENT)) {
    server.registerResource(
      `mermaid-syntax-${type}`,
      `architxt://mermaid/${type}`,
      { title: `Mermaid syntax: ${type}`, mimeType: 'text/markdown', description: `Full syntax rules for Mermaid "${type}" diagrams — identical to the prompt fragment the LLM is given when #diagram-type ${type} is requested.` },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: getMermaidSyntaxText(type) }] }),
    );
  }
  return server;
}

/**
 * Manage surface (POST /mcp/manage): instance administration. Deliberately
 * separate from the query surface so a query-only client never sees these
 * tools in its tools/list. Tool implementations live in ./tools/manage.js.
 */
export function createManageMcpServer() {
  const server = buildServer([
    'Instance administration for architxt — health and ingested-source inventory.',
    'Answering questions (context graph, stored context, evidence, ask) lives on the SEPARATE POST /mcp endpoint — do not look for query tools here.',
    '',
    'TYPICAL FLOWS (all tools COST-prefixed in their descriptions):',
    '  Inventory: health → list_documents (what source material exists).',
    '  Entity discovery (human-in-the-loop): entity_histogram over document ids →',
    '    entity_candidates (LLM proposes a candidate table) → human review →',
    '    save_entity / save_entities (bulk). Re-run entity_candidates to flip matched flags.',
    '  Catalog admin: list_entity_types(_manage) / save / update / delete entity types,',
    '    edge types, type relations, instance relations, contexts.',
    '  Refactor loop: entity_refactor_preview → entity_refactor_remove | entity_refactor_replace →',
    '    entity_tag_scan over the affected document_ids to validate (sources at tagMatches 0).',
    '  Audit: list_changes (append-only change_log, filter by table/actor) → undo_change.',
  ].join('\n'));

  registerManageTools(server);

  return server;
}

/**
 * Stateless request handlers (2026-07-28 spec). A fresh server instance is
 * created per request; application state travels as explicit tool arguments.
 *  - mcpHandler        → POST /mcp         (query surface)
 *  - mcpManageHandler  → POST /mcp/manage  (manage surface)
 */
export const mcpHandler = createMcpHandler(createQueryMcpServer, {
  legacy: 'reject',
  onerror: (error) => logger.error('MCP handler error', { error: error.message }),
});

export const mcpManageHandler = createMcpHandler(createManageMcpServer, {
  legacy: 'reject',
  onerror: (error) => logger.error('MCP manage handler error', { error: error.message }),
});

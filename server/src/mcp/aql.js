import { parseAql, toSectionFocus, BLOCK_DIRECTIVES, SUB_DIRECTIVE_KEYS, MERMAID_DIAGRAM_TYPES } from '@architxt/aql';
import { handleReflect } from '../services/research/handlers/reflect.js';
import { handleRecall } from '../services/research/handlers/recall.js';
import { indexEnvelopeSections, countSections } from './sections.js';
import { describeUnifiedResponseSchema } from '../services/contextual-graph/unified-response-schema.js';
import { extractSectionAuthoringRules, DIAGRAM_TYPE_TO_FRAGMENT } from '../prompts/template-service.js';
import { loadFragment } from '../prompts/fragment-loader.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('mcp-aql');

// Per-section authoring rules, sourced from the shared prompt fragments (the
// same text the LLM is prompted with) so caller-facing guidance cannot drift.
const AUTHORING_RULES = extractSectionAuthoringRules();

/** Compact grammar text served as the aql://grammar MCP resource. */
export const AQL_GRAMMAR_TEXT = [
  '# AQL — the bespoke query language of this architxt server',
  '',
  'AQL is purpose-built for architxt: it structures the ANSWER the ask tool returns.',
  'Use it when you want a specific output shape; plain natural language is equally',
  'valid when you just want a prose answer.',
  '',
  'A query is line-based. Directives start with #. Blocks are opened by a block',
  'directive and closed by #end. At most ONE #graph block is allowed per query.',
  '',
  '## Block directives',
  ...BLOCK_DIRECTIVES.map((d) => `  #${d}`),
  '',
  '## Sub-directives (inside blocks)',
  ...SUB_DIRECTIVE_KEYS.map((k) => `  #${k}`),
  '',
  '## Mermaid diagram types (for #diagram-type)',
  ...MERMAID_DIAGRAM_TYPES.map((t) => `  ${t}`),
  '',
  '## References (entity / edge linking)',
  '  [[Label (type:id)]]            entity reference',
  '  [[source — label → target]]   edge reference',
  '',
  '## Example (passed to the ask tool as its question)',
  '#graph',
  '#graph-name "Payments context"',
  '[[Payments (System:SYS-01)]] — integrates-with → [[Ledger]]',
  '#end',
  '#narrative',
  'How does Payments integrate with Ledger?',
  '#end',
].join('\n');

/** Description of the UnifiedEnvelope output shape, served as architxt://envelope.
 *  The envelope skeleton is DERIVED from UNIFIED_RESPONSE_SCHEMA (the same
 *  schema handed to the LLM as response_schema) so caller-facing guidance and
 *  the tested generation contract can never drift apart. */
export const ENVELOPE_SCHEMA_TEXT = [
  describeUnifiedResponseSchema(),
  '',
  'Each section id is <kind><index>-<hash8> (n= narrative, t= table, d= diagram,',
  'g= graph) where hash8 = sha256 over the canonical JSON of the section payload',
  '(excluding id AND evidence — evidence is caller-curated citation metadata,',
  'so you may set it to the ids you actually used without breaking the ref).',
  'Ids are deterministic: re-asking identical content yields the same id, and',
  'save_curated_page re-verifies the content hash while only shape-checking evidence.',
  'The ask result also carries top-level queried_at (ISO 8601), a flat sections',
  'index, and section_counts ({ narrative, graph, table, diagram }) telling you at a',
  'glance which kinds came back non-empty; mode="shallow" additionally returns',
  'memories: [{ id, when }] aligned with the rows of the results table.',
  '',
  '## Authoring each section kind (for save_curated_page and direct construction)',
  'These rules are extracted from the SAME prompt fragments the LLM is given, so',
  'the caller contract and the generation contract cannot drift apart.',
  '',
  'tables[] item — field rules:',
  AUTHORING_RULES.tables,
  '',
  'diagrams[] item — field rules:',
  AUTHORING_RULES.diagrams,
  '',
  'evidence arrays hold Hindsight memory IDs — use get_memory / resolve_memory_evidence',
  'with those IDs (or get_context_artifact on a synthesis artifact) to trace any claim to source.',
].join('\n');

/**
 * Index of per-type Mermaid syntax resources (architxt://mermaid/<type>).
 * Each resource body is the corresponding output-format-diagram-<type>.md
 * fragment loaded verbatim at read time — the exact same text the LLM is
 * prompted with, so agent-facing and generation syntax can never drift apart.
 */
export const MERMAID_SYNTAX_INDEX_TEXT = [
  '# Mermaid diagram syntax — per-type reference',
  '',
  'One resource per supported #diagram-type. Read architxt://mermaid/<type> for',
  'the full syntactically-checked rules when authoring or validating a diagram',
  'of that type:',
  '',
  ...Object.keys(DIAGRAM_TYPE_TO_FRAGMENT).map((t) => `  architxt://mermaid/${t}`),
  '',
].join('\n');

/** Load the syntax fragment for a Mermaid diagram type, or null if unknown. */
export function getMermaidSyntaxText(type) {
  const fragment = DIAGRAM_TYPE_TO_FRAGMENT[type];
  return fragment ? loadFragment(fragment) : null;
}

/** Cost-aware answer ladder, served as the architxt://workflow MCP resource. */
export const WORKFLOW_TEXT = [
  '',
  'Every tool description starts with a COST token. Climb cheapest-first; parallelize freely',
  'within one tier, but NEVER put ask in a parallel block with cheaper tiers — ask is',
  'SYNCHRONOUS by default and blocks 40-90s at the call site, so its cost is always visible.',
  '',
  'TIERS',
  '  COST 0 · local DB read · ms        : search_entities, list_entities, search_edges, get_entity_graph, find_paths,',
  '                                      common_links, graph_stats, list_edge_types, list_entity_types, list_synthesis_templates,',
  '                                      list_servers, list_banks, list_context_artifacts,',
  '                                      list_sessions, list_view_groups,',
  '                                      get_operation, list_operations',
  '  COST 0 · bank keyword search, no LLM · <1s: search_content  (KEYWORD/TOPIC terms only)',
  '  COST 0 · raw-memory probe, no LLM · seconds: ask_initial  (natural-language QUESTION or',
  '                                      concept — the question-shaped ladder-1 tool)',
  '  LADDER 1 IS PARALLEL-SAFE: fire search_entities + search_content + ask_initial in ONE',
  '  block — wall clock = slowest of the three (seconds), never the sum. Only Phase-B ask',
  '  (deep) is expensive/blocking and must never be parallel-fired.',
  '  COST 0 · local write · ms          : create_session, save_curated_page, save_view',
  '  COST 0 · local write · ms (mutate existing artifacts): update_view, arrange_view,',
  '                                      group_view_nodes, delete_view, list_view_groups CRUD,',
  '                                      save/update/delete_view_group, add_curated_section,',
  '                                      delete_curated_section, update_session, delete_session,',
  '                                      save_curated_page_from_view',
  '  COST 0 · storage GET, no LLM · ms-s: get_context_artifact, get_memory, get_chunk,',
  '                                      resolve_memory_evidence',
  '  COST 2 · raw-memory lookup · seconds: ask mode="shallow"',
  '  COST 3 · LLM synthesis · 40-90s · BLOCKING (sync by default): ask mode="deep" (default)',
  '',
  '  ask is synchronous by default — it blocks at the call site and returns the envelope',
  '  inline (async=true handle+polling exists only for clients that cannot block).',
  '',
  '  Instance administration (health, list_documents) is NOT on this endpoint — it lives',
  '  on the separate POST /mcp/manage endpoint.',
  '',
  '## Scope discovery (before anything else when no default applies)',
  '  0. list_servers → list_banks to discover server_id/bank_id when the caller has none;',
  '     otherwise omit server_id/bank_id on other tools to use the MCP default scope.',
  '',
  '## A0 — KNOW WHAT CURATED PATCHES EXIST (cheap, do it first)',
  '  Call list_synthesis_templates ONCE per question (COST 0, ~4KB): every template carries',
  '  a description saying WHAT its derived patches contain and WHICH question they answer',
  '  (e.g. entity-summary-{entity-id} = "what is X", edge-ctx-{source-id}|{target-id} = "how does A connect to B").',
  '  The same pointers ride along on the ladder: search_entities detail=full returns',
  '  related_patches per entity; get_entity_graph/find_paths edges carry synthesis:',
  '  [{ext_id, role, scope, description}]; list_context_artifacts rows carry role+description.',
  '  Read these descriptions BEFORE deciding what is missing — a patch that already exists',
  '  answers part of the question for free.',
  '',
  '## Phase A — exhaust the COST-0 tiers before any ask',
  '  A1. search_entities        — resolve every entity/topic in the question to canonical node ids.',
  '      In parallel, A1b. search_content with the KEYWORD/TOPIC terms of the question —',
  '      keyword search over stored mental-model content (no LLM), returns ranked model ids;',
  '      pass the best ids to list_context_artifacts models=[...] in A3. Use it for concepts,',
  '      not questions.',
  '      In parallel, A1c. ask_initial with the original question — a seconds-scale raw-memory',
  '      probe (top ~3 rows, pinned low budget) that covers concept/topic questions with NO',
  '      graph anchor, e.g. an AcmeCore "Service Element". Its output is discovery only; read',
  '      rows via get_memory. A1/A1b/A1c are meant to be fired together in one block.',
  '      ZERO-HIT fallback built in: if the query matches no node but names a TYPE of thing',
  '      ("service element specification", "interface"), the entity-type catalog is matched',
  '      and all nodes of that type are returned with matched_types + a hint — continue down',
  '      the ladder with those ids.',
  '      If still zero (a true concept/topic like an AcmeCore "Service Element" — something that',
  '      lives in stored knowledge, not in the graph): the A1c ask_initial probe already ran in',
  '      parallel with exactly this question — read its rows (get_memory) instead of guessing.',
  '      Deep (COST 3) only if the artifact ladder showed there is material to synthesize.',
  '      Also check list_entity_types early when the question is about a CLASS of thing, not a named system.',
  '  A2. get_entity_graph (+ find_paths between specific entities) — the local-graph skeleton',
  '      of what is in scope; check list_edge_types/list_entity_types/list_synthesis_templates',
  '      to interpret labels and know which artifact shapes exist. Use detail="skeleton" (default',
  '      shape for neighborhoods): nodes + weighted Hindsight co-occurrence edges sorted by',
  '      weight desc (optionally min_weight=N) — ~13KB for a 36-node neighborhood vs ~142KB for',
  '      the full typed dump; then read the edge-ctx synthesis ONLY for the pairs that matter',
  '      (canonical edges carry synthesis patch pointers {ext_id, role, scope, description}).',
  '      detail="with_graph" returns all typed',
  '      edges (largest payload — avoid unless needed). Graph payloads are trimmed:',
  '      nodes carry id/name/labels/aliases + synthesis patch pointers, edges carry',
  '      type/label/flow metadata + evidence ids + synthesis patch pointers — NOT long prose. For relationship detail read the edge-ctx',
  '      synthesis (A3 scope="edge") instead of expecting prose in the graph dump.',
  '  A3. list_context_artifacts entities=[ids from A1] → get_context_artifact on the row ids.',
  '      MANDATORY: always pass entities (unscoped = whole-bank dump; resolved_entities=null flags',
  '      a dropped scope). Artifacts are the default answer path — do not skip to ask.',
  '      Then read BOTH kinds of synthesis rows you got back:',
  '      - scope="node" rows (entity summary/capabilities) → read for "what is X" questions;',
  '      - scope="edge" rows (edge_id + both endpoints set) → read for "how does X integrate/',
  '        connect with Y" questions — e.g. list with scope="edge" alongside find_paths.',
  '      get_context_artifact serves syntheses content-only (stored model content);',
  '      use detail=provenance for derivation metadata (source_query, trigger,',
  '      based_on evidence ids) — there is no raw mode: full payloads are 300KB+',
  '      and get truncated by MCP clients into unparseable JSON.',
  '  A4. get_memory / resolve_memory_evidence / get_chunk — only to ground specific claims',
  '      you will cite (via evidence memory ids).',
  '',
  'DECISION 1 — do we have enough to answer?',
  '  YES → answer now, citing artifact ids / memory ids. Do NOT call ask.',
  '  NO  → Phase B.',
  '',
  '## Phase B — one targeted ask for the named gaps',
  'Name the gaps explicitly, then call ask ONCE with a question aimed at exactly those gaps.',
  'Prefer mode="shallow" (COST 2, raw matching memories, seconds) to see what knowledge exists',
  'for the gap before mode="deep" (COST 3, default, full envelope synthesis, 40-90s, blocking —',
  'the call waits for the answer; pass async=true only if you cannot block, then poll',
  'get_operation for the operation_id) and read the envelope from the inline result.',
  '(shallow: markdown results table of raw memories in envelope.narratives[0].narrative;',
  'deep: narrative + graph/tables/diagrams + evidence.) Each ask result carries queried_at and',
  'a sections index (deterministic section ids).',
  '',
  '## Phase C — persist to a workspace',
  '  To save selected ask sections as a curated page: list_sessions (pick an existing workspace)',
  '  or create_session (make a new one), then save_curated_page with the section refs +',
  '  payloads from the ask result. Mutate afterwards with add_curated_section /',
  '  delete_curated_section (deterministic section ids) or update_session / delete_session.',
  '  To save a view: resolve canonical node ids with search_entities / get_entity_graph /',
  '  find_paths, then save_view with bare canonical ids — nodes by cgn_id. Edges come in',
  '  three modes: edges:"all" attaches every graph edge whose endpoints are both in nodes[]',
  '  (the induced subgraph — use this when you want the full picture between selected',
  '  entities); an explicit list where each item is either { ref_id: <cge_id from a',
  '  find_paths hop or get_entity_graph>, source_ref_id, target_ref_id } for one exact edge,',
  '  or { source_ref_id, target_ref_id, type?, label? } (or the ask graph-section shape',
  '  { from, to, type, label } — from/to are accepted aliases and drop straight in) with no',
  '  ref_id to attach ALL graph edges on that directed pair; edges omitted = hindsight',
  '  skeleton edges only. Prefer contextual-graph',
  '  sourced edges (from get_entity_graph detail="with_graph" / find_paths hops) — they',
  '  carry real semantic meaning; hindsight skeleton edges (source="hindsight") are',
  '  co-occurrence only and carry no semantics, so do not build the view around them. The',
  '  server derives view-local prefixed ids itself and auto-attaches the hindsight skeleton',
  '  edge (hindsight-<idA>-<idB>) for every included node pair where that edge exists.',
  '  Unknown graph ids are rejected at save time; endpoint pairs with no matching graph',
  '  edge are reported as unresolved_edge_pairs.',
  '  Typical flow from narratives: ask (deep) for the graph section → read its nodes/edges',
  '  (canonical ids) → resolve any names not already canonical with search_entities →',
  '  pass the graph-section edges as { source_ref_id, target_ref_id, type, label } (or',
  '  edges:"all") → save_view. Or use find_paths hops (each carries edge_id) as explicit',
  '  ref_id edges when you want a selective 2-3 edge view.',
  '  After save_view, standard follow-ups: update_view (patch name/diagram_type/graph incl.',
  '  group nodes), arrange_view (auto ELK relayout — group-preserving, non-overlapping;',
  '  or manual positions with parent), group_view_nodes (atomic canvas grouping),',
  '  list_view_groups / save_view_group / update_view_group / delete_view_group (organize',
  '  views into sections), delete_view (confirm-gated). Verify positions via REST',
  '  GET /api/v1/servers/:sid/banks/:bid/views/:id — get_context_artifact view:<id>',
  '  returns the graph but not the layout.',
  '',
  '## Decision 2 — do we have enough to answer now?',
  '  YES → answer.',
  '  NO  → the remaining gap needs deeper analysis: formulate the sharpest possible question,',
  '         but ASK THE USER FIRST whether to run it or return what we have. Never silently ask twice.',
  '',
  '## Rules',
  '- Never call ask before Phase A (A1-A4), especially never before list_context_artifacts.',
  '- Never call ask more than once per question without explicit user approval.',
  '- Graph node selection/filtering = search_entities / get_entity_graph, not ask text.',
  '- NL inside ask is a question for architxt, not a graph filter.',
  '- COST 0 tools: milliseconds. ask shallow: seconds. ask deep: 40-90s.',
].join('\n');

export async function runAsk(db, serverId, bankId, question, opts = {}) {
  // 'shallow' = recall as a markdown results table, MCP variant drops the
  // duplicated source-facts section (halves the payload; full text of each
  // result stays in the table). 'deep' (default) = runAqlQuery — full
  // UnifiedEnvelope synthesis.
  const mode = opts.mode === 'shallow' ? 'shallow' : 'deep';
  if (mode === 'shallow') {
    logger.info('MCP ask shallow (recall)', { serverId, bankId, budget: opts.budget ?? 'low' });
    const result = await handleRecall(serverId, bankId, question, { budget: opts.budget, max_tokens: opts.max_tokens, include_source_facts: false });
    if (!result.success) return { ok: false, mode, errors: [result.error || 'recall failed'] };
    const { envelope, sections } = indexEnvelopeSections({
      narratives: result.narratives ?? [],
      graph: result.graph ?? { nodes: [], edges: [] },
      tables: result.tables ?? [],
      diagrams: result.diagrams ?? [],
    });
    return {
      ok: true,
      mode,
      queried_at: new Date().toISOString(),
      envelope,
      sections,
      section_counts: countSections(sections),
      // Per-result memory ids aligned with the rows of the results table in
      // envelope.narratives[0].narrative — cite only the ones actually used.
      memories: result.memories ?? [],
    };
  }
  const result = await runAqlQuery(db, serverId, bankId, question, opts);
  return { ...result, mode };
}

/**
 * Execute an AQL query against a Hindsight bank and return the canonical
 * UnifiedEnvelope. Parse errors are returned as { ok: false, errors }.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} serverId
 * @param {string} bankId
 * @param {string} aql
 * @param {object} [opts]
 * @param {'low'|'mid'|'high'} [opts.budget] - Hindsight reflect budget (default 'low')
 * @param {number} [opts.max_tokens] - cap on LLM output tokens (default 4096)
 * @param {string[]} [opts.fact_types] - Hindsight fact types to include (default ['observation'])
 * @param {boolean} [opts.exclude_mental_models] - exclude mental models from reflect context (default false)
 */
export async function runAqlQuery(db, serverId, bankId, aql, opts = {}) {
  const parsed = parseAql(aql);
  if (parsed.errors?.length) {
    return {
      ok: false,
      errors: parsed.errors.map((e) => e.message ?? String(e)),
    };
  }

  const { intentText, sectionFocus } = toSectionFocus(parsed);
  const query = intentText || aql;
  const budget = opts.budget ?? 'low';
  const maxTokens = opts.max_tokens ?? 4096;
  const factTypes = opts.fact_types ?? ['observation'];
  const excludeMentalModels = opts.exclude_mental_models ?? false;

  logger.info('MCP AQL ask start', { serverId, bankId, blocks: parsed.blocks?.map((b) => b.kind), intent: intentText, budget, maxTokens, factTypes, excludeMentalModels });

  const result = await handleReflect(serverId, bankId, query, { budget, max_tokens: maxTokens, fact_types: factTypes, exclude_mental_models: excludeMentalModels, section_focus: sectionFocus }, db, aql);
  if (!result.success) {
    return { ok: false, errors: [result.error || 'reflect failed'] };
  }

  // handleReflect returns the canonical envelope fields directly.
  const rawEnvelope = {
    narrative: result.narratives?.[0]?.narrative ?? '',
    narratives: result.narratives ?? [],
    graph: result.graph ?? { nodes: [], edges: [] },
    tables: result.tables ?? [],
    diagrams: result.diagrams ?? [],
  };
  // Stamp deterministic section ids (n0-<hash8>, t0-…, d0-…, g0-…) and return
  // a flat sections index so callers can address individual sections later
  // (e.g. save_curated_page) and re-verify refs against held content.
  const { envelope, sections } = indexEnvelopeSections(rawEnvelope);
  logger.info('MCP AQL ask done', {
    serverId,
    bankId,
    envelopeBytes: JSON.stringify(envelope).length,
    narrativeChars: rawEnvelope.narrative.length,
    graphNodes: envelope.graph.nodes?.length ?? 0,
    graphEdges: envelope.graph.edges?.length ?? 0,
    tables: envelope.tables.length,
    diagrams: envelope.diagrams.length,
  });
  return { ok: true, queried_at: new Date().toISOString(), envelope, sections, section_counts: countSections(sections) };
}

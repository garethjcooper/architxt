import { z } from 'zod';
import { db } from '../../db/connection.js';
import { errorResult } from '../helpers.js';
import { searchMentalModels, SEARCH_MENTAL_MODELS_MAX_LIMIT } from '../../services/hindsight/mental-models.js';
import { handleRecall } from '../../services/research/handlers/recall.js';
import { resolveMcpScope } from '../scope.js';

export function registerLadderTools(server) {
  server.registerTool(
    'search_content',
    {
      description: `COST 0 · hybrid keyword+vector search (BM25 + vector, RRF-fused) on the Hindsight bank, no LLM · <1s. LADDER 1-content — the stored-knowledge twin of search_entities: pass KEYWORD / TOPIC TERMS (e.g. "refund policy", "schema migration", "webhook retry") — NOT a natural-language question (that is ask_initial's job, also at ladder 1) — and get back ranked mental-model ids { id, name, source_query, snippet, score (0..1, comparable only within one result set), updated_at } plus total. This is the discovery step for stored content that has no local graph link (previously required reading every model's full content). CONVERGENCE: feed selected ids into list_context_artifacts models=[...] to merge them as synthesis rows, then read them with get_context_artifact. Knobs: limit (default 10, max ${SEARCH_MENTAL_MODELS_MAX_LIMIT}), tags + tags_match (any|all|any_strict|all_strict|exact, default any) and tag_groups (JSON-encoded compound filter) restrict to tagged models. Requires Hindsight 1.3.2+.`,
      inputSchema: {
        query: z.string().min(1).describe('Keyword / topic terms to search stored mental-model content for (e.g. "refund policy", "schema migration"). Keyword search, not a question — for a natural-language question use ask_initial (ladder 1), not this tool'),
        limit: z.number().int().min(1).max(SEARCH_MENTAL_MODELS_MAX_LIMIT).optional().describe(`Max results (default 10, max ${SEARCH_MENTAL_MODELS_MAX_LIMIT})`),
        tags: z.array(z.string().min(1)).optional().describe('Only return mental models carrying these tags'),
        tags_match: z.enum(['any', 'all', 'any_strict', 'all_strict', 'exact']).optional().describe("How tags match the model's tags (default 'any'; 'any'/'all' also return untagged models, the _strict modes and 'exact' do not)"),
        tag_groups: z.string().optional().describe('JSON-encoded compound tag filter, same shape as recall tag_groups, e.g. [{"or":[{"tags":["user:kate"],"match":"all_strict"},{"tags":["team"]}]}]'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ query, limit, tags, tags_match, tag_groups, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const result = await searchMentalModels(scope.server_id, scope.bank_id, {
        q: query, limit, tags, tags_match, tag_groups,
      });
      if (!result.success) return errorResult(result.error || 'search_content failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          count: result.results.length,
          total: result.total,
          results: result.results,
          converge_via_hint: 'list_context_artifacts models=[<id>, ...] then get_context_artifact artifact_id=<id>',
        }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'ask_initial',
    {
      description: 'COST 0 · raw-memory probe · seconds (not an LLM synthesis). LADDER 1 — the question-shaped entry point, parallel-safe: fire together with search_entities + search_content in ONE block (wall clock = slowest of the three ≈ seconds). Takes a natural-language question or concept (e.g. "how does Payments integrate with Ledger?", "AcmeCore Service Element") and returns the top raw stored memories as a trimmed markdown table — pinned to low search budget, small token cap (≈ top 3 rows), observations only, source-facts section omitted, so the payload stays tiny. Result carries a memories array of {id, when} aligned row-for-row with the table for citation; read any row in full with get_memory. This is a DISCOVERY probe to see what raw knowledge exists — do NOT treat its output as the final answer. If it shows a real gap, the answer path continues through list_context_artifacts/get_context_artifact and, only for a named gap, ONE ask (shallow before deep) in Phase B. No envelope ceremony here — flat rows only.',
      inputSchema: {
        question: z.string().min(1).describe('Natural-language question or concept to probe stored raw memories for (this IS the question-shaped tool — unlike search_content which takes keywords only)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ question, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      // Pinned for latency + small payload: low budget, ~top-3-rows token cap,
      // observations only, source-facts section dropped (MCP path).
      const result = await handleRecall(scope.server_id, scope.bank_id, question, {
        budget: 'low',
        max_tokens: 900,
        types: ['observation'],
        include_source_facts: false,
      });
      if (!result.success) return errorResult(result.error || 'ask_initial failed');
      const narrative = result.narratives?.[0]?.narrative ?? '';
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          row_count: result.memories?.length ?? 0,
          memories: result.memories ?? [],
          table: narrative,
          read_via_hint: 'read one row in full with get_memory memory_id=<id>',
          note: 'discovery probe only — final answers come from the artifact ladder or ONE Phase-B ask',
        }, null, 2) }],
      };
    },
  );
}

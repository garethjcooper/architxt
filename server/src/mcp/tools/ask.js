import { z } from 'zod';
import { db } from '../../db/connection.js';
import { errorResult, startTrackedOperation } from '../helpers.js';
import { findByOperationIdFull, listPendingOperations } from '../../db/crud/pending-operations.js';
import { runAsk } from '../aql.js';
import { resolveMcpScope } from '../scope.js';

export function registerAskTools(server) {
  server.registerTool(
    'ask',
    {
      description: 'COST 3 · LLM synthesis · 40-90s — the most expensive tool on this server, and now it BLOCKS: the call does not return until the answer is ready, so the 40-90s is paid at the call site (never fire it in parallel with cheaper tiers). GATE: call only after the full COST-0 ladder (search_entities → get_entity_graph/find_paths → list_context_artifacts → get_context_artifact) and only for a NAMED gap; prefer mode="shallow" (COST 2 · raw-memory lookup · seconds) first; at most ONE deep call per question unless the user approves more. Ask architxt a question in plain natural language (e.g. "summarize AcmeCore", "how does Payments integrate with Ledger?") — optionally structured with AQL #narrative/#graph/#table/#diagram blocks and [[Entity (type:id)]] references (see aql://grammar) — and get the canonical UnifiedEnvelope (narratives/graph/tables/diagrams) as JSON inline; every section carries a deterministic id (<kind><index>-<hash8>) listed in the top-level sections index, the result carries top-level queried_at, edge sections keep their evidence memory ids, and mode="shallow" additionally returns a memories array aligned with the result rows for selective citation; save selected sections later with save_curated_page; internally it searches the stored knowledge and synthesizes. Pass async=true only if the caller cannot wait (long-running clients): then it returns an operation_id immediately and you poll get_operation — the default synchronous path is preferred because the latency is then visible at the call. Knobs: budget (low=fast/cheap, mid=default, high=exhaustive/token-heavy), max_tokens (default 4096; too low truncates, too high risks output-limit errors on broad questions), fact_types (default ["observation"]), exclude_mental_models (default false). NL here is a QUESTION, not a graph filter — select graph nodes with search_entities/get_entity_graph. Cite the mental-model ext_ids / memory ids (evidence arrays) behind each claim. Invalid AQL returns parser errors.',
      inputSchema: {
        question: z.string().min(1).describe('Plain natural-language question for architxt — or AQL text with #blocks to structure the answer (see aql://grammar resource)'),
        mode: z.enum(['shallow', 'deep']).optional().describe("'shallow' = COST 2, raw stored memories as a markdown results table (no LLM synthesis, seconds — answer in envelope.narratives[0].narrative, other sections empty; source-facts section omitted on the MCP surface). 'deep' = COST 3, full UnifiedEnvelope synthesis (default; 40-90s blocking). Use shallow to check what raw knowledge exists for a gap before committing to a deep synthesis. Result carries section_counts ({narrative, graph, table, diagram}) + sections index so you can see which kinds came back"),
        async: z.boolean().optional().describe('Default false = SYNCHRONOUS: the call blocks 40-90s (deep) / seconds (shallow) and returns the envelope inline. Set true only for clients that cannot block: returns an operation_id immediately, poll with get_operation'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
        budget: z.enum(['low', 'mid', 'high']).optional().describe("Stored-knowledge search depth behind the answer: 'low' = quick, few memories; 'mid' = balanced (default); 'high' = exhaustive, slow and token-heavy — can exceed LLM output limits on broad questions"),
        max_tokens: z.number().int().min(256).max(32768).optional().describe('Max LLM output tokens for the answer (default 4096). Lower = shorter/cheaper answers; higher risks output-limit errors on broad questions'),
        fact_types: z.array(z.string()).optional().describe("Which memory categories to retrieve when synthesizing: 'observation' (raw facts, default), 'world_knowledge', 'mental_model'. Default ['observation']"),
        exclude_mental_models: z.boolean().optional().describe('If true, previously-synthesized mental models are NOT used as context (default false = they are included, giving continuity but possible stale assumptions)'),
      },
    },
    async ({ question, mode, async: wantAsync, server_id, bank_id, budget, max_tokens, fact_types, exclude_mental_models }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const work = runAsk(db, scope.server_id, scope.bank_id, question, { mode, budget, max_tokens, fact_types, exclude_mental_models })
        .then((result) => (result.ok
          ? { success: true, data: { queried_at: result.queried_at, envelope: result.envelope, sections: result.sections, section_counts: result.section_counts, memories: result.memories } }
          : { success: false, error: `AQL error: ${(result.errors ?? []).join('; ')}` }));
      // Default SYNCHRONOUS: await the work so the latency is paid at the call site.
      // async=true keeps the old handle+polling escape hatch for non-blocking clients.
      if (!wantAsync) {
        const result = await work;
        if (!result.success) return errorResult(result.error);
        return {
          content: [{ type: 'text', text: JSON.stringify({
            status: 'completed',
            mode: mode === 'shallow' ? 'shallow' : 'deep',
            server_id: scope.server_id,
            bank_id: scope.bank_id,
            queried_at: result.data.queried_at,
            envelope: result.data.envelope,
            sections: result.data.sections,
            section_counts: result.data.section_counts,
            ...(result.data.memories ? { memories: result.data.memories } : {}),
          }, null, 2) }],
        };
      }
      const handle = startTrackedOperation('ask', scope.server_id, scope.bank_id, work);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ...handle, status: 'running', server_id: scope.server_id, bank_id: scope.bank_id, hint: 'poll get_operation with this operation_id; on completed, result.data.envelope holds the UnifiedEnvelope' }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_operation',
    {
      description: 'COST 0 · local read · ms. Poll an async ask call by operation_id: status running|completed|failed, result payload when completed, error when failed. Safe to poll repeatedly; lookup is by operation_id.',
      inputSchema: {
        operation_id: z.string().min(1).describe('operation_id returned by an async ask call'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ operation_id }) => {
      const found = findByOperationIdFull(db, operation_id);
      if (!found.success) return errorResult(found.error || 'get_operation failed');
      const row = found.data;
      if (!row) return errorResult(`Unknown operation_id: ${operation_id}`);
      return {
        content: [{ type: 'text', text: JSON.stringify({ operation: row }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'list_operations',
    {
      description: 'COST 0 · local read · ms. List recent MCP-originated operations (mcp:ask), newest first, with status — see running/completed async ask calls.',
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional().describe('Max rows (default 10)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ limit, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const listed = listPendingOperations(db, scope.server_id, scope.bank_id, { limit: limit ?? 10, actionPrefix: 'mcp:' });
      if (!listed.success) return errorResult(listed.error || 'list_operations failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ count: listed.data.length, server_id: scope.server_id, bank_id: scope.bank_id, operations: listed.data }, null, 2) }],
      };
    },
  );
}

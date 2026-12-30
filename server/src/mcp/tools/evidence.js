import { z } from 'zod';
import { db } from '../../db/connection.js';
import { errorResult } from '../helpers.js';
import { getMemory, getChunk, resolveMemoryEvidence } from '../../services/hindsight/evidence.js';
import { resolveMcpScope } from '../scope.js';

export function registerEvidenceTools(server) {
  server.registerTool(
    'get_memory',
    {
      description: 'COST 0 · storage GET, no LLM · ms-s. LADDER 5 — fetch ONE raw memory by id (from an evidence array on graph edges, envelopes, or ask results) to the actual fact text. detail=summary (default) = id/type/text/metadata; detail=full adds chunk_id/document_id/source_memory_ids to trace to the source chunk.',
      inputSchema: {
        memory_id: z.string().min(1).describe('Memory id — bare UUID (from an evidence array or query result)'),
        detail: z.enum(['summary', 'full']).optional().describe('summary = id/type/text (default); full = + chunk_id, document_id, source_memory_ids'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ memory_id, detail, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const result = await getMemory(scope.server_id, scope.bank_id, memory_id);
      if (!result.success) {
        return errorResult(result.notFound
          ? `Memory not found: ${memory_id} (it may be a mental-model ext_id — use get_context_artifact with kind=synthesis ids from list_context_artifacts, or resolve_memory_evidence for the full evidence chain)`
          : (result.error || 'get_memory failed'));
      }
      const m = result.memory ?? {};
      const item = detail === 'full'
        ? m
        : { id: m.id, type: m.type, text: m.text, metadata: m.metadata ?? null };
      return {
        content: [{ type: 'text', text: JSON.stringify({ server_id: scope.server_id, bank_id: scope.bank_id, memory: item }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'get_chunk',
    {
      description: 'COST 0 · storage GET, no LLM · ms-s. Fetch ONE source document chunk by id (from get_memory detail=full or resolve_memory_evidence) — the original ingested text a memory was extracted from.',
      inputSchema: {
        chunk_id: z.string().min(1).describe('Chunk id (from get_memory detail=full, or resolve_memory_evidence output)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server) — note: chunks are server-scoped, bank not required'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank; unused by the chunks endpoint but accepted for scope consistency)'),
      },
    },
    async ({ chunk_id, server_id }) => {
      const scope = resolveMcpScope(db, { server_id });
      if (!scope.ok) return errorResult(scope.error);
      const result = await getChunk(scope.server_id, chunk_id);
      if (!result.success) return errorResult(result.error || 'get_chunk failed');
      return {
        content: [{ type: 'text', text: JSON.stringify({ server_id: scope.server_id, chunk: result.chunk }, null, 2) }],
      };
    },
  );

  server.registerTool(
    'resolve_memory_evidence',
    {
      description: 'COST 0 · storage GET, no LLM · ms-s. LADDER 5b — resolve a LIST of memory ids (from evidence arrays on edges, envelopes, or ask results) into source documents/chunks — the grounded path from any claim to raw ingested text (observations expand to source memories, mental-model ids via based_on). BOUND THE OUTPUT: max_memory_ids caps input ids (default 10); include_chunks=false (default) omits chunk text to keep payloads small.',
      inputSchema: {
        memory_ids: z.array(z.string().min(1)).min(1).max(50).describe('Memory ids — bare UUIDs from evidence arrays or query results. Mental-model ext_ids also accepted.'),
        max_memory_ids: z.number().int().min(1).max(50).optional().describe('Cap on ids actually resolved (default 10; extras are reported as truncated)'),
        include_chunks: z.boolean().optional().describe('Include full chunk_text in the rollup (default false = ids/indexes only, much smaller payload)'),
        server_id: z.number().int().optional().describe('Hindsight server id (default: MCP default server)'),
        bank_id: z.string().optional().describe('Bank name (default: MCP default bank)'),
      },
    },
    async ({ memory_ids, max_memory_ids, include_chunks, server_id, bank_id }) => {
      const scope = resolveMcpScope(db, { server_id, bank_id });
      if (!scope.ok) return errorResult(scope.error);
      const cap = max_memory_ids ?? 10;
      const truncated = memory_ids.length > cap ? memory_ids.length - cap : 0;
      const ids = memory_ids.slice(0, cap);
      const result = await resolveMemoryEvidence(scope.server_id, scope.bank_id, ids);
      if (!result.success) return errorResult(result.error || 'resolve_memory_evidence failed');
      const errs = result.errors ?? [];
      if (errs.length > 0 && errs.length >= ids.length) {
        return errorResult(`All ${ids.length} memory id(s) failed to resolve: ${errs.join('; ')}`);
      }
      const rollup = result.rollup ?? {};
      const documents = (rollup.documents ?? []).map((doc) => ({
        ...doc,
        chunks: (doc.chunks ?? []).map((c) => (include_chunks ? c : {
          chunk_id: c.chunk_id,
          chunk_index: c.chunk_index,
          memory_ids: c.memory_ids,
          memory_types: c.memory_types,
          queried_memory_ids: c.queried_memory_ids,
        })),
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({
          server_id: scope.server_id,
          bank_id: scope.bank_id,
          resolved_count: ids.length,
          truncated_count: truncated,
          document_count: rollup.document_count ?? documents.length,
          evidence: result.evidence ?? [],
          documents,
          errors: result.errors ?? [],
        }, null, 2) }],
      };
    },
  );
}

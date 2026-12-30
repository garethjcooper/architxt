import { config } from '../../config.js';
import { generateCompletion } from '../llm/client.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('entities:propose');

/**
 * Build the LLM proposal call over histogram entries.
 * Uncapped: the histogram pre-filter already keeps the input reasonable.
 * Returns { success, table?, error?, code? } where table is raw markdown.
 */
export async function proposeEntityCandidates({ documents, histogram, entityTypes, typeRelations, rootOptions, matched }) {
  const cfg = config.entityCandidates;

  const typeCatalog = entityTypes
    .map((t) => `- ${t.type_name}: ${t.description ?? ''} (id pattern: ${t.id_pattern ?? 'none'})`)
    .join('\n');
  const relations = typeRelations
    .map((r) => `- ${r.from_type} -[${r.edge}]-> ${r.to_type}${r.required ? ' (required)' : ''}`)
    .join('\n');
  const roots = Object.entries(rootOptions)
    .map(([type, ents]) => `- ${type}: ${ents.map((e) => `${e.entity_id} (${e.name})`).join(', ')}`)
    .join('\n');
  const matchedList = matched
    .map((m) => `- ${m.value} -> ${m.matched.entityId} (${m.matched.entityName})`)
    .join('\n') || '(none)';
  const hist = histogram.entries
    .map((e) => `${e.value} | ${e.count} | ${(e.contexts?.[0] ?? '').slice(0, 160).replace(/\|/g, '\\|')}`)
    .join('\n');

  const task = cfg.task_prompt
    .replace('{{DOCUMENTS}}', documents.map((d) => `${d.docId} (${d.docName})`).join(', '))
    .replace('{{TYPE_CATALOG}}', typeCatalog)
    .replace('{{TYPE_RELATIONS}}', relations || '(none)')
    .replace('{{ROOT_OPTIONS}}', roots || '(none)')
    .replace('{{MATCHED}}', matchedList)
    .replace('{{HISTOGRAM}}', hist);

  const messages = [
    { role: 'system', content: cfg.system_prompt },
    { role: 'user', content: task },
  ];

  const result = await generateCompletion(messages, {
    provider: cfg.provider,
    model: cfg.model,
    temperature: cfg.temperature,
    max_tokens: cfg.max_tokens,
  });

  if (!result.success) {
    logger.warn('LLM entity candidate proposal failed', { error: result.error, code: result.code });
    return { success: false, error: result.error || 'LLM request failed', code: result.code };
  }
  const text = result.data?.content ?? result.data?.text ?? '';
  return { success: true, table: text };
}

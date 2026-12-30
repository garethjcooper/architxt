/**
 * Extract Repository Stage
 *
 * I/O stage for repository documents: sends the repo path (doc.source_path)
 * to architxt-repo, which analyzes the repo deterministically (architectural
 * blocks + part↔block relationships + external surface tables) and optionally
 * adds an LLM explanation paragraph.
 *
 * Emits the same artifacts as the standard extract stage:
 *   - document-md: the explanation in markdown, followed by the graph report
 *   - document-images: empty array (repository analysis produces no images)
 *
 * Relationship/entity extraction is intentionally not performed here — the
 * pipeline contract is unchanged from the trace stage.
 */

import { createLogger } from '../../utils/logger.js';
import { analyzeRepository } from '../../services/architxt-repo/client.js';

const logger = createLogger('stage-extract-repository');

/**
 * Render the external-surface block as markdown tables.
 * Only concrete fields are kept — the service never supplies protocol/format/etc.,
 * so those columns were pure noise.
 */
function buildSurfaceMarkdown(surface) {
  if (!surface) return '';
  // architxt-repo returns { routes: string[], consumedHosts: [{target, via, evidencePath}] }
  const routes = Array.isArray(surface.routes) ? surface.routes : (Array.isArray(surface.exposed) ? surface.exposed : null);
  const consumed = Array.isArray(surface.consumedHosts) ? surface.consumedHosts : (Array.isArray(surface.consumed) ? surface.consumed : null);
  if (!routes && !consumed) return '';
  const cell = (v) => (v === null || v === undefined || v === '' ? '-' : String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '-');
  const lines = ['## External Surface', ''];
  if (routes && routes.length) {
    lines.push('**Exposed:**', '');
    lines.push('| Kind | Detail | Component | Confidence |');
    lines.push('|------|--------|-----------|------------|');
    for (const e of routes) {
      if (typeof e === 'string') lines.push(`| route | ${cell(e)} | - | candidate |`);
      else lines.push(`| ${cell(e.kind ?? 'route')} | ${cell(e.detail)} | ${cell(e.component ?? e.part ?? null)} | ${cell(e.confidence ?? 'candidate')} |`);
    }
  }
  if (consumed && consumed.length) {
    if (routes && routes.length) lines.push('');
    lines.push('**Consumed:**', '');
    lines.push('| Target | Via |');
    lines.push('|--------|-----|');
    for (const c of consumed) {
      lines.push(`| ${cell(c.target)} | ${cell(c.via)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Build the document markdown from an architxt-repo result:
 * optional explanation prose + the deterministic Components/Relationships
 * report. The graph itself is rendered by the service as tables.
 */
function buildMarkdown(result) {
  const parts = [];
  // Provenance header: which repo and which commit this diagram describes.
  const repo = result.repo || {};
  const prov = [repo.remoteUri || repo.path, repo.head ? `@ ${repo.head}` : null, repo.commitDate || null]
    .filter(Boolean)
    .join(' · ');
  if (prov) parts.push(`> ${prov}`);
  const explanation = typeof result.explanation === 'string' ? result.explanation : (result.explanation?.text || '');
  if (explanation) parts.push(explanation.trim());
  // gds-era summary report: deterministic Components/Relationships tables
  // compiled from the graph skeleton by the service.
  if (result.structured) parts.push(result.structured.trimEnd());
  if (result.surface) {
    const surfaceMd = buildSurfaceMarkdown(result.surface);
    if (surfaceMd) parts.push(surfaceMd.trimEnd());
  }
  return parts.join('\n\n');
}
async function execute(artifacts, _config, data, services, context) {
  const startTime = Date.now();
  const docId = data.doc_id;

  try {
    if (context?.abortSignal?.aborted) {
      throw new Error('Repository analysis cancelled before request');
    }

    const repoUri = data.doc_processing_options?.repo_uri || data.source_path;
    if (!repoUri || repoUri === 'UPLOADING') {
      throw new Error('Repository document missing repo_uri (doc_processing_options.repo_uri or source_path)');
    }

    const stageOptions = _config?.extract_repository || _config?.architxtRepo || {};
    // Per-document overrides live in doc_processing_options.architxt_repo; blank or
    // absent fields are omitted so architxt-repo env defaults apply.
    const perDoc = data.doc_processing_options?.architxt_repo || {};
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
    const options = {
      ...(num(perDoc.maxFiles) ? { maxFiles: perDoc.maxFiles } : {}),
      ...(typeof perDoc.explain === 'boolean' ? { explain: perDoc.explain } : {}),
    };

    logger.info('Repository analysis starting', { docId, repoUri, serviceUrl: stageOptions.serviceUrl });

    const result = await analyzeRepository(repoUri, options, context?.abortSignal);

    const markdown = buildMarkdown(result);
    const durationMs = Date.now() - startTime;

    logger.info('Repository analysis complete', {
      docId,
      repoUri,
      durationMs,
      markdownLength: markdown.length,
      files: result.stats?.files ?? 0,
      links: result.stats?.imports ?? 0,
    });

    return {
      stageOutput: [
        { name: 'document-md', data: markdown, type: 'string' },
        { name: 'document-images', data: [], type: 'array' },
      ],
      stageMetrics: {
        durationMs,
        repoUri,
        files: result.stats?.files ?? 0,
        links: result.stats?.imports ?? 0,
        markdownLength: markdown.length,
        ...(result.stats?.head ? { repoHead: result.stats.head } : {}),
        ...(result.repo?.commitDate ? { repoCommitDate: result.repo.commitDate } : {}),
        ...(Array.isArray(result.repo?.authors) && result.repo.authors.length ? { repoAuthors: result.repo.authors } : {}),
      },
      stageResult: { success: true },
    };
  } catch (error) {
    logger.error('Repository analysis failed', { docId, error: error.message });
    return {
      stageResult: { success: false, error: `Repository analysis failed: ${error.message}` },
      stageMetrics: { durationMs: Date.now() - startTime, error: error.message },
      stageOutput: [],
    };
  }
}

function validate(config) {
  const errors = [];
  if (!config || typeof config !== 'object') {
    errors.push('config object is required');
  }
  return { valid: errors.length === 0, errors };
}

export { execute, validate, buildMarkdown, buildSurfaceMarkdown };

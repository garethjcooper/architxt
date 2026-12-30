/**
 * Entity histogram service.
 *
 * Builds a deterministic value histogram over the LINES of one or more
 * documents (reusing the trace discovery histogram) and flags which values
 * already exist as an entity name or alias.
 *
 * Pure functions only — DB access stays in the route.
 */
import { buildValueHistogram, tokenizeHeaderForHistogram } from './trace/trace-field-extract.js';
import { findExistingEntityTags } from '@architxt/entity-matcher';
import { getActiveFormat } from '../entity-tag-format.js';

export const DEFAULT_ENTITY_HISTOGRAM_KNOBS = {
  minSupport: 2,
  minSupportPct: 0,
  constantRatio: 0.9,
  maxEntries: -1, // uncapped: entries are sorted by support, the LLM filters
  contextChars: 120,
  minTokenLength: 2,
};

/**
 * Build a lowercase lookup of every known entity value.
 * @param {Array<{id?: number, entity_id?: string, name: string, aliases?: string[]}>} entities
 * @returns {Map<string, {entityId: any, entityName: string, via: 'name'|'alias'}>}
 */
export function buildEntityValueIndex(entities) {
  const index = new Map();
  for (const e of entities || []) {
    const entry = { entityId: e.entity_id ?? e.id, entityName: e.name, via: 'name' };
    const name = String(e.name ?? '').trim();
    if (name) index.set(name.toLowerCase(), entry);
    for (const a of e.aliases || []) {
      const alias = String(a ?? '').trim();
      if (alias && !index.has(alias.toLowerCase())) {
        index.set(alias.toLowerCase(), { ...entry, via: 'alias' });
      }
    }
  }
  return index;
}

/**
 * Replace every entity-tag span in a document's content with an equal-length
 * run of spaces, so histogram tokens overlapping the tag (e.g. the inner
 * "(a-com:COM-273)" of "[[Granite (a-com:COM-270)]]") are destroyed rather
 * than surfaced as standalone values. Line numbers and offsets are preserved.
 * @param {string} content
 * @returns {string}
 */
export function maskEntityTagSpans(content) {
  if (!content) return content;
  const format = getActiveFormat();
  const matcherFormat = {
    key: format.key,
    regexSource: format.regex.source,
    regexFlags: format.regex.flags,
    presentInIndicator: '[[',
  };
  const chars = content.split('');
  for (const tag of findExistingEntityTags(matcherFormat, content)) {
    for (let i = tag.start; i < tag.end && i < chars.length; i++) chars[i] = ' ';
  }
  return chars.join('');
}

/**
 * @param {Array<{docId: number, docName?: string, content: string}>} documents
 * @param {Array} entities - detection-shaped entities {id, entity_id, name, aliases}
 * @param {Object} knobs - optional overrides over DEFAULT_ENTITY_HISTOGRAM_KNOBS
 * @param {boolean} [maskTags=false] - mask entity-tag spans before tokenizing so
 *   values found only inside tags are not reported
 */
export function buildEntityHistogram(documents, entities, knobs = {}, maskTags = false) {
  const effective = { ...DEFAULT_ENTITY_HISTOGRAM_KNOBS, ...knobs };
  // One "row" per non-empty line across all input documents.
  const rows = [];
  const valueDocs = new Map(); // token value -> Set(docId)
  for (const doc of documents || []) {
    const content = maskTags ? maskEntityTagSpans(doc.content ?? '') : (doc.content ?? '');
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      rows.push({ raw: line });
      for (const t of tokenizeHeaderForHistogram(line, effective.minTokenLength)) {
        let v = valueDocs.get(t);
        if (!v) { v = new Set(); valueDocs.set(t, v); }
        v.add(doc.docId);
      }
    }
  }

  const histogram = buildValueHistogram(rows, effective);
  const index = buildEntityValueIndex(entities);
  const entries = histogram.entries.map((e) => {
    const match = index.get(e.value.toLowerCase());
    const docs = valueDocs.get(e.value);
    return {
      ...e,
      documents: docs ? [...docs] : [],
      matched: match ? { entityId: match.entityId, entityName: match.entityName, via: match.via } : null,
    };
  });

  return {
    ...histogram,
    entries,
    documents: (documents || []).map((d) => ({ id: d.docId, name: d.docName })),
  };
}

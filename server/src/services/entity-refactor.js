/**
 * Entity Refactor — pure content-rewrite helpers.
 *
 * These functions operate on document content strings only (no DB).
 * All tag rewriting goes through the active EntityTagFormat so v1/v2/v3
 * legacy tags are parsed format-agnostically and re-emitted in the active
 * format. Splicing is done back-to-front so offsets stay valid.
 *
 * DB-touching orchestration (impact analysis, doc save, catalog updates)
 * lives in a later module; everything here is unit-testable.
 */

import { createHash } from 'node:crypto';
import { getActiveFormat } from '../entity-tag-format.js';
import { findExistingEntityTags } from '../utils/entity-matcher.js';
import { stmt } from '../cache.js';

function buildTagString(matchedText, entityId, entityType) {
  return getActiveFormat().build({ matchedText, entityId, entityType });
}

/**
 * Splice replacements for tags whose parsed entity id is in `ids`.
 * Replacement fn receives the tag object and returns the new raw string
 * ('' to delete the whole tag keeping nothing, or buildTagString(...) to
 * rewrite). Tags not matching any id are left untouched. Works back-to-front.
 *
 * @param {string} content
 * @param {Set<string>} ids
 * @param {(tag: object) => string} replaceFn
 * @returns {{content: string, changed: number}}
 */
function spliceTagsById(content, ids, replaceFn) {
  const idMatcher = (tagId) => {
    if (!tagId) return false;
    // v3 tags parse "type:id" down to the bare id, so match qualified keys
    // ('type:id') against both the full candidate and its bare id part.
    if (ids.has(tagId)) return true;
    for (const id of ids) {
      if (id.includes(':') && id.slice(id.indexOf(':') + 1) === tagId) return true;
    }
    return false;
  };
  const tags = findExistingEntityTags(content);
  const hits = tags.filter((t) => t.id && idMatcher(t.id));
  // Splice back-to-front on ORIGINAL offsets. Re-scan the result so tags
  // shifted by earlier replacements are still found at their new offsets.
  let result = content;
  let changed = 0;
  let pass = 0;
  while (pass < hits.length + 1) {
    const currentHits = findExistingEntityTags(result).filter((t) => t.id && idMatcher(t.id));
    if (currentHits.length === 0) break;
    pass++;
    for (let i = currentHits.length - 1; i >= 0; i--) {
      const tag = currentHits[i];
      result = result.slice(0, tag.start) + replaceFn(tag) + result.slice(tag.end);
      changed++;
    }
  }
  return { content: result, changed };
}

/**
 * Remove the entity tag wrapper from every tag pointing at `entityId`,
 * keeping the matched plain text (same semantics as stripEntityTags).
 *
 * @param {string} content
 * @param {string} entityId
 * @returns {{content: string, removed: number}}
 */
export function stripEntityTagsById(content, entityId) {
  const { content: out, changed } = spliceTagsById(content, new Set([entityId]), (tag) => tag.text);
  return { content: out, removed: changed };
}

/**
 * Remove tags for any of several source entities (multi-entity collapse).
 *
 * @param {string} content
 * @param {string[]} sourceIds
 * @returns {{content: string, removed: number}}
 */
export function stripEntityTagsByIds(content, sourceIds) {
  const { content: out, changed } = spliceTagsById(content, new Set(sourceIds), (tag) => tag.text);
  return { content: out, removed: changed };
}

/**
 * Rewrite every tag pointing at any source id to point at the replacement
 * entity, preserving the original matched text.
 *
 * @param {string} content
 * @param {string[]} sourceIds
 * @param {{entity_id: string, type_name?: string}} target
 * @returns {{content: string, replaced: number}}
 */
export function replaceEntityTagsByIds(content, sourceIds, target) {
  const { content: out, changed } = spliceTagsById(content, new Set(sourceIds), (tag) =>
    buildTagString(tag.text, target.entity_id, target.type_name));
  return { content: out, replaced: changed };
}

/**
 * In-situ identity refactor: change the type:id inside tags pointing at
 * `fromId` without touching the matched text. Used when an entity's
 * entity_id or type has changed.
 *
 * @param {string} content
 * @param {string} fromId
 * @param {{entityId: string, entityType?: string}} to
 * @returns {{content: string, rewritten: number}}
 */
export function rewriteEntityIdInTags(content, fromId, to) {
  const { content: out, changed } = spliceTagsById(content, new Set([fromId]), (tag) =>
    buildTagString(tag.text, to.entityId, to.entityType));
  return { content: out, rewritten: changed };
}

/**
 * Validate content after a rewrite: no unbalanced tag markers and every
 * parsed tag must pass the matcher's well-formedness check.
 *
 * @param {string} content
 * @returns {{ok: boolean, problems: string[]}}
 */
export function validateEntityTagContent(content) {
  const problems = [];
  const openCount = (content.match(/\[\[/g) || []).length;
  const closeCount = (content.match(/\]\]/g) || []).length;
  // Closing markers may exceed opening ones legitimately: prose or route paths
  // like /api/[bankId]/x contain "]]"-adjacent text, and entity aliases can
  // surface literal "[[...]]" pairs in content that was never tag-scanned.
  // Only *missing* closers (open > close) indicate our rewrite broke a tag.
  if (openCount > closeCount) {
    problems.push(`unbalanced markers: ${openCount} "[[" vs ${closeCount} "]]"`);
  }

  for (const tag of findExistingEntityTags(content)) {
    if (!tag.isValid) {
      problems.push(`malformed tag at [${tag.start},${tag.end}): ${content.slice(tag.start, tag.end).slice(0, 80)}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Coverage check for replace: which of the source entity's matched texts
 * in the content are also matched by the replacement entity's name/aliases.
 * Not required to be 100% — callers warn when coverage < 1.
 *
 * @param {string} content
 * @param {string[]} sourceIds
 * @param {{name: string, aliases?: string[]}} target
 * @returns {{total: number, covered: number, uncovered: string[]}}
 */
export function checkReplacementCoverage(content, sourceIds, target) {

  const tags = findExistingEntityTags(content).filter((t) => t.id && sourceIds.includes(t.id));
  const targetTerms = [target.name, ...(target.aliases || [])]
    .filter(Boolean)
    .map((s) => s.toLowerCase());
  const uncovered = [];
  let covered = 0;
  for (const tag of tags) {
    const text = tag.text.toLowerCase();
    if (targetTerms.some((term) => text === term || term.includes(text) || text.includes(term))) {
      covered++;
    } else {
      uncovered.push(tag.text);
    }
  }
  return { total: tags.length, covered, uncovered };
}

// ─────────────────────────────────────────────────────────────
// DB orchestration layer
// ─────────────────────────────────────────────────────────────

function getEntityRowByEntityId(db, entityId) {
  return stmt(db, `
    SELECT e.ent_id, e.ent_entity_id, e.ent_name, e.ent_aliases, e.ent_type_id, t.et_type_name
    FROM entities e JOIN entity_types t ON e.ent_type_id = t.et_id
    WHERE e.ent_entity_id = ?
  `).get(entityId);
}

function listMentalModelRefs(db, entDbId) {
  const rows = stmt(db, `
    SELECT m.mm_id, m.mm_name AS mm_title, m.mm_derivation_scope
    FROM mental_model_entities mme JOIN mental_models m ON mme.mm_id = m.mm_id
    WHERE mme.ent_id = ?
  `).all(entDbId);
  return rows;
}

function listRelationRefs(db, entDbId) {
  const incoming = stmt(db, `
    SELECT er.erel_id AS er_id, er.erel_from_ent_id, e2.ent_entity_id AS other_id, e2.ent_name AS other_name
    FROM entity_relations er JOIN entities e2 ON er.erel_from_ent_id = e2.ent_id
    WHERE er.erel_to_ent_id = ?
  `).all(entDbId);
  const outgoing = stmt(db, `
    SELECT er.erel_id AS er_id, er.erel_to_ent_id, e2.ent_entity_id AS other_id, e2.ent_name AS other_name
    FROM entity_relations er JOIN entities e2 ON er.erel_to_ent_id = e2.ent_id
    WHERE er.erel_from_ent_id = ?
  `).all(entDbId);
  return { incoming, outgoing };
}

/**
 * Read-only impact analysis for one or more source entities.
 * Aggregates document tag counts (via content scan, not just junction rows),
 * mental-model refs and relation refs.
 *
 * @param {Object} db
 * @param {string[]} sourceEntityIds  canonical ent_entity_id values
 * @returns {{sources: Array, documents: Array, mentalModels: Array, relations: {incoming: Array, outgoing: Array}, totals: {docCount: number, tagCount: number}}}
 */
export function getEntityRefactorImpact(db, sourceEntityIds) {
  const idSet = new Set(sourceEntityIds);
  const sources = [];
  for (const id of sourceEntityIds) {
    const row = getEntityRowByEntityId(db, id);
    sources.push(row
      ? { entity_id: row.ent_entity_id, name: row.ent_name, aliases: JSON.parse(row.ent_aliases || '[]'), type_name: row.et_type_name, ent_id: row.ent_id }
      : { entity_id: id, name: null, missing: true });
  }

  // Documents containing tags for these entities (content scan over docs that
  // have any entity tag, plus junction-table doc ids for completeness).
  const docRows = stmt(db, `
    SELECT d.doc_id, d.doc_ext_id, d.doc_filename, d.doc_content
    FROM documents d
    WHERE d.doc_content LIKE '%[[%(%]]%'
  `).all();

  const documents = [];
  let tagCount = 0;
  for (const d of docRows) {
    const tags = findExistingEntityTags(d.doc_content || '').filter((t) => t.id && idSet.has(t.id));
    if (tags.length > 0) {
      tagCount += tags.length;
      documents.push({
        doc_id: d.doc_id,
        ext_id: d.doc_ext_id,
        filename: d.doc_filename,
        tagCount: tags.length,
        matchedTexts: [...new Set(tags.map((t) => t.text))],
        matchedEntityIds: [...new Set(tags.map((t) => String(t.id)))],
      });
    }
  }

  const mentalModels = [];
  const relations = { incoming: [], outgoing: [] };
  for (const s of sources) {
    if (!s.ent_id) continue;
    for (const m of listMentalModelRefs(db, s.ent_id)) mentalModels.push({ ...m, source_entity_id: s.entity_id });
    const rel = listRelationRefs(db, s.ent_id);
    relations.incoming.push(...rel.incoming.map((r) => ({ ...r, source_entity_id: s.entity_id })));
    relations.outgoing.push(...rel.outgoing.map((r) => ({ ...r, source_entity_id: s.entity_id })));
  }

  return {
    sources,
    documents,
    mentalModels,
    relations,
    totals: { docCount: documents.length, tagCount, mentalModelCount: mentalModels.length, relationCount: relations.incoming.length + relations.outgoing.length },
    affected: buildAffectedRows(documents, mentalModels, relations),
  };
}

/**
 * Flatten all impacted items into one typed list for table display.
 * kind: 'document' | 'model' | 'relation'
 */
function buildAffectedRows(documents, mentalModels, relations) {
  const rows = [];
  for (const d of documents) {
    rows.push({
      kind: 'document',
      id: d.doc_id,
      label: d.filename || d.ext_id || `doc ${d.doc_id}`,
      detail: `${d.tagCount} tag(s)`,
      refs: d.matchedTexts.slice(0, 6).join(', ') + (d.matchedTexts.length > 6 ? ` +${d.matchedTexts.length - 6} more` : ''),
      source: d.matchedEntityIds.join(', '),
      sourceIds: d.matchedEntityIds,
    });
  }
  for (const m of mentalModels) {
    rows.push({
      kind: 'model',
      id: m.mm_id,
      label: m.mm_title || `model ${m.mm_id}`,
      detail: m.mm_derivation_scope || '',
      refs: m.source_entity_id,
      source: m.source_entity_id,
      sourceIds: [m.source_entity_id],
    });
  }
  for (const r of relations.incoming) {
    rows.push({
      kind: 'relation',
      id: r.er_id,
      key: `relation-in-${r.er_id}-${r.source_entity_id}`,
      label: `${r.other_name || r.other_id} ← ${r.source_entity_id}`,
      detail: 'incoming edge',
      refs: r.source_entity_id,
      source: r.source_entity_id,
      sourceIds: [r.source_entity_id],
    });
  }
  for (const r of relations.outgoing) {
    rows.push({
      kind: 'relation',
      id: r.er_id,
      key: `relation-out-${r.er_id}-${r.source_entity_id}`,
      label: `${r.source_entity_id} → ${r.other_name || r.other_id}`,
      detail: 'outgoing edge',
      refs: r.source_entity_id,
      source: r.source_entity_id,
      sourceIds: [r.source_entity_id],
    });
  }
  return rows;
}

/**
 * Persist rewritten content for one document: recompute hash, update FTS.
 * Mirrors PUT /documents/:id content path.
 *
 * @returns {boolean} whether the row changed
 */
function saveDocContent(db, docId, content) {
  const hash = createHash('sha256').update(content || '').digest('hex');
  const result = stmt(db, `
    UPDATE documents SET doc_content = ?, doc_content_hash = ?, doc_updated_at = CURRENT_TIMESTAMP
    WHERE doc_id = ?
  `).run(content, hash, docId);
  return result.changes > 0;
}

/**
 * Apply a content rewrite to every document containing tags for the source
 * ids. Validates the rewritten content; on validation failure the document
 * is skipped and reported (never saved malformed).
 *
 * @param {Object} db
 * @param {string[]} sourceIds
 * @param {(content: string) => {content: string, changed: number}} rewriteFn
 * @returns {{updated: Array<{doc_id: number, changed: number}>, failed: Array<{doc_id: number, problems: string[]}>}}
 */
export function applyRewriteToTaggedDocs(db, sourceIds, rewriteFn) {
  const idSet = new Set(sourceIds);
  const docRows = stmt(db, `
    SELECT doc_id, doc_content FROM documents d WHERE d.doc_content LIKE '%[[%(%]]%'
  `).all();
  const updated = [];
  const failed = [];
  for (const d of docRows) {
    const tags = findExistingEntityTags(d.doc_content || '').filter((t) => t.id && idSet.has(t.id));
    if (tags.length === 0) continue;
    const matchedIds = [...new Set(tags.map((t) => t.id))];
    const entityCounts = {};
    for (const t of tags) entityCounts[t.id] = (entityCounts[t.id] || 0) + 1;
    const { content: out, changed } = rewriteFn(d.doc_content);
    if (changed === 0) continue;
    const validation = validateEntityTagContent(out);
    if (!validation.ok) {
      failed.push({ doc_id: d.doc_id, problems: validation.problems });
      continue;
    }
    saveDocContent(db, d.doc_id, out);
    updated.push({ doc_id: d.doc_id, changed, entityIds: matchedIds, entityCounts });
  }
  return { updated, failed };
}

/**
 * Remove source entities from all documents: strip the tag wrapper (keep the
 * matched text), validate, save, then delete junction rows.
 *
 * @param {Object} db
 * @param {string[]} sourceIds
 * @param {{deleteEntities?: boolean}} [options]
 */
export function removeEntitiesFromDocuments(db, sourceIds, options = {}) {
  const { updated, failed } = applyRewriteToTaggedDocs(db, sourceIds,
    (content) => stripEntityTagsByIds(content, sourceIds));

  let junctionRemoved = 0;
  for (const id of sourceIds) {
    const row = getEntityRowByEntityId(db, id);
    if (!row) continue;
    const tagRow = stmt(db, 'SELECT tag_id FROM tags WHERE tag_name = ?').get(row.ent_entity_id);
    if (tagRow) {
      const res = stmt(db, 'DELETE FROM document_tags WHERE tag_id = ?').run(tagRow.tag_id);
      junctionRemoved += res.changes;
    }
  }

  let deleted = [];
  if (options.deleteEntities) {
    for (const id of sourceIds) {
      const row = getEntityRowByEntityId(db, id);
      if (!row) continue;
      stmt(db, 'DELETE FROM entities WHERE ent_id = ?').run(row.ent_id);
      deleted.push(id);
    }
  }

  return { updated, failed, junctionRemoved, deletedEntities: deleted };
}

/**
 * Replace source entities with a target entity in all documents: rewrite tag
 * id/type in place, swap junction rows, and report coverage warnings.
 *
 * @param {Object} db
 * @param {string[]} sourceIds
 * @param {string} targetEntityId
 */
export function replaceEntities(db, sourceIds, targetEntityId, options = {}) {
  const target = getEntityRowByEntityId(db, targetEntityId);
  if (!target) {
    return { error: `Target entity ${targetEntityId} not found`, code: 'NOT_FOUND' };
  }
  const targetInfo = { entity_id: target.ent_entity_id, type_name: target.et_type_name, name: target.ent_name, aliases: JSON.parse(target.ent_aliases || '[]') };

  // Coverage warnings across all affected docs (before rewrite)
  const idSet = new Set(sourceIds);
  const docRows = stmt(db, `SELECT doc_id, doc_content FROM documents d WHERE d.doc_content LIKE '%[[%(%]]%'`).all();
  const coverageWarnings = [];
  // Distinct matched texts of the SOURCE entities, to harvest as target aliases
  const harvestedByEntity = new Map(); // sourceId -> Set of texts
  for (const id of sourceIds) {
    const row = getEntityRowByEntityId(db, id);
    if (!row) continue;
    const texts = new Set();
    if (row.ent_name) texts.add(row.ent_name);
    for (const a of JSON.parse(row.ent_aliases || '[]')) if (a) texts.add(a);
    harvestedByEntity.set(id, texts);
  }
  for (const d of docRows) {
    const tags = findExistingEntityTags(d.doc_content || '').filter((t) => t.id && idSet.has(t.id));
    if (tags.length === 0) continue;
    for (const t of tags) {
      if (!harvestedByEntity.has(t.id)) harvestedByEntity.set(t.id, new Set());
      harvestedByEntity.get(t.id).add(t.text);
    }
    const cov = checkReplacementCoverage(d.doc_content, sourceIds, targetInfo);
    if (cov.total > 0 && cov.covered < cov.total) {
      coverageWarnings.push({ doc_id: d.doc_id, total: cov.total, covered: cov.covered, uncovered: cov.uncovered });
    }
  }

  // Optionally persist harvested source texts as target aliases so future
  // scans re-detect them (repeatable). Deduped against name/entity_id/aliases.
  let harvestedAliases = [];
  if (options.harvestAliases) {
    const existing = new Set([targetInfo.name, targetInfo.entity_id, ...targetInfo.aliases].filter(Boolean).map((s) => String(s).toLowerCase()));
    for (const texts of harvestedByEntity.values()) {
      for (const text of texts) {
        const k = String(text).toLowerCase();
        if (existing.has(k)) continue;
        existing.add(k);
        harvestedAliases.push(text);
      }
    }
    harvestedAliases = [...new Set(harvestedAliases)];
    if (harvestedAliases.length > 0) {
      const newAliases = [...targetInfo.aliases, ...harvestedAliases];
      stmt(db, 'UPDATE entities SET ent_aliases = ? WHERE ent_id = ?').run(JSON.stringify(newAliases), target.ent_id);
      targetInfo.aliases = newAliases;
    }
  }

  const { updated, failed } = applyRewriteToTaggedDocs(db, sourceIds,
    (content) => replaceEntityTagsByIds(content, sourceIds, { entity_id: target.ent_entity_id, type_name: target.et_type_name }));

  // Swap junction rows: remove source tags, add target tag where it was present
  const targetTag = stmt(db, 'SELECT tag_id FROM tags WHERE tag_name = ?').get(target.ent_entity_id);
  let junctionRemoved = 0;
  let junctionAdded = 0;
  for (const id of sourceIds) {
    const row = getEntityRowByEntityId(db, id);
    if (!row) continue;
    const tagRow = stmt(db, 'SELECT tag_id FROM tags WHERE tag_name = ?').get(row.ent_entity_id);
    if (!tagRow) continue;
    const docIds = stmt(db, 'SELECT doc_id FROM document_tags WHERE tag_id = ?').all(tagRow.tag_id).map((r) => r.doc_id);
    const res = stmt(db, 'DELETE FROM document_tags WHERE tag_id = ?').run(tagRow.tag_id);
    junctionRemoved += res.changes;
    if (targetTag) {
      for (const docId of docIds) {
        const ins = stmt(db, 'INSERT OR IGNORE INTO document_tags (doc_id, tag_id) VALUES (?, ?)').run(docId, targetTag.tag_id);
        junctionAdded += ins.changes;
      }
    }
  }

  return { updated, failed, coverageWarnings, junctionRemoved, junctionAdded, harvestedAliases, target: { entity_id: target.ent_entity_id, name: target.ent_name, type_name: target.et_type_name } };
}

/**
 * In-situ identity refactor: rewrite type:id inside tags after the catalog
 * row's entity_id/type changed.
 *
 * @param {Object} db
 * @param {string} fromEntityId  old ent_entity_id still present in content
 * @param {{entityId: string, entityType?: string}} to
 */
export function refactorEntityIdentityInDocs(db, fromEntityId, to) {
  return applyRewriteToTaggedDocs(db, [fromEntityId],
    (content) => rewriteEntityIdInTags(content, fromEntityId, to));
}

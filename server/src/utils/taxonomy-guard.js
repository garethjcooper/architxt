/**
 * Server-side guard for taxonomy tag consistency.
 *
 * Documents (mode 'document'): a document carries exactly one taxonomy root
 * (MODEL/REFERENCE/CHANGE) XOR children of that root — never both. A root tag
 * means "the whole root" (coarse scope); child tags alone mean the specific
 * children (fine grain). Multiple children of the same root may be combined.
 * Scope tags are user-defined and unrestricted.
 *
 * Mental models (mode 'model'): any mixture of taxonomy children and scope
 * tags is allowed, but taxonomy ROOT tags (MODEL/REFERENCE/CHANGE) are never
 * allowed — mirroring documents, which carry only children. Scope tags may
 * themselves have parents (ARCHITXT-SCOPE-* tree) and must not be orphans.
 *
 * Used by the batch tag-update routes so an entity can never end up with an
 * inconsistent tag set.
 */

const ROOT_NAMES = new Set(['ARCHITXT-MODEL', 'ARCHITXT-REFERENCE', 'ARCHITXT-CHANGE']);

const nameOf = (t) => t.tag_name || t.name;
const parentOf = (t) => t.tag_parent_name || t.parent_name;
const isTaxonomy = (t) => t.kind === 'taxonomy' || t.tag_kind === 'taxonomy';

/**
 * Enforce root/child mutual exclusion on a would-be taxonomy tag set.
 * Returns null when valid, otherwise a human-readable violation.
 * `allowMultipleRoots` (model mode): several roots may coexist and children
 * of different roots may mix; each root is still exclusive with its own
 * children. Document mode is stricter: one root max, children single-root.
 */
function validateMutualExclusion(tax, allowMultipleRoots) {
  const roots = tax.filter((t) => ROOT_NAMES.has(nameOf(t)));
  const children = tax.filter((t) => !ROOT_NAMES.has(nameOf(t)));
  const rootNames = new Set(roots.map(nameOf));

  // A root present means none of its children may be present.
  for (const rootName of rootNames) {
    const ownChildren = children.filter((c) => parentOf(c) === rootName);
    if (ownChildren.length > 0) {
      return `Taxonomy root ${rootName} cannot be combined with its children: ${ownChildren.map(nameOf).join(', ')}`;
    }
  }

  if (!allowMultipleRoots) {
    if (roots.length > 1) {
      return `Conflicting taxonomy roots: ${roots.map(nameOf).join(', ')}`;
    }
    if (roots.length === 1) {
      const rootName = nameOf(roots[0]);
      const bad = children.filter((c) => parentOf(c) !== rootName);
      if (bad.length > 0) {
        return `Taxonomy children from another root: ${bad.map(nameOf).join(', ')}`;
      }
      return null;
    }
    // No root: children are fine, but they must all belong to a single root.
    const childRoots = new Set(children.map(parentOf));
    if (childRoots.size > 1) {
      return `Taxonomy children from multiple roots: ${[...childRoots].join(', ')}`;
    }
  }
  return null;
}

/**
 * Validate a would-be set of tag rows (as returned by the tags table) for one
 * document. `rows` should include every tag that would be attached after the
 * change. Returns null when valid, otherwise a human-readable violation.
 */
export function validateDocumentTaxonomy(tagRows) {
  const tax = (tagRows || []).filter(isTaxonomy);
  return validateMutualExclusion(tax, false);
}

/**
 * Mental-model rule: taxonomy root tags are never allowed (same as documents
 * carrying only children); taxonomy children of any root may mix freely, as
 * may scope tags — but a scoped tag must not be an orphan (parent required).
 * Returns null when consistent, otherwise a human-readable violation.
 */
export function validateModelTagTree(tagRows) {
  const rows = tagRows || [];
  const roots = rows.filter((t) => isTaxonomy(t) && ROOT_NAMES.has(nameOf(t)));
  if (roots.length > 0) {
    return `Taxonomy root tags are not allowed on mental models (use their children): ${roots.map(nameOf).join(', ')}`;
  }
  // Scope tags may themselves have parents (ARCHITXT-SCOPE-* tree) — keep the
  // generic orphan check for non-taxonomy rows only.
  const names = new Set(rows.map(nameOf));
  const orphans = rows.filter((t) => {
    if (isTaxonomy(t)) return false;
    const p = parentOf(t);
    return p && !names.has(p);
  });
  if (orphans.length > 0) {
    return `Tags without their parent tag: ${orphans.map(nameOf).join(', ')}`;
  }
  return null;
}

/**
 * Load all tags by id (one query), returning a Map id -> row with tag_*
 * column names plus parent name.
 */
export function loadTagsByIds(db, stmt, ids) {
  const map = new Map();
  if (!ids.length) return map;
  const rows = stmt(
    db,
    `SELECT t.*, p.tag_name AS tag_parent_name
     FROM tags t LEFT JOIN tags p ON p.tag_id = t.tag_parent_id
     WHERE t.tag_id IN (${ids.map(() => '?').join(',')})`
  ).all(...ids);
  for (const r of rows) map.set(r.tag_id, r);
  return map;
}

/**
 * Compute the resulting tag rows for an entity after applying add/remove,
 * and validate them. Returns { error } on violation.
 * `getDocTags(id)` must return the entity's current tag rows.
 * `mode` is 'document' (single-root taxonomy, root XOR children) or
 * 'model' (taxonomy children only — roots rejected — plus any scope/plain
 * tags, with no orphaned scoped tags).
 */
export function validateTagChangeForDocument(db, stmt, getDocTags, docId, tagsToAdd, tagsToRemove, mode = 'document') {
  const current = getDocTags(docId);
  const addSet = new Set(tagsToAdd);
  const removeSet = new Set(tagsToRemove);
  const remaining = current.filter((t) => !removeSet.has(t.tag_id));
  const allIds = new Set([...remaining.map((t) => t.tag_id), ...addSet]);
  const byId = loadTagsByIds(db, stmt, [...allIds]);
  const rows = [...allIds].map((id) => byId.get(id)).filter(Boolean);
  const violation = mode === 'model' ? validateModelTagTree(rows) : validateDocumentTaxonomy(rows);
  return violation ? { error: violation } : { ok: true };
}

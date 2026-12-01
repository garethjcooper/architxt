import { createHash } from 'crypto';

/**
 * Stable section addressing for MCP ask results.
 *
 * Every narrative/table/diagram section (and the graph as a whole) gets a
 * deterministic id `<kind><index>-<hash8>` where hash8 is the first 8 hex
 * chars of sha256 over the canonical JSON of the section payload. The
 * `evidence` array is deliberately EXCLUDED from the hash: it pins the
 * content, while evidence is caller-curated citation metadata (e.g. for
 * shallow results the caller picks the memories it actually used). The
 * server still validates that evidence entries are well-formed ids.
 */

const KIND_PREFIX = { narrative: 'n', table: 't', diagram: 'd', graph: 'g' };
const ID_RE = /^([ntdg])(\d+)-([a-f0-9]{8})$/;

/** Strip the evidence field before hashing (caller-curated, not content). */
function hashablePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const { evidence: _evidence, ...rest } = payload;
  return rest;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sectionHash(payload) {
  return createHash('sha256').update(canonicalJson(hashablePayload(payload ?? {}))).digest('hex').slice(0, 8);
}

export function makeSectionId(kind, index, payload) {
  return `${KIND_PREFIX[kind] ?? 'x'}${index}-${sectionHash(payload)}`;
}

/**
 * Stamp deterministic ids onto every section of an envelope and return a
 * flat index alongside. Existing ids are preserved when already present.
 */
export function indexEnvelopeSections(envelope) {
  const sections = [];
  const stamp = (kind, list, nameOf) => (list ?? []).map((item, i) => {
    const { id, ...rest } = item ?? {};
    const sid = typeof id === 'string' && id ? id : makeSectionId(kind, i, rest);
    sections.push({ id: sid, kind, index: i, name: nameOf(item) });
    return { ...rest, id: sid };
  });

  const narratives = stamp('narrative', envelope.narratives, (n) => n?.narrative_name ?? '');
  const tables = stamp('table', envelope.tables, (t) => t?.name ?? '');
  const diagrams = stamp('diagram', envelope.diagrams, (d) => d?.name ?? '');

  const graphPayload = envelope.graph ?? { nodes: [], edges: [] };
  const graphId = makeSectionId('graph', 0, graphPayload);
  sections.push({ id: graphId, kind: 'graph', index: 0, name: graphPayload.name ?? '' });

  return {
    envelope: { ...envelope, narratives, tables, diagrams, graph: { ...graphPayload, id: graphId } },
    sections,
  };
}

/**
 * Count sections per kind: { narrative, graph, table, diagram }. Graph is
 * always exactly 0 or 1. Callers read this to see at a glance which kinds an
 * ask result contains without scanning the sections index.
 */
export function countSections(sections) {
  const counts = { narrative: 0, graph: 0, table: 0, diagram: 0 };
  for (const s of sections ?? []) {
    if (s && Object.prototype.hasOwnProperty.call(counts, s.kind)) counts[s.kind] += 1;
  }
  return counts;
}

/**
 * Verify a section id against a payload: the kind prefix must match and the
 * hash suffix must equal the hash of the payload (with any `id` field removed).
 * Returns { ok, reason? }.
 */
export function verifySectionId(id, kind, payload) {
  const m = typeof id === 'string' ? id.match(ID_RE) : null;
  if (!m) return { ok: false, reason: `malformed section id: ${String(id)}` };
  const [, refKind, , refHash] = m;
  if (KIND_PREFIX[kind] !== refKind) return { ok: false, reason: `section id kind '${refKind}' does not match '${kind}'` };
  const { id: _ignored, ...rest } = payload ?? {};
  const hash = sectionHash(rest);
  if (hash !== refHash) return { ok: false, reason: `hash mismatch for ${id}: expected ${refHash}, payload hashes to ${hash}` };
  // evidence is caller-curated and excluded from the hash; only check shape.
  const ev = payload?.evidence;
  if (ev !== undefined && (!Array.isArray(ev) || ev.some((x) => typeof x !== 'string' || !x.trim()))) {
    return { ok: false, reason: `evidence must be an array of non-empty strings` };
  }
  return { ok: true };
}

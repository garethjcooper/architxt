/**
 * Shared document-divergence helpers for the Hindsight sync.
 *
 * Used by both the list diff / compare endpoints (routes/hindsight.js) and
 * the push decision (services/hindsight/push.js), so "what counts as a
 * difference" is defined in exactly one place.
 *
 * Context is compared as the USER context only: the system document-type
 * context (system-trace / system-repository) is derived from doc_source_type
 * and prepended at push time, so the Hindsight bank stores the combined string.
 * We strip the system preamble off the Hindsight side before comparing — the
 * system part is identical by construction and must never flag a divergence
 * (this also heals docs pushed before the prepend existed).
 */
import { stripSystemContextPreamble } from '../trace/system-context.js';

export function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!bKeys.includes(key)) return false;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function isAbsent(value) {
  if (value == null) return true;
  if (value === '') return true;
  if (Array.isArray(value) && value.length === 0) return true;
  if (typeof value === 'object' && Object.keys(value).length === 0) return true;
  return false;
}

export function parseTimestamp(ts) {
  if (!ts || ts === '') return new Date(0);
  const hasTz = /[Zz]|[+-]\d{2}:?\d{2}$/.test(ts);
  const normalised = hasTz ? ts : ts + 'Z';
  return new Date(normalised);
}

/**
 * ISO-8601 date/timestamp regex — detects date-like metadata values so they
 * can be compared by instant, not by string serialization (architxt stores
 * `2025-05-03T12:00:00+00:00`, Hindsight stores `2025-05-03T12:00:00.000Z`).
 */
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?([Zz]|[+-]\d{2}:?\d{2})?$/;

/**
 * Normalize a metadata value for comparison. List-based values
 * (architxt-entities, architxt-author, ...) are comma-joined strings whose
 * item order may differ between sides — sort the items. ISO-8601 timestamps
 * are normalized to their UTC instant. Scalar values pass through unchanged.
 */
export function normalizeMetaValue(value) {
  if (typeof value !== 'string') return value;
  if (ISO_TS_RE.test(value)) {
    const t = parseTimestamp(value).getTime();
    return Number.isNaN(t) ? value : `ts:${t}`;
  }
  if (!value.includes(',')) return value;
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .sort()
    .join(', ');
}

/** Normalize a metadata key->value object (drops null/undefined values). */
export function normalizeMetaObj(metaObj) {
  if (!metaObj || typeof metaObj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(metaObj)) {
    if (v !== null && v !== undefined) out[k] = normalizeMetaValue(v);
  }
  return out;
}

/**
 * Strict key-set metadata comparison: a key present on only one side IS a
 * divergence, reserved system presets included. Post-sync both sides carry
 * the same preset key set (pull links reserved keys to their system rows),
 * so an asymmetric key set reflects a genuine difference.
 */
export function metadataEquals(archMeta, hindMeta) {
  return deepEqual(normalizeMetaObj(archMeta), normalizeMetaObj(hindMeta));
}

/** Order-insensitive tag list comparison. */
export function tagsEqual(archTags, hindTags) {
  const a = archTags || [];
  const b = hindTags || [];
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((t) => setB.has(t));
}

/**
 * Compute the divergence flags between an architxt-side view and a Hindsight
 * document. Both sides supply plain values:
 *   archSide: { contentHash, tags: string[], metadata: obj, context: string|null, date: ts|null }
 *   hind:     the Hindsight document object (uses content_hash, tags,
 *             document_metadata, retain_params.context, retain_params.event_date)
 *
 * `archSide.context` may be either the raw user context or the combined
 * (system-prefixed) effective context — both are accepted; the system preamble
 * is stripped from both sides before comparing.
 */
export function computeDocumentDivergence(archSide, hind) {
  const hindHash = hind.content_hash || null;
  const hindMeta = hind.document_metadata || {};
  const hindCtxRaw = hind.retain_params?.context || null;
  const hindDate = hind.retain_params?.event_date || null;

  const archHash = archSide.contentHash || null;
  const archDate = archSide.date || null;
  const archCtxRaw = archSide.context || null;

  const archCtx = stripSystemContextPreamble(archCtxRaw).user;
  const hindCtx = stripSystemContextPreamble(hindCtxRaw).user;

  return {
    content_differs: !(archHash && hindHash && archHash === hindHash),
    tags_differs: !tagsEqual(archSide.tags, hind.tags),
    metadata_differs: !((isAbsent(archSide.metadata) && isAbsent(hindMeta)) ||
      metadataEquals(archSide.metadata, hindMeta)),
    context_differs: !((isAbsent(archCtx) && isAbsent(hindCtx)) || archCtx === hindCtx),
    date_differs: !((isAbsent(archDate) && isAbsent(hindDate)) ||
      (parseTimestamp(archDate).getTime() === parseTimestamp(hindDate).getTime())),
  };
}

export function anyDivergence(d) {
  return d.content_differs || d.tags_differs || d.metadata_differs || d.context_differs || d.date_differs;
}

/** True when tags are the ONLY differing field. */
export function tagsOnlyDivergence(d) {
  return d.tags_differs && !d.content_differs && !d.metadata_differs && !d.context_differs && !d.date_differs;
}

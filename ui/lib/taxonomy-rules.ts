/**
 * Taxonomy rules for document typing (feat/v057).
 *
 * Pure helpers shared by the upload dialog and the scope-builder modal — keep
 * the root-type rules in one place so the document-type dropdown, the taxonomy
 * pills and the scope pills stay consistent.
 *
 * Rules:
 *  - A document type is a second-level taxonomy entry (base root -> child).
 *  - MODEL/REFERENCE/CHANGE are 1:1 with their scope, so there are NO system
 *    scope tags; scopes are user-defined only and apply to CHANGE docs.
 *  - Scopes are optional (no minimum) for every root.
 */
import type { Tag, TaxonomyNode } from './types';

export const TAXONOMY_ROOTS = {
  model: 'ARCHITXT-MODEL',
  reference: 'ARCHITXT-REFERENCE',
  change: 'ARCHITXT-CHANGE',
} as const;

export interface DocTypeOption {
  id: number;
  root: string;
  rootDisplay?: string;
  child: Tag;
}

/** Flatten the taxonomy tree into document-type options (root -> child). */
export function docTypeOptionsFromTree(tree: TaxonomyNode[]): DocTypeOption[] {
  const opts: DocTypeOption[] = [];
  for (const base of tree) {
    for (const child of base.children) {
      opts.push({ id: child.id, root: base.name, rootDisplay: base.display_name ?? undefined, child });
    }
  }
  return opts;
}

export function isChangeRoot(root: string): boolean {
  return root === TAXONOMY_ROOTS.change;
}

/**
 * Scopes allowed for a given taxonomy root. Only CHANGE docs take user scopes;
 * MODEL/REFERENCE get none (their scope is implied by the root).
 */
export function allowedScopesForRoot(root: string | null, scopes: Tag[]): Tag[] {
  if (root === TAXONOMY_ROOTS.change) return scopes;
  if (root === TAXONOMY_ROOTS.model || root === TAXONOMY_ROOTS.reference) return [];
  return scopes;
}

/** No default scope selection — scopes are optional user tags on CHANGE docs. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function defaultScopeIdsForRoot(_root: string | null, _scopes: Tag[]): Set<number> {
  return new Set();
}

/** Uploads are never blocked for scope reasons (scopes are optional). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function isUploadBlocked(_root: string | null, _scopeIds: Set<number>): boolean {
  return false;
}

/** Display name with raw-name fallback (strips the ARCHITXT- prefix). */
export function tagLabel(tag: Tag): string {
  return tag.display_name || tag.name.replace(/^ARCHITXT(-SCOPE)?-/, '');
}

/* ── Taxonomy root colors ──────────────────────────────────────────────── */

/** Fixed colors for the four known top-level kinds, in a stable order. */
const TAXONOMY_ROOT_COLORS: Record<string, string> = {
  'ARCHITXT-SCOPE': 'var(--tax-root-scope)',
  [TAXONOMY_ROOTS.change]: 'var(--tax-root-change)',
  [TAXONOMY_ROOTS.reference]: 'var(--tax-root-reference)',
  [TAXONOMY_ROOTS.model]: 'var(--tax-root-model)',
};

/** Palette for any future 5th/6th+ top-level root, hashed by name (same
 *  approach as colorForType for entity types) so it stays deterministic. */
const TAXONOMY_EXTRA_COLORS = [
  'var(--tax-extra-1)',
  'var(--tax-extra-2)',
  'var(--tax-extra-3)',
  'var(--tax-extra-4)',
];

function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

/**
 * Stable color for a taxonomy root name (e.g. 'ARCHITXT-CHANGE') or scope
 * ('ARCHITXT-SCOPE-*'). Known roots get fixed semantic colors; unknown
 * future roots fall back to the extra palette by name hash.
 */
export function taxonomyRootColor(rootName: string | null | undefined): string {
  if (!rootName) return 'var(--tax-root-scope)';
  if (rootName.startsWith('ARCHITXT-SCOPE')) return TAXONOMY_ROOT_COLORS['ARCHITXT-SCOPE'];
  const fixed = TAXONOMY_ROOT_COLORS[rootName];
  if (fixed) return fixed;
  return TAXONOMY_EXTRA_COLORS[hashString(rootName) % TAXONOMY_EXTRA_COLORS.length];
}

/**
 * Translucent "see-through" pill triple (bg/fg/bd) for a taxonomy root, in
 * the same style as the other badge families (badge-caution-*, etc.). All
 * three derive from the root's single hue via color-mix, so light/dark
 * themes need no per-root overrides.
 */
export function taxonomyRootPill(rootName: string | null | undefined): {
  backgroundColor: string;
  color: string;
  borderColor: string;
} {
  const hue = taxonomyRootColor(rootName);
  return {
    backgroundColor: `color-mix(in oklab, ${hue} 18%, transparent)`,
    color: `color-mix(in oklab, ${hue} 70%, var(--foreground, #fff))`,
    borderColor: `color-mix(in oklab, ${hue} 40%, transparent)`,
  };
}

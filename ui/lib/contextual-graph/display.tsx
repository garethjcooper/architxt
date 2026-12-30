'use client';

import { formatDistanceToNow } from 'date-fns';
import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { mentalModelsApi } from '@/lib/api/client';

const TYPE_PALETTE = [
  'var(--color-diagram-edge-mental-writes)', // red
  'var(--color-diagram-node-entity)', // green
  'var(--color-accent-tertiary-fg)', // yellow
  'var(--color-syntax-keyword)', // blue
  'var(--color-diagram-edge-synthesize)', // purple
  'var(--color-syntax-function)', // cyan
  'var(--color-accent-tertiary-fg)', // bright yellow
  'var(--color-diagram-edge-mental-depends)', // amber
  'var(--color-syntax-function)', // sky
];

function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

export function colorForType(type?: string | null): string {
  if (!type) return 'var(--color-aql-directive-sub)';
  return TYPE_PALETTE[hashString(type) % TYPE_PALETTE.length];
}

export type BackendNode = {
  id: string;
  labels: string[];
  properties: Record<string, any>;
};

export type BackendEdge = {
  id: string;
  source_id: string;
  target_id: string;
  type: string | null;
  labels?: string[];
  properties: Record<string, any>;
};

export type ModelScope =
  | { node_id: string }
  | { source_id: string; target_id: string }
  | { seed_id: string };

export type ModelRef = {
  model_ext_id?: string;
  ext_id?: string;
  scope?: ModelScope;
  attached_at?: string;
  fetched_at?: string;
  content_hash?: string;
  last_refresh_status?: 'ok' | 'error' | 'skipped' | string;
  last_refresh_at?: string;
  last_refresh_error?: string;
  last_refresh_empty_envelope?: boolean;
};

export type DisplayNode = {
  id: string;
  type: string;
  label: string;
  labels: string[];
  properties: Record<string, any>;
  modelRefs: ModelRef[];
};

export type DisplayEdge = {
  id: string;
  source_id: string;
  target_id: string;
  type: string | null;
  labels: string[];
  label?: string;
  detail?: string;
  properties: Record<string, any>;
  modelRefs: ModelRef[];
};

export function backendNodeToDisplayNode(node: BackendNode): DisplayNode {
  const type = node.labels[0] ?? (typeof node.id === 'string' && node.id.includes(':') ? node.id.split(':')[0] : 'entity');
  const label = node.properties.display_name || node.properties.name || node.properties.label || node.id;
  return {
    id: node.id,
    labels: node.labels,
    type,
    label,
    properties: node.properties,
    modelRefs: node.properties.provenance?.model_refs || [],
  };
}

export function backendEdgeToDisplayEdge(edge: BackendEdge): DisplayEdge {
  return {
    id: edge.id,
    source_id: edge.source_id,
    target_id: edge.target_id,
    type: edge.type,
    labels: edge.labels || [],
    label: edge.properties.label,
    detail: edge.properties.detail,
    properties: edge.properties,
    modelRefs: edge.properties.provenance?.model_refs || [],
  };
}

export function isGroundedNode(node: DisplayNode): boolean {
  return node.labels.includes('canonical') || node.labels.includes('grounded');
}

export function isCandidateNode(node: DisplayNode): boolean {
  return node.labels.includes('candidate');
}

export function isStaleNode(node: DisplayNode): boolean {
  return node.labels.includes('stale');
}

export function isCandidateEdge(edge: DisplayEdge): boolean {
  return edge.properties.labels?.includes('candidate') ?? false;
}

export function isStaleEdge(edge: DisplayEdge): boolean {
  return edge.properties.labels?.includes('stale') ?? false;
}

export function isGroundedEdge(edge: DisplayEdge): boolean {
  return !isCandidateEdge(edge);
}

export function isUndirectedEdge(edge: DisplayEdge): boolean {
  return edge.properties.directed === false;
}

export function getEdgeSortGroup(edge: DisplayEdge, roles?: Set<string>): string {
  return getEdgeContextPairKey(edge, roles) || [edge.source_id, edge.target_id].sort().join('|');
}

export function getEdgeSortRank(edge: DisplayEdge, roles?: Set<string>): number {
  if (isUndirectedEdge(edge)) return 0;
  if (hasEdgeContextRef(edge, roles)) return 1;
  return 2;
}

export function getLastRefreshedAt(modelRefs: ModelRef[]): string | null {
  const timestamps = modelRefs
    .filter((r) => r.fetched_at)
    .map((r) => new Date(r.fetched_at!).getTime())
    .filter((t) => !isNaN(t));
  return timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : null;
}

export function formatRelative(value?: string | null): string {
  if (!value) return 'never';
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return formatDistanceToNow(d, { addSuffix: true });
}

export function renderValue(value: unknown): React.ReactNode {
  if (value === undefined || value === null) return <span className="text-foreground-subtle italic">null</span>;
  if (typeof value === 'string') {
    return value.trim().length === 0
      ? <span className="text-foreground-subtle italic">empty</span>
      : <p className="whitespace-pre-wrap text-foreground-default">{value}</p>;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return <span className="font-mono text-foreground-default">{String(value)}</span>;
  }
  return (
    <pre className="text-[11px] text-foreground-muted bg-surface-inset rounded p-1.5 overflow-x-auto">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function Section({ title, children, defaultOpen = true }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded border border-border-subtle bg-overlay overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-overlay-strong transition-colors"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5 text-foreground-faint" /> : <ChevronRight className="w-3.5 h-3.5 text-foreground-faint" />}
        <span className="text-[11px] font-medium text-foreground-muted">{title}</span>
      </button>
      {open && <div className="px-2.5 pb-2.5 pt-1 space-y-2">{children}</div>}
    </div>
  );
}

export function PropertyRow({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-foreground-faint mb-0.5">{label}</div>
      {renderValue(value)}
    </div>
  );
}

// Hardcoded fallback scopes for the four original system templates, used only
// when a caller has not loaded the role scope map. Prefer passing an explicit map.
export const MODEL_ROLE_LABELS: Record<string, string> = {
  sys_entity_summary: 'NODE',
  sys_entity_capabilities: 'NODE',
  sys_edge_context: 'EDGE',
  sys_discovery_context: 'SEED',
};

const MODEL_ROLE_LABEL_NAMES: Record<string, string> = {
  sys_entity_summary: 'Entity summary',
  sys_entity_capabilities: 'Entity capabilities',
  sys_edge_context: 'Edge context',
  sys_discovery_context: 'Discovery',
};

const CONTEXTUAL_ROLES = new Set([
  'sys_entity_summary',
  'sys_entity_capabilities',
  'sys_edge_context',
  'sys_discovery_context',
]);

function getRoleScopeFromMap(role?: string, roleScopeMap?: Record<string, string> | null): string {
  const map = roleScopeMap || globalRoleScopeMap;
  return map?.[role || ''] || MODEL_ROLE_LABELS[role || ''];
}

function getRoleLabelFromMap(role?: string, roleLabelMap?: Record<string, string> | null): string {
  if (!role) return 'Unknown role';
  const map = roleLabelMap || globalRoleLabelMap;
  return map?.[role] || MODEL_ROLE_LABEL_NAMES[role] || role.replace(/^sys_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function roleIsEntityLike(role?: string, roleScopeMap?: Record<string, string>): boolean {
  const scope = getRoleScopeFromMap(role, roleScopeMap);
  return scope === 'NODE' || scope === 'SEED' || CONTEXTUAL_ROLES.has(role || '');
}

function roleIsNodeLike(role?: string, roleScopeMap?: Record<string, string>): boolean {
  const scope = getRoleScopeFromMap(role, roleScopeMap);
  return scope === 'NODE' || scope === 'SEED';
}

function roleIsEdgeLike(role?: string, roleScopeMap?: Record<string, string>): boolean {
  return getRoleScopeFromMap(role, roleScopeMap) === 'EDGE' || role === 'sys_edge_context';
}

export function isContextualRole(role?: string, roleScopeMap?: Record<string, string>): boolean {
  return typeof role === 'string' && (!!getRoleScopeFromMap(role, roleScopeMap) || CONTEXTUAL_ROLES.has(role));
}

export function getContextualPatchRefs(item: DisplayNode | DisplayEdge, roleScopeMap?: Record<string, string>): ModelRef[] {
  const refs = item.modelRefs.filter((ref) => ref.ext_id && isContextualRole(ref.model_ext_id || ref.ext_id, roleScopeMap));
  if ('source_id' in item && 'target_id' in item) {
    return refs.filter((ref) => roleIsEdgeLike(ref.model_ext_id || ref.ext_id, roleScopeMap));
  }
  return refs.filter((ref) => roleIsEntityLike(ref.model_ext_id || ref.ext_id, roleScopeMap) || roleIsNodeLike(ref.model_ext_id || ref.ext_id, roleScopeMap));
}

// Client-side derivation of a scope badge from a template ext_id. Falls back
// to deriving from the ref's own scope object, then to a readable label for
// unknown templates.
export function getRoleScopeLabel(role?: string, roleScopeMap?: Record<string, string>): string {
  if (!role) return 'PATCH';
  const scope = getRoleScope(role, roleScopeMap);
  if (scope) return scope.toUpperCase();
  return role.replace(/^sys_/, '').replace(/_/g, ' ').toUpperCase();
}

// Clean derivation scope (NODE / EDGE / SEED) for the scope badge.
// Falls back to deriving from the ref's own scope object for custom/imported
// templates not in any role map.
export function getDerivationScope(role?: string, refScope?: ModelScope, roleScopeMap?: Record<string, string>): string {
  const roleScope = getRoleScope(role, roleScopeMap);
  if (roleScope === 'NODE' || roleScope === 'EDGE' || roleScope === 'SEED') return roleScope;
  if (refScope) {
    if ('node_id' in refScope) return 'NODE';
    if ('source_id' in refScope && 'target_id' in refScope) return 'EDGE';
    if ('seed_id' in refScope) return 'SEED';
  }
  return '-';
}

// Human-readable template label.
export function getRoleLabel(role?: string, roleLabelMap?: Record<string, string>): string {
  if (!role) return 'Unknown role';
  return getRoleLabelFromMap(role, roleLabelMap);
}

export function getRoleScope(role?: string, roleScopeMap?: Record<string, string>): string {
  return getRoleScopeFromMap(role, roleScopeMap);
}

let globalRoleScopeMap: Record<string, string> | null = null;
let globalRoleLabelMap: Record<string, string> | null = null;
let roleScopeMapPromise: Promise<RoleScopeMaps> | null = null;

export type RoleScopeMaps = {
  roleScopeMap: Record<string, string>;
  roleLabelMap: Record<string, string>;
};

export async function loadRoleScopeMap(): Promise<RoleScopeMaps> {
  // Deduplicate concurrent calls across all consumers. The full template role
  // list is the same for every caller, so sharing one in-flight request avoids
  // the request storm when many chat cards mount at once.
  if (roleScopeMapPromise) return roleScopeMapPromise;

  roleScopeMapPromise = (async () => {
    try {
      const roles = await mentalModelsApi.listTemplateRoles();
      globalRoleScopeMap = Object.fromEntries(
        (roles || []).map((r: { value: string; label?: string; derivation_scope?: string }) => [r.value, (r.derivation_scope || '').toUpperCase()]),
      );
      globalRoleLabelMap = Object.fromEntries(
        (roles || []).map((r: { value: string; label?: string }) => [r.value, r.label || '']),
      );
    } catch {
      globalRoleScopeMap = { ...MODEL_ROLE_LABELS };
      globalRoleLabelMap = { ...MODEL_ROLE_LABEL_NAMES };
    }
    return { roleScopeMap: globalRoleScopeMap, roleLabelMap: globalRoleLabelMap };
  })();

  return roleScopeMapPromise;
}

/** @deprecated Prefer consuming the maps returned by loadRoleScopeMap(). */
export function setRoleScopeMap(map: Record<string, string>) {
  globalRoleScopeMap = map;
}

export function hasEdgeContextRef(edge: DisplayEdge, roles?: Set<string>, roleScopeMap?: Record<string, string>): boolean {
  return edge.modelRefs.some((r) => {
    const id = r.model_ext_id || r.ext_id;
    return !!id && ((roles?.has(id) ?? false) || roleIsEdgeLike(id, roleScopeMap));
  });
}

export function getEdgeContextPairKey(edge: DisplayEdge, roles?: Set<string>, roleScopeMap?: Record<string, string>): string | null {
  const ref = edge.modelRefs.find((r) => {
    const id = r.model_ext_id || r.ext_id;
    return !!id && ((roles?.has(id) ?? false) || roleIsEdgeLike(id, roleScopeMap));
  });
  if (!ref?.scope || !('source_id' in ref.scope) || !('target_id' in ref.scope)) return null;
  const { source_id: a, target_id: b } = ref.scope as { source_id: string; target_id: string };
  return [a, b].sort().join('|');
}

export function EntityListRow({
  node,
  active,
  onClick,
}: {
  node: DisplayNode;
  active?: boolean;
  onClick?: () => void;
}) {
  const typeLine = node.type && !node.id.startsWith(`${node.type}:`) ? `${node.type}:${node.id}` : node.id;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-center gap-2 rounded border px-2 py-1.5 min-h-[2.8125rem] text-left transition-colors',
        active
          ? 'border-border-strong bg-surface-hover'
          : 'border-border-subtle bg-surface-inset hover:bg-surface-hover'
      )}
      style={{ borderLeftColor: colorForType(node.type), borderLeftWidth: 3 }}
    >
      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <div className="text-xs text-foreground-default truncate">{node.label}</div>
        <div className="text-[10px] text-foreground-faint font-mono truncate">{typeLine}</div>
      </div>
    </button>
  );
}

export function EdgeListRow({
  edge,
  active,
  onClick,
  sourceLabel,
  targetLabel,
  edgeContextCount,
}: {
  edge: DisplayEdge;
  active?: boolean;
  onClick?: () => void;
  sourceLabel?: string;
  targetLabel?: string;
  edgeContextCount?: number;
}) {
  const sourceDisplay = sourceLabel || edge.source_id;
  const targetDisplay = targetLabel || edge.target_id;
  const secondary = edge.label || edge.type || edge.id;
  const description = edge.detail;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-start gap-2 rounded border px-2 py-1.5 min-h-[2.8125rem] text-left transition-colors',
        active
          ? 'border-border-strong bg-surface-hover'
          : 'border-border-subtle bg-surface-inset hover:bg-surface-hover'
      )}
      style={{ borderLeftColor: colorForType(edge.type || 'edge'), borderLeftWidth: 3 }}
    >
      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <div className="text-xs text-foreground-default truncate">
          {sourceDisplay} <span className="text-foreground-faint">→</span> {targetDisplay}
        </div>
        <div className="text-[10px] text-foreground-faint font-mono truncate">
          {description || secondary}
        </div>
      </div>
      {edgeContextCount !== undefined && edgeContextCount > 0 && (
        <span
          className="text-[9px] text-foreground-faint px-1 py-0.5 rounded border border-border-default bg-surface-subtle shrink-0"
          title={`${edgeContextCount} physical edge${edgeContextCount === 1 ? '' : 's'} in this edge context`}
        >
          {edgeContextCount}
        </span>
      )}
    </button>
  );
}

export function PatchRefRow({
  ref: refProp,
  active,
  onClick,
}: {
  ref: ModelRef;
  active?: boolean;
  onClick?: () => void;
}) {
  const { model_ext_id: modelExtId, ext_id: extId, last_refresh_status: lastRefreshStatus } = refProp;
  const role = modelExtId || extId || '';
  const scopeLabel = getRoleScopeLabel(role);
  const roleLabel = getRoleLabel(role);
  const type = role || 'patch';
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full flex items-start gap-2 rounded border px-2 py-1.5 min-h-[2.8125rem] text-left transition-colors',
        active
          ? 'border-border-strong bg-surface-hover'
          : 'border-border-subtle bg-surface-inset hover:bg-surface-hover'
      )}
      style={{ borderLeftColor: colorForType(type), borderLeftWidth: 3 }}
    >
      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span className="text-xs text-foreground-default truncate" title={role}>{roleLabel}</span>
          <Badge className="text-[10px] h-4 px-1 bg-accent-primary-bg text-accent-primary-fg border-accent-primary-bd">
            {scopeLabel}
          </Badge>
          {lastRefreshStatus && (
            <span className={cn(
              'text-[10px]',
              lastRefreshStatus === 'error' ? 'text-destructive-fg' : 'text-accent-primary-fg'
            )}>
              {lastRefreshStatus}
            </span>
          )}
        </div>
        <div className="text-[10px] text-foreground-faint font-mono truncate">{extId}</div>
      </div>
    </button>
  );
}

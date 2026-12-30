'use client';

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef, memo } from 'react';
import { useTheme } from 'next-themes';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  useNodesInitialized,
  ReactFlowProvider,
  Handle,
  Position,
  type Node,
  type Edge,
  type Connection,
  type Viewport,
  MarkerType,
  ConnectionMode,
  type MiniMapNodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Trash2, Sparkles, Clock } from 'lucide-react';
import ELK from 'elkjs/lib/elk.bundled.js';
import { createLogger } from '@/lib/logger';
import { uuidv4 } from '@/lib/envelope-markdown';
import { Button } from '@/components/ui/button';
import { colorForType } from '@/lib/graph/render-utils';
import type { View, ViewGraph, ViewLayout, ViewNode, ViewEdge, ViewTimelineSlice } from '@/lib/types';
import { viewsApi } from '@/lib/api/client';
import { DEFAULT_LAYOUT_OPTIONS, DEFAULT_ROUTING_TUNABLES, DEFAULT_NODE_TUNABLES } from './view-editor-options';
import type { LayoutOptions, RoutingTunables, NodeTunables, ElkAlgorithm, ElkDirection, ElkEdgeRouting, ElkCrossingMinimization, ElkGreedySwitch, BackgroundVariantOption, EntityNodeTextAlignH, EntityNodeTextAlignV } from './view-editor-options';
import { bundleViewEdges } from '@/lib/graph/view-edges';
import { cn } from '@/lib/utils';

const logger = createLogger('ViewEditor');
const elk = new ELK();


interface NodeDataBase {
  node: ViewNode;
  onChange?: (id: string, text: string) => void;
  showHandles?: boolean;
}


// Handles are fanned along ALL FOUR sides of the node; React Flow's
// closest-handle snap (connectionRadius) picks the side facing the other
// endpoint. Fan size is per-node (see `handleCount` in node data): the number
// of handles equals the node's incident edge count, so any number of parallel
// edges gets distinct handles.
const SIDE_POSITIONS = [Position.Top, Position.Right, Position.Bottom, Position.Left] as const;

// Per-side fan: render exactly `sideCounts` handles on the side(s) that edges
// actually use, falling back to the node-wide `count` on all four sides when
// no per-side data is available. This keeps unused sides clean instead of
// showing a full fan of handles on all four sides.
function DirectionHandles({ type, colorClass, enabled = true, count, sideCounts }: { type: 'source' | 'target'; colorClass: string; enabled?: boolean; count?: number; sideCounts?: Record<string, number> }) {
  return (
    <>
      {SIDE_POSITIONS.map((position) => {
        const posStr = String(position).toLowerCase();
        const fan = Math.max(1, sideCounts?.[posStr] ?? count ?? 1);
        const isHorizontal = position === Position.Left || position === Position.Right;
        return Array.from({ length: fan }, (_, i) => {
          const frac = (i + 1) / (fan + 1);
          return (
            <Handle
              key={`${position}-${i}`}
              id={`${String(position)}-${i}`}
              type={type}
              position={position}
              style={isHorizontal ? { top: `${frac * 100}%` } : { left: `${frac * 100}%` }}
              className={`!w-2 !h-2 ${colorClass} ${enabled ? '' : '!opacity-0 !w-0 !h-0'}`}
            />
          );
        });
      })}
    </>
  );
}

// Default handle for a brand-new manual connection: middle of the fan.
function handlesForDirection(direction: ElkDirection, fan = 5): { sourceHandle: string; targetHandle: string } {
  const mid = Math.floor((fan - 1) / 2);
  const side = (s: boolean) => {
    const pos = s
      ? (direction === 'UP' ? 'bottom' : direction === 'DOWN' ? 'top' : direction === 'LEFT' ? 'left' : 'right')
      : (direction === 'UP' ? 'top' : direction === 'DOWN' ? 'bottom' : direction === 'LEFT' ? 'right' : 'left');
    return `${pos}-${mid}`;
  };
  return { sourceHandle: side(true), targetHandle: side(false) };
}

function stripEntityPrefix(id: string): string {
  return id.startsWith('entity-') ? id.slice('entity-'.length) : id;
}

// Ref holding the live childrenBox of each group node, keyed by group id.
// Populated in the render path (see the ReactFlow nodes={...} map) so the
// MiniMap's custom nodeComponent can draw group rects at the dashed box's
// true location instead of the group node's origin.
const groupChildrenBoxRef: { current: Map<string, { dx: number; dy: number; width: number; height: number }> } = { current: new Map() };

// Custom MiniMap node component: group nodes are offset by their childrenBox
// (dx can be negative) because on the canvas the dashed outline extends up/
// left of the group node's own origin, and the minimap must match that exactly.
function MiniMapGroupNode({ id, x, y, width, height, color, borderRadius, shapeRendering, selected, className, strokeColor, strokeWidth, onClick }: MiniMapNodeProps) {
  const box = groupChildrenBoxRef.current.get(id);
  if (box) {
    x += box.dx;
    y += box.dy;
    width = box.width;
    height = box.height;
  }
  return (
    <rect
      className={cn('react-flow__minimap-node', { selected }, className)}
      x={x}
      y={y}
      rx={borderRadius}
      ry={borderRadius}
      width={width}
      height={height}
      style={{ fill: color, stroke: strokeColor, strokeWidth }}
      shapeRendering={shapeRendering}
      onClick={onClick ? (event) => onClick(event, id) : undefined}
    />
  );
}

interface EntityNodeData {
  node: ViewNode;
  showNodeIds?: boolean;
  showHandles?: boolean;
  showNodeColorBar?: boolean;
  minWidth?: number;
  minHeight?: number;
  handleCount?: number;
  sideHandleCounts?: Record<string, number>;
  textAlignH?: EntityNodeTextAlignH;
  textAlignV?: EntityNodeTextAlignV;
}

function entityTypeForNode(node: ViewNode): string | undefined {
  return node.entity_type;
}

function canonicalRefForNode(node: ViewNode): string | undefined {
  const raw = node.ref_id || node.id;
  if (!raw) return undefined;
  return raw.startsWith('entity-') ? raw.slice('entity-'.length) : raw;
}

function canonicalIdForNode(node: ViewNode): string | undefined {
  const ref = canonicalRefForNode(node);
  if (!ref) return undefined;
  if (ref.includes(':')) {
    return ref.split(':').slice(1).join(':');
  }
  return ref;
}

const EntityNode = memo(function EntityNode({ data, selected }: { data: EntityNodeData; selected?: boolean }) {
  const { node, showNodeIds = true, showHandles, showNodeColorBar = true, minWidth = DEFAULT_NODE_TUNABLES.entityNodeMinWidth, minHeight = DEFAULT_NODE_TUNABLES.entityNodeMinHeight, textAlignH = DEFAULT_NODE_TUNABLES.entityNodeTextAlignH, textAlignV = DEFAULT_NODE_TUNABLES.entityNodeTextAlignV } = data;
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const typeName = entityTypeForNode(node);
  const sideColor = colorForType(typeName);
  const canonicalRef = canonicalRefForNode(node);
  const bgColor = isDark
    ? selected
    ? 'oklch(0.23 0 0)'
    : 'oklch(0.21 0 0)'
    : selected
    ? 'oklch(1 0 0)'
    : 'oklch(0.97 0 0)';
  const fgColor = isDark ? 'oklch(0.92 0 0)' : 'oklch(0.25 0 0)';
  const borderColor = selected ? 'var(--accent-primary-bd)' : isDark ? 'oklch(1 0 0 / 10%)' : 'oklch(0 0 0 / 10%)';
  const justifyClass =
    textAlignV === 'top'
      ? 'justify-start'
      : textAlignV === 'bottom'
        ? 'justify-end'
        : 'justify-center';
  const textAlignClass =
    textAlignH === 'left'
      ? 'text-left'
      : textAlignH === 'right'
        ? 'text-right'
        : 'text-center';
  const textPaddingClass = textAlignH === 'left' ? 'pl-1' : '';

  return (
    <div
      className={`rounded-md border px-3 py-3 text-sm max-w-[320px] relative flex flex-col ${justifyClass} ${textAlignClass}`}
      style={{
        color: fgColor,
        backgroundColor: bgColor,
        borderColor,
        minWidth,
        minHeight,
      }}
      title={`${node.label || node.id}${typeName ? ` (${typeName})` : ''}`}
    >
      <div
        className={cn('absolute left-0 top-0 bottom-0 w-1 rounded-l-md', !showNodeColorBar && 'hidden')}
        style={{ backgroundColor: sideColor }}
        aria-hidden="true"
      />
      <DirectionHandles type="target" colorClass="!bg-accent-primary" enabled={showHandles !== false} count={(data as EntityNodeData).handleCount} sideCounts={(data as EntityNodeData).sideHandleCounts} />
      <DirectionHandles type="source" colorClass="!bg-accent-primary" enabled={showHandles !== false} count={(data as EntityNodeData).handleCount} sideCounts={(data as EntityNodeData).sideHandleCounts} />
      {showNodeIds && (
        <div className={cn('text-xs font-medium text-foreground-subtle mb-0.5 tracking-wide truncate font-mono', textPaddingClass)}>
          {canonicalRef || typeName || 'Entity'}
        </div>
      )}
      <div className={cn('font-medium leading-snug line-clamp-3', textPaddingClass)}>{node.label || node.id}</div>
    </div>
  );
});

interface GroupNodeData {
  node: ViewNode;
  showHandles?: boolean;
  childCount?: number;
  minWidth?: number;
  minHeight?: number;
  childrenBox?: { dx: number; dy: number; width: number; height: number };
  onLabelChange?: (id: string, label: string) => void;
}

const GroupNode = memo(function GroupNode({ data, selected }: { data: GroupNodeData; selected?: boolean }) {
  const { node, showHandles = true, childCount = 0, childrenBox, onLabelChange } = data;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const commit = () => {
    const label = draft.trim();
    setEditing(false);
    if (onLabelChange && label && label !== (node.label || node.id)) onLabelChange(node.id, label);
  };
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const bgColor = isDark ? (selected ? 'oklch(0.23 0 0 / 0.6)' : 'oklch(0.21 0 0 / 0.6)') : (selected ? 'oklch(1 0 0 / 0.6)' : 'oklch(0.97 0 0 / 0.6)');
  return (
    <div
      className="relative"
      style={{
        // The group node must have a real size, otherwise React Flow never
        // measures it (uninitialized -> #015 drag errors, visibility hidden).
        // Size the wrapper to the live children box; fall back to the minimum
        // so an empty group still initializes.
        width: childrenBox?.width ?? 220,
        height: childrenBox?.height ?? 140,
      }}
    >
      {/* The dashed box is offset from the group origin by (dx, dy), which can
          be negative so the box extends up/left of the node when a child has
          moved that way. Node position itself is never mutated. */}
      <div
        className="rounded-lg border-2 border-dashed absolute"
        style={{
          left: childrenBox?.dx ?? 0,
          top: childrenBox?.dy ?? 0,
          borderColor: selected ? 'var(--accent-primary-bd)' : isDark ? 'oklch(1 0 0 / 25%)' : 'oklch(0 0 0 / 25%)',
          backgroundColor: bgColor,
          // Expanded groups wrap their children exactly.
          minWidth: 220,
          minHeight: 140,
          width: childrenBox?.width,
          height: childrenBox?.height,
        }}
      >
        <DirectionHandles type="target" colorClass="!bg-accent-primary" enabled={showHandles !== false} count={(data as unknown as { handleCount?: number }).handleCount} sideCounts={(data as unknown as { sideHandleCounts?: Record<string, number> }).sideHandleCounts} />
        <DirectionHandles type="source" colorClass="!bg-accent-primary" enabled={showHandles !== false} count={(data as unknown as { handleCount?: number }).handleCount} sideCounts={(data as unknown as { sideHandleCounts?: Record<string, number> }).sideHandleCounts} />
        <div className="absolute top-1 left-2 right-2 flex items-center gap-1">
          {editing ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') setEditing(false);
                e.stopPropagation();
              }}
              onClick={(e) => e.stopPropagation()}
              className="text-xs font-semibold bg-surface-card border border-border-default rounded px-1 py-0 outline-none w-full min-w-0"
              style={{ color: isDark ? 'oklch(0.92 0 0)' : 'oklch(0.25 0 0)' }}
            />
          ) : (
            <span
              className="text-xs font-semibold truncate cursor-text"
              style={{ color: isDark ? 'oklch(0.92 0 0)' : 'oklch(0.25 0 0)' }}
              title="Double-click to rename"
              onDoubleClick={(e) => {
                e.stopPropagation();
                setDraft(node.label || node.id);
                setEditing(true);
              }}
            >
              {node.label || node.id}
            </span>
          )}
          {childCount > 0 && (
            <span className="text-[10px] text-foreground-subtle shrink-0">({childCount})</span>
          )}
        </div>
      </div>
    </div>
  );
});

function edgeRoutingToType(routing: ElkEdgeRouting): 'straight' | 'step' | 'smoothstep' {
  switch (routing) {
    case 'ORTHOGONAL':
      return 'step';
    case 'SPLINES':
      return 'smoothstep';
    case 'POLYLINE':
    default:
      return 'straight';
  }
}

interface ViewEditorProps {
  view: View;
  serverId: number;
  bankId: string;
  layoutOptions: LayoutOptions;
  routingTunables: RoutingTunables;
  nodeTunables?: NodeTunables;
  showEdgeLabels?: boolean;
  showNodeIds?: boolean;
  showHandles?: boolean;
  showNodeColorBar?: boolean;
  backgroundVariant?: BackgroundVariantOption;
  topK?: number;
  onChange?: (updates: { graph?: ViewGraph; layout?: ViewLayout }) => void;
  saving?: boolean;
  onSave?: () => void;
  onHistoryChange?: (state: { canUndo: boolean; canRedo: boolean }) => void;
  onSelectionChange?: (state: { nodeIds: string[]; edgeIds: string[]; nodes: { id: string; type: string; parentId?: string }[] }) => void;
}


type HistoryEntry = {
  graph: ViewGraph;
  layout: ViewLayout;
};

const MAX_HISTORY_SIZE = 100;

function isEqualHistory(a: HistoryEntry, b: HistoryEntry): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface ViewEditorHandle {
  getSelectedItem: () => { kind: 'node' | 'edge'; id: string } | null;
  runAutoLayout: () => void;
  undo: () => void;
  redo: () => void;
  toggleTimeline: () => void;
  clearTimeline: () => Promise<void>;
  groupSelection: () => void;
  addToGroup: () => void;
  removeFromGroup: () => void;
  autoLayouting: boolean;
  canUndo: boolean;
  canRedo: boolean;
  getNodes: () => Node[];
  getEdges: () => Edge[];
}



// React Flow requires every parentId to reference a node that is present and
// earlier in the array. Enforce that invariant in one place so no producer
// (group creation, panel rebuild, prop-driven reset) can violate it: drop
// parentIds whose parent is absent, then sort by parent depth.
function withParentsFirst(list: Node[]): Node[] {
  const byId = new Map(list.map((n) => [n.id, n]));
  const sanitized = list.map((n) =>
    n.parentId && !byId.has(n.parentId) ? { ...n, parentId: undefined } : n
  );
  const depthOf = new Map<string, number>();
  const depth = (n: Node): number => {
    const cached = depthOf.get(n.id);
    if (cached !== undefined) return cached;
    let d = 0;
    let cur: Node | undefined = n;
    const seen = new Set<string>();
    while (cur?.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
      seen.add(cur.id);
      d += 1;
      cur = byId.get(cur.parentId);
    }
    depthOf.set(n.id, d);
    return d;
  };
  return [...sanitized].sort((a, b) => depth(a) - depth(b));
}

function edgeColorForType(edgeType?: string | null): string {
  return colorForType(edgeType || 'edge');
}

function toReactFlow(
  view: View,
  layoutOptions: LayoutOptions,
  nodeTunables: NodeTunables,
  showEdgeLabels: boolean,
  showNodeIds: boolean,
  showHandles: boolean,
  showNodeColorBar: boolean,
  topK: number | undefined,
  onGroupLabelChange?: (id: string, label: string) => void,
): { nodes: Node[]; edges: Edge[] } {
  const positions = view.layout?.positions || {};

  // Build degree map over the full (unfiltered) graph so top-K ranking is stable.
  const rawEdges = view.graph?.edges || [];
  const degree = new Map<string, number>();
  for (const e of rawEdges) {
    degree.set(e.source, (degree.get(e.source) || 0) + 1);
    degree.set(e.target, (degree.get(e.target) || 0) + 1);
  }
  // Per-node handle fan size starts at incident edge count in the raw graph
  // (no fixed cap); recomputed from renderEdges below.
  const handleFanByNode = new Map<string, number>();
  for (const n of view.graph?.nodes || []) handleFanByNode.set(n.id, Math.max(1, degree.get(n.id) || 1));


  // Detect nodes that have no saved position at all. Give them a deterministic
  // fallback grid so they (and their edges) remain visible instead of stacking
  // at the origin and creating orphan-looking edges.
  const fallbackGridCols = 6;
  const fallbackCellWidth = 180;
  const fallbackCellHeight = 80;
  let fallbackCount = 0;

  let nodes: Node[] = [];
  for (let i = 0; i < (view.graph?.nodes || []).length; i++) {
    const n = view.graph!.nodes[i];
    const saved = positions[n.id];
    const hasSavedPosition = saved && (saved.x !== 0 || saved.y !== 0);
    let pos = saved || { x: 0, y: 0 };
    if (!hasSavedPosition) {
      fallbackCount++;
      const col = fallbackCount % fallbackGridCols;
      const row = Math.floor(fallbackCount / fallbackGridCols);
      pos = { x: col * fallbackCellWidth, y: row * fallbackCellHeight };
    }
    nodes.push({
      id: n.id,
      type: n.type === 'group' ? 'group' : 'entity',
      // Saved positions are absolute; a child's React Flow position is
      // relative to its parent, so subtract the parent's absolute position.
      position:
        pos.parent && positions[pos.parent]
          ? { x: pos.x - (positions[pos.parent]?.x ?? 0), y: pos.y - (positions[pos.parent]?.y ?? 0) }
          : { x: pos.x, y: pos.y },
      parentId: pos.parent || undefined,
      data: n.type === 'group'
        ? {
            node: n,
            showHandles,
            childCount: Object.values(positions).filter((p) => p.parent === n.id).length,
            minWidth: nodeTunables.entityNodeMinWidth,
            minHeight: nodeTunables.entityNodeMinHeight,
            onLabelChange: onGroupLabelChange,
            // Compute the live enclosing box from the children's absolute
            // positions so the group always wraps its contents exactly. Offsets
            // are relative to the group's own absolute origin (dx/dy), matching
            // the live render-path box, so the dashed outline can extend
            // up/left of the node origin via negative dx/dy.
            childrenBox: (() => {
              const pad = 24;
              const gpos = positions[n.id];
              const gx = gpos?.x ?? 0;
              const gy = gpos?.y ?? 0;
              const kids = Object.entries(positions).filter(([, p]) => p.parent === n.id);
              if (kids.length === 0) return undefined;
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              for (const [, p] of kids) {
                minX = Math.min(minX, p.x);
                minY = Math.min(minY, p.y);
                maxX = Math.max(maxX, p.x + nodeTunables.entityNodeMinWidth);
                maxY = Math.max(maxY, p.y + nodeTunables.entityNodeMinHeight);
              }
              return { dx: minX - pad - gx, dy: minY - pad - gy, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
            })(),
          }
        : {
            node: n,
            showHandles,
            showNodeIds,
            showNodeColorBar,
            minWidth: nodeTunables.entityNodeMinWidth,
            minHeight: nodeTunables.entityNodeMinHeight,
            textAlignH: nodeTunables.entityNodeTextAlignH,
            textAlignV: nodeTunables.entityNodeTextAlignV,
            handleCount: handleFanByNode.get(n.id),
            onChange: undefined as undefined | ((id: string, text: string) => void),
          },
      style: n.type === 'group'
        ? { ...n.style, border: 'none', padding: 0, background: 'transparent' }
        : n.style,
    });
  }

  // React Flow requires parent (group) nodes to appear before their children.
  nodes.sort((a, b) => {
    const aIsGroup = a.type === 'group' ? 1 : 0;
    const bIsGroup = b.type === 'group' ? 1 : 0;
    return bIsGroup - aIsGroup;
  });

  // Apply visual-only top-K filter by node degree. The saved graph is untouched.
  const totalNodeCount = nodes.length;
  const effectiveTopK = topK === undefined || topK <= 0 || topK >= totalNodeCount ? undefined : topK;
  let visibleNodeIds = new Set(nodes.map((n) => n.id));
  if (effectiveTopK !== undefined) {
    const ranked = [...nodes].sort((a, b) => {
      const da = degree.get(a.id) || 0;
      const db = degree.get(b.id) || 0;
      if (db !== da) return db - da;
      return String(a.id).localeCompare(String(b.id));
    });
    const keep = new Set(ranked.slice(0, effectiveTopK).map((n) => n.id));
    nodes = nodes.filter((n) => keep.has(n.id));
    visibleNodeIds = keep;
  }

  // Drop any edge whose endpoint node is not in the rendered set. This prevents
  // drawing edges to filtered/removed/missing nodes that look orphaned.
  const renderEdges = rawEdges.filter((e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target));

  // Recompute per-node handle fan sizes over the render edges, so the fan
  // covers every edge drawn (otherwise they all clamp to slot 0 and stack).
  // Also write the count into node data so the rendered fan matches.
  {
    const eff = new Map<string, number>();
    for (const e of renderEdges) {
      eff.set(e.source, (eff.get(e.source) || 0) + 1);
      eff.set(e.target, (eff.get(e.target) || 0) + 1);
    }
    for (const n of nodes) {
      const fan = Math.max(1, eff.get(n.id) || handleFanByNode.get(n.id) || 1);
      handleFanByNode.set(n.id, fan);
      (n.data as { handleCount?: number }).handleCount = fan;
    }
  }

  const bundledEdges = bundleViewEdges(renderEdges, layoutOptions.edgeMergeMode);

  // Group parallel edges by the UNDIRECTED pair and assign fan slots
  // contiguously per direction (a→b first, then b→a) so same-direction edges
  // never leave gaps — used in every merge mode so remapped group edges spread
  // across the fan instead of stacking on the middle slot.
  const parallelGroups = new Map<string, (typeof bundledEdges)[number][]>();
  for (const e of bundledEdges) {
    const key = [e.source, e.target].sort().join('|');
    const list = parallelGroups.get(key) || [];
    list.push(e);
    parallelGroups.set(key, list);
  }
  void parallelGroups;

  const builtInType = edgeRoutingToType(layoutOptions.edgeRouting);
  const maxBundledCount = Math.max(1, ...bundledEdges.map((e) => e.bundledCount || 1));

  // Spread parallel edges across the node's fan. The SIDE is chosen from the
  // actual source→target vector (dominant axis), so edges leave/enter on the
  // side facing the other node; old saved handle ids keep their side if valid.
  const sideFor = (fromId: string, toId: string): Position => {
    const a = positions[fromId];
    const b = positions[toId];
    if (!a || !b) {
      return layoutOptions.direction === 'UP' ? Position.Bottom : layoutOptions.direction === 'DOWN' ? Position.Top : layoutOptions.direction === 'LEFT' ? Position.Left : Position.Right;
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? Position.Right : Position.Left;
    return dy >= 0 ? Position.Bottom : Position.Top;
  };
  // Per-(node, side) used counts: how many edges touch each side of each node.
  // Written into node data so DirectionHandles renders exactly that many
  // handles on that side (falling back to the node-wide fan elsewhere).
  const sideUsed = new Map<string, Record<string, number>>();
  const sideOf = (selfId: string, otherId: string): string => String(sideFor(selfId, otherId)).toLowerCase();
  for (const e of bundledEdges) {
    const posS = sideOf(e.source, e.target);
    const posT = sideOf(e.target, e.source);
    (sideUsed.get(e.source) || sideUsed.set(e.source, {}).get(e.source)!)[posS] = ((sideUsed.get(e.source)?.[posS]) || 0) + 1;
    (sideUsed.get(e.target) || sideUsed.set(e.target, {}).get(e.target)!)[posT] = ((sideUsed.get(e.target)?.[posT]) || 0) + 1;
  }
  for (const n of nodes) {
    const shc = sideUsed.get(n.id);
    if (shc) (n.data as { sideHandleCounts?: Record<string, number> }).sideHandleCounts = shc;
  }

  // Slot allocation: per (node, side), hand out consecutive slots 0,1,2,… in
  // edge order, capped at that side's used count (which equals the rendered
  // fan for the side). Every edge gets a distinct handle id and every id
  // exists, so no sharing and no #008. Side itself comes from
  // sideFor(selfId, otherId) — the known-good convention, so snap is untouched.
  const slotCursor = new Map<string, number>();
  const slotFor = (selfId: string, otherId: string): string => {
    const pos = sideOf(selfId, otherId);
    const fan = Math.max(1, sideUsed.get(selfId)?.[pos] ?? handleFanByNode.get(selfId) ?? 1);
    const k = slotCursor.get(`${selfId}|${pos}`) ?? 0;
    slotCursor.set(`${selfId}|${pos}`, k + 1);
    return `${pos}-${Math.min(k, fan - 1)}`;
  };

  const nodeById = new Map(view.graph?.nodes?.map((n) => [n.id, n]) ?? []);

  const edges = bundledEdges.map((e) => {
    const count = e.bundledCount || 1;
    const thickness =
      maxBundledCount > 1
        ? Math.max(1.5, 1 + Math.sqrt((count - 1) / (maxBundledCount - 1)) * 7)
        : 1.5;
    const group = parallelGroups.get([e.source, e.target].sort().join('|'));
    void group;
    const baseColor = edgeColorForType(layoutOptions.edgeMergeMode === 'full' ? 'grounded' : e.edge_type);

    const undirected = e.properties?.directed === false;
    const arrowMarker = undirected
      ? undefined
      : {
          type: MarkerType.ArrowClosed,
          width: 10,
          height: 10,
          color: baseColor,
        };

    let edgeLabel: string | undefined;
    if (showEdgeLabels) {
      if (count > 1) {
        edgeLabel = e.bidirectional ? `↔ ${count}` : String(count);
      } else if (layoutOptions.edgeMergeMode === 'full') {
        edgeLabel = undefined;
      } else if (!e.canonicalOnly && e.edge_type !== 'hindsight') {
        edgeLabel = e.label || e.edge_type || undefined;
      } else {
        // Fallback to resolved node names for canonical-only / hindsight edges.
        const sourceLabel = nodeById.get(e.source)?.label || nodeById.get(e.source)?.name || e.source;
        const targetLabel = nodeById.get(e.target)?.label || nodeById.get(e.target)?.name || e.target;
        edgeLabel = `${sourceLabel} → ${targetLabel}`;
      }
    }

    const edge: Edge = {
      id: e.id,
      source: e.source,
      target: e.target,
      type: builtInType,
      sourceHandle: slotFor(e.source, e.target),
      targetHandle: slotFor(e.target, e.source),
      style: {
        stroke: baseColor,
        strokeWidth: thickness,
        opacity: 0.85,
        strokeDasharray: e.canonicalOnly ? '5,5' : undefined,
      },
      markerEnd: arrowMarker,
      markerStart: e.bidirectional && !undirected ? arrowMarker : undefined,
      label: edgeLabel,
      labelStyle: { fill: 'var(--foreground-subtle)', fontSize: 10 },
      data: {
        ...e,
      },
    };
    return edge;
  });


  return { nodes, edges };
}

// Defined outside the component so React Flow never sees a new nodeTypes
// object identity on re-render (error #002).
const NODE_TYPES = { entity: EntityNode, group: GroupNode } as const;

const ViewEditorInner = forwardRef<ViewEditorHandle, ViewEditorProps>(function ViewEditorInner(props, ref) {
  const {
    view,
    serverId,
    bankId,
    layoutOptions,
    routingTunables,
    nodeTunables = DEFAULT_NODE_TUNABLES,
    showEdgeLabels = true,
    showNodeIds = true,
    showHandles = true,
    showNodeColorBar = true,
    backgroundVariant = 'dots',
    topK,
    onChange,
    saving,
    onSave,
    onHistoryChange,
    onSelectionChange,
  } = props;
  const { fitView, setViewport } = useReactFlow();
  const { resolvedTheme } = useTheme();
  const [autoLayouting, setAutoLayouting] = useState(false);
  const defaultEdgeOptions = useMemo(
    () => ({
      type: edgeRoutingToType(layoutOptions.edgeRouting),
    }),
    [layoutOptions.edgeRouting]
  );
  const historyRef = useRef<HistoryEntry[]>([]);
  const historyIndexRef = useRef(0);
  const viewportSaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notifyHistory = useCallback(() => {
    onHistoryChange?.({
      canUndo: historyIndexRef.current > 0,
      canRedo: historyIndexRef.current < historyRef.current.length - 1,
    });
  }, [onHistoryChange]);

  useEffect(() => {
    historyRef.current = [{ graph: view.graph, layout: view.layout }];
    historyIndexRef.current = 0;
    notifyHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.id]);

  const pushHistory = useCallback((entry: HistoryEntry) => {
    if (isHistoryMode) return;
    const current = historyRef.current[historyIndexRef.current];
    if (!current || isEqualHistory(entry, current)) return;

    const next = historyRef.current.slice(0, historyIndexRef.current + 1);
    next.push(entry);
    if (next.length > MAX_HISTORY_SIZE) {
      next.shift();
      historyIndexRef.current = next.length - 1;
    } else {
      historyIndexRef.current = next.length - 1;
    }
    historyRef.current = next;
    notifyHistory();
  }, [notifyHistory]);

  const undo = useCallback(() => {
    if (historyIndexRef.current <= 0 || !onChange) return;
    historyIndexRef.current -= 1;
    const entry = historyRef.current[historyIndexRef.current];
    onChange({ graph: entry.graph, layout: entry.layout });
    notifyHistory();
  }, [onChange, notifyHistory]);

  const redo = useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1 || !onChange) return;
    historyIndexRef.current += 1;
    const entry = historyRef.current[historyIndexRef.current];
    onChange({ graph: entry.graph, layout: entry.layout });
    notifyHistory();
  }, [onChange, notifyHistory]);
  const [showTimeline, setShowTimeline] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySnapshot, setHistorySnapshot] = useState<{ graph: ViewGraph; layout: ViewLayout } | null>(null);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const historyAbortRef = useRef<AbortController | null>(null);

  const effectiveView = useMemo(() => {
    return showTimeline && historySnapshot ? { ...view, graph: historySnapshot.graph, layout: historySnapshot.layout } : view;
  }, [view, showTimeline, historySnapshot]);

  const isHistoryMode = showTimeline && historyIndex >= 0;

  const initial = useMemo(() => toReactFlow(effectiveView, layoutOptions, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, topK), [effectiveView, layoutOptions, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, topK]);
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<Node>(initial.nodes);
  // Sanitize every change stream: React Flow mutates node arrays in place via
  // applyChanges (position/select/drag), which can momentarily reorder or drop
  // a parent; re-apply the parents-first invariant after every batch.
  const onNodesChange = useCallback(
    (changes: Parameters<typeof onNodesChangeBase>[0]) => {
      onNodesChangeBase(changes);
      setNodes((current) => {
        const next = withParentsFirst(current);
        // withParentsFirst re-sorts, so a pure selection change (no reorder)
        // would return an equal-content array and the selection effect below
        // would not refire. New reference only when something actually
        // changed (selection counts); otherwise keep identity to avoid loops.
        if (next.length === current.length && next.every((n, i) => n === current[i])) {
          const selChanged = current.some((n, i) => Boolean(n.selected) !== Boolean(next[i].selected));
          return selChanged ? [...next] : current;
        }
        return next;
      });
    },
    [onNodesChangeBase, setNodes]
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);

  // Re-sync internal canvas state when the server-side view changes externally
  // (e.g. MCP group_view_nodes / arrange_view) while this tab is open. Deep-
  // compare graph+layout JSON so local edits don't fight the incoming props.
  const lastSyncedViewJson = useRef('');
  const isLocalEditRef = useRef(false);
  useEffect(() => {
    const sig = JSON.stringify({ g: effectiveView.graph, l: effectiveView.layout });
    if (sig === lastSyncedViewJson.current) return;
    // If the incoming prop change is the echo of our own local edit (the
    // parent state was updated from this editor's onChange), don't reset the
    // canvas — that would wipe in-flight drags/selections mid-interaction.
    if (isLocalEditRef.current) {
      isLocalEditRef.current = false;
      lastSyncedViewJson.current = sig;
      return;
    }
    lastSyncedViewJson.current = sig;
    setNodes(initial.nodes);
    setEdges(initial.edges);
  }, [effectiveView, initial, setNodes, setEdges]);

  const isLargeView = (view.graph?.nodes?.length || 0) >= 150 || (view.graph?.edges?.length || 0) >= 600;

  // Edge merge mode / edge routing style changes should be reflected immediately
  // without resetting node positions. Rebuild edges from the current nodes so
  // manual drags are preserved.
  const edgeMergeModeRef = useRef(layoutOptions.edgeMergeMode);
  const edgeRoutingRef2 = useRef(layoutOptions.edgeRouting);
  useEffect(() => {
    const mergeChanged = edgeMergeModeRef.current !== layoutOptions.edgeMergeMode;
    const routingChanged = edgeRoutingRef2.current !== layoutOptions.edgeRouting;
    edgeMergeModeRef.current = layoutOptions.edgeMergeMode;
    edgeRoutingRef2.current = layoutOptions.edgeRouting;
    if (!mergeChanged && !routingChanged) return;
    const groupAbsById = new Map(
      nodes
        .filter((n) => (n.data as { node?: ViewNode }).node?.type === 'group')
        .map((n) => {
          const pp = n.parentId ? nodes.find((m) => m.id === n.parentId)?.position : undefined;
          const abs = n.parentId && pp ? { x: n.position.x + pp.x, y: n.position.y + pp.y } : n.position;
          return [n.id, abs] as const;
        })
    );
    const { edges: nextEdges } = toReactFlow(
      {
        ...effectiveView,
        layout: {
          ...effectiveView.layout,
          positions: Object.fromEntries(
            nodes.map((n) => {
              const parentAbs = n.parentId ? groupAbsById.get(n.parentId) : undefined;
              const abs = parentAbs ? { x: n.position.x + parentAbs.x, y: n.position.y + parentAbs.y } : n.position;
              return [n.id, { x: abs.x, y: abs.y, parent: n.parentId || null }];
            })
          ),
        },
      },
      layoutOptions,
      nodeTunables,
      showEdgeLabels,
      showNodeIds,
      showHandles,
      showNodeColorBar,
      topK,
    );
    setEdges(nextEdges);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutOptions.edgeMergeMode, layoutOptions.edgeRouting, effectiveView, topK, setEdges]);



  const initialFitDone = useRef(false);
  // While the mount-time viewport restore runs, onMoveEnd echoes are ignored
  // so the restored viewport is not reported back to the parent as an edit.
  const restoringViewportRef = useRef(false);
  const nodesInitialized = useNodesInitialized();
  useEffect(() => {
    if (initialFitDone.current || !nodesInitialized || nodes.length === 0) return;
    initialFitDone.current = true;
    const savedViewport = view.layout?.viewport;
    restoringViewportRef.current = true;
    const done = () => { restoringViewportRef.current = false; };
    if (savedViewport && savedViewport.zoom != null) {
      const frame = requestAnimationFrame(() => {
        setViewport(savedViewport, { duration: 300 });
        window.setTimeout(done, 350);
      });
      return () => { cancelAnimationFrame(frame); done(); };
    }
    const frame = requestAnimationFrame(() => {
      fitView({ padding: 0.2, duration: 300, includeHiddenNodes: false });
      window.setTimeout(done, 350);
    });
    return () => { cancelAnimationFrame(frame); done(); };
  }, [nodesInitialized, nodes.length, fitView, setViewport, view.layout?.viewport]);

  const viewNodeFromRf = (n: Node): ViewNode => {
    const viewNode = (n.data as { node: ViewNode }).node;
    return {
      ...viewNode,
      position: undefined,
      parentId: undefined,
      // Persist the group's rendered bounding box so it reloads at the same size.
      style: n.type === 'group' ? { ...viewNode.style, width: n.measured?.width ?? (n.style as { width?: number } | undefined)?.width, height: n.measured?.height ?? (n.style as { height?: number } | undefined)?.height } : viewNode.style,
    };
  };

  const buildHistoryEntry = useCallback(
    (nextNodes: Node[], nextEdges: Edge[], nextLayout?: ViewLayout): HistoryEntry => {
      const graphNodes: ViewNode[] = nextNodes.map(viewNodeFromRf);
      const graphEdges = nextEdges.flatMap((e) => {
        const data = (e.data || {}) as ViewEdge & {
          bundledEdges?: ViewEdge[];
          bundledCount?: number;
          routing?: ElkEdgeRouting;
        };
        const { bundledEdges, bundledCount, bidirectional, id, source, target, routing, ...rest } = data;
        const representative: ViewEdge = {
          id: e.id,
          source: e.source,
          target: e.target,
          ...rest,
        };
        if (bundledEdges && bundledEdges.length > 0) {
          return [representative, ...bundledEdges];
        }
        return [representative];
      });
      const positions = nextLayout?.positions ?? { ...view.layout?.positions };
      const groupById = new Map(nextNodes.filter((n) => (n.data as { node?: ViewNode }).node?.type === 'group').map((n) => [n.id, n]));
      const absolutePos = (n: Node): { x: number; y: number } => {
        if (!n.parentId) return n.position;
        const parent = groupById.get(n.parentId);
        if (!parent) return n.position;
        const pp = absolutePos(parent);
        return { x: pp.x + n.position.x, y: pp.y + n.position.y };
      };
      for (const n of nextNodes) {
        const abs = absolutePos(n);
        positions[n.id] = {
          x: abs.x,
          y: abs.y,
          parent: n.parentId || null,
        };
      }
      const layout: ViewLayout = {
        positions,
        viewport: nextLayout?.viewport ?? view.layout?.viewport ?? { x: 0, y: 0, zoom: 1 },
        controls: { layoutOptions, routingTunables, nodeTunables: nodeTunables ?? DEFAULT_NODE_TUNABLES, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, backgroundVariant, topK } as ViewLayout['controls'],
      };
      return { graph: { nodes: graphNodes, edges: graphEdges }, layout };
    },
    [view.layout, layoutOptions, routingTunables, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, backgroundVariant, topK]
  );

  const emitGraph = useCallback(
    (nextNodes: Node[], nextEdges: Edge[]) => {
      if (!onChange) return;
      isLocalEditRef.current = true;
      const graphNodes: ViewNode[] = nextNodes.map(viewNodeFromRf);
      const graphEdges = nextEdges.flatMap((e) => {
        const data = (e.data || {}) as ViewEdge & {
          bundledEdges?: ViewEdge[];
          bundledCount?: number;
          routing?: ElkEdgeRouting;
        };
        const { bundledEdges, bundledCount, bidirectional, id, source, target, routing, ...rest } = data;
        const representative: ViewEdge = {
          id: e.id,
          source: e.source,
          target: e.target,
          ...rest,
        };
        if (bundledEdges && bundledEdges.length > 0) {
          return [representative, ...bundledEdges];
        }
        return [representative];
      });
      onChange({ graph: { nodes: graphNodes, edges: graphEdges } });
    },
    [onChange]
  );

  // Rename a group node: update label in local state, record history, persist.
  const handleGroupLabelChange = useCallback(
    (id: string, label: string) => {
      const nextNodes = withParentsFirst(nodes.map((n) => {
        if (n.id !== id) return n;
        const viewNode = (n.data as { node: ViewNode }).node;
        return { ...n, data: { ...(n.data as object), node: { ...viewNode, label } } };
      }));
      setNodes(nextNodes);
      pushHistory(buildHistoryEntry(nextNodes, edges));
      emitGraph(nextNodes, edges);
    },
    [nodes, edges, setNodes, pushHistory, buildHistoryEntry, emitGraph]
  );

  // Rebuild RF state whenever the effective view or display options change.
  // Guard against identity-only churn (e.g. a 5s poll returning equal content):
  // skip the rebuild when the view payload is structurally unchanged.
  const lastViewSigRef = useRef('');
  useEffect(() => {
    const sig = JSON.stringify([
      effectiveView.id,
      effectiveView.graph,
      effectiveView.layout,
      layoutOptions,
      nodeTunables,
      showEdgeLabels,
      showNodeIds,
      showHandles,
      showNodeColorBar,
      topK,
    ]);
    if (sig === lastViewSigRef.current) return;
    lastViewSigRef.current = sig;
    const { nodes: nextNodes, edges: nextEdges } = toReactFlow(effectiveView, layoutOptions, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, topK, handleGroupLabelChange);
    setNodes(withParentsFirst(nextNodes));
    setEdges(nextEdges);
  }, [effectiveView, layoutOptions, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, topK, handleGroupLabelChange, setNodes, setEdges]);

  const emitLayout = useCallback(
    (nextNodes: Node[], viewport?: Viewport) => {
      if (!onChange) return;
      const groupById = new Map(nextNodes.filter((n) => (n.data as { node?: ViewNode }).node?.type === 'group').map((n) => [n.id, n]));
      const absolutePos = (n: Node): { x: number; y: number } => {
        if (!n.parentId) return n.position;
        const parent = groupById.get(n.parentId);
        if (!parent) return n.position;
        const pp = absolutePos(parent);
        return { x: pp.x + n.position.x, y: pp.y + n.position.y };
      };
      const nextPositions = { ...view.layout?.positions };
      for (const n of nextNodes) {
        const abs = absolutePos(n);
        nextPositions[n.id] = {
          x: abs.x,
          y: abs.y,
          parent: n.parentId || null,
        };
      }
      const layout: ViewLayout = {
        positions: nextPositions,
        viewport: viewport || view.layout?.viewport || { x: 0, y: 0, zoom: 1 },
        controls: {
          layoutOptions,
          routingTunables,
          nodeTunables: nodeTunables ?? DEFAULT_NODE_TUNABLES,
          showEdgeLabels,
          showNodeIds,
          showHandles,
          showNodeColorBar,
          backgroundVariant,
          topK,
        } as ViewLayout['controls'],
      };
      onChange({ layout });
    },
    [onChange, view, layoutOptions, routingTunables, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, backgroundVariant, topK]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      const id = `edge-${uuidv4()}`;
      // React Flow already snapped the drag to the closest handle within
      // connectionRadius — keep its choice; only fall back to the layout-
      // direction middle slot when no handle was picked.
      const rfHandles = handlesForDirection(layoutOptions.direction);
      const next = addEdge(
        {
          ...connection,
          id,
          type: edgeRoutingToType(layoutOptions.edgeRouting),
          sourceHandle: connection.sourceHandle ?? rfHandles.sourceHandle,
          targetHandle: connection.targetHandle ?? rfHandles.targetHandle,
          style: { stroke: 'var(--foreground-subtle)', strokeWidth: 1, opacity: 0.85 },
        },
        edges
      );
      setEdges(next);
      pushHistory(buildHistoryEntry(nodes, next));
      emitGraph(nodes, next);
    },
    [edges, setEdges, emitGraph, nodes, buildHistoryEntry, pushHistory, layoutOptions.direction, layoutOptions.edgeRouting]
  );

  // Persist parent assignments + positions (absolute coordinates) for a node
  // list. Used by groupSelection / addToGroup / removeFromGroup.
  const persistParents = useCallback(
    (nextNodes: Node[]) => {
      const groupById = new Map(nextNodes.filter((n) => (n.data as { node?: ViewNode }).node?.type === 'group').map((n) => [n.id, n]));
      const absolutePos = (n: Node): { x: number; y: number } => {
        if (!n.parentId) return n.position;
        const parent = groupById.get(n.parentId);
        if (!parent) return n.position;
        const pp = absolutePos(parent);
        return { x: pp.x + n.position.x, y: pp.y + n.position.y };
      };
      const nextPositions = { ...view.layout?.positions };
      for (const n of nextNodes) {
        const abs = absolutePos(n);
        nextPositions[n.id] = { x: abs.x, y: abs.y, parent: n.parentId || null };
      }
      const layout: ViewLayout = {
        positions: nextPositions,
        viewport: view.layout?.viewport || { x: 0, y: 0, zoom: 1 },
        controls: {
          layoutOptions,
          routingTunables,
          nodeTunables: nodeTunables ?? DEFAULT_NODE_TUNABLES,
          showEdgeLabels,
          showNodeIds,
          showHandles,
          showNodeColorBar,
          backgroundVariant,
          topK,
        } as ViewLayout['controls'],
      };
      onChange?.({ layout });
    },
    [onChange, view, layoutOptions, routingTunables, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, backgroundVariant, topK]
  );

  const groupSelection = useCallback(() => {
    const selectedEntityIds = nodes
      .filter((n) => n.selected && (n.data as { node: ViewNode }).node.type !== 'group')
      .map((n) => n.id);
    if (selectedEntityIds.length < 2) return;

    const groupId = `group-${uuidv4()}`;
    // Bounding box of the selection, in absolute coordinates (live child
    // positions are parent-relative, so add ancestors' positions).
    const absPos = (n: Node): { x: number; y: number } => {
      if (!n.parentId) return n.position;
      const parent = nodes.find((m) => m.id === n.parentId);
      if (!parent) return n.position;
      const pp = absPos(parent);
      return { x: n.position.x + pp.x, y: n.position.y + pp.y };
    };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (!selectedEntityIds.includes(n.id)) continue;
      const w = n.measured?.width ?? (n.data as { minWidth?: number }).minWidth ?? 180;
      const h = n.measured?.height ?? (n.data as { minHeight?: number }).minHeight ?? 100;
      const abs = absPos(n);
      minX = Math.min(minX, abs.x);
      minY = Math.min(minY, abs.y);
      maxX = Math.max(maxX, abs.x + w);
      maxY = Math.max(maxY, abs.y + h);
    }
    const padding = 24;
    const groupPos = { x: minX - padding, y: minY - padding };

    const groupViewNode: ViewNode = { id: groupId, type: 'group', label: `Group ${selectedEntityIds.length}` };
    const groupNode: Node = {
      id: groupId,
      type: 'group',
      position: groupPos,
      data: {
        node: groupViewNode,
        childCount: selectedEntityIds.length,
        minWidth: nodeTunables.entityNodeMinWidth,
        minHeight: nodeTunables.entityNodeMinHeight,
      },
      style: { width: maxX - minX + padding * 2, height: maxY - minY + padding * 2, border: 'none', padding: 0, background: 'transparent' },
    };
    const nextNodes: Node[] = [
      // React Flow requires parent nodes to appear before their children.
      groupNode,
      ...nodes.map((n) =>
        selectedEntityIds.includes(n.id)
          ? { ...n, parentId: groupId, position: { x: n.position.x - groupPos.x, y: n.position.y - groupPos.y } }
          : n
      ),
    ];
    setNodes(withParentsFirst(nextNodes));
    pushHistory(buildHistoryEntry(nextNodes, edges));
    emitGraph(nextNodes, edges);
    queueMicrotask(() => persistParents(nextNodes));
  }, [nodes, edges, setNodes, pushHistory, buildHistoryEntry, emitGraph, layoutOptions, routingTunables, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, backgroundVariant, topK, persistParents, nodeTunables]);

  // Add selected top-level entity nodes to the single selected group.
  const addToGroup = useCallback(() => {
    const group = nodes.find((n) => n.selected && (n.data as { node: ViewNode }).node.type === 'group');
    const entityIds = nodes
      .filter((n) => n.selected && (n.data as { node: ViewNode }).node.type !== 'group' && n.parentId !== group?.id)
      .map((n) => n.id);
    if (!group || entityIds.length === 0) return;
    const groupAbs = group.position;
    const nextNodes = withParentsFirst(nodes.map((n) => {
      if (!entityIds.includes(n.id)) return n;
      const abs = n.position; // top-level entities are already absolute
      return { ...n, parentId: group.id, position: { x: abs.x - groupAbs.x, y: abs.y - groupAbs.y } };
    }));
    setNodes(nextNodes);
    pushHistory(buildHistoryEntry(nextNodes, edges));
    emitGraph(nextNodes, edges);
    queueMicrotask(() => persistParents(nextNodes));
  }, [nodes, edges, setNodes, pushHistory, buildHistoryEntry, emitGraph, persistParents]);

  // Remove selected grouped nodes from their groups: they become top-level at
  // their current absolute positions.
  const removeFromGroup = useCallback(() => {
    const groupById = new Map(nodes.filter((n) => (n.data as { node: ViewNode }).node.type === 'group').map((n) => [n.id, n]));
    const absPos = (n: Node): { x: number; y: number } => {
      if (!n.parentId) return n.position;
      const parent = groupById.get(n.parentId);
      if (!parent) return n.position;
      const pp = absPos(parent);
      return { x: n.position.x + pp.x, y: n.position.y + pp.y };
    };
    const selectedGroupedIds = nodes
      .filter((n) => n.selected && n.parentId)
      .map((n) => n.id);
    if (selectedGroupedIds.length === 0) return;
    const nextNodes = withParentsFirst(nodes.map((n) =>
      selectedGroupedIds.includes(n.id) && n.parentId
        ? { ...n, parentId: undefined, position: absPos(n) }
        : n
    ));
    setNodes(nextNodes);
    pushHistory(buildHistoryEntry(nextNodes, edges));
    emitGraph(nextNodes, edges);
    queueMicrotask(() => persistParents(nextNodes));
  }, [nodes, edges, setNodes, pushHistory, buildHistoryEntry, emitGraph, persistParents]);

  const deleteSelection = useCallback(() => {
    const selectedNodeIds = new Set(
      nodes.filter((n) => n.selected).map((n) => n.id)
    );
    const selectedEdgeIds = new Set(edges.filter((e) => e.selected).map((e) => e.id));

    if (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0) return;

    const nextNodes = nodes.filter((n) => !selectedNodeIds.has(n.id));
    const nextEdges = edges.filter(
      (e) =>
        !selectedEdgeIds.has(e.id) &&
        !selectedNodeIds.has(e.source) &&
        !selectedNodeIds.has(e.target)
    );

    setNodes(withParentsFirst(nextNodes));
    setEdges(nextEdges);
    pushHistory(buildHistoryEntry(nextNodes, nextEdges));
    emitGraph(nextNodes, nextEdges);
  }, [nodes, edges, setNodes, setEdges, emitGraph, buildHistoryEntry, pushHistory]);

  const runAutoLayout = useCallback(async () => {
    if (!onChange) return;
    setAutoLayouting(true);
    try {
      const children = nodes.map((n) => ({
        id: n.id,
        width: 160,
        height: 60,
      }));

      const isLarge = (nodes.length || 0) >= 150 || (edges.length || 0) >= 600;

      const baseLayoutOptions: Record<string, string> = {
        'elk.algorithm': layoutOptions.algorithm,
        'elk.direction': layoutOptions.direction,
        'elk.spacing.nodeNode': String(routingTunables.elkNodeNodeSpacing),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(routingTunables.elkNodeNodeBetweenLayers),
        // Edge geometry is owned by React Flow's built-in edge types; ELK only
        // lays out nodes. Skip ELK edge routing entirely to avoid worker cost.
        'elk.layered.edgeRouting': 'NONE',
        'elk.layered.spacing.edgeEdgeBetweenLayers': String(routingTunables.elkEdgeEdgeBetweenLayers),
        'elk.layered.spacing.edgeNodeBetweenLayers': String(routingTunables.elkEdgeNodeBetweenLayers),
        'org.eclipse.elk.layered.crossingMinimization.strategy': isLarge ? 'NONE' : layoutOptions.crossingMinimization,
        'org.eclipse.elk.layered.crossingMinimization.greedySwitch.type': isLarge ? 'OFF' : layoutOptions.greedySwitch,
      };
      if (isLarge) {
        // Give the ELK worker a generous timeout on large graphs and make it deterministic/cheaper.
        baseLayoutOptions['org.eclipse.elk.core.options.EdgeRouting'] = 'NONE';
        baseLayoutOptions['org.eclipse.elk.common.priorityMethod'] = 'DUMMY';
        baseLayoutOptions['org.eclipse.elk.common.randomSeed'] = '42';
      }

      const elkGraph = {
        id: 'root',
        layoutOptions: baseLayoutOptions,
        children,
        edges: edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
      };
      const layout = await elk.layout(elkGraph);

      const positionMap = new Map<string, { x: number; y: number }>();
      for (const child of layout.children || []) {
        positionMap.set(child.id, { x: child.x ?? 0, y: child.y ?? 0 });
      }

      const nextNodes = nodes.map((n) => {
        const pos = positionMap.get(n.id);
        return pos ? { ...n, position: pos } : n;
      });
      setNodes(nextNodes);

      const nextPositions = { ...view.layout?.positions };
      for (const child of layout.children || []) {
        nextPositions[child.id] = {
          x: child.x ?? 0,
          y: child.y ?? 0,
          parent: view.layout?.positions?.[child.id]?.parent ?? null,
        };
      }
      const nextLayout: ViewLayout = {
        positions: nextPositions,
        viewport: view.layout?.viewport || { x: 0, y: 0, zoom: 1 },
      };

      pushHistory(buildHistoryEntry(nextNodes, edges, nextLayout));

      onChange({ layout: nextLayout });

      requestAnimationFrame(() => {
        fitView({ padding: 0.2, duration: 300 });
      });
    } catch (err) {
      logger.error('Auto-layout failed', { error: err });
    } finally {
      setAutoLayouting(false);
    }
  }, [nodes, edges, onChange, view, fitView, layoutOptions, routingTunables, setNodes]);

  const handleNodeDragStop = useCallback(
    (_event: any, _node: Node, movedNodes: Node[]) => {
      let nextNodes: Node[] = [];
      setNodes((currentNodes) => {
        nextNodes = withParentsFirst(currentNodes.map((n) => {
          const moved = movedNodes.find((m) => m.id === n.id);
          return moved ? { ...n, position: moved.position, parentId: moved.parentId } : n;
        }));
        return nextNodes;
      });

      // Defer emitLayout just past the current render so we don't call parent
      // setState during ViewEditorInner's render, but emit the same positions
      // we committed to local state rather than the raw React Flow movedNodes.
      queueMicrotask(() => {
        pushHistory(buildHistoryEntry(nextNodes, edges));
        emitLayout(nextNodes);
      });
    },
    [emitLayout, setNodes, buildHistoryEntry, edges, pushHistory]
  );

  const toggleTimeline = useCallback(() => {
    setShowTimeline((prev) => !prev);
    initialFitDone.current = false;
  }, []);

  const exitHistory = useCallback(() => {
    historyAbortRef.current?.abort();
    historyAbortRef.current = null;
    setHistoryLoading(false);
    setHistorySnapshot(null);
    setHistoryIndex(-1);
    setShowTimeline(false);
  }, []);

  const clearTimeline = useCallback(async () => {
    if (!serverId || !bankId || !view?.id) return;
    await viewsApi.clearTimeline(serverId, bankId, view.id);
    exitHistory();
  }, [serverId, bankId, view?.id, exitHistory]);

  // Only bubble selection up when it actually changed, so the parent's
  // setState doesn't refire the effect in a loop.
  const lastSelectionRef = useRef('');
  const stableOnSelectionChange = useCallback(
    (sel: { nodeIds: string[]; edgeIds: string[]; nodes: { id: string; type: string; parentId?: string }[] }) => {
      const sig = [...sel.nodeIds].sort().join(',') + '|' + [...sel.edgeIds].sort().join(',');
      if (sig === lastSelectionRef.current) return;
      lastSelectionRef.current = sig;
      onSelectionChange?.(sel);
    },
    [onSelectionChange]
  );

  useEffect(() => {
    const selectedNodeIds = nodes.filter((n) => n.selected).map((n) => n.id);
    const selectedEdgeIds = edges.filter((e) => e.selected).map((e) => e.id);
    stableOnSelectionChange({
      nodeIds: selectedNodeIds,
      edgeIds: selectedEdgeIds,
      nodes: nodes
        .filter((n) => n.selected)
        .map((n) => ({ id: n.id, type: (n.data as { node: ViewNode }).node.type, parentId: n.parentId })),
    });
  }, [nodes, edges, stableOnSelectionChange]);

  useImperativeHandle(
    ref,
    (): ViewEditorHandle => ({
      getSelectedItem: () => {
        const selectedNode = nodes.find((n) => n.selected);
        if (selectedNode) return { kind: 'node', id: selectedNode.id };
        const selectedEdge = edges.find((e) => e.selected);
        if (selectedEdge) return { kind: 'edge', id: selectedEdge.id };
        return null;
      },
      get runAutoLayout() {
        return runAutoLayout;
      },
      groupSelection,
      addToGroup,
      removeFromGroup,
      undo,
      redo,
      toggleTimeline,
      clearTimeline,
      get autoLayouting() {
        return autoLayouting;
      },
      get canUndo() {
        return historyIndexRef.current > 0;
      },
      get canRedo() {
        return historyIndexRef.current < historyRef.current.length - 1;
      },
      getNodes: () => nodes,
      getEdges: () => edges,
    }),
    [
      deleteSelection,
      nodes,
      edges,
      runAutoLayout,
      groupSelection,
      addToGroup,
      removeFromGroup,
      autoLayouting,
      undo,
      redo,
      toggleTimeline,
      clearTimeline,
    ]
  );
  const loadHistorySlice = useCallback(
    async (index: number) => {
      if (!serverId || !bankId || !view?.id || !view.timeline || index < 0 || index >= view.timeline.length) {
        return;
      }
      const slice = view.timeline[index];
      if (!slice?.snapshot_id) return;
      historyAbortRef.current?.abort();
      const controller = new AbortController();
      historyAbortRef.current = controller;
      setHistoryLoading(true);
      try {
        const snapshot = await viewsApi.getTimelineSnapshot(serverId, bankId, view.id, slice.snapshot_id);
        if (controller.signal.aborted) return;
        setHistorySnapshot(snapshot);
        setHistoryIndex(index);
      } catch (err) {
        logger.error('Failed to load timeline snapshot', { error: (err as Error).message });
      } finally {
        if (!controller.signal.aborted) {
          setHistoryLoading(false);
        }
      }
    },
    [serverId, bankId, view]
  );

  const goHistoryPrev = useCallback(() => {
    if (!view?.timeline || view.timeline.length === 0) return;
    const nextIndex = historyIndex >= 0 ? Math.max(0, historyIndex - 1) : view.timeline.length - 1;
    loadHistorySlice(nextIndex);
  }, [historyIndex, view, loadHistorySlice]);

  const goHistoryNext = useCallback(() => {
    if (!view?.timeline || historyIndex < 0 || historyIndex >= view.timeline.length - 1) return;
    loadHistorySlice(historyIndex + 1);
  }, [historyIndex, view, loadHistorySlice]);

  useEffect(() => {
    if (!showTimeline) {
      exitHistory();
      return;
    }
    if (view?.timeline?.length && historyIndex < 0) {
      loadHistorySlice(view.timeline.length - 1);
    }
  }, [showTimeline, view, historyIndex, loadHistorySlice, exitHistory]);

  // Re-fit the view whenever the timeline snapshot changes so the historical
  // graph is visible even if its saved positions lie outside the current
  // viewport.
  useEffect(() => {
    if (!showTimeline || !historySnapshot || nodes.length === 0) {
      return;
    }
    initialFitDone.current = false;
    const frame = requestAnimationFrame(() => {
      fitView({ padding: 0.2, duration: 300, includeHiddenNodes: false });
      initialFitDone.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [showTimeline, historySnapshot, nodes.length, fitView]);

  // Re-run ELK layout when ELK-related tunables change, so the spacing sliders
  // feel live. Debounce so dragging a slider doesn't thrash the worker.
  const elkTunablesHash = useMemo(
    () =>
      [
        routingTunables.elkNodeNodeSpacing,
        routingTunables.elkNodeNodeBetweenLayers,
        routingTunables.elkEdgeEdgeBetweenLayers,
        routingTunables.elkEdgeNodeBetweenLayers,
      ].join(':'),
    [routingTunables]
  );
  // Initialise to null so the first effect run records the hash WITHOUT
  // triggering a layout — the hash may change once saved tunables hydrate.
  const prevElkHashRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevElkHashRef.current === elkTunablesHash) return;
    const wasUnset = prevElkHashRef.current === null;
    prevElkHashRef.current = elkTunablesHash;
    if (wasUnset || autoLayouting) return;
    const timer = setTimeout(() => {
      runAutoLayout();
    }, 400);
    return () => clearTimeout(timer);
  }, [elkTunablesHash, autoLayouting, runAutoLayout]);

  const handleViewportChange = useCallback(
    (viewport: Viewport) => {
      if (!onChange) return;
      if (restoringViewportRef.current) return;
      if (viewportSaveTimeoutRef.current) {
        clearTimeout(viewportSaveTimeoutRef.current);
      }
      viewportSaveTimeoutRef.current = setTimeout(() => {
        viewportSaveTimeoutRef.current = null;
        onChange({
          layout: {
            ...view.layout,
            viewport,
          },
        });
      }, 300);
    },
    [onChange, view]
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const editingNode = target?.closest('.react-flow__node textarea') || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
      if (editingNode) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        onSave?.();
        return;
      }
      if (mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        deleteSelection();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [deleteSelection, undo, redo, onSave]);


  return (
    <div className="flex flex-col flex-1 min-h-0 h-full">
      <div className="flex flex-1 min-h-0 bg-surface-inset" style={{ minHeight: 0 }}>
        <div className="flex-1 min-h-0 h-full relative">
          {saving && true && (
            <div className="absolute top-2 left-2 z-10 text-xs text-foreground-subtle bg-surface-panel/80 px-2 py-1 rounded border border-border-default">
              Saving…
            </div>
          )}
          {/* Compute each group's bounding box from LIVE node state + measured
              sizes, so the dashed outline always wraps its contents exactly,
              even mid-drag. The group's origin is moved to the true top-left
              of its contents (a node box can only grow right/down), and
              children's local positions are counter-shifted so their
              absolute positions stay put. */}
          {(() => {
            const absPos = new Map<string, { x: number; y: number }>();
            for (const n of withParentsFirst(nodes)) {
              if (!n.parentId) absPos.set(n.id, n.position);
              else {
                const pp = absPos.get(n.parentId) ?? { x: 0, y: 0 };
                absPos.set(n.id, { x: n.position.x + pp.x, y: n.position.y + pp.y });
              }
            }
            const pad = 24;
            const boxes = new Map<string, { dx: number; dy: number; width: number; height: number }>();
            for (const n of nodes) {
              if ((n.data as { node?: ViewNode }).node?.type !== 'group') continue;
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              for (const c of nodes) {
                if (c.parentId !== n.id) continue;
                const a = absPos.get(c.id) ?? c.position;
                const w = c.measured?.width ?? (c.data as { minWidth?: number }).minWidth ?? nodeTunables.entityNodeMinWidth;
                const h = c.measured?.height ?? (c.data as { minHeight?: number }).minHeight ?? nodeTunables.entityNodeMinHeight;
                minX = Math.min(minX, a.x);
                minY = Math.min(minY, a.y);
                maxX = Math.max(maxX, a.x + w);
                maxY = Math.max(maxY, a.y + h);
              }
              if (minX === Infinity) continue;
              // Offsets are relative to the GROUP's origin (absolute minus group
              // absolute position) so the box can extend up/left via negative dx/dy.
              const gp = absPos.get(n.id) ?? n.position;
              boxes.set(n.id, {
                dx: minX - pad - gp.x,
                dy: minY - pad - gp.y,
                width: maxX - minX + pad * 2,
                height: maxY - minY + pad * 2,
              });
            }
            // Mirror the live boxes into the ref so the MiniMap's custom
            // nodeComponent (rendered in a different subtree) can read them.
            // Mutate in place — reassigning .current trips react-hooks/immutability.
            const boxRef = groupChildrenBoxRef.current;
            boxRef.clear();
            for (const [gid, b] of boxes) boxRef.set(gid, b);
            return (
              <ReactFlow
            nodes={nodes.map((n) => {
              const box = boxes.get(n.id);
              if (!box || (n.data as { node?: ViewNode }).node?.type !== 'group') return n;
              // Do NOT change n.position here — mutating it in the render
              // path fights React Flow's drag state. The box offset is applied
              // inside GroupNode via a negatively-offset inner div instead.
              return { ...n, data: { ...(n.data as object), childrenBox: box } };
            })}
            edges={edges}
            defaultEdgeOptions={defaultEdgeOptions}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeDragStop={handleNodeDragStop}
            connectionRadius={40}
            connectionMode={ConnectionMode.Loose}
            onMoveEnd={(_e, viewport) => handleViewportChange(viewport)}
            nodeTypes={NODE_TYPES}
            nodesDraggable={true}
            nodesConnectable={true}
            elementsSelectable={true}
            panOnDrag
            selectionKeyCode={'Shift'}
            multiSelectionKeyCode={['Meta', 'Control']}
            zoomOnScroll
            minZoom={0.05}
            maxZoom={4}
            onlyRenderVisibleElements={false}
            className="text-foreground-default h-full"
            colorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
            deleteKeyCode={null}
          >
            {backgroundVariant !== 'off' && (
              <Background
                color="var(--border-subtle)"
                gap={16}
                size={backgroundVariant === 'cross' ? 6 : 1}
                variant={
                  backgroundVariant === 'lines'
                    ? BackgroundVariant.Lines
                    : backgroundVariant === 'cross'
                    ? BackgroundVariant.Cross
                    : BackgroundVariant.Dots
                }
              />
            )}
            <Controls />
            <MiniMap
              nodeComponent={MiniMapGroupNode}
              nodeColor={(n) => {
                const vn = (n.data as { node?: ViewNode }).node;
                if (!vn || vn.type === 'group') {
                  // Translucent overlay so groups read as a tinted region over
                  // the child nodes they contain rather than a solid block.
                  return 'color-mix(in oklab, var(--accent-primary-solid) 18%, transparent)';
                }
                // Same palette as the entity node's color bar on the canvas.
                return colorForType(entityTypeForNode(vn));
              }}
              maskColor="rgba(0,0,0,0.5)"
              className="bg-surface-card border border-border-default"
            />
              </ReactFlow>
            );
          })()}
        </div>

        {showTimeline && (
          <div className="w-72 border-l border-border-default bg-surface-panel flex flex-col min-h-0">
            <div className="px-3 py-2 border-b border-border-default flex items-center justify-between">
              <span className="text-xs font-medium text-foreground-default">Timeline</span>
              <div className="flex items-center gap-2">
                {Array.isArray(view.timeline) && view.timeline.length > 0 && (
                  <button
                    type="button"
                    onClick={clearTimeline}
                    className="text-[10px] text-destructive hover:text-destructive-foreground"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowTimeline(false)}
                  className="text-[10px] text-foreground-subtle hover:text-foreground-default"
                >
                  Close
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1 min-h-0">
              {historyLoading && (
                <div className="text-xs text-foreground-subtle p-2">Loading snapshot…</div>
              )}
              {(!view.timeline || !Array.isArray(view.timeline) || view.timeline.length === 0) && !historyLoading && (
                <div className="text-xs text-foreground-subtle p-2">No history yet.</div>
              )}
              {Array.isArray(view.timeline) && view.timeline.map((slice, idx) => {
                const isActive = historyIndex === idx;
                return (
                  <button
                    key={slice.id}
                    type="button"
                    onClick={() => loadHistorySlice(idx)}
                    className={cn(
                      'w-full text-left px-2 py-1.5 rounded text-[11px]',
                      isActive ? 'bg-accent-primary-bg text-accent-primary-fg' : 'hover:bg-surface-card text-foreground-muted'
                    )}
                  >
                    <div className="font-medium">{slice.summary}</div>
                    <div className="text-[10px] opacity-80">{new Date(slice.at).toLocaleString()}</div>
                    {slice.details && (
                      <div className="text-[10px] mt-0.5 flex gap-2">
                        {typeof slice.details.added_nodes === 'number' && (
                          <span>+{slice.details.added_nodes}</span>
                        )}
                        {typeof slice.details.updated_nodes === 'number' && (
                          <span>~{slice.details.updated_nodes}</span>
                        )}
                        {typeof slice.details.removed_nodes === 'number' && (
                          <span>-{slice.details.removed_nodes}</span>
                        )}
                        {typeof slice.details.added_edges === 'number' && (
                          <span>+{slice.details.added_edges} edges</span>
                        )}
                        {typeof slice.details.updated_edges === 'number' && (
                          <span>~{slice.details.updated_edges} edges</span>
                        )}
                        {typeof slice.details.removed_edges === 'number' && (
                          <span>-{slice.details.removed_edges} edges</span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="px-2 py-2 border-t border-border-default flex items-center justify-between">
              <button
                type="button"
                onClick={goHistoryPrev}
                disabled={historyIndex <= 0}
                className="text-[11px] px-2 py-1 rounded bg-surface-card text-foreground-muted disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                onClick={goHistoryNext}
                disabled={historyIndex < 0 || historyIndex >= (view.timeline?.length ?? 0) - 1}
                className="text-[11px] px-2 py-1 rounded bg-surface-card text-foreground-muted disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}

      </div>
    </div>
  );
});


const ViewEditor = forwardRef<ViewEditorHandle, ViewEditorProps>(function ViewEditor(props, ref) {
  return (
    <ReactFlowProvider>
      <ViewEditorInner {...props} ref={ref} />
    </ReactFlowProvider>
  );
});

export default ViewEditor;

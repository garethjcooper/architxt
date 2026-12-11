'use client';

import { useEffect, useDeferredValue, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Search, Loader2 } from 'lucide-react';
import { formatRelative, getLastRefreshedAt, getRoleScopeLabel, isCandidateNode, isCandidateEdge, loadRoleScopeMap, type RoleScopeMaps } from '@/lib/contextual-graph/display';
import { VirtualList } from '@/components/ui/virtual-list';
import type { DisplayNode, DisplayEdge } from './page';

export interface CandidatesTabProps {
  nodes: DisplayNode[];
  edges: DisplayEdge[];
  nodeById: Map<string, DisplayNode>;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  loading?: boolean;
}

type CandidateFilter = 'all' | 'nodes' | 'edges';

export function CandidatesTab({
  nodes,
  edges,
  nodeById,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  loading,
}: CandidatesTabProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CandidateFilter>('all');
  const [roleMaps, setRoleMaps] = useState<RoleScopeMaps>({ roleScopeMap: {}, roleLabelMap: {} });

  useEffect(() => {
    loadRoleScopeMap().then(setRoleMaps).catch(() => {
      // ignore; helpers fall back to role-id formatting
    });
  }, []);

  const deferredSearch = useDeferredValue(search);
  const isSearchPending = search !== deferredSearch;

  const discoveredNodes = useMemo(
    () => nodes.filter((n) => isCandidateNode(n)).sort((a, b) => a.label.localeCompare(b.label)),
    [nodes]
  );
  const discoveredEdges = useMemo(
    () =>
      edges
        .filter((e) => isCandidateEdge(e))
        .sort((a, b) => {
          const aKey = `${a.source_id}|${a.target_id}`;
          const bKey = `${b.source_id}|${b.target_id}`;
          return aKey.localeCompare(bKey);
        }),
    [edges]
  );

  const filteredNodes = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return discoveredNodes;
    return discoveredNodes.filter(
      (n) =>
        n.label.toLowerCase().includes(q) ||
        n.id.toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q)
    );
  }, [discoveredNodes, deferredSearch]);

  const filteredEdges = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return discoveredEdges;
    return discoveredEdges.filter((e) => {
      const source = nodeById.get(e.source_id)?.label || e.source_id;
      const target = nodeById.get(e.target_id)?.label || e.target_id;
      const text = `${e.detail || ''} ${e.label || ''} ${e.type || ''} ${source} ${target}`.toLowerCase();
      return text.includes(q);
    });
  }, [discoveredEdges, deferredSearch, nodeById]);

  const showNodes = filter === 'all' || filter === 'nodes';
  const showEdges = filter === 'all' || filter === 'edges';

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-3 pb-2 border-b border-border-default shrink-0">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search candidates..."
            className="h-8 pl-8 text-xs bg-surface-card border-border-default text-foreground-default placeholder:text-foreground-subtle"
          />
        </div>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as CandidateFilter)}
          className="h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none"
        >
          <option value="all">All</option>
          <option value="nodes">Nodes</option>
          <option value="edges">Edges</option>
        </select>
        <span className="text-xs font-mono text-accent-tertiary-fg bg-surface-inset border border-accent-tertiary-bd px-2 py-0.5 rounded ml-auto">
          {filteredNodes.length} node{filteredNodes.length !== 1 ? 's' : ''} / {filteredEdges.length} edge
          {filteredEdges.length !== 1 ? 's' : ''}
          {isSearchPending && (
            <span className="ml-1 inline-flex items-center">
              <Loader2 className="h-3 w-3 animate-spin" />
            </span>
          )}
        </span>
      </div>

      <div className="flex-1 min-h-0 flex mt-2 gap-2">
        <div className="min-h-0 rounded-md overflow-hidden bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1">
          {showNodes && (
            <>
              <div className="h-10 px-3 border-b border-border-default bg-accent-tertiary-bg text-accent-tertiary-fg flex items-center justify-between shrink-0">
                <span className="font-medium text-sm">Discovered nodes</span>
                <span className="text-xs font-mono text-accent-tertiary-fg bg-surface-inset border border-accent-tertiary-bd px-2 py-0.5 rounded">
                  {filteredNodes.length}
                </span>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden p-1.5">
                {loading ? (
                  <div className="p-3 space-y-2">
                    <Skeleton className="h-10 w-full bg-surface-panel" />
                    <Skeleton className="h-10 w-full bg-surface-panel" />
                  </div>
                ) : filteredNodes.length === 0 ? (
                  <div className="text-[11px] text-foreground-subtle px-2 py-3">No discovered nodes.</div>
                ) : (
                  <VirtualList
                    items={filteredNodes}
                    estimateSize={58}
                    overscan={10}
                    getItemKey={(_, node) => node.id}
                    className="h-full"
                    itemClassName="px-0.5 py-0.5"
                    renderItem={(node) => {
                      const active = selectedNodeId === node.id;
                      const typeLine = node.type && !node.id.startsWith(`${node.type}:`) ? `${node.type}:${node.id}` : node.id;
                      const lastRefreshed = getLastRefreshedAt(node.modelRefs);
                      return (
                        <button
                          type="button"
                          onClick={() => onSelectNode(node.id)}
                          className={cn(
                            'w-full rounded border bg-overlay px-1.5 py-1 text-left transition-colors',
                            active ? 'border-accent-tertiary-bd bg-accent-tertiary-bg' : 'border-border-subtle hover:bg-surface-card'
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex flex-col gap-0 min-w-0">
                              <div className="text-xs text-foreground-default truncate">{node.label}</div>
                              <div className="text-[10px] text-foreground-subtle truncate">{typeLine}</div>
                            </div>
                            <span className="text-[10px] text-foreground-placeholder shrink-0">{formatRelative(lastRefreshed)}</span>
                          </div>
                          {node.modelRefs.length > 0 && (
                            <div className="flex items-center gap-1 flex-wrap mt-0.5">
                              {node.modelRefs.map((ref, i) => (
                                <Badge key={i} variant="outline" className="text-[9px] px-1 py-0 border-border-default text-foreground-subtle">
                                  {getRoleScopeLabel(ref.model_ext_id || ref.ext_id, roleMaps.roleScopeMap)}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </button>
                      );
                    }}
                  />
                )}
              </div>
            </>
          )}

          {showEdges && (
            <>
              {showNodes && <div className="h-px bg-surface-panel" />}
              <div className="h-10 px-3 border-b border-border-default bg-accent-tertiary-bg text-accent-tertiary-fg flex items-center justify-between shrink-0">
                <span className="font-medium text-sm">Discovered edges</span>
                <span className="text-xs font-mono text-accent-tertiary-fg bg-surface-inset border border-accent-tertiary-bd px-2 py-0.5 rounded">
                  {filteredEdges.length}
                </span>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden p-1.5">
                {loading ? (
                  <div className="p-3 space-y-2">
                    <Skeleton className="h-10 w-full bg-surface-panel" />
                    <Skeleton className="h-10 w-full bg-surface-panel" />
                  </div>
                ) : filteredEdges.length === 0 ? (
                  <div className="text-[11px] text-foreground-subtle px-2 py-3">No discovered edges.</div>
                ) : (
                  <VirtualList
                    items={filteredEdges}
                    estimateSize={58}
                    overscan={10}
                    getItemKey={(_, edge) => edge.id}
                    className="h-full"
                    itemClassName="px-0.5 py-0.5"
                    renderItem={(edge) => {
                      const active = selectedEdgeId === edge.id;
                      const source = nodeById.get(edge.source_id);
                      const target = nodeById.get(edge.target_id);
                      const lastRefreshed = getLastRefreshedAt(edge.modelRefs);
                      return (
                        <button
                          type="button"
                          onClick={() => onSelectEdge(edge.id)}
                          className={cn(
                            'w-full text-left rounded border px-1.5 py-1 transition-colors',
                            active ? 'bg-accent-tertiary-bg border-accent-tertiary-bd' : 'bg-overlay border-border-subtle hover:bg-surface-card'
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs text-foreground-default truncate">{edge.detail || edge.label || edge.type || 'Edge'}</div>
                              <div className="text-[10px] text-foreground-subtle truncate">
                                {source?.label || edge.source_id} → {target?.label || edge.target_id}
                              </div>
                            </div>
                            <span className="text-[10px] text-foreground-placeholder shrink-0">{formatRelative(lastRefreshed)}</span>
                          </div>
                          {edge.modelRefs.length > 0 && (
                            <div className="flex items-center gap-1 flex-wrap mt-0.5">
                              {edge.modelRefs.map((ref, i) => (
                                <Badge key={i} variant="outline" className="text-[9px] px-1 py-0 border-border-default text-foreground-subtle">
                                  {getRoleScopeLabel(ref.model_ext_id || ref.ext_id, roleMaps.roleScopeMap)}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </button>
                      );
                    }}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

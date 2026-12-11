'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Card } from '@/components/ui/card';
import { RefreshCw, Search, AlertCircle, CheckCircle2, Loader2, MessageSquareText } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { formatDistanceToNow } from 'date-fns';
import { mentalModelsApi, hindsightApi } from '@/lib/api/client';
import { EnvelopeViewer } from '@/components/envelope-viewer';
import { mentalModelContentToStepSummary } from '@/app/workspace/_components/model-content-utils';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EnvelopeControls } from '@/components/envelope-controls';
import { getRoleScopeLabel, getRoleLabel, getDerivationScope, type ModelRef, type DisplayNode, type DisplayEdge, loadRoleScopeMap } from '@/lib/contextual-graph/display';
import { HindsightIcon } from '@/components/icons/hindsight-icon';
import type { MentalModelEnvelope } from '@/lib/api/client';
import { SystemTemplateQueryPreviewDialog } from './system-template-query-preview-dialog';
import { VirtualList } from '@/components/ui/virtual-list';

const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'empty', label: 'Empty' },
  { value: 'failed', label: 'Failed' },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]['value'];

function getRefStatus(ref: ModelRef): 'empty' | 'failed' | 'ok' | 'other' {
  if (ref.last_refresh_status === 'error') return 'failed';
  if (ref.last_refresh_status === 'ok' && ref.last_refresh_empty_envelope) return 'empty';
  if (ref.last_refresh_status === 'ok') return 'ok';
  return 'other';
}

function getScopeLabel(ref: ModelRef, nodes?: DisplayNode[], edges?: DisplayEdge[]): string {
  const scope = ref.scope;
  if (!scope) return '-';
  if ('node_id' in scope) {
    const node = nodes?.find((n) => n.id === scope.node_id);
    return node ? `${node.label} (${scope.node_id})` : scope.node_id;
  }
  if ('source_id' in scope && 'target_id' in scope) {
    const source = nodes?.find((n) => n.id === scope.source_id);
    const target = nodes?.find((n) => n.id === scope.target_id);
    return `${source?.label || scope.source_id} → ${target?.label || scope.target_id}`;
  }
  if ('seed_id' in scope) {
    return `seed: ${scope.seed_id}`;
  }
  return '-';
}

const isTerminalStatus = (s: string) => ['completed', 'failed', 'acknowledged', 'cancelled', 'canceled'].includes(s);

type PendingOp = {
  pop_id: number;
  pop_operation_id: string;
  pop_ext_id: string | null;
  pop_action: string;
  pop_status: string;
  pop_error_message: string | null;
  pop_updated_at: string;
};

type ContentResult = {
  ext_id: string;
  found: boolean;
  content: string | object | null;
  content_hash: string | null;
  updated_at: string | null;
  envelope?: MentalModelEnvelope | null;
};

export interface MentalModelsTabProps {
  serverId: number | null;
  bankId: string | null;
  modelRefs: ModelRef[];
  nodes?: DisplayNode[];
  edges?: DisplayEdge[];
  isActive?: boolean;
}

export function MentalModelsTab({ serverId, bankId, modelRefs, nodes, edges, isActive }: MentalModelsTabProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(false);
  const [contents, setContents] = useState<Record<string, ContentResult>>({});
  const [contentErrors, setContentErrors] = useState<Record<string, string>>({});
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set());
  const [pendingOps, setPendingOps] = useState<PendingOp[]>([]);
  const [selectedExtId, setSelectedExtId] = useState<string | null>(null);
  const [selectedRefIds, setSelectedRefIds] = useState<Set<string>>(new Set());
  const [panelWidth, setPanelWidth] = useState(45);
  const [confirmRefreshAllOpen, setConfirmRefreshAllOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [queryDialogRef, setQueryDialogRef] = useState<ModelRef | null>(null);
  const [queryLoading, setQueryLoading] = useState(false);
  const [queryResult, setQueryResult] = useState<string | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [plainView, setPlainView] = useState(false);
  const activeRefreshIdsRef = useRef<Set<string>>(new Set());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isResizingRef = useRef(false);
  const resizeStartXRef = useRef(0);
  const resizeStartWidthRef = useRef(45);
  const containerWidthRef = useRef(0);
  const [roleScopeMap, setRoleScopeMap] = useState<Record<string, string>>({});
  const [roleLabelMap, setRoleLabelMap] = useState<Record<string, string>>({});

  useEffect(() => {
    loadRoleScopeMap().then(({ roleScopeMap: scopeMap, roleLabelMap: labelMap }) => {
      setRoleScopeMap(scopeMap);
      setRoleLabelMap(labelMap);
    });
  }, []);

  const refs = useMemo(() => {
    const byId = new Map<string, ModelRef>();
    for (const ref of modelRefs) {
      const id = ref.ext_id || ref.model_ext_id || '';
      if (!id) continue;
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, ref);
        continue;
      }
      // Prefer the ref with a refresh status; if both have one, prefer the latest.
      const existingHasStatus = !!existing.last_refresh_status;
      const refHasStatus = !!ref.last_refresh_status;
      if (refHasStatus && !existingHasStatus) {
        byId.set(id, ref);
      } else if (existingHasStatus && refHasStatus) {
        const existingTime = existing.last_refresh_at ? new Date(existing.last_refresh_at).getTime() : 0;
        const refTime = ref.last_refresh_at ? new Date(ref.last_refresh_at).getTime() : 0;
        if (refTime > existingTime) {
          byId.set(id, ref);
        }
      }
    }
    return Array.from(byId.values());
  }, [modelRefs]);

  const deferredSearch = useDeferredValue(search);
  const isSearchPending = search !== deferredSearch;

  const filteredRefs = useMemo(() => {
    let list = refs;
    const q = deferredSearch.trim().toLowerCase();
    if (q) {
      list = list.filter((r) => {
        const id = (r.ext_id || '').toLowerCase();
        const role = (r.model_ext_id || '').toLowerCase();
        const roleLabel = getRoleLabel(r.model_ext_id, roleLabelMap).toLowerCase();
        const roleScopeLabel = getRoleScopeLabel(r.model_ext_id, roleScopeMap).toLowerCase();
        const scopeLabel = getScopeLabel(r, nodes, edges).toLowerCase();
        const errorMessage = (r.last_refresh_error || '').toLowerCase();
        return (
          id.includes(q) ||
          role.includes(q) ||
          roleLabel.includes(q) ||
          roleScopeLabel.includes(q) ||
          scopeLabel.includes(q) ||
          errorMessage.includes(q)
        );
      });
    }
    if (statusFilter !== 'all') {
      list = list.filter((r) => {
        const status = getRefStatus(r);
        return statusFilter === 'empty' ? status === 'empty' : status === 'failed';
      });
    }
    return list;
  }, [refs, deferredSearch, roleLabelMap, roleScopeMap, statusFilter, nodes, edges]);

  const selectedRef = useMemo(() => filteredRefs.find((r) => (r.ext_id || null) === selectedExtId) || null, [filteredRefs, selectedExtId]);
  const selectedContent = selectedExtId ? contents[selectedExtId] || null : null;
  const selectedContentError = selectedExtId ? contentErrors[selectedExtId] || null : null;

  // Main-table multi-select helpers
  const toggleRefSelection = useCallback((extId: string) => {
    setSelectedRefIds((prev) => {
      const next = new Set(prev);
      if (next.has(extId)) next.delete(extId);
      else next.add(extId);
      return next;
    });
  }, []);

  const visibleRefIds = useMemo(() => filteredRefs.map((r) => r.ext_id || ''), [filteredRefs]);
  const isAllVisibleRefsSelected = visibleRefIds.length > 0 && visibleRefIds.every((id) => selectedRefIds.has(id));
  const isSomeVisibleRefsSelected = visibleRefIds.length > 0 && visibleRefIds.some((id) => selectedRefIds.has(id)) && !isAllVisibleRefsSelected;

  const toggleAllVisibleRefs = useCallback(() => {
    setSelectedRefIds((prev) => {
      const next = new Set(prev);
      if (visibleRefIds.every((id) => next.has(id))) {
        visibleRefIds.forEach((id) => next.delete(id));
      } else {
        visibleRefIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }, [visibleRefIds]);

  const fetchPendingOps = useCallback(async () => {
    if (!serverId || !bankId) {
      setPendingOps([]);
      return;
    }
    try {
      const res = await hindsightApi.listOperations(serverId, bankId, true);
      setPendingOps(res.operations || []);
    } catch {
      // silent
    }
  }, [serverId, bankId]);

  useEffect(() => {
    if (!serverId || !bankId) {
      setPendingOps([]);
      return;
    }
    fetchPendingOps();
    const id = setInterval(fetchPendingOps, 5000);
    return () => clearInterval(id);
  }, [serverId, bankId, fetchPendingOps]);

  const runHealthCheck = useCallback(async (extIds: string[], opts: { silent?: boolean } = {}) => {
    if (!serverId || !bankId || extIds.length === 0) return;
    try {
      if (!opts.silent) setLoading(true);
      const results = await Promise.all(
        extIds.map(async (extId) => {
          try {
            return await mentalModelsApi.fetchContent(serverId, bankId, extId);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            setContentErrors((prev) => ({ ...prev, [extId]: message }));
            return null;
          }
        })
      );
      setContents((prev) => {
        const next = { ...prev };
        for (const r of results) if (r) next[r.ext_id] = r;
        return next;
      });
      return results.filter(Boolean);
    } catch (err) {
      if (!opts.silent) {
        const message = err instanceof Error ? err.message : String(err);
        toast.error(`Content fetch failed: ${message}`);
      }
    } finally {
      if (!opts.silent) setLoading(false);
    }
  }, [serverId, bankId]);

  useEffect(() => {
    if (!serverId || !bankId) return;

    const nextActive = new Set(
      pendingOps
        .filter((op) => ['refresh', 'mental_model_refresh'].includes(op.pop_action) && !isTerminalStatus(op.pop_status))
        .map((op) => op.pop_operation_id),
    );

    const justCompleted = pendingOps.filter(
      (op) =>
        ['refresh', 'mental_model_refresh'].includes(op.pop_action) &&
        op.pop_status === 'completed' &&
        activeRefreshIdsRef.current.has(op.pop_operation_id),
    );

    activeRefreshIdsRef.current = nextActive;
    if (justCompleted.length === 0) return;

    const targets = justCompleted
      .map((op) => op.pop_ext_id)
      .filter((extId): extId is string => Boolean(extId));
    if (targets.length === 0) return;

    runHealthCheck(targets, { silent: true });
  }, [pendingOps, serverId, bankId, runHealthCheck]);

  const getOperationForRow = (extId?: string) => {
    if (!extId) return null;
    return pendingOps
      .filter((op) => op.pop_ext_id === extId && ['refresh', 'mental_model_refresh'].includes(op.pop_action) && !isTerminalStatus(op.pop_status))
      .sort((a, b) => new Date(b.pop_updated_at).getTime() - new Date(a.pop_updated_at).getTime())[0];
  };

  const handleSelectRow = useCallback(async (ref: ModelRef) => {
    const extId = ref.ext_id || null;
    setSelectedExtId(extId);
    if (extId) {
      await runHealthCheck([extId], { silent: true });
    }
  }, [runHealthCheck]);

  // Refresh data when the tab becomes active or the bank scope changes.
  useEffect(() => {
    if (!isActive || !serverId || !bankId) return;
    fetchPendingOps();
    if (selectedExtId) {
      runHealthCheck([selectedExtId], { silent: true });
    }
  }, [isActive, serverId, bankId, selectedExtId, fetchPendingOps, runHealthCheck]);

  // Refresh selected refs in the main table.
  const handleRefreshSelected = useCallback(async (extIds?: string[]) => {
    if (!serverId || !bankId) {
      toast.error('Select a server and bank first');
      return;
    }
    const targets = extIds?.length ? extIds : Array.from(selectedRefIds).filter(Boolean);
    if (targets.length === 0) {
      toast.error('Select at least one mental model');
      return;
    }
    setRefreshingIds((prev) => {
      const next = new Set(prev);
      for (const id of targets) next.add(id);
      return next;
    });

    const results = await Promise.all(
      targets.map(async (extId) => {
        try {
          await mentalModelsApi.refresh({ server_id: serverId, bank_id: bankId, ext_id: extId });
          return { extId, success: true };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return { extId, success: false, message };
        }
      })
    );

    setRefreshingIds((prev) => {
      const next = new Set(prev);
      for (const id of targets) next.delete(id);
      return next;
    });

    const succeeded = results.filter((r) => r.success);
    const failed = results.filter((r) => !r.success);
    if (failed.length === 0) {
      toast.success(`Refresh queued for ${succeeded.length} model${succeeded.length === 1 ? '' : 's'}`);
    } else {
      toast.error(`${failed.length} refresh${failed.length === 1 ? '' : 'es'} failed`, {
        description: failed.map((f) => `${f.extId}: ${f.message}`).join('\n'),
      });
    }
    await fetchPendingOps();
  }, [serverId, bankId, selectedRefIds, fetchPendingOps]);

  const handleDeleteSelected = useCallback(async () => {
    if (!serverId || !bankId) {
      toast.error('Select a server and bank first');
      return;
    }
    const targets = Array.from(selectedRefIds).filter(Boolean);
    if (targets.length === 0) {
      toast.error('Select at least one mental model');
      return;
    }
    try {
      const result = await hindsightApi.deleteMentalModels(serverId, bankId, targets);
      if (result.failed_count && result.failed_count > 0) {
        toast.error(`${result.failed_count} deletion${result.failed_count === 1 ? '' : 's'} failed`, {
          description: result.failed?.map((f) => `${f.ext_id}: ${f.error}`).join('\n'),
        });
      } else {
        toast.success(`Deleted ${result.deleted_count ?? targets.length} mental model${(result.deleted_count ?? targets.length) === 1 ? '' : 's'} from Hindsight`);
      }
      setSelectedRefIds(new Set());
      setSelectedExtId(null);
      await fetchPendingOps();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error('Failed to delete selected mental models', { description: message });
    }
  }, [serverId, bankId, selectedRefIds, fetchPendingOps]);

  const handleQuery = useCallback(async (ref: ModelRef) => {
    const modelExtId = ref.model_ext_id || ref.ext_id;
    const extId = ref.ext_id;
    if (!modelExtId) {
      toast.error('Query preview is not available for this model');
      return;
    }
    setQueryDialogRef(ref);
    setQueryLoading(true);
    setQueryResult(null);
    setQueryError(null);
    try {
      const all = await mentalModelsApi.list({ limit: 1000 });
      // Prefer the actual attached mental model, then fall back to a system template with the same ext_id.
      const model = all.find((m) => extId && m.ext_id === extId)
        || all.find((m) => m.is_system_template && m.ext_id === modelExtId);
      if (!model) {
        throw new Error(`No mental model found for model "${modelExtId}"`);
      }
      const res = await mentalModelsApi.composePreview([
        {
          model_ext_id: modelExtId,
          returns: modelExtId,
          source_query: model.source_query || '',
        },
      ]);
      const row = res.results[0];
      if (row?.compose_error) {
        setQueryError(row.compose_error);
      } else {
        setQueryResult(row?.composed_query ?? null);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setQueryError(message);
      toast.error(`Failed to compose query: ${message}`);
    } finally {
      setQueryLoading(false);
    }
  }, []);

  const closeQueryDialog = useCallback(() => {
    setQueryDialogRef(null);
    setQueryResult(null);
    setQueryError(null);
  }, []);

  const formatPreview = (result: ContentResult | null, error: string | null): React.ReactNode => {
    if (error) return <div className="text-xs text-destructive-fg/90 whitespace-pre-wrap font-mono bg-destructive-bg rounded border border-destructive-bd p-3">{`Error:\n${error}`}</div>;
    if (!result) return '';
    if (result.content == null) {
      return <div className="h-full flex items-center justify-center text-xs text-foreground-subtle">No content available</div>;
    }
    // Always render through the standard envelope viewer. Plain text/non-envelope
    // content is wrapped as a narrative-only envelope by the helper below.
    return (
      <EnvelopeViewer
        envelope={mentalModelContentToStepSummary(result.ext_id || 'Content', result)}
        title="Content"
        className="h-full"
      />
    );
  };

  const formatPreviewText = (result: ContentResult | null, error: string | null): string => {
    if (error) return `Error:\n${error}`;
    if (!result) return '';
    if (result.content != null) {
      return typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2);
    }
    return 'No content available';
  };

  const copyContent = useCallback(() => {
    const text = formatPreviewText(selectedContent, selectedContentError);
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => toast.success('Content copied to clipboard'));
  }, [selectedContent, selectedContentError]);

  const saveContentMd = useCallback(() => {
    const text = formatPreviewText(selectedContent, selectedContentError);
    if (!text) return;
    const extId = selectedExtId || 'model';
    const blob = new Blob([text], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${extId.replace(/[^a-zA-Z0-9\\-_]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, [selectedContent, selectedContentError, selectedExtId]);

  // Resize handlers
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    resizeStartXRef.current = e.clientX;
    resizeStartWidthRef.current = panelWidth;
    containerWidthRef.current = containerRef.current?.getBoundingClientRect().width ?? window.innerWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [panelWidth]);

  const handleResizeMove = useCallback((e: MouseEvent) => {
    if (!isResizingRef.current) return;
    const dx = e.clientX - resizeStartXRef.current;
    const containerWidth = containerWidthRef.current;
    if (!containerWidth) return;
    const deltaPercent = (dx / containerWidth) * 100;
    // Reverse direction: dragging the resizer left expands the right-hand content panel.
    const next = Math.min(70, Math.max(20, resizeStartWidthRef.current - deltaPercent));
    setPanelWidth(next);
  }, []);

  const handleResizeEnd = useCallback(() => {
    if (!isResizingRef.current) return;
    isResizingRef.current = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => handleResizeMove(e);
    const onUp = () => handleResizeEnd();
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [handleResizeMove, handleResizeEnd]);

  return (
    <div ref={containerRef} className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between gap-2 border-b border-border-default pb-2 shrink-0">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle pointer-events-none" />
          <Input
            type="search"
            placeholder="Search by id, role, entity name or error..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 pl-8 pr-2 bg-surface-card border-border-default text-foreground-default placeholder:text-foreground-subtle text-xs"
          />
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 rounded bg-surface-panel text-foreground-faint hover:text-foreground-default hover:bg-surface-panel disabled:opacity-30 transition-colors"
            disabled={!serverId || !bankId || refreshingIds.size > 0 || filteredRefs.length === 0 || selectedRefIds.size === 0}
            onClick={() => setConfirmRefreshAllOpen(true)}
            title="Refresh selected mental models"
          >
            <RefreshCw className={cn('h-4 w-4', refreshingIds.size > 0 && 'animate-spin')} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 rounded bg-surface-panel text-destructive-fg hover:text-destructive-fg hover:bg-destructive-bg disabled:opacity-30 transition-colors"
            disabled={!serverId || !bankId || filteredRefs.length === 0 || selectedRefIds.size === 0}
            onClick={() => setConfirmDeleteOpen(true)}
            title="Delete selected mental models from Hindsight"
          >
            <HindsightIcon className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex mt-2 overflow-hidden">
        {/* Table */}
        <div
          className="min-w-0 rounded-md overflow-hidden bg-surface-card border border-on-dark/[0.08] flex flex-col"
          style={{ width: `${100 - panelWidth}%` }}
        >
          <div className="h-10 px-3 border-b border-border-default bg-accent-primary-bg text-accent-primary-fg flex items-center justify-between shrink-0">
            <span className="font-medium text-sm">Mental Models</span>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1">
                {STATUS_FILTERS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setStatusFilter(f.value)}
                    className={`text-[10px] px-2 py-0.5 rounded border transition-colors ${
                      statusFilter === f.value
                        ? 'bg-accent-secondary-bg border-accent-secondary-bd text-accent-secondary-fg'
                        : 'bg-surface-card border-border-default text-foreground-subtle hover:bg-surface-panel'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <span className="text-xs font-mono text-accent-primary-fg bg-surface-inset border border-accent-primary-bd px-2 py-0.5 rounded">
                {filteredRefs.length} ({selectedRefIds.size})
                {isSearchPending && (
                  <span className="ml-1 inline-flex items-center">
                    <Loader2 className="h-3 w-3 animate-spin" />
                  </span>
                )}
              </span>
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-hidden flex flex-col p-0">
            <div className="shrink-0 border-b border-border-default hover:bg-transparent px-2 py-2 flex text-xs uppercase text-foreground-faint font-medium">
              <div className="w-10 px-0.5">
                <Checkbox
                  checked={isAllVisibleRefsSelected}
                  indeterminate={isSomeVisibleRefsSelected}
                  onCheckedChange={toggleAllVisibleRefs}
                  aria-label="Select all visible mental models"
                />
              </div>
              <div className="w-[16%] px-3">Model</div>
              <div className="w-[8%] px-3">Scope</div>
              <div className="w-[16%] px-3">Target</div>
              <div className="flex-1 px-3">External ID</div>
              <div className="w-28 px-3">Fetched</div>
              <div className="w-28 px-3">Refresh state</div>
              <div className="w-10 px-3" />
            </div>
            <div className="flex-1 min-h-0">
              {loading && filteredRefs.length === 0 ? (
                <div className="p-3 space-y-2">
                  <Skeleton className="h-10 w-full bg-surface-panel" />
                  <Skeleton className="h-10 w-full bg-surface-panel" />
                  <Skeleton className="h-10 w-full bg-surface-panel" />
                  <Skeleton className="h-10 w-full bg-surface-panel" />
                  <Skeleton className="h-10 w-full bg-surface-panel" />
                </div>
              ) : filteredRefs.length === 0 ? (
                <div className="text-center py-8 text-xs text-foreground-subtle">
                  {search.trim() ? 'No model refs match your search.' : 'No mental-model refs attached to this bank.'}
                </div>
              ) : (
                <VirtualList
                  items={filteredRefs}
                  estimateSize={52}
                  overscan={10}
                  getItemKey={(_, ref) => ref.ext_id || ref.model_ext_id || `${Math.random()}`}
                  className="h-full"
                  itemClassName="border-b border-border-subtle"
                  renderItem={(ref) => {
                    const extId = ref.ext_id || '';
                    const roleLabel = getRoleLabel(ref.model_ext_id, roleLabelMap);
                    const scopeBadge = getDerivationScope(ref.model_ext_id, ref.scope, roleScopeMap);
                    const scopeDetail = getScopeLabel(ref, nodes, edges);
                    const op = getOperationForRow(extId);
                    const isRefreshing = Boolean(op) || refreshingIds.has(extId);
                    const isRowSelected = selectedExtId === extId;
                    return (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => handleSelectRow(ref)}
                        className={cn(
                          'w-full text-left cursor-pointer transition-colors flex items-stretch',
                          isRowSelected ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                        )}
                      >
                        <div className="py-2 px-2 w-10 shrink-0 flex items-center" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={selectedRefIds.has(extId)}
                            onCheckedChange={() => toggleRefSelection(extId)}
                            aria-label={`Select ${extId || 'model ref'}`}
                          />
                        </div>
                        <div className="py-2 px-3 w-[16%] shrink-0 flex items-center">
                          <span className="text-xs text-foreground-default truncate" title={ref.model_ext_id || ref.ext_id}>{roleLabel}</span>
                        </div>
                        <div className="py-2 px-3 w-[8%] shrink-0 flex items-center">
                          <Badge className="text-[10px] bg-badge-neutral-bg text-badge-neutral-fg border-badge-neutral-bd w-fit">
                            {scopeBadge}
                          </Badge>
                        </div>
                        <div className="py-2 px-3 w-[16%] shrink-0 text-xs text-foreground-faint truncate flex items-center" title={scopeDetail}>
                          {scopeDetail}
                        </div>
                        <div className="py-2 px-3 flex-1 min-w-0 font-mono text-xs text-foreground-muted truncate flex items-center" title={extId || '-'}>
                          {extId || '-'}
                        </div>
                        <div className="py-2 px-3 w-28 shrink-0 text-xs text-foreground-faint flex items-center">
                          {ref.fetched_at ? formatDistanceToNow(new Date(ref.fetched_at), { addSuffix: true }) : 'never'}
                        </div>
                        <div className="py-2 px-3 w-28 shrink-0 text-xs flex items-center">
                          {isRefreshing ? (
                            <span className="inline-flex items-center gap-1 text-accent-tertiary-fg">
                              <Loader2 className="h-3 w-3 animate-spin" /> refreshing
                            </span>
                          ) : ref.last_refresh_status === 'error' ? (
                            <span className="inline-flex items-center gap-1 text-destructive-fg" title={ref.last_refresh_error || ''}>
                              <AlertCircle className="h-3 w-3" /> error
                            </span>
                          ) : ref.last_refresh_status === 'ok' && ref.last_refresh_empty_envelope ? (
                            <span className="inline-flex items-center gap-1 text-badge-caution-fg" title="Refresh succeeded but returned an empty envelope">
                              <CheckCircle2 className="h-3 w-3" /> ok
                              {ref.last_refresh_at ? ` ${formatDistanceToNow(new Date(ref.last_refresh_at), { addSuffix: true })}` : ''}
                            </span>
                          ) : ref.last_refresh_status === 'ok' ? (
                            <span className="inline-flex items-center gap-1 text-accent-primary-fg">
                              <CheckCircle2 className="h-3 w-3" /> ok
                              {ref.last_refresh_at ? ` ${formatDistanceToNow(new Date(ref.last_refresh_at), { addSuffix: true })}` : ''}
                            </span>
                          ) : ref.last_refresh_status === 'skipped' ? (
                            <span className="inline-flex items-center gap-1 text-accent-tertiary-fg">⊘ skipped</span>
                          ) : (
                            <span className="text-foreground-subtle">−</span>
                          )}
                        </div>
                        <div className="py-2 px-3 w-10 shrink-0 flex items-center" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0"
                              disabled={!extId}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQuery(ref);
                              }}
                              title="Preview composed query"
                            >
                              <MessageSquareText className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  }}
                />
              )}
            </div>
          </div>
        </div>

        {/* Resizer */}
        <div
          className="w-3 shrink-0 cursor-col-resize flex flex-col items-center justify-center group"
          onMouseDown={handleResizeStart}
          onDoubleClick={() => setPanelWidth(45)}
          title="Drag to resize left and right panels; double-click to reset"
        >
          <div className="w-1 h-16 rounded-full bg-surface-strong group-hover:bg-accent-primary-bd-hover transition-colors" />
        </div>

        {/* Content panel */}
        <Card className="min-w-0 border-border-default bg-surface-card flex flex-col overflow-hidden pt-0" style={{ width: `${panelWidth}%` }}>
          <EnvelopeControls
            headerTitle={selectedRef ? getRoleLabel(selectedRef.model_ext_id, roleLabelMap) : 'Content'}
            plain={plainView}
            onPlainChange={setPlainView}
            onCopyText={copyContent}
            onSaveMd={saveContentMd}
            showControlsToggle
          />

          <div className="flex-1 min-h-0 overflow-auto p-3">
            {!selectedExtId ? (
              <div className="h-full flex items-center justify-center text-xs text-foreground-subtle">Select a mental model to view its fetched content.</div>
            ) : loading && !selectedContent ? (
              <div className="space-y-2 p-2">
                <Skeleton className="h-4 w-3/4 bg-surface-panel" />
                <Skeleton className="h-4 w-1/2 bg-surface-panel" />
                <Skeleton className="h-4 w-5/6 bg-surface-panel" />
                <Skeleton className="h-4 w-2/3 bg-surface-panel" />
              </div>
            ) : selectedContentError ? (
              <div className="text-xs text-destructive-fg/90 whitespace-pre-wrap font-mono bg-destructive-bg rounded border border-destructive-bd p-3">
                {selectedContentError}
              </div>
            ) : plainView ? (
              <pre className="text-xs text-foreground-muted font-mono whitespace-pre-wrap">
                {formatPreviewText(selectedContent, selectedContentError)}
              </pre>
            ) : (
              formatPreview(selectedContent, selectedContentError)
            )}
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirmRefreshAllOpen}
        onOpenChange={setConfirmRefreshAllOpen}
        title="Refresh selected mental models?"
        description={`This will queue a refresh for ${selectedRefIds.size} selected mental model ref${selectedRefIds.size === 1 ? '' : 's'}. This operation can be expensive and may take time to complete.`}
        confirmLabel="Refresh selected"
        cancelLabel="Cancel"
        onConfirm={() => {
          setConfirmRefreshAllOpen(false);
          handleRefreshSelected();
        }}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="Delete selected mental models?"
        description={`This will permanently delete ${selectedRefIds.size} selected mental model${selectedRefIds.size === 1 ? '' : 's'} from the Hindsight bank. This cannot be undone.`}
        confirmLabel="Delete selected"
        cancelLabel="Cancel"
        variant="destructive"
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          handleDeleteSelected();
        }}
      />

      <SystemTemplateQueryPreviewDialog
        isOpen={!!queryDialogRef}
        onClose={closeQueryDialog}
        refItem={queryDialogRef}
        composedQuery={queryResult}
        composeError={queryError}
        loading={queryLoading}
      />
    </div>
  );
}

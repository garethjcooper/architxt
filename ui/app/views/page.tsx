'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LayoutTemplate, LayoutPanelLeft, Map as MapIcon, MessageSquare, Pencil, Plus, Trash2, Loader2, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/app/components/page-shell';
import { CardContent } from '@/components/ui/card';
import { ServerBankSelectors } from '@/app/research-shared/server-bank-selectors';
import { viewToMermaid } from '@/lib/graph/view-to-mermaid';
import { viewToEnvelope } from '@/lib/graph/view-to-envelope';
import { researchApi, type ResearchSession, type ResearchStepSummary } from '@/lib/api/client';
import { useWorkspaceSession } from '@/app/workspace/_components/use-workspace-session';
import { normalizeEnvelope, uuidv4 } from '@/lib/envelope-markdown';
import { mergeGraphs } from '@/lib/envelope-merge';
import { CuratedPageEnvelope } from '@/app/workspace/_components/curated-page-editor';
import { usePersistentServerBank } from '@/lib/use-persistent-server-bank';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { serversApi, viewsApi, viewGroupsApi } from '@/lib/api/client';
import { createLogger } from '@/lib/logger';
import type { View, ViewGroup } from '@/lib/types';
import type { SelectorBank } from '@/app/research-shared/server-bank-selectors';
import { cn } from '@/lib/utils';
import { Panel, PanelContent, ResizeHandle } from '@/app/workspace/_components/panel-layout';
import ViewEditor, { type ViewEditorHandle } from './components/view-editor';
import { ViewTabs, type ViewTab, generateNewViewName } from './components/view-tabs';
import {
  DEFAULT_LAYOUT_OPTIONS,
  DEFAULT_ROUTING_TUNABLES,
  DEFAULT_NODE_TUNABLES,
  DEFAULT_BACKGROUND_VARIANT,
  type LayoutOptions,
  type RoutingTunables,
  type NodeTunables,
  type BackgroundVariantOption,
} from './components/view-editor-options';
import type { ViewControlsState } from '@/lib/types';
import { EntitiesPanel } from './components/entities-panel';
import { DetailPanel } from './components/detail-panel';
import { WorkspacePagePicker, type SaveToFormat } from './components/workspace-page-picker';
import type { EnvelopeCopyEvent } from '@/lib/envelope-copy-event';
import { ensureEnvelopeIds } from '@/lib/envelope-markdown';
import type { UnifiedEnvelope } from '@/lib/api/client';
import { useChangeGlow, changeGlowClass, type ChangeGlowEvent } from '@/lib/use-change-glow';
import { subscribeChanges } from '@/lib/use-change-monitor';

const logger = createLogger('ViewsPage');

function formatGroupDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function ViewsPage() {
  const [servers, setServers] = useState<any[]>([]);
  const [banks, setBanks] = useState<SelectorBank[]>([]);
  const [loadingServers, setLoadingServers] = useState(true);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [views, setViews] = useState<View[]>([]);
  const [viewGroups, setViewGroups] = useState<ViewGroup[]>([]);
  const [tabs, setTabs] = useState<ViewTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const tabsHydratedRef = useRef(false);
  const pendingViewIdFromUrl = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirtyViewIds, setDirtyViewIds] = useState<Set<string>>(new Set());
  const dirtyViewIdsRef = useRef<Set<string>>(new Set());
  // Toast on external (MCP) changes detected by the glow diff — one toast per
  // event, naming items when known.
  const notifyChanges = useCallback(
    (kind: 'view group' | 'view') => (events: ChangeGlowEvent[]) => {
      for (const e of events) {
        const name = e.label ? `“${e.label}”` : 'item';
        if (e.type === 'added') toast.success(`${kind[0].toUpperCase() + kind.slice(1)} ${name} added`);
        else if (e.type === 'removed') toast.warning(`${kind[0].toUpperCase() + kind.slice(1)} removed (${e.id.slice(0, 12)}…)`);
        else toast.info(`${kind[0].toUpperCase() + kind.slice(1)} ${name} updated`);
      }
    },
    []
  );
  const groupGlow = useChangeGlow(
    viewGroups.map((g) => ({ id: g.id, updated_at: g.updated_at, label: g.name })),
    { externalOnly: true, onEvents: notifyChanges('view group') }
  );
  const viewGlow = useChangeGlow(
    views.map((v) => ({ id: v.id, updated_at: v.updated_at, label: v.name })),
    { externalOnly: true, onEvents: notifyChanges('view') }
  );
  const dismissGroupChange = groupGlow.dismiss;
  const dismissViewChange = viewGlow.dismiss;
  const suppressNextViewGlow = viewGlow.suppressNext;
  const [loadingViews, setLoadingViews] = useState(true);
  const [layoutOptions, setLayoutOptions] = useState<LayoutOptions>(DEFAULT_LAYOUT_OPTIONS);
  const [routingTunables, setRoutingTunables] = useState<RoutingTunables>(DEFAULT_ROUTING_TUNABLES);
  const [nodeTunables, setNodeTunables] = useState<NodeTunables>(DEFAULT_NODE_TUNABLES);
  const [showEdgeLabels, setShowEdgeLabels] = useState<boolean>(true);
  const handleShowEdgeLabelsChange = useCallback((show: boolean) => {
    setShowEdgeLabels(show);
  }, []);
  const [showNodeIds, setShowNodeIds] = useState<boolean>(true);
  const handleShowNodeIdsChange = useCallback((show: boolean) => {
    setShowNodeIds(show);
  }, []);
  const [showHandles, setShowHandles] = useState<boolean>(false);
  const handleShowHandlesChange = useCallback((show: boolean) => {
    setShowHandles(show);
  }, []);
  const [showNodeColorBar, setShowNodeColorBar] = useState<boolean>(false);
  const handleShowNodeColorBarChange = useCallback((show: boolean) => {
    setShowNodeColorBar(show);
  }, []);
  const [backgroundVariant, setBackgroundVariant] = useState<BackgroundVariantOption>(DEFAULT_BACKGROUND_VARIANT);
  const handleBackgroundVariantChange = useCallback((variant: BackgroundVariantOption) => {
    setBackgroundVariant(variant);
  }, []);
  const [topK, setTopK] = useState<number | undefined>(undefined);
  const handleTopKChange = useCallback((value: number) => {
    setTopK(value);
  }, []);
  const [deletingTabIds, setDeletingTabIds] = useState<string[]>([]);
  // Active view group (workspace-style group selector in the page toolbar).
  const [activeGroupId, setActiveGroupId] = useState<string>('');
  const [groupActionLoading, setGroupActionLoading] = useState(false);
  const [confirmGroupDelete, setConfirmGroupDelete] = useState(false);
  const [confirmDiscardTab, setConfirmDiscardTab] = useState<string | null>(null);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupDialogEditing, setGroupDialogEditing] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');
  const editorRef = useRef<ViewEditorHandle | null>(null);
  const graphContainerRef = useRef<HTMLDivElement | null>(null);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const [selectedItems, setSelectedItems] = useState<{ nodeIds: string[]; edgeIds: string[]; nodes: { id: string; type: string; parentId?: string }[] }>({ nodeIds: [], edgeIds: [], nodes: [] });
  const [findTarget, setFindTarget] = useState<{ id: string; kind: 'node' | 'edge' } | null>(null);
  // Which view the restore effect has loaded its stored controls into; the
  // controls-fold effect skips until hydration completes so a freshly loaded
  // view is not marked dirty by the not-yet-restored default control state.
  const [controlsHydratedViewId, setControlsHydratedViewId] = useState<string | null>(null);
  const handleFindSelected = useCallback(() => {
    // Use the page-level selection state instead of reading the editor ref,
    // because clicking the toolbar can steal focus and clear React Flow's
    // internal selection before the click handler runs.
    const nodeId = selectedItems.nodeIds[0];
    const edgeId = selectedItems.edgeIds[0];
    if (nodeId) {
      setFindTarget({ kind: 'node', id: nodeId });
    } else if (edgeId) {
      setFindTarget({ kind: 'edge', id: edgeId });
    }
  }, [selectedItems]);


  const handleLayoutOptionsChange = useCallback(
    (opts: LayoutOptions) => {
      setLayoutOptions(opts);
    },
    []
  );

  const handleRoutingTunablesChange = useCallback(
    (opts: RoutingTunables) => {
      setRoutingTunables(opts);
    },
    []
  );

  const handleNodeTunablesChange = useCallback(
    (opts: NodeTunables) => {
      setNodeTunables(opts);
    },
    []
  );

  // 3-column layout state.
  const mainRowRef = useRef<HTMLDivElement>(null);
  const [columnWidths, setColumnWidths] = useState({ left: 0.2, middle: 0.5, right: 0.3 });
  const [showLeftColumn, setShowLeftColumn] = useState(true);
  const [showRightColumn, setShowRightColumn] = useState(true);
  const [resizing, setResizing] = useState<null | 'col1' | 'col2'>(null);
  const resizeStartRef = useRef({
    x: 0,
    width: 0,
    widths: { left: 0.2, middle: 0.5, right: 0.3 },
  });
  type ColumnWidths = { left: number; middle: number; right: number };
  const pendingColumnWidths = useRef<ColumnWidths | null>(null);
  const flushColumnWidthsRef = useRef<number | null>(null);

  const visibleColumnFlex = useMemo(() => {
    let left = columnWidths.left;
    const middle = columnWidths.middle;
    let right = columnWidths.right;
    if (!showLeftColumn) left = 0;
    if (!showRightColumn) right = 0;
    const total = left + middle + right;
    return {
      left: total > 0 ? left / total : 0,
      middle: total > 0 ? middle / total : 0,
      right: total > 0 ? right / total : 0,
    };
  }, [columnWidths, showLeftColumn, showRightColumn]);

  const flushColumnWidths = useCallback(() => {
    flushColumnWidthsRef.current = null;
    const next = pendingColumnWidths.current;
    if (next) {
      pendingColumnWidths.current = null;
      setColumnWidths(next);
    }
  }, []);

  const scheduleFlushColumnWidths = useCallback(() => {
    if (flushColumnWidthsRef.current != null) return;
    flushColumnWidthsRef.current = requestAnimationFrame(() => {
      flushColumnWidths();
      if (pendingColumnWidths.current != null) {
        scheduleFlushColumnWidths();
      }
    });
  }, [flushColumnWidths]);

  const handleResizeStart = useCallback(
    (pane: 'col1' | 'col2') => (e: React.MouseEvent) => {
      setResizing(pane);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      resizeStartRef.current = {
        x: e.clientX,
        width: mainRowRef.current?.getBoundingClientRect().width ?? 0,
        widths: { ...columnWidths },
      };
    },
    [columnWidths]
  );

  const handleResizeMove = useCallback(
    (e: MouseEvent) => {
      if (!resizing) return;
      const { x, width, widths } = resizeStartRef.current;
      if (width <= 0) return;
      const delta = (e.clientX - x) / width;
      const MIN = 0.18;

      if (resizing === 'col1') {
        const nextLeft = Math.max(MIN, Math.min(widths.left + delta, 1 - MIN));
        const nextMiddle = Math.max(MIN, widths.middle - (nextLeft - widths.left));
        const nextRight = Math.max(MIN, 1 - nextLeft - nextMiddle);
        pendingColumnWidths.current = { left: nextLeft, middle: nextMiddle, right: nextRight };
      } else if (resizing === 'col2') {
        const nextRight = Math.max(MIN, Math.min(widths.right - delta, 1 - MIN));
        const nextMiddle = Math.max(MIN, widths.middle + (widths.right - nextRight));
        const nextLeft = Math.max(MIN, 1 - nextMiddle - nextRight);
        pendingColumnWidths.current = { left: nextLeft, middle: nextMiddle, right: nextRight };
      }
      scheduleFlushColumnWidths();
    },
    [resizing, scheduleFlushColumnWidths]
  );

  const handleResizeEnd = useCallback(() => {
    setResizing(null);
    if (flushColumnWidthsRef.current != null) {
      cancelAnimationFrame(flushColumnWidthsRef.current);
      flushColumnWidthsRef.current = null;
    }
    flushColumnWidths();
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, [flushColumnWidths]);

  useEffect(() => {
    if (!resizing) return;
    window.addEventListener('mousemove', handleResizeMove);
    window.addEventListener('mouseup', handleResizeEnd);
    return () => {
      window.removeEventListener('mousemove', handleResizeMove);
      window.removeEventListener('mouseup', handleResizeEnd);
    };
  }, [resizing, handleResizeMove, handleResizeEnd]);

  const handleResizeReset = useCallback(() => {
    setColumnWidths({ left: 0.2, middle: 0.6, right: 0.2 });
  }, []);

  const handleResizeResetAll = useCallback(() => {
    setColumnWidths({ left: 0.2, middle: 0.6, right: 0.2 });
    setShowLeftColumn(true);
    setShowRightColumn(true);
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'F3') {
        e.preventDefault();
        handleFindSelected();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleFindSelected]);

  const {
    selectedServerId,
    setSelectedServerId,
    selectedBankId,
    setSelectedBankId,
    lastSessionId,
  } = usePersistentServerBank(servers, banks);

  const serverId = selectedServerId ? Number(selectedServerId) : 0;
  const bankId = selectedBankId ?? '';

  const workspaceSession = useWorkspaceSession({ serverId, bankId, lastSessionId });
  const [activeSession, setActiveSession] = useState<ResearchSession | null>(workspaceSession.activeSession);

  const viewTabsKey = useMemo(() => {
    if (!serverId || !bankId) return null;
    return `architxt:views-tabs:${serverId}:${bankId}`;
  }, [serverId, bankId]);

  // Hydrate view tabs from localStorage once views are loaded.
  useEffect(() => {
    if (tabsHydratedRef.current) return;
    if (!viewTabsKey) return;
    if (loadingViews) return;

    try {
      const raw = localStorage.getItem(viewTabsKey);
      if (raw) {
        const saved = JSON.parse(raw) as {
          tabs?: ViewTab[];
          activeTabId?: string;
        };
        const restoredTabs = Array.isArray(saved.tabs) ? saved.tabs : [];
        const validTabs: ViewTab[] = [];
        for (const t of restoredTabs) {
          if (!t || typeof t.id !== 'string' || typeof t.label !== 'string') continue;
          // Drop tabs for views that no longer exist unless they are being created.
          if (t.viewId && !views.some((v) => v.id === t.viewId)) continue;
          validTabs.push({
            id: t.id,
            viewId: t.viewId,
            label: t.label,
          });
        }
        if (validTabs.length > 0) {
          setTabs(validTabs);
          if (saved.activeTabId && validTabs.some((t) => t.id === saved.activeTabId)) {
            setActiveTabId(saved.activeTabId);
          } else {
            setActiveTabId(validTabs[0].id);
          }
        }
      }
    } catch (err) {
      logger.error('Failed to hydrate view tabs', err);
    }

    tabsHydratedRef.current = true;
  }, [viewTabsKey, loadingViews, views]);

  // Persist view tabs whenever they change after hydration.
  useEffect(() => {
    if (!tabsHydratedRef.current || !viewTabsKey) return;
    try {
      localStorage.setItem(viewTabsKey, JSON.stringify({ tabs, activeTabId }));
    } catch (err) {
      logger.error('Failed to persist view tabs', err);
    }
  }, [viewTabsKey, tabs, activeTabId]);

  const [confirmMergePage, setConfirmMergePage] = useState<{ page: ResearchStepSummary; events: EnvelopeCopyEvent[] } | null>(null);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [workspacePickerTitle, setWorkspacePickerTitle] = useState<string>('');
  const [workspacePickerEvents, setWorkspacePickerEvents] = useState<EnvelopeCopyEvent[] | null>(null);
  const [workspacePickerFormats, setWorkspacePickerFormats] = useState<SaveToFormat[]>(['flowchart']);
  const [workspacePickerSessionId, setWorkspacePickerSessionId] = useState<number | null>(
    workspaceSession.activeSessionId,
  );

  useEffect(() => {
    setWorkspacePickerSessionId(workspaceSession.activeSessionId);
  }, [workspaceSession.activeSessionId]);

  const pickerSession = useMemo(
    () => workspaceSession.sessions.find((s) => s.id === workspacePickerSessionId) ?? workspaceSession.activeSession,
    [workspaceSession.sessions, workspacePickerSessionId, workspaceSession.activeSession],
  );

  // Fetch curated pages for the session currently chosen in the picker so the
  // "apply to existing page" list belongs to that workspace, not the globally
  // active one.
  const [pickerTrail, setPickerTrail] = useState<ResearchStepSummary[]>(workspaceSession.curatedPages);
  useEffect(() => {
    setPickerTrail(workspaceSession.curatedPages);
  }, [workspaceSession.curatedPages]);

  const handlePickerSessionChange = useCallback(
    async (sessionId: number) => {
      setWorkspacePickerSessionId(sessionId);
      const trail = await workspaceSession.fetchTrail(sessionId, { silent: true });
      setPickerTrail(trail.filter((step) => step.action_type === 'curated_page'));
    },
    [workspaceSession],
  );

  useEffect(() => {
    if (!serverId || !bankId) {
      setActiveSession(null);
      return;
    }
    setActiveSession(workspaceSession.activeSession);
  }, [workspaceSession.activeSession?.id, workspaceSession.activeSession?.title, serverId, bankId]);

  const activeView = useMemo(() => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab?.viewId) return null;
    return views.find((v) => v.id === tab.viewId) ?? null;
  }, [tabs, activeTabId, views]);


function envelopeFromEvents(events: EnvelopeCopyEvent[]): UnifiedEnvelope {
  const out: UnifiedEnvelope = {
    narratives: [],
    graph: { name: '', nodes: [], edges: [] },
    tables: [],
    diagrams: [],
  };
  for (const event of events) {
    switch (event.type) {
      case 'narrative': {
        out.narratives.push({
          id: event.id || uuidv4(),
          narrative_name: event.label || 'Section',
          narrative: event.payload,
          evidence: event.evidence || [],
        });
        break;
      }
      case 'tables': {
        try {
          const parsed = JSON.parse(event.payload);
          if (Array.isArray(parsed)) out.tables.push(...parsed);
        } catch (err) {
          logger.error('Failed to parse table copy event payload', err);
        }
        break;
      }
      case 'diagrams': {
        try {
          const parsed = JSON.parse(event.payload);
          if (Array.isArray(parsed)) {
            out.diagrams.push(
              ...parsed.map((d: { id?: string | null; name?: string; type?: string; content?: string; evidence?: string[] }) => {
                const item: UnifiedEnvelope['diagrams'][number] = {
                  id: d.id || uuidv4(),
                  name: d.name || '',
                  type: d.type || '',
                  content: d.content || '',
                  evidence: d.evidence || [],
                };
                return item;
              })
            );
          }
        } catch (err) {
          logger.error('Failed to parse diagram copy event payload', err);
        }
        break;
      }
      case 'graph': {
        try {
          const parsed = JSON.parse(event.payload);
          out.graph.name = parsed.name || out.graph.name;
          out.graph.nodes.push(...(parsed.nodes || []));
          out.graph.edges.push(...(parsed.edges || []));
        } catch (err) {
          logger.error('Failed to parse graph copy event payload', err);
        }
        break;
      }
    }
  }
  return ensureEnvelopeIds(out);
}

  const handleApplyEventsToWorkspacePage = useCallback(
    async (page: ResearchStepSummary, events: EnvelopeCopyEvent[], options?: { skipConfirm?: boolean }) => {
      if (!events.length) return;
      const sourceEnvelope = normalizeEnvelope(page);
      const incomingEnvelope = envelopeFromEvents(events);
      const hasExistingGraph =
        (sourceEnvelope.graph?.nodes?.length ?? 0) > 0 ||
        (sourceEnvelope.graph?.edges?.length ?? 0) > 0;
      if ((incomingEnvelope.graph.nodes.length > 0 || incomingEnvelope.graph.edges.length > 0) && hasExistingGraph && !options?.skipConfirm) {
        setConfirmMergePage({ page, events });
        return;
      }

      const nextEnvelope: CuratedPageEnvelope = {
        narratives: [...(sourceEnvelope.narratives ?? []), ...(incomingEnvelope.narratives ?? [])],
        graph: { nodes: [...(sourceEnvelope.graph?.nodes ?? [])], edges: [...(sourceEnvelope.graph?.edges ?? [])] },
        tables: [...(sourceEnvelope.tables ?? []), ...(incomingEnvelope.tables ?? [])],
        diagrams: [...(sourceEnvelope.diagrams ?? [])],
      };

      const graphMerge = mergeGraphs(nextEnvelope.graph, incomingEnvelope.graph);
      nextEnvelope.graph = { nodes: graphMerge.nodes, edges: graphMerge.edges };

      const newDiagrams = incomingEnvelope.diagrams.map((d) => ({ ...d, id: uuidv4(), evidence: d.evidence ?? [] }));
      nextEnvelope.diagrams = [...nextEnvelope.diagrams, ...newDiagrams];

      await researchApi.updateCuratedPage(page.id, { envelope: nextEnvelope });
      await workspaceSession.fetchTrail(activeSession?.id ?? page.session_id);
      toast.success(`Applied to ${page.intent_text || `Page ${page.id}`}: +${graphMerge.addedNodes} nodes, +${graphMerge.addedEdges} edges, +${newDiagrams.length} diagram(s), +${incomingEnvelope.narratives.length} section(s)`);
    },
    [activeSession, normalizeEnvelope, mergeGraphs, uuidv4, workspaceSession.fetchTrail]
  );

  const handleConfirmMerge = useCallback(() => {
    const payload = confirmMergePage;
    setConfirmMergePage(null);
    if (payload) {
      handleApplyEventsToWorkspacePage(payload.page, payload.events, { skipConfirm: true });
    }
  }, [confirmMergePage, handleApplyEventsToWorkspacePage]);

  const buildEventsForFormats = useCallback((formats: SaveToFormat[]): EnvelopeCopyEvent[] => {
    if (!activeView) return [];
    const includeGraph = formats.includes('graph');
    const includeTable = formats.includes('table');
    const includeFlowchart = formats.includes('flowchart');
    if (!includeGraph && !includeTable && !includeFlowchart) return [];

    // Build a single envelope with all requested parts so the canonical graph
    // is generated once and reused for graph and table outputs.
    const envelope = viewToEnvelope(activeView, {
      direction: layoutOptions.direction,
      title: activeView.name,
      showEdgeLabels,
      edgeMergeMode: layoutOptions.edgeMergeMode,
      diagramName: activeView.name || 'View diagram',
      graphName: activeView.name || 'View graph',
      formats: [
        ...(includeFlowchart ? ['flowchart' as const] : []),
        ...(includeGraph || includeTable ? ['graph' as const, 'table' as const] : []),
      ],
    });

    const events: EnvelopeCopyEvent[] = [];
    if ((envelope.graph.nodes.length > 0 || envelope.graph.edges.length > 0) && includeGraph) {
      events.push({ type: 'graph', payload: JSON.stringify(envelope.graph), label: envelope.graph.name ?? undefined });
    }
    if (includeTable && envelope.tables.length > 0) {
      events.push({
        type: 'tables',
        payload: JSON.stringify(envelope.tables),
        label: `${envelope.graph.name || 'View'} tables`,
        evidence: Array.from(new Set(envelope.graph.edges.flatMap((e) => e.evidence ?? []))),
      });
    }
    if (includeFlowchart) {
      for (const d of envelope.diagrams) {
        events.push({ type: 'diagrams', payload: JSON.stringify([d]), label: d.name ?? undefined, evidence: d.evidence ?? undefined, id: d.id });
      }
    }
    return events;
  }, [activeView, layoutOptions.direction, showEdgeLabels, layoutOptions.edgeMergeMode]);

  const handleCreateWorkspacePageAndApply = useCallback(
    async (formats: SaveToFormat[]) => {
      if (!pickerSession) return;
      const events = buildEventsForFormats(formats);
      if (!events.length) return;
      const title = workspacePickerTitle || 'Section';
      try {
        const newPage = await researchApi.createSessionPage(pickerSession.id, title);
        await workspaceSession.fetchTrail(pickerSession.id);
        await handleApplyEventsToWorkspacePage(newPage, events);
        setWorkspacePickerOpen(false);
      } catch (err: unknown) {
        logger.error('Failed to create workspace page from view', err);
        toast.error(`Failed to create page: ${String(err instanceof Error ? err.message : String(err))}`);
      }
    },
    [pickerSession, buildEventsForFormats, workspacePickerTitle, workspaceSession, handleApplyEventsToWorkspacePage]
  );

  const handleApplyToPageWithFormats = useCallback((page: ResearchStepSummary, formats: SaveToFormat[]) => {
    setWorkspacePickerFormats(formats);
    const events = buildEventsForFormats(formats);
    if (events.length) {
      handleApplyEventsToWorkspacePage(page, events);
    }
    setWorkspacePickerOpen(false);
  }, [buildEventsForFormats, handleApplyEventsToWorkspacePage]);

  const handleSendViewToWorkspace = useCallback(() => {
    if (!activeView) return;
    setWorkspacePickerTitle(activeView.name || 'Untitled view');
    setWorkspacePickerOpen(true);
  }, [activeView]);

  const handleDetailAddToPage = useCallback((event: EnvelopeCopyEvent) => {
    setWorkspacePickerTitle(event.label ?? 'Section');
    setWorkspacePickerEvents([event]);
    setWorkspacePickerOpen(true);
  }, []);

  const handleViewChange = useCallback(
    async (updates: { graph?: View['graph']; layout?: View['layout'] }, opts?: { save?: boolean }) => {
      if (!serverId || !bankId || !activeView) return;

      // Apply local edits to state immediately so the canvas reflects them;
      // the toolbar Save button performs the PATCH. External (MCP) refetches
      // still call this with save:false to keep local state in sync.
      // Skip the dirty-mark when the update is content-identical to what is
      // already stored — mount-time effects (viewport restore, control
      // hydration echoes) can emit no-op updates that would wrongly enable
      // the Save button on load.
      const isNoOp =
        (!updates.graph || JSON.stringify(updates.graph) === JSON.stringify(activeView.graph)) &&
        (!updates.layout || JSON.stringify(updates.layout) === JSON.stringify(activeView.layout));
      setViews((prev) =>
        prev.map((v) => (v.id === activeView.id ? { ...v, ...updates } : v))
      );
      if (opts?.save === false || isNoOp) return;
      dirtyViewIdsRef.current = new Set(dirtyViewIdsRef.current).add(activeView.id);
      setDirtyViewIds(new Set(dirtyViewIdsRef.current));
    },
    [serverId, bankId, activeView]
  );

  const handleSaveView = useCallback(
    async () => {
      if (!serverId || !bankId || !activeView) return;
      const pending = activeView;
      setSaving(true);
      try {
        // PATCH the local (dirty) graph/layout — local edits were never on the
        // server, so re-reading server state here would save a no-op.
        const result = await viewsApi.update(serverId, bankId, pending.id, {
          graph: pending.graph,
          layout: pending.layout,
        });
        // Own save: suppress the change-glow this update triggers, since the
        // glow is meant to signal EXTERNAL (MCP) changes only.
        suppressNextViewGlow(pending.id, result.updated_at);
        dirtyViewIdsRef.current = new Set(dirtyViewIdsRef.current);
        dirtyViewIdsRef.current.delete(pending.id);
        setDirtyViewIds(new Set(dirtyViewIdsRef.current));
        setViews((prev) =>
          prev.map((v) => (v.id === result.id ? result : v))
        );
        toast.success(`Saved ${result.name}`);
      } catch (err) {
        logger.error('Failed to save view', err);
        toast.error('Failed to save view changes');
      } finally {
        setSaving(false);
      }
    },
    [serverId, bankId, activeView, suppressNextViewGlow]
  );

  // External (MCP) changes to views/groups: on any successful manage-surface
  // view call, refetch the lists once so the change-glow diff picks it up.
  // The active view is refreshed from the server so an open ViewEditor tab
  // reflects external edits immediately. The real action (insert/update/
  // Refresh + glow when an external (MCP) change touches views or view
  // groups — driven by the change-log monitor (the single source of truth),
  // not by tool-name matching. Toast wording now comes from McpEventToasts.
  const activeTabIdRef = useRef(activeTabId);
  useEffect(() => { activeTabIdRef.current = activeTabId; }, [activeTabId]);
  const tabsRef = useRef(tabs);
  useEffect(() => { tabsRef.current = tabs; }, [tabs]);
  useEffect(() => {
    if (!serverId || !bankId) return;
    const VIEW_TABLES = new Set(['views', 'view_groups']);
    return subscribeChanges((e) => {
      if (e.type !== 'new') return;
      const relevant = e.changes.some((c) => c.actor === 'mcp' && VIEW_TABLES.has(c.table));
      if (!relevant) return;
      void (async () => {
        try {
          const [list, groups] = await Promise.all([
            viewsApi.list(serverId, bankId),
            viewGroupsApi.list(serverId, bankId),
          ]);
          // Live-refresh the ACTIVE view's full graph+layout from the server so
          // an open ViewEditor tab reflects external (MCP) edits immediately.
          if (activeTabIdRef.current) {
            const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
            if (tab?.viewId) {
              try {
                const full = await viewsApi.get(serverId, bankId, tab.viewId);
                setViews((prev) => {
                  const exists = prev.some((v) => v.id === full.id);
                  const next = exists
                    ? prev.map((v) => (v.id === full.id ? full : v))
                    : [...prev, full];
                  return next;
                });
              } catch { /* view may have been deleted; tab-close logic below handles it */ }
            }
          }
          setViews((prev) => {
            // Skip when unchanged (by id+updated_at) so downstream effects
            // don't refire.
            const same =
              prev.length === list.length &&
              prev.every((v) => {
                const n = list.find((x) => x.id === v.id);
                return n && n.updated_at === v.updated_at;
              });
            return same ? prev : list;
          });
          setViewGroups((prev) => {
            const same =
              prev.length === groups.length &&
              prev.every((g) => {
                const n = groups.find((x) => x.id === g.id);
                return n && n.updated_at === g.updated_at;
              });
            return same ? prev : groups;
          });
          // Close tabs whose view was deleted externally (e.g. via MCP),
          // and keep open tab labels in sync with renames.
          setTabs((prev) => {
            const byId = new Map(list.map((v) => [v.id, v.name]));
            const next = prev
              .filter((t) => !t.viewId || byId.has(t.viewId))
              .map((t) => {
                const latest = t.viewId ? byId.get(t.viewId) : undefined;
                return latest !== undefined && latest !== t.label ? { ...t, label: latest } : t;
              });
            const same =
              next.length === prev.length &&
              next.every((t, i) => t.id === prev[i].id && t.label === prev[i].label);
            if (!same) {
              // A view-backed tab disappeared -> it was deleted externally;
              // switch to a surviving tab if the active one was closed.
              const closedActive = prev.some((t) => t.id === activeTabIdRef.current) &&
                !next.some((t) => t.id === activeTabIdRef.current);
              if (closedActive) {
                const idx = prev.findIndex((t) => t.id === activeTabIdRef.current);
                const fallback = next[idx] ?? next[next.length - 1] ?? null;
                setActiveTabId(fallback?.id ?? '');
              }
            }
            return same ? prev : next;
          });
        } catch (err) {
          logger.error('Failed to refresh views', err);
        }
      })();
    });
  }, [serverId, bankId]);
  const handleResetControls = useCallback(() => {
    setLayoutOptions(DEFAULT_LAYOUT_OPTIONS);
    setRoutingTunables(DEFAULT_ROUTING_TUNABLES);
    setNodeTunables(DEFAULT_NODE_TUNABLES);
    setShowEdgeLabels(true);
    setShowNodeIds(true);
    setShowHandles(false);
    setShowNodeColorBar(false);
    setBackgroundVariant(DEFAULT_BACKGROUND_VARIANT);
    setTopK(undefined);
    if (activeView) {
      const layout: View['layout'] = {
        ...activeView.layout,
        controls: {
          layoutOptions: DEFAULT_LAYOUT_OPTIONS,
          routingTunables: DEFAULT_ROUTING_TUNABLES,
          nodeTunables: DEFAULT_NODE_TUNABLES,
          showEdgeLabels: true,
          showNodeIds: true,
          showHandles: false,
          showNodeColorBar: false,
          backgroundVariant: DEFAULT_BACKGROUND_VARIANT,
          topK: undefined,
        },
      };
      handleViewChange({ layout });
    }
  }, [activeView, handleViewChange]);

  // Restore per-view controls whenever the active view changes.
  useEffect(() => {
    if (!activeView) return;
    const controls = activeView.layout?.controls;
    if (controls) {
      setLayoutOptions(controls.layoutOptions as LayoutOptions);
      setRoutingTunables(controls.routingTunables as RoutingTunables);
      setNodeTunables({ ...DEFAULT_NODE_TUNABLES, ...(controls.nodeTunables as NodeTunables) });
      setShowEdgeLabels(controls.showEdgeLabels !== false);
      setShowNodeIds(controls.showNodeIds !== false);
      setShowHandles(controls.showHandles !== false);
      setShowNodeColorBar(controls.showNodeColorBar === true);
      setBackgroundVariant(controls.backgroundVariant ?? DEFAULT_BACKGROUND_VARIANT);
      setTopK(controls.topK);
    } else {
      setLayoutOptions(DEFAULT_LAYOUT_OPTIONS);
      setRoutingTunables(DEFAULT_ROUTING_TUNABLES);
      setNodeTunables(DEFAULT_NODE_TUNABLES);
      setShowEdgeLabels(true);
      setShowNodeIds(true);
      setShowHandles(false);
      setShowNodeColorBar(false);
      setBackgroundVariant(DEFAULT_BACKGROUND_VARIANT);
      setTopK(undefined);
    }
    setControlsHydratedViewId(activeView.id);
  }, [activeView?.id]);

  // Mark the active view dirty when control changes occur AND fold the current
  // control state into the view's layout, so the toolbar Save button PATCHes
  // controls (edgeMergeMode etc.) along with graph/layout. The actual PATCH
  // happens on Save (manual-save mode).
  useEffect(() => {
    if (!activeView) return;
    // Fold current control state into the view's layout only when it actually
    // differs from what is already stored — handleViewChange -> setViews gives
    // a new activeView identity, which refires this effect, so a flag-based
    // guard would loop forever. Content comparison breaks the loop.
    if (controlsHydratedViewId !== activeView.id) return;
    const controls = activeView.layout?.controls;
    const sameControls =
      controls &&
      JSON.stringify(controls.layoutOptions) === JSON.stringify(layoutOptions) &&
      JSON.stringify(controls.routingTunables) === JSON.stringify(routingTunables) &&
      JSON.stringify(controls.nodeTunables) === JSON.stringify(nodeTunables) &&
      controls.showEdgeLabels === showEdgeLabels &&
      controls.showNodeIds === showNodeIds &&
      controls.showHandles === showHandles &&
      controls.showNodeColorBar === showNodeColorBar &&
      controls.backgroundVariant === backgroundVariant &&
      (controls.topK ?? undefined) === (topK ?? undefined);
    if (sameControls) return;
    handleViewChange({
      layout: {
        ...activeView.layout,
        controls: {
          layoutOptions,
          routingTunables,
          nodeTunables,
          showEdgeLabels,
          showNodeIds,
          showHandles,
          showNodeColorBar,
          backgroundVariant,
          topK,
        },
      },
    });
  }, [activeView, controlsHydratedViewId, layoutOptions, routingTunables, nodeTunables, showEdgeLabels, showNodeIds, showHandles, showNodeColorBar, backgroundVariant, topK, handleViewChange]);

  // Load servers
  useEffect(() => {
    let cancelled = false;
    setLoadingServers(true);
    serversApi.list()
      .then((srvs) => {
        if (cancelled) return;
        setServers(srvs);
      })
      .catch((err) => {
        if (cancelled) return;
        logger.error('Failed to load servers', err);
        toast.error('Failed to load servers');
      })
      .finally(() => {
        if (!cancelled) setLoadingServers(false);
      });
    return () => { cancelled = true; };
  }, []);

  // Load banks for selected server
  useEffect(() => {
    if (!serverId) {
      setBanks([]);
      return;
    }
    let cancelled = false;
    setLoadingBanks(true);
    serversApi.get(serverId)
      .then((srv) => {
        if (cancelled) return;
        setBanks(
          (srv.contextual_graph_banks || []).map((b) => ({
            bank_id: b.bank_id,
            name: b.bank_id,
          }))
        );
      })
      .catch((err) => {
        if (cancelled) return;
        logger.error('Failed to load server banks', err);
        toast.error('Failed to load banks');
      })
      .finally(() => {
        if (!cancelled) setLoadingBanks(false);
      });
    return () => { cancelled = true; };
  }, [serverId]);

  const loadViews = useCallback(async () => {
    if (!serverId || !bankId) return;
    setLoadingViews(true);
    try {
      const list = await viewsApi.list(serverId, bankId);
      setViews(list);
      const groups = await viewGroupsApi.list(serverId, bankId);
      setViewGroups(groups);

      // Update labels of open tabs to match latest names.
      setTabs((prev) => {
        const byId = new Map(list.map((v) => [v.id, v.name]));
        let changed = false;
        const next = prev.map((t) => {
          const latest = t.viewId ? byId.get(t.viewId) : undefined;
          if (latest !== undefined && latest !== t.label) {
            changed = true;
            return { ...t, label: latest };
          }
          return t;
        });
        return changed ? next : prev;
      });

      // If a persisted tab was open but the view no longer exists, close it.
      setTabs((prev) => prev.filter((t) => list.some((v) => v.id === t.viewId)));

      const viewNameById = new Map(list.map((v) => [v.id, v.name]));

      // Open a view requested via URL query param, if it exists in the loaded list.
      const requestedViewId = pendingViewIdFromUrl.current;
      if (requestedViewId && list.some((v) => v.id === requestedViewId)) {
        const tabId = `view-${requestedViewId}`;
        setTabs((prev) => (prev.some((t) => t.id === tabId) ? prev : [...prev, { id: tabId, viewId: requestedViewId, label: viewNameById.get(requestedViewId) ?? 'View' }]));
        setActiveTabId(tabId);
        pendingViewIdFromUrl.current = null;
      }
    } catch (err) {
      logger.error('Failed to load views', err);
      toast.error('Failed to load views');
    } finally {
      setLoadingViews(false);
    }
  }, [serverId, bankId, tabs]);

  useEffect(() => {
    tabsHydratedRef.current = false;
    setViews([]);
    setViewGroups([]);
    setTabs([]);
    setActiveTabId('');
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      pendingViewIdFromUrl.current = params.get('view');
    }
    if (serverId && bankId) {
      loadViews();
    }
  }, [serverId, bankId]);

  const handleCreateView = async (name: string) => {
    if (!serverId || !bankId) return;
    try {
      // New views land in the group selected in the page toolbar when one is
      // active, otherwise in the default "Views WIP" group when it exists.
      const targetGroup = activeGroup ?? viewGroups.find((g) => g.name === 'Views WIP') ?? viewGroups[0];
      const { id } = await viewsApi.create(serverId, bankId, { name, group_id: targetGroup?.id ?? null });
      dismissViewChange(id);
      toast.success('View created');
      await loadViews();
      setTabs((prev) => {
        const exists = prev.some((t) => t.viewId === id);
        if (exists) return prev;
        return [...prev, { id: `view-${id}`, viewId: id, label: name }];
      });
      setActiveTabId(`view-${id}`);
    } catch (err) {
      logger.error('Failed to create view', err);
      toast.error('Failed to create view');
      throw err;
    }
  };

  const handleSelectView = useCallback((viewId: string) => {
    const view = views.find((v) => v.id === viewId);
    if (!view) return;
    const tabId = `view-${viewId}`;
    setTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) return prev;
      return [...prev, { id: tabId, viewId, label: view.name }];
    });
    setActiveTabId(tabId);
  }, [views]);

  const pendingDiscardTab = confirmDiscardTab ? tabs.find((t) => t.id === confirmDiscardTab) : null;

  const handleCloseTab = useCallback((tabId: string) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (tab?.viewId && dirtyViewIdsRef.current.has(tab.viewId)) {
      setConfirmDiscardTab(tabId);
      return;
    }
    setTabs((prev) => {
      const index = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        const fallback = next[index] ?? next[next.length - 1] ?? null;
        setActiveTabId(fallback?.id ?? '');
      }
      return next;
    });
  }, [activeTabId, tabs]);

  const handleRenameView = useCallback(async (tab: ViewTab, nextLabel: string, nextDescription?: string | null) => {
    if (!serverId || !bankId || !tab.viewId) return;
    try {
      await viewsApi.update(serverId, bankId, tab.viewId, {
        name: nextLabel,
        ...(nextDescription !== undefined ? { description: nextDescription } : {}),
      });
      dismissViewChange(tab.viewId);
      toast.success('View updated');
      await loadViews();
      setTabs((prev) =>
        prev.map((t) => (t.id === tab.id ? { ...t, label: nextLabel } : t))
      );
    } catch (err) {
      logger.error('Failed to rename view', err);
      toast.error('Failed to rename view');
    }
  }, [serverId, bankId, loadViews, dismissViewChange]);

  const handleDeleteView = useCallback(async (tab: ViewTab) => {
    if (!serverId || !bankId || !tab.viewId) return;
    if (deletingTabIds.includes(tab.id)) return;
    setDeletingTabIds((prev) => [...prev, tab.id]);
    try {
      // Optimistically remove the tab before the API call so a slow network or
      // double-click cannot trigger a second delete.
      setTabs((prev) => prev.filter((t) => t.id !== tab.id));
      if (activeTabId === tab.id) {
        const index = tabs.findIndex((t) => t.id === tab.id);
        const remaining = tabs.filter((t) => t.id !== tab.id);
        const fallback = remaining[index] ?? remaining[remaining.length - 1] ?? null;
        setActiveTabId(fallback?.id ?? '');
      }
      await viewsApi.delete(serverId, bankId, tab.viewId);
      dismissViewChange(tab.viewId);
      toast.success('View deleted');
      await loadViews();
    } catch (err) {
      logger.error('Failed to delete view', err);
      toast.error('Failed to delete view');
      // Restore the tab on failure so the user can retry or see the error.
      setTabs((prev) => {
        if (prev.some((t) => t.id === tab.id)) return prev;
        return [...prev, tab];
      });
    } finally {
      setDeletingTabIds((prev) => prev.filter((id) => id !== tab.id));
    }
  }, [serverId, bankId, activeTabId, loadViews, deletingTabIds, dismissViewChange]);

  const activeGroup = useMemo(
    () => viewGroups.find((g) => g.id === activeGroupId) ?? null,
    [viewGroups, activeGroupId]
  );

  // Keep the active group selection valid as groups load/change; default to
  // the "Views WIP" group when present (same default new views land in).
  useEffect(() => {
    if (viewGroups.length === 0) return;
    if (activeGroupId && viewGroups.some((g) => g.id === activeGroupId)) return;
    const fallback = viewGroups.find((g) => g.name === 'Views WIP') ?? viewGroups[0];
    if (fallback) setActiveGroupId(fallback.id);
  }, [viewGroups, activeGroupId]);

  const handleSelectGroup = useCallback((groupId: string) => {
    setActiveGroupId(groupId);
  }, []);

  const handleOpenCreateGroup = useCallback(() => {
    setNewGroupName('');
    setNewGroupDesc('');
    setGroupDialogEditing(false);
    setGroupDialogOpen(true);
  }, []);

  const handleOpenEditGroup = useCallback(() => {
    if (!activeGroup) return;
    setNewGroupName(activeGroup.name);
    setNewGroupDesc(activeGroup.description ?? '');
    setGroupDialogEditing(true);
    setGroupDialogOpen(true);
  }, [activeGroup]);

  const handleGroupDialogConfirm = useCallback(async () => {
    if (!serverId || !bankId) return;
    const name = newGroupName.trim();
    if (!name) return;
    setGroupActionLoading(true);
    try {
      if (groupDialogEditing && activeGroup) {
        const desc = newGroupDesc.trim();
        const descChanged = (desc || null) !== (activeGroup.description ?? null);
        await viewGroupsApi.update(serverId, bankId, activeGroup.id, {
          name,
          ...(descChanged ? { description: desc || null } : {}),
        });
        dismissGroupChange(activeGroup.id);
        toast.success('Group updated');
      } else {
        const { id } = await viewGroupsApi.create(serverId, bankId, { name, ...(newGroupDesc.trim() ? { description: newGroupDesc.trim() } : {}) });
        dismissGroupChange(id);
        setActiveGroupId(id);
        toast.success('Group created');
      }
      await loadViews();
      setGroupDialogOpen(false);
      setGroupDialogEditing(false);
    } catch (err) {
      logger.error('Failed to save view group', err);
      toast.error(`Failed to save group: ${String(err instanceof Error ? err.message : String(err))}`);
    } finally {
      setGroupActionLoading(false);
    }
  }, [serverId, bankId, groupDialogEditing, activeGroup, newGroupName, newGroupDesc, loadViews, dismissGroupChange]);

  const handleConfirmDeleteGroup = useCallback(async () => {
    if (!serverId || !bankId || !activeGroup) return;
    setGroupActionLoading(true);
    try {
      const deletedId = activeGroup.id;
      await viewGroupsApi.delete(serverId, bankId, deletedId);
      dismissGroupChange(deletedId);
      toast.success('Group deleted — its views were deleted too');
      await loadViews();
      setActiveGroupId((prev) => (prev === deletedId ? '' : prev));
      setConfirmGroupDelete(false);
    } catch (err) {
      logger.error('Failed to delete view group', err);
      toast.error('Failed to delete group');
    } finally {
      setGroupActionLoading(false);
    }
  }, [serverId, bankId, activeGroup, loadViews, dismissGroupChange]);

  const pageToolbar = (
    <div className="flex items-center gap-2 justify-between w-full">
      <div className="flex items-center gap-2">
        <ServerBankSelectors
          servers={servers}
          selectedServerId={selectedServerId}
          setSelectedServerId={setSelectedServerId}
          banks={banks}
          selectedBankId={selectedBankId}
          setSelectedBankId={setSelectedBankId}
          loadingBanks={loadingBanks}
          disabled={loadingServers}
        />
        <div className="flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-foreground-subtle" />
          <select
            value={activeGroupId}
            onChange={(e) => {
              const value = e.target.value;
              if (value) handleSelectGroup(value);
            }}
            disabled={!serverId || !bankId || viewGroups.length === 0}
            className={cn(
              'h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-50 min-w-[10rem]',
              groupGlow.hasChanged && changeGlowClass(
                groupGlow.kindOf([...groupGlow.removedIds][0] ?? [...groupGlow.changedIds][0] ?? '') === 'removed' ? 'removed'
                  : groupGlow.addedIds.size > 0 ? 'added'
                    : 'updated'
              )
            )}
            title="Active view group"
          >
            <option value="">{viewGroups.length === 0 ? 'No groups' : 'Select group...'}</option>
            {viewGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {formatGroupDate(g.created_at)}{formatGroupDate(g.created_at) ? ' - ' : ''}{g.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => setShowLeftColumn((v) => !v)}
          className={cn(
            'h-7 w-7 inline-flex items-center justify-center rounded border transition-colors',
            showLeftColumn
              ? 'bg-accent-primary-bg/30 border-accent-primary-bd text-accent-primary-fg'
              : 'bg-surface-panel border-border-default text-foreground-faint hover:text-foreground-default hover:bg-surface-card'
          )}
          title={showLeftColumn ? 'Hide left column' : 'Show left column'}
        >
          <LayoutPanelLeft className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowRightColumn((v) => !v)}
          className={cn(
            'h-7 w-7 inline-flex items-center justify-center rounded border transition-colors',
            showRightColumn
              ? 'bg-accent-primary-bg/30 border-accent-primary-bd text-accent-primary-fg'
              : 'bg-surface-panel border-border-default text-foreground-faint hover:text-foreground-default hover:bg-surface-card'
          )}
          title={showRightColumn ? 'Hide detail column' : 'Show detail column'}
        >
          <MessageSquare className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={handleOpenEditGroup}
          disabled={activeGroup == null}
          className="h-7 w-7 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default disabled:opacity-30 transition-colors"
          title="Edit selected group"
        >
          <Pencil className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setConfirmGroupDelete(true)}
          disabled={activeGroup == null}
          className="h-7 w-7 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-destructive-fg hover:bg-destructive-bg-hover hover:border-destructive-bd disabled:opacity-30 transition-colors"
          title="Delete selected group"
        >
          <Trash2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={handleOpenCreateGroup}
          disabled={groupActionLoading || !serverId || !bankId}
          className="h-7 w-7 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default disabled:opacity-30 transition-colors"
          title="Add group"
        >
          {groupActionLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );

  return (
    <PageShell title="Views" compactHeader>
      <div className="flex flex-col flex-1 min-h-0 h-full gap-2">
        <div className="px-1">{pageToolbar}</div>

        <div ref={mainRowRef} className="flex-1 min-h-0 flex">
          {/* Column 1: Entities */}
          {showLeftColumn && (
            <EntitiesPanel
              serverId={serverId || null}
              bankId={bankId || null}
              activeView={activeView}
              onChange={handleViewChange}
              findTarget={findTarget}
              onFindComplete={() => setFindTarget(null)}
              style={{ flex: visibleColumnFlex.left, minWidth: 220 }}
            />
          )}

          {showLeftColumn && (
            <ResizeHandle
              direction="vertical"
              onMouseDown={handleResizeStart('col1')}
              onDoubleClick={handleResizeReset}
              title="Drag to resize entities / graph columns; double-click to reset"
            />
          )}

          {/* Column 2: Graph editor */}
          <Panel className="min-h-0" style={{ flex: visibleColumnFlex.middle, minWidth: 280 }}>
            <ViewTabs
              tabs={tabs}
              activeTabId={activeTabId}
              views={views}
              activeGroupId={activeGroupId || undefined}
              deletingTabIds={deletingTabIds}
              layoutOptions={layoutOptions}
              routingTunables={routingTunables}
              nodeTunables={nodeTunables}
              onLayoutOptionsChange={handleLayoutOptionsChange}
              onRoutingTunablesChange={handleRoutingTunablesChange}
              onNodeTunablesChange={handleNodeTunablesChange}
              onResetControls={handleResetControls}
              onAutoLayout={() => editorRef.current?.runAutoLayout()}
              autoLayouting={editorRef.current?.autoLayouting ?? false}
              showEdgeLabels={showEdgeLabels}
              onShowEdgeLabelsChange={handleShowEdgeLabelsChange}
              showNodeIds={showNodeIds}
              onShowNodeIdsChange={handleShowNodeIdsChange}
              showHandles={showHandles}
              onShowHandlesChange={handleShowHandlesChange}
              showNodeColorBar={showNodeColorBar}
              onShowNodeColorBarChange={handleShowNodeColorBarChange}
              backgroundVariant={backgroundVariant}
              onBackgroundVariantChange={handleBackgroundVariantChange}
              topK={topK}
              onTopKChange={handleTopKChange}
              totalNodes={(activeView?.graph?.nodes?.length || 0)}
              exportContainer={graphContainerRef.current}
              exportNodes={editorRef.current?.getNodes() ?? []}
              exportEdges={editorRef.current?.getEdges() ?? []}
              onSelect={setActiveTabId}
              onSelectView={handleSelectView}
              onCloseTab={handleCloseTab}
              onCreate={() => void handleCreateView(generateNewViewName(tabs, views))}
              onRename={handleRenameView}
              onDelete={handleDeleteView}
              onSave={handleSaveView}
              saving={saving}
              dirty={!!activeView && dirtyViewIds.has(activeView.id)}
              dirtyViewIds={dirtyViewIds}
              onToggleTimeline={() => editorRef.current?.toggleTimeline()}
              onFind={handleFindSelected}
              onGroupSelection={() => editorRef.current?.groupSelection()}
              canGroup={selectedItems.nodeIds.length >= 2}
              onAddToGroup={() => editorRef.current?.addToGroup()}
              canAddToGroup={
                selectedItems.nodes.filter((n) => n.type === 'group').length === 1 &&
                selectedItems.nodes.some((n) => n.type !== 'group' && n.parentId !== selectedItems.nodes.find((g) => g.type === 'group')?.id)
              }
              onRemoveFromGroup={() => editorRef.current?.removeFromGroup()}
              canRemoveFromGroup={selectedItems.nodes.some((n) => n.type !== 'group' && !!n.parentId)}
              onUndo={() => editorRef.current?.undo()}
              onRedo={() => editorRef.current?.redo()}
              onSendToWorkspace={handleSendViewToWorkspace}
              canFind={selectedItems.nodeIds.length > 0 || selectedItems.edgeIds.length > 0}
              canUndo={historyState.canUndo}
              canRedo={historyState.canRedo}
              hasWorkspaceSession={!!activeSession}
              changedViewIds={viewGlow.changedIds}
              removedViewIds={viewGlow.removedIds}
              viewsChanged={viewGlow.hasChanged}
              viewGlowKind={viewGlow.kindOf}
            />

            <CardContent className="flex-1 min-h-0 p-0 relative" ref={graphContainerRef}>
              {activeView && serverId && bankId ? (
                <ViewEditor
                  ref={editorRef}
                  key={activeView.id}
                  view={activeView}
                  serverId={serverId}
                  bankId={bankId}
                  layoutOptions={layoutOptions}
                  routingTunables={routingTunables}
                  nodeTunables={nodeTunables}
                  showEdgeLabels={showEdgeLabels}
                  showNodeIds={showNodeIds}
                  showHandles={showHandles}
                  showNodeColorBar={showNodeColorBar}
                  backgroundVariant={backgroundVariant}
                  onChange={handleViewChange}
                  saving={saving}
                  onSave={handleSaveView}
                  topK={topK}
                  onHistoryChange={setHistoryState}
                  onSelectionChange={setSelectedItems}
                />
              ) : (
                <div className="flex flex-col items-center justify-center h-full text-foreground-faint text-sm px-6 text-center gap-2">
                  <MapIcon className="h-8 w-8 opacity-50" />
                  <p>
                    {bankId
                      ? 'Select a view to edit, or create a new one.'
                      : 'Select a server and bank to get started.'}
                  </p>
                </div>
              )}
            </CardContent>
          </Panel>

          {showRightColumn && (
            <ResizeHandle
              direction="vertical"
              onMouseDown={handleResizeStart('col2')}
              onDoubleClick={handleResizeResetAll}
              title="Drag to resize graph / detail columns; double-click to reset"
            />
          )}

          {/* Column 3: Detail */}
          {showRightColumn && (
            <Panel className="min-h-0" style={{ flex: visibleColumnFlex.right, minWidth: 300 }}>
              <PanelContent className="min-h-0 overflow-hidden">
                <DetailPanel
                  serverId={serverId || null}
                  bankId={bankId || null}
                  activeView={activeView}
                  selectedNodeIds={selectedItems.nodeIds}
                  selectedEdgeIds={selectedItems.edgeIds}
                  edgeMergeMode={layoutOptions.edgeMergeMode}
                  onAddToPage={handleDetailAddToPage}
                />
              </PanelContent>
            </Panel>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!confirmDiscardTab}
        onOpenChange={(open) => !open && setConfirmDiscardTab(null)}
        title="Discard unsaved changes?"
        description={
          pendingDiscardTab
            ? `"${pendingDiscardTab.label}" has unsaved canvas changes that have not been written to the server. Closing the tab keeps the server version; the local edits will be lost.`
            : ''
        }
        confirmLabel="Discard changes"
        cancelLabel="Keep tab open"
        variant="destructive"
        onConfirm={() => {
          const tabId = confirmDiscardTab;
          setConfirmDiscardTab(null);
          if (!tabId) return;
          const tab = tabs.find((t) => t.id === tabId);
          if (tab?.viewId) {
            dirtyViewIdsRef.current = new Set(dirtyViewIdsRef.current);
            dirtyViewIdsRef.current.delete(tab.viewId);
            setDirtyViewIds(new Set(dirtyViewIdsRef.current));
          }
          setTabs((prev) => {
            const index = prev.findIndex((t) => t.id === tabId);
            const next = prev.filter((t) => t.id !== tabId);
            if (activeTabId === tabId) {
              const fallback = next[index] ?? next[next.length - 1] ?? null;
              setActiveTabId(fallback?.id ?? '');
            }
            return next;
          });
        }}
      />

      <ConfirmDialog
        open={!!confirmMergePage}
        onOpenChange={(open) => !open && setConfirmMergePage(null)}
        title="Merge with existing page graph?"
        description={
          confirmMergePage
            ? `"${confirmMergePage.page.intent_text || `Page ${confirmMergePage.page.id}`}" already contains a graph. Applying this view will merge the new nodes and edges into it. Are you sure you want to continue?`
            : ''
        }
        confirmLabel="Merge"
        cancelLabel="Cancel"
        onConfirm={handleConfirmMerge}
      />

      <ConfirmDialog
        open={confirmGroupDelete}
        onOpenChange={setConfirmGroupDelete}
        title="Delete view group?"
        description={
          activeGroup
            ? `Delete "${activeGroup.name}"? All views in this group are deleted too. This cannot be undone.`
            : ''
        }
        onConfirm={() => void handleConfirmDeleteGroup()}
        variant="destructive"
        confirmLabel={groupActionLoading ? 'Deleting...' : 'Delete'}
      />

      <Dialog
        open={groupDialogOpen}
        onOpenChange={(open) => {
          setGroupDialogOpen(open);
          if (!open) setGroupDialogEditing(false);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-foreground-default">
              {groupDialogEditing ? 'Edit View Group' : 'Create View Group'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-6 py-4">
            <div className="space-y-2">
              <Label htmlFor="group-name" className="text-xs uppercase text-foreground-subtle font-medium">
                Group name
              </Label>
              <Input
                id="group-name"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="View group"
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle"
                style={{
                  '--tw-ring-color': 'var(--focus-ring)',
                  '--tw-ring-opacity': '0.4',
                } as React.CSSProperties}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleGroupDialogConfirm();
                  }
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="group-desc" className="text-xs uppercase text-foreground-subtle font-medium">
                Description (optional)
              </Label>
              <Input
                id="group-desc"
                value={newGroupDesc}
                onChange={(e) => setNewGroupDesc(e.target.value)}
                placeholder="What is this group for?"
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle"
                style={{
                  '--tw-ring-color': 'var(--focus-ring)',
                  '--tw-ring-opacity': '0.4',
                } as React.CSSProperties}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleGroupDialogConfirm();
                  }
                }}
              />
            </div>
            <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
              <Button
                variant="ghost"
                onClick={() => {
                  setGroupDialogOpen(false);
                  setGroupDialogEditing(false);
                }}
                className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
              >
                Cancel
              </Button>
              <Button
                onClick={() => void handleGroupDialogConfirm()}
                disabled={groupActionLoading || !newGroupName.trim()}
                className="bg-accent-primary-bd-hover hover:bg-accent-primary-fg text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {groupActionLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                {groupDialogEditing ? 'Save' : 'Create'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <WorkspacePagePicker
        open={workspacePickerOpen}
        title={workspacePickerTitle}
        hasSession={!!activeSession}
        sessions={workspaceSession.sessions}
        activeSessionId={workspacePickerSessionId}
        sessionsLoading={workspaceSession.sessionsLoading}
        onSessionChange={handlePickerSessionChange}
        curatedPages={pickerTrail}
        initialFormats={workspacePickerFormats}
        onClose={() => setWorkspacePickerOpen(false)}
        onCreatePage={handleCreateWorkspacePageAndApply}
        onApplyToPage={handleApplyToPageWithFormats}
      />
    </PageShell>
  );
}

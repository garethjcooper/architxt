'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { Plus, Trash2, Loader2, Pencil, LayoutPanelLeft, GitBranch } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageShell } from '@/app/components/page-shell';
import { Button } from '@/components/ui/button';
import { createLogger } from '@/lib/logger';
import { uuidv4 } from '@/lib/envelope-markdown';
import { type EntityLike as AqlEntityLike, type EdgeLike as AqlEdgeLike } from '@/components/aql-editor';
import { serversApi, contextualGraphApi, entityInfoApi, entitiesApi, researchApi, mentalModelsApi, type Server, type Entity, type EntityInfo } from '@/lib/api/client';
import { ServerBankSelectors, type SelectorBank } from '@/app/research-shared/server-bank-selectors';
import { usePersistentServerBank } from '@/lib/use-persistent-server-bank';
import {
  DisplayNode,
  DisplayEdge,
  backendNodeToDisplayNode,
  backendEdgeToDisplayEdge,
} from '@/lib/contextual-graph/display';
import { canonicalNodeId, resolveNodeType } from '@/app/research-shared/graph-utils';
import {
  isGroundedNodeForWorkspace,
  isGroundedEdgeForWorkspace,
  mentalModelContentToStepSummary,
  type ModelContentCacheEntry,
} from './_components/model-content-utils';
import { Panel, PanelHeader, PanelContent, ResizeHandle } from './_components/panel-layout';
import { cn } from '@/lib/utils';
import { ReflectQueryPanel } from './_components/reflect-query-panel';
import { AttachedEntitiesPanel, type ModelItem } from './_components/attached-entities-panel';
import { SessionItemsPanel } from './_components/session-items-panel';
import { type ResearchSession, type ResearchStepSummary, type UnifiedNarrativeBlock } from '@/lib/api/client';
import { QueryInspectDialog } from '@/app/research-shared/query-inspect-dialog';
import { SessionSelector } from './_components/session-selector';
import { WorkspaceResultPanel } from './_components/workspace-result-panel';

import { useWorkspaceSession } from './_components/use-workspace-session';
import { buildQueryOptionsFromParameters, type ResearchQueryOptions } from '@/app/research-shared/use-research-session';

import { CuratedPageTabs, type WorkspaceTab, ANCHOR_TAB_ID, makeAnchorTab, generateNewPageName } from './_components/curated-page-tabs';
import { CuratedPageEnvelope } from './_components/curated-page-editor';
import { normalizeEnvelope } from '@/lib/envelope-markdown';
import { type EnvelopeCopyEvent } from '@/lib/envelope-copy-event';
import { mergeGraphs } from '@/lib/envelope-merge';
import { AddToViewModal } from '@/components/add-to-view-modal';
import { subscribeChanges } from '@/lib/use-change-monitor';
import { useChangeGlow, changeGlowClass } from '@/lib/use-change-glow';

const logger = createLogger('WorkspacePage');

export default function WorkspacePage() {
  const [servers, setServers] = useState<Server[]>([]);
  const [banks, setBanks] = useState<SelectorBank[]>([]);
  const [loadingServers, setLoadingServers] = useState(false);
  const [loadingBanks, setLoadingBanks] = useState(false);

  const [entities, setEntities] = useState<DisplayNode[]>([]);
  const [edges, setEdges] = useState<DisplayEdge[]>([]);

  const [architxtEntities, setArchitxtEntities] = useState<Entity[]>([]);
  const [loadingArchitxtEntities, setLoadingArchitxtEntities] = useState(false);

  const [entityInfoMap, setEntityInfoMap] = useState<Record<string, EntityInfo> | null>(null);
  const [modelContentCache, setModelContentCache] = useState<Record<string, ModelContentCacheEntry>>({});
  const [loadingEntityInfo, setLoadingEntityInfo] = useState(false);
  const [expandedEntityIds, setExpandedEntityIds] = useState<Set<string>>(new Set());
  type SelectedView =
    | { kind: 'step'; step: ResearchStepSummary }
    | { kind: 'model'; entityId: string; extId: string; name: string };
  const [selectedView, setSelectedView] = useState<SelectedView | null>(null);
  const selectedStep = useMemo(() => (selectedView?.kind === 'step' ? selectedView.step : null), [selectedView]);
  const selectedModel = useMemo(() => (selectedView?.kind === 'model' ? { entityId: selectedView.entityId, extId: selectedView.extId } : null), [selectedView]);
  const selectedStepHasGraph = useMemo(() => {
    if (!selectedStep?.envelope?.graph) return false;
    return selectedStep.envelope.graph.nodes?.length > 0;
  }, [selectedStep]);
  const [inspectingStep, setInspectingStep] = useState<ResearchStepSummary | null>(null);

  // Tab state for curated pages and read-only views.
  const [tabs, setTabs] = useState<WorkspaceTab[]>([makeAnchorTab()]);
  const [activeTabId, setActiveTabId] = useState<string | null>(ANCHOR_TAB_ID);
  // Remember the SelectedView associated with each view tab so switching tabs restores the right preview.
  const [tabViews, setTabViews] = useState<Record<string, SelectedView>>({});
  const tabsHydratedRef = useRef(false);
  const initialCuratedPageIdsRef = useRef<Set<number>>(new Set());

  const [pendingSection, setPendingSection] = useState<{ events: EnvelopeCopyEvent[]; title?: string } | null>(null);
  const [addToViewEvent, setAddToViewEvent] = useState<EnvelopeCopyEvent | null>(null);

  // Local envelope overrides per curated-page id. These represent edits that
  // have been applied in the UI (copy/add from a view) but not yet persisted.
  const [pendingCuratedEdits, setPendingCuratedEdits] = useState<Record<number, CuratedPageEnvelope>>({});
  // Local deletion sets per curated-page id. These represent blocks/structured
  // sections/narratives marked deleted in the editor so the revert option survives tab switches.
  const [pendingCuratedDeletions, setPendingCuratedDeletions] = useState<
    Record<number, { deletedBlockIds: string[]; deletedStructuredKeys: string[]; deletedNarrativeIds: string[] }>
  >({});

  const {
    selectedServerId,
    setSelectedServerId,
    selectedBankId,
    setSelectedBankId,
    saveSessionId,
    lastSessionId,
  } = usePersistentServerBank(servers, banks);

  const serverId = selectedServerId ? Number(selectedServerId) : 0;
  const bankId = selectedBankId;

  const workspaceSession = useWorkspaceSession({ serverId, bankId, lastSessionId });
  const [activeSession, setActiveSession] = useState<ResearchSession | null>(workspaceSession.activeSession);

  const workspaceTabsKey = useMemo(() => {
    if (!serverId || !bankId || !activeSession?.id) return null;
    return `architxt:workspace-tabs:${serverId}:${bankId}:${activeSession.id}`;
  }, [serverId, bankId, activeSession?.id]);

  // Hydrate tabs from localStorage once the session and its curated pages are known.
  useEffect(() => {
    if (tabsHydratedRef.current) return;
    if (!workspaceTabsKey) return;
    if (workspaceSession.loading) return;

    try {
      const raw = localStorage.getItem(workspaceTabsKey);
      if (raw) {
        const saved = JSON.parse(raw) as {
          tabs?: WorkspaceTab[];
          activeTabId?: string | null;
        };
        const restoredTabs = Array.isArray(saved.tabs) ? saved.tabs : [];
        const validTabs: WorkspaceTab[] = [makeAnchorTab()];
        for (const t of restoredTabs) {
          if (!t || typeof t.id !== 'string' || t.id === ANCHOR_TAB_ID) continue;
          // Only filter curated tabs against loaded pages if we already have page
          // data. Otherwise let the tab-sync effect prune deleted pages later.
          if (
            t.kind === 'curated' &&
            t.stepId != null &&
            workspaceSession.curatedPages.length > 0 &&
            !workspaceSession.curatedPages.some((p) => p.id === t.stepId)
          ) {
            continue;
          }
          validTabs.push({
            id: t.id,
            kind: t.kind === 'curated' ? 'curated' : 'view',
            label: typeof t.label === 'string' ? t.label : t.id,
            stepId: t.stepId,
            sourceId: t.sourceId,
            pinned: t.pinned,
            dirty: false,
          });
        }
        setTabs(validTabs);
        const savedActive = saved.activeTabId ?? null;
        if (savedActive && validTabs.some((t) => t.id === savedActive)) {
          setActiveTabId(savedActive);
        }
      }
    } catch (err) {
      logger.error('Failed to hydrate workspace tabs', err);
    }

    tabsHydratedRef.current = true;
    initialCuratedPageIdsRef.current = new Set(workspaceSession.curatedPages.map((p) => p.id));
  }, [workspaceTabsKey, workspaceSession.loading, workspaceSession.curatedPages]);

  // Persist tabs whenever they change after hydration.
  useEffect(() => {
    if (!tabsHydratedRef.current || !workspaceTabsKey) return;
    try {
      localStorage.setItem(workspaceTabsKey, JSON.stringify({ tabs, activeTabId }));
    } catch (err) {
      logger.error('Failed to persist workspace tabs', err);
    }
  }, [workspaceTabsKey, tabs, activeTabId]);

  const [sessionActionLoading, setSessionActionLoading] = useState(false);
  const [confirmSessionDelete, setConfirmSessionDelete] = useState(false);
  const [createSessionOpen, setCreateSessionOpen] = useState(false);
  const [newSessionTitle, setNewSessionTitle] = useState('');
  const [newSessionDesc, setNewSessionDesc] = useState('');
  const [editingSession, setEditingSession] = useState(false);
  const savingCuratedPageRef = useRef<number | null>(null);

  const handleCreateSession = useCallback(async () => {
    if (!serverId || !bankId) return;
    setNewSessionTitle('');
    setNewSessionDesc('');
    setEditingSession(false);
    setCreateSessionOpen(true);
  }, [serverId, bankId]);

  const handleEditSession = useCallback(async () => {
    if (!serverId || !bankId || !activeSession) return;
    setNewSessionTitle(activeSession.title || '');
    setNewSessionDesc(activeSession.description ?? '');
    setEditingSession(true);
    setCreateSessionOpen(true);
  }, [serverId, bankId, activeSession]);

  const handleCreateSessionConfirm = useCallback(async () => {
    if (!serverId || !bankId) return;
    setSessionActionLoading(true);
    try {
      if (editingSession && activeSession) {
        await researchApi.updateSession(activeSession.id, {
          title: newSessionTitle.trim() || 'Workspace session',
          description: newSessionDesc.trim(),
        });
        await workspaceSession.refresh();
        toast.success('Session updated');
      } else {
        const { session_id: newSessionId } = await researchApi.createSession({
          server_id: serverId,
          bank_id: bankId,
          viewpoint_ids: [],
          title: newSessionTitle.trim() || 'Workspace session',
          ...(newSessionDesc.trim() ? { description: newSessionDesc.trim() } : {}),
        });
        await workspaceSession.refresh();
        await workspaceSession.selectSessionById(newSessionId);
        toast.success('Session created');
      }
      setNewSessionTitle('');
      setNewSessionDesc('');
      setCreateSessionOpen(false);
      setEditingSession(false);
    } catch (err: unknown) {
      logger.error('Failed to save session', err);
      toast.error(`Failed to save session: ${String(err instanceof Error ? err.message : String(err))}`);
    } finally {
      setSessionActionLoading(false);
    }
  }, [serverId, bankId, newSessionTitle, newSessionDesc, editingSession, activeSession, workspaceSession]);

  const handleDeleteSession = useCallback(async () => {
    const id = activeSession?.id;
    if (id == null) return;
    setSessionActionLoading(true);
    try {
      await researchApi.deleteSession(id);
      await workspaceSession.refresh();
      toast.success('Session deleted');
    } catch (err: unknown) {
      logger.error('Failed to delete session', err);
      toast.error(`Failed to delete session: ${String(err instanceof Error ? err.message : String(err))}`);
    } finally {
      setSessionActionLoading(false);
      setConfirmSessionDelete(false);
    }
  }, [activeSession, workspaceSession]);

  const activeCuratedPage = useMemo(() => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab || tab.kind !== 'curated' || tab.stepId == null) return null;
    return workspaceSession.curatedPages.find((p) => p.id === tab.stepId) ?? null;
  }, [tabs, activeTabId, workspaceSession.curatedPages]);

  const activeCuratedPageWithEdits = useMemo(() => {
    if (!activeCuratedPage) return null;
    const edits = pendingCuratedEdits[activeCuratedPage.id];
    if (!edits) return activeCuratedPage;
    return {
      ...activeCuratedPage,
      envelope: edits,
    };
  }, [activeCuratedPage, pendingCuratedEdits]);

  useEffect(() => {
    setActiveSession(workspaceSession.activeSession);
  }, [workspaceSession.activeSession?.id, workspaceSession.activeSession?.title, workspaceSession.activeSession?.description]);

  // Mark curated tabs as dirty whenever they have pending edits or deletions.
  useEffect(() => {
    setTabs((prev) => {
      const changed = prev.some((t) => {
        if (t.kind !== 'curated' || t.stepId == null) return false;
        const hasEdits = !!pendingCuratedEdits[t.stepId] || !!pendingCuratedDeletions[t.stepId];
        return t.dirty !== hasEdits;
      });
      if (!changed) return prev;
      return prev.map((t) => {
        if (t.kind !== 'curated' || t.stepId == null) return t;
        return { ...t, dirty: !!pendingCuratedEdits[t.stepId] || !!pendingCuratedDeletions[t.stepId] };
      });
    });
  }, [pendingCuratedEdits, pendingCuratedDeletions]);

  useEffect(() => {
    const id = workspaceSession.activeSession?.id;
    if (id != null) {
      saveSessionId(id);
    }
  }, [workspaceSession.activeSession?.id, saveSessionId]);

  // Sync workspace query state into the underlying research hook so submissions
  // use the existing working discover/poll path instead of a parallel one.
  const reflectQuery = workspaceSession.query;
  const setReflectQuery = workspaceSession.setQuery;
  const queryOptions = workspaceSession.queryOptions;
  const setQueryOptions = workspaceSession.setQueryOptions;
  const reflectLoading = workspaceSession.loading;
  const reflectError = workspaceSession.error;

  const groundedNodeIds = useMemo(() => {
    return entities.map((n) => n.id);
  }, [entities]);

  const previewResult = useMemo(() => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (activeTab?.kind === 'curated' && activeTab.stepId != null) {
      const page = workspaceSession.curatedPages.find((p) => p.id === activeTab.stepId);
      return page ?? null;
    }
    if (!selectedView) return null;
    if (selectedView.kind === 'step') return selectedView.step;
    const entry = modelContentCache[selectedView.extId];
    if (!entry || entry.loading || entry.error) return null;
    // Render from the normalized server envelope when present, even if raw content
    // is empty or not yet populated. This prevents edge-context models with valid
    // structured envelopes from appearing blank because the raw content field is
    // a JSON string rather than rendered Markdown.
    if (!entry.content && !entry.envelope) return null;

    return mentalModelContentToStepSummary(selectedView.name, entry);
  }, [tabs, activeTabId, selectedView, modelContentCache, workspaceSession.curatedPages]);

  const previewTitle = useMemo(() => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (activeTab) return activeTab.label;
    if (selectedView?.kind === 'model') return 'Model preview';
    if (selectedStep?.action_type === 'curated_page') return 'Page preview';
    if (selectedStep) return 'Reflect output';
    return 'Read-only preview';
  }, [tabs, activeTabId, selectedView, selectedStep]);

  const activeViewLabel = useMemo(() => {
    if (selectedView?.kind === 'model') return selectedView.name || 'Model';
    if (selectedStep) return selectedStep.intent_text || selectedStep.raw_query || `Reflect ${selectedStep.id}`;
    return 'Preview';
  }, [selectedView, selectedStep]);

  const updateAnchorTab = useCallback((label: string) => {
    setTabs((prev) => {
      const anchorIndex = prev.findIndex((t) => t.id === ANCHOR_TAB_ID);
      if (anchorIndex === -1) return prev;
      const next = [...prev];
      next[anchorIndex] = { ...next[anchorIndex], label: label.slice(0, 40) };
      return next;
    });
  }, []);

  const previewError = useMemo(() => {
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (activeTab?.kind === 'curated') return null;
    if (selectedView?.kind === 'step') return selectedView.step.error_message || null;
    if (selectedView?.kind === 'model') {
      const entry = modelContentCache[selectedView.extId];
      if (!entry) return `Model ${selectedView.extId} is not loaded.`;
      if (entry.loading) return null;
      if (entry.error) return entry.error;
      if (!entry.content && !entry.envelope) return `Model ${selectedView.extId} has no content.`;
      return null;
    }
    return reflectError;
  }, [tabs, activeTabId, selectedView, modelContentCache, reflectError]);

  // Layout sizing: two vertical columns.
  const mainRowRef = useRef<HTMLDivElement>(null);
  const [columnWidths, setColumnWidths] = useState({ left: 0.28, right: 0.72 });

  // Column visibility toggle for the left data column.
  const [showLeftColumn, setShowLeftColumn] = useState(true);

  // Normalize flex values so visible columns fill the entire row. Stored widths are kept
  // as raw proportions so toggling a column back on restores its prior share.
  const visibleColumnFlex = useMemo(() => {
    let left = columnWidths.left;
    let right = columnWidths.right;
    if (!showLeftColumn) left = 0;
    const total = left + right;
    return {
      left: total > 0 ? left / total : 0,
      right: total > 0 ? right / total : 0,
    };
  }, [columnWidths, showLeftColumn]);

  const [resizing, setResizing] = useState<null | 'col1'>(null);
  const resizeStartRef = useRef({
    x: 0,
    width: 0,
    widths: { left: 0.28, right: 0.72 },
  });
  // Throttle drag state updates to one per animation frame so resizing a panel
  // does not re-render the entire workspace (including long contextual-item lists)
  // on every mouse-move pixel.
  const pendingColumnWidths = useRef<{ left: number; right: number } | null>(null);
  const flushColumnWidthsRef = useRef<number | null>(null);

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
      // Schedule another frame if more drag events arrived during this frame.
      if (pendingColumnWidths.current != null) {
        scheduleFlushColumnWidths();
      }
    });
  }, [flushColumnWidths]);

  const handleResizeStart = useCallback(
    (pane: 'col1') => (e: React.MouseEvent) => {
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
      const MIN = 0.12;

      if (resizing === 'col1') {
        const nextLeft = Math.max(MIN, Math.min(widths.left + delta, 1 - MIN));
        const nextRight = Math.max(MIN, 1 - nextLeft);
        pendingColumnWidths.current = { left: nextLeft, right: nextRight };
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

  const handleResizeReset = useCallback(() => {
    setColumnWidths({ left: 0.28, right: 0.72 });
  }, []);

  const handleResizeResetAll = useCallback(() => {
    setColumnWidths({ left: 0.28, right: 0.72 });
    setShowLeftColumn(true);
  }, []);

  const handleInnerResizeReset = useCallback(() => {
    setInnerWidths({ left: 0.5, right: 0.5 });
  }, []);

  const handleHResizeReset = useCallback(() => {
    setLeftPaneHeights({ top: 0.4, bottom: 0.6 });
  }, []);

  // Layout sizing: scope/query top pane + combined bottom pane in the left column.
  const leftColumnRef = useRef<HTMLDivElement>(null);
  const [leftPaneHeights, setLeftPaneHeights] = useState({ top: 0.4, bottom: 0.6 });
  const [hResizing, setHResizing] = useState<null | 'row1'>(null);
  const hResizeStartRef = useRef({
    y: 0,
    height: 0,
    heights: { top: 0.4, bottom: 0.6 },
  });
  const pendingLeftPaneHeights = useRef<{ top: number; bottom: number } | null>(null);
  const flushLeftPaneHeightsRef = useRef<number | null>(null);

  const flushLeftPaneHeights = useCallback(() => {
    flushLeftPaneHeightsRef.current = null;
    const next = pendingLeftPaneHeights.current;
    if (next) {
      pendingLeftPaneHeights.current = null;
      setLeftPaneHeights(next);
    }
  }, []);

  const scheduleFlushLeftPaneHeights = useCallback(() => {
    if (flushLeftPaneHeightsRef.current != null) return;
    flushLeftPaneHeightsRef.current = requestAnimationFrame(() => {
      flushLeftPaneHeights();
      if (pendingLeftPaneHeights.current != null) {
        scheduleFlushLeftPaneHeights();
      }
    });
  }, [flushLeftPaneHeights]);

  // Inner horizontal split within the left-column bottom pane.
  const leftBottomRef = useRef<HTMLDivElement>(null);
  const [innerWidths, setInnerWidths] = useState({ left: 0.5, right: 0.5 });
  const [innerResizing, setInnerResizing] = useState<null | 'innerCol'>(null);
  const innerResizeStartRef = useRef({
    x: 0,
    width: 0,
    widths: { left: 0.5, right: 0.5 },
  });
  const pendingInnerWidths = useRef<{ left: number; right: number } | null>(null);
  const flushInnerWidthsRef = useRef<number | null>(null);

  const flushInnerWidths = useCallback(() => {
    flushInnerWidthsRef.current = null;
    const next = pendingInnerWidths.current;
    if (next) {
      pendingInnerWidths.current = null;
      setInnerWidths(next);
    }
  }, []);

  const scheduleFlushInnerWidths = useCallback(() => {
    if (flushInnerWidthsRef.current != null) return;
    flushInnerWidthsRef.current = requestAnimationFrame(() => {
      flushInnerWidths();
      if (pendingInnerWidths.current != null) {
        scheduleFlushInnerWidths();
      }
    });
  }, [flushInnerWidths]);

  // Narrative / graph resize within the right-hand result panel.
  const rightPanelRef = useRef<HTMLDivElement>(null);
  const [narrativeWidth, setNarrativeWidth] = useState(40);
  const [isDraggingNarrativeWidth, setIsDraggingNarrativeWidth] = useState(false);
  const narrativeResizeStartRef = useRef({ x: 0, containerWidth: 0, startWidth: 40 });
  const pendingNarrativeWidth = useRef<number | null>(null);
  const flushNarrativeWidthRef = useRef<number | null>(null);

  const flushNarrativeWidth = useCallback(() => {
    flushNarrativeWidthRef.current = null;
    const next = pendingNarrativeWidth.current;
    if (next != null) {
      pendingNarrativeWidth.current = null;
      setNarrativeWidth(next);
    }
  }, []);

  const scheduleFlushNarrativeWidth = useCallback(() => {
    if (flushNarrativeWidthRef.current != null) return;
    flushNarrativeWidthRef.current = requestAnimationFrame(() => {
      flushNarrativeWidth();
      if (pendingNarrativeWidth.current != null) {
        scheduleFlushNarrativeWidth();
      }
    });
  }, [flushNarrativeWidth]);

  const handleInnerResizeStart = useCallback(
    (pane: 'innerCol') => (e: React.MouseEvent) => {
      setInnerResizing(pane);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      innerResizeStartRef.current = {
        x: e.clientX,
        width: leftBottomRef.current?.getBoundingClientRect().width ?? 0,
        widths: { ...innerWidths },
      };
    },
    [innerWidths]
  );

  const handleInnerResizeMove = useCallback(
    (e: MouseEvent) => {
      if (!innerResizing) return;
      const { x, width, widths } = innerResizeStartRef.current;
      if (width <= 0) return;
      const delta = (e.clientX - x) / width;
      const MIN = 0.15;

      const nextLeft = Math.max(MIN, Math.min(widths.left + delta, 1 - MIN));
      pendingInnerWidths.current = { left: nextLeft, right: 1 - nextLeft };
      scheduleFlushInnerWidths();
    },
    [innerResizing, scheduleFlushInnerWidths]
  );

  const handleInnerResizeEnd = useCallback(() => {
    setInnerResizing(null);
    if (flushInnerWidthsRef.current != null) {
      cancelAnimationFrame(flushInnerWidthsRef.current);
      flushInnerWidthsRef.current = null;
    }
    flushInnerWidths();
    if (!resizing) {
      document.body.style.cursor = '';
    }
    document.body.style.userSelect = '';
  }, [resizing, flushInnerWidths]);

  const handleNarrativeResizeStart = useCallback((e: React.MouseEvent) => {
    setIsDraggingNarrativeWidth(true);
    narrativeResizeStartRef.current = {
      x: e.clientX,
      containerWidth: rightPanelRef.current?.getBoundingClientRect().width ?? 0,
      startWidth: narrativeWidth,
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [narrativeWidth]);

  const handleNarrativeResizeMove = useCallback((e: MouseEvent) => {
    if (!isDraggingNarrativeWidth) return;
    const { x, containerWidth, startWidth } = narrativeResizeStartRef.current;
    if (containerWidth <= 0) return;
    const deltaPct = ((e.clientX - x) / containerWidth) * 100;
    pendingNarrativeWidth.current = Math.min(Math.max(startWidth + deltaPct, 20), 70);
    scheduleFlushNarrativeWidth();
  }, [isDraggingNarrativeWidth, scheduleFlushNarrativeWidth]);

  const handleNarrativeResizeEnd = useCallback(() => {
    setIsDraggingNarrativeWidth(false);
    if (flushNarrativeWidthRef.current != null) {
      cancelAnimationFrame(flushNarrativeWidthRef.current);
      flushNarrativeWidthRef.current = null;
    }
    flushNarrativeWidth();
    if (!resizing && !innerResizing && !hResizing) {
      document.body.style.cursor = '';
    }
    document.body.style.userSelect = '';
  }, [resizing, innerResizing, hResizing, flushNarrativeWidth]);

  const handleNarrativeResizeReset = useCallback(() => {
    setNarrativeWidth(40);
  }, []);

  const handleHResizeStart = useCallback(
    (pane: 'row1') => (e: React.MouseEvent) => {
      setHResizing(pane);
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
      hResizeStartRef.current = {
        y: e.clientY,
        height: leftColumnRef.current?.getBoundingClientRect().height ?? 0,
        heights: { ...leftPaneHeights },
      };
    },
    [leftPaneHeights]
  );

  const handleHResizeMove = useCallback(
    (e: MouseEvent) => {
      if (!hResizing) return;
      const { y, height, heights } = hResizeStartRef.current;
      if (height <= 0) return;
      const delta = (e.clientY - y) / height;
      const MIN = 0.12;

      if (hResizing === 'row1') {
        const nextTop = Math.max(MIN, Math.min(heights.top + delta, 1 - MIN));
        pendingLeftPaneHeights.current = { top: nextTop, bottom: 1 - nextTop };
        scheduleFlushLeftPaneHeights();
      }
    },
    [hResizing, scheduleFlushLeftPaneHeights]
  );

  const handleHResizeEnd = useCallback(() => {
    setHResizing(null);
    if (flushLeftPaneHeightsRef.current != null) {
      cancelAnimationFrame(flushLeftPaneHeightsRef.current);
      flushLeftPaneHeightsRef.current = null;
    }
    flushLeftPaneHeights();
    if (!resizing) {
      document.body.style.cursor = '';
    }
    document.body.style.userSelect = '';
  }, [resizing, flushLeftPaneHeights]);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      handleResizeMove(e);
      handleHResizeMove(e);
      handleInnerResizeMove(e);
      handleNarrativeResizeMove(e);
    };
    const up = () => {
      handleResizeEnd();
      handleHResizeEnd();
      handleInnerResizeEnd();
      handleNarrativeResizeEnd();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
  }, [handleResizeMove, handleResizeEnd, handleHResizeMove, handleHResizeEnd, handleInnerResizeMove, handleInnerResizeEnd, handleNarrativeResizeMove, handleNarrativeResizeEnd]);

  const handleSaveCuratedPage = useCallback(
    async (stepId: number, envelope: CuratedPageEnvelope, { silent = false }: { silent?: boolean } = {}) => {
      try {
        await researchApi.updateCuratedPage(stepId, { envelope });
        // Clear local pending edits and deletions for this page once the server confirms the save.
        setPendingCuratedEdits((prev) => {
          const next = { ...prev };
          delete next[stepId];
          return next;
        });
        setPendingCuratedDeletions((prev) => {
          const next = { ...prev };
          delete next[stepId];
          return next;
        });
        await workspaceSession.refresh();
        if (!silent) toast.success('Page saved');
      } catch (err: unknown) {
        logger.error('Failed to save curated page', err);
        toast.error(`Failed to save page: ${String(err instanceof Error ? err.message : String(err))}`);
        throw err;
      }
    },
    [workspaceSession.refresh]
  );

  const handleApplyCopyEvent = useCallback(
    (page: ResearchStepSummary, events: EnvelopeCopyEvent[]) => {
      // Merge into a fresh local envelope instead of persisting immediately.
      // The editor renders the updated envelope, compares it to the server
      // baseline, and enables Save so the user can persist the change.
      const sourceEnvelope = pendingCuratedEdits[page.id] ?? normalizeEnvelope(page);
      const nextEnvelope: CuratedPageEnvelope = {
        narratives: sourceEnvelope.narratives ?? [],
        graph: {
          nodes: [...(sourceEnvelope.graph?.nodes ?? [])],
          edges: [...(sourceEnvelope.graph?.edges ?? [])],
        },
        tables: [...(sourceEnvelope.tables ?? [])],
        diagrams: [...(sourceEnvelope.diagrams ?? [])],
      };
      let toastMessage = '';

      for (const ev of events) {
        switch (ev.type) {
          case 'narrative': {
            let name = ev.label || '';
            let content = ev.payload;
            try {
              const parsed = JSON.parse(ev.payload);
              if (parsed && typeof parsed === 'object' && typeof parsed.content === 'string') {
                name = parsed.name || name;
                content = parsed.content;
              }
            } catch {
              // Raw markdown payload: use it as-is with the event label as the name.
            }
            // Always generate a fresh id for each copied narrative so duplicates remain independent.
            const newBlock: UnifiedNarrativeBlock = {
              id: uuidv4(),
              narrative_name: name,
              narrative: content,
              evidence: Array.isArray(ev.evidence) ? [...ev.evidence] : [],
            };
            nextEnvelope.narratives = [...(nextEnvelope.narratives ?? []), newBlock];
            toastMessage = `Added ${name || 'narrative'} to ${page.intent_text || `Page ${page.id}`}`;
            break;
          }
          case 'graph': {
            const parsedGraph = JSON.parse(ev.payload);
            const mergeResult = mergeGraphs(
              nextEnvelope.graph,
              { nodes: parsedGraph.nodes || [], edges: parsedGraph.edges || [] }
            );
            nextEnvelope.graph = { nodes: mergeResult.nodes, edges: mergeResult.edges };
            toastMessage = `Merged graph into ${page.intent_text || `Page ${page.id}`}: +${mergeResult.addedNodes} nodes, +${mergeResult.addedEdges} edges`;
            break;
          }
          case 'tables': {
            const parsedTables = JSON.parse(ev.payload);
            const newTables = (parsedTables ?? []).map((t: any) => ({ ...t, id: uuidv4() }));
            nextEnvelope.tables = [...nextEnvelope.tables, ...newTables];
            toastMessage = `Added ${newTables.length} table(s) to ${page.intent_text || `Page ${page.id}`}`;
            break;
          }
          case 'diagrams': {
            const parsedDiagrams = JSON.parse(ev.payload);
            const newDiagrams = (parsedDiagrams ?? [])
              .map((d: any) => ({ ...d, id: uuidv4(), evidence: d.evidence ?? [] }));
            nextEnvelope.diagrams = [...nextEnvelope.diagrams, ...newDiagrams];
            toastMessage = `Added ${newDiagrams.length} diagram(s) to ${page.intent_text || `Page ${page.id}`}`;
            break;
          }
        }
      }

      // Update the local pending edit so the editor sees the new envelope and
      // becomes dirty against the server baseline.
      setPendingCuratedEdits((prev) => ({
        ...prev,
        [page.id]: nextEnvelope,
      }));
      // Make the target page visible so the user sees the applied change and
      // the Save button reflect the updated envelope.
      setActiveTabId((current) => {
        const targetId = `curated-${page.id}`;
        return current === targetId ? current : targetId;
      });
      if (toastMessage) toast.success(toastMessage);
    },
    [pendingCuratedEdits]
  );

  const handleCopyToCuratedPage = useCallback(
    (event: EnvelopeCopyEvent | EnvelopeCopyEvent[]) => {
      const events = Array.isArray(event) ? event : [event];
      // Always show the target picker so the user chooses the destination page,
      // even when a curated page is currently active.
      setPendingSection({ events, title: events[0]?.label });
    },
    []
  );

  const openCuratedPage = useCallback((page: ResearchStepSummary) => {
    const id = `curated-${page.id}`;
    setTabs((prev) => {
      if (prev.some((t) => t.id === id)) return prev;
      return [
        ...prev,
        {
          id,
          kind: 'curated',
          label: page.intent_text || `Page ${page.id}`,
          stepId: page.id,
        },
      ];
    });
    setActiveTabId(id);
  }, []);

  const handleCreatePageAndApply = useCallback(
    async (events: EnvelopeCopyEvent[]) => {
      if (!activeSession) return;
      const title = generateNewPageName(tabs, workspaceSession.curatedPages);
      try {
        const newPage = await researchApi.createSessionPage(activeSession.id, title);
        await workspaceSession.fetchTrail(activeSession.id);
        openCuratedPage(newPage);
        handleApplyCopyEvent(newPage, events);
      } catch (err: unknown) {
        logger.error('Failed to create page and apply section', err);
        toast.error(`Failed to create page: ${String(err instanceof Error ? err.message : String(err))}`);
      }
    },
    [activeSession, tabs, workspaceSession, openCuratedPage, handleApplyCopyEvent]
  );

  const handleRequestCopySection = useCallback(
    (event: EnvelopeCopyEvent) => {
      // Always show the target picker, even when a page is active, so the user
      // can duplicate a section onto the same page or copy it elsewhere.
      setPendingSection({ events: [event], title: event.label });
    },
    []
  );

  const handleAddToView = useCallback((event: EnvelopeCopyEvent) => {
    setAddToViewEvent(event);
  }, []);

  const handleSelectStep = useCallback((step: ResearchStepSummary, openInNewTab = false) => {
    const view: SelectedView = { kind: 'step', step };
    setSelectedView(view);
    // Curated pages are handled via the dedicated Pages list and tab state.
    if (step.action_type === 'curated_page') return;

    const label = step.intent_text || step.raw_query || `Reflect ${step.id}`;

    if (openInNewTab) {
      const id = `view-step-${step.id}`;
      setTabs((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        return [...prev, { id, kind: 'view', label: label.slice(0, 40), sourceId: String(step.id) }];
      });
      setTabViews((prev) => ({ ...prev, [id]: view }));
      setActiveTabId(id);
    } else {
      updateAnchorTab(label);
      setTabViews((prev) => ({ ...prev, [ANCHOR_TAB_ID]: view }));
      setActiveTabId(ANCHOR_TAB_ID);
    }
  }, [updateAnchorTab]);

  const fetchServers = useCallback(async () => {
    try {
      setLoadingServers(true);
      const data = await serversApi.list();
      setServers(Array.isArray(data) ? data : []);
    } catch (err) {
      logger.error('Failed to load servers', err);
      toast.error('Failed to load servers');
    } finally {
      setLoadingServers(false);
    }
  }, []);

  const fetchBanks = useCallback(async (sid: number) => {
    try {
      setLoadingBanks(true);
      const data = await serversApi.listBanks(sid);
      setBanks(Array.isArray(data) ? data : []);
    } catch (err) {
      logger.error('Failed to load banks', err);
      toast.error('Failed to load banks');
      setBanks([]);
    } finally {
      setLoadingBanks(false);
    }
  }, []);

  const loadData = useCallback(async () => {
    if (!serverId || !bankId) {
      setEntities([]);
      setEdges([]);
      return;
    }
    try {
      const [nodesData, edgesData] = await Promise.all([
        contextualGraphApi.listNodes(serverId, bankId, { limit: 2000 }),
        contextualGraphApi.listEdges(serverId, bankId, { limit: 2000 }),
      ]);

      const displayNodes = nodesData.map(backendNodeToDisplayNode).filter(isGroundedNodeForWorkspace);
      const displayEdges = edgesData.map(backendEdgeToDisplayEdge).filter(isGroundedEdgeForWorkspace);

      setEntities(displayNodes);
      setEdges(displayEdges);
    } catch (err: unknown) {
      logger.error('Failed to load workspace data', { error: err, serverId, bankId });
      toast.error(`Failed to load workspace data: ${String(err instanceof Error ? err.message : String(err))}`);
    }
  }, [serverId, bankId]);

  useEffect(() => {
    fetchServers();
  }, [fetchServers]);

  useEffect(() => {
    if (!serverId) {
      setBanks([]);
      return;
    }
    fetchBanks(serverId);
  }, [serverId, fetchBanks]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    let cancelled = false;
    setLoadingArchitxtEntities(true);
    entitiesApi
      .list()
      .then((data) => {
        if (cancelled) return;
        setArchitxtEntities(Array.isArray(data) ? data : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        logger.error('Failed to load Architxt entities', err);
        toast.error('Failed to load entities for contextual data');
      })
      .finally(() => {
        if (!cancelled) setLoadingArchitxtEntities(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const aqlEntities: AqlEntityLike[] = useMemo(() => {
    return architxtEntities.map((entity) => {
      const type = resolveNodeType({ id: entity.entity_id, name: entity.name, type: entity.type_name });
      return {
        id: canonicalNodeId({ id: entity.entity_id, name: entity.name, type: entity.type_name }),
        entity_id: entity.entity_id,
        label: entity.name,
        type,
      };
    });
  }, [architxtEntities]);

  const aqlEdges: AqlEdgeLike[] = useMemo(() => {
    return edges.map((edge) => ({
      from: edge.source_id,
      to: edge.target_id,
      label: edge.label || edge.type,
      type: edge.type,
    }));
  }, [edges]);

  const workspaceItems = workspaceSession.workspaceItems;

  // Change-glow detectors over the refreshable lists: session selector rows,
  // session item rows, and curated page tabs/options. The glow hook diffs
  // successive snapshots, so after the MCP-driven refresh() above lands,
  // externally changed rows light up (added/updated/removed) for 5s.
  // stepGlow uses updated_at (null before the column existed -> falls back
  // to created_at server-side, so updates still diff).
  const sessionGlow = useChangeGlow(
    workspaceSession.sessions.map((s) => ({ id: String(s.id), updated_at: s.updated_at, label: s.title })),
    { externalOnly: true },
  );
  const stepGlow = useChangeGlow(
    workspaceSession.trail.map((s) => ({ id: String(s.id), updated_at: s.updated_at ?? s.created_at, label: s.title ?? s.intent_text })),
    { externalOnly: true },
  );
  const pageGlow = useChangeGlow(
    workspaceSession.curatedPages.map((p) => ({ id: String(p.id), updated_at: p.updated_at ?? p.created_at, label: p.intent_text })),
    { externalOnly: true },
  );

  // Live-refresh when an external (MCP) write touches research sessions or
  // steps: sessions list / active session (research_sessions), session
  // items + curated pages (research_steps). A single refresh covers all
  // three because fetchSessions + fetchTrail rebuild every list the page
  // shows; debounce with a microtask so a burst of rows (e.g. a session
  // delete cascading its steps) collapses into one refresh.
  const mcpRefreshQueuedRef = useRef(false);
  // Keep the latest refresh fn in a ref so the (once-mounted) subscription
  // always calls the current closure instead of the first render's one.
  const refreshRef = useRef(workspaceSession.refresh);
  useEffect(() => {
    refreshRef.current = workspaceSession.refresh;
  }, [workspaceSession.refresh]);
  useEffect(() => {
    const RESEARCH_TABLES = new Set(['research_sessions', 'research_steps']);
    return subscribeChanges((e) => {
      if (e.type !== 'new') return;
      const relevant = e.changes.some((c) => c.actor === 'mcp' && RESEARCH_TABLES.has(c.table));
      if (!relevant) return;
      if (mcpRefreshQueuedRef.current) return;
      mcpRefreshQueuedRef.current = true;
      queueMicrotask(() => {
        mcpRefreshQueuedRef.current = false;
        void refreshRef.current();
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleReflect = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!activeSession) {
        toast.error('Wait for a workspace session to load before running Reflect.');
        return;
      }
      await workspaceSession.handleSubmit(e);
    },
    [activeSession, workspaceSession.handleSubmit],
  );

  // When the research hook produces a completed result, mirror it into the
  // workspace's selected-view state so the result panel renders. Clear the hook's
  // result immediately so this effect does not keep re-selecting the new step
  // after the user clicks a different item.
  useEffect(() => {
    if (!workspaceSession.result) return;
    const step = workspaceSession.trail.find((s) => s.id === workspaceSession.result?.step_id);
    workspaceSession.setResult(null);
    if (step) {
      setSelectedView({ kind: 'step', step });
      updateAnchorTab(step.intent_text || step.raw_query || `Reflect ${step.id}`);
    }
  }, [workspaceSession.result, workspaceSession.trail, workspaceSession.setResult, updateAnchorTab]);

  const handleRerunStep = useCallback(async (stepId: number) => {
    // Delegate to the research hook's rerun path so runningStepId is set and
    // pollForStepCompletion keeps the trail/status live until completion.
    await workspaceSession.handleRerunStep(stepId);
  }, [workspaceSession.handleRerunStep]);

  const handleReuseStep = useCallback((step: ResearchStepSummary) => {
    setReflectQuery(step.raw_query || step.intent_text || '');
    if (step.parameters) {
      const restoredOptions = buildQueryOptionsFromParameters(step.action_type, step.parameters);
      workspaceSession.setQueryOptions((prev) => ({ ...prev, ...restoredOptions }));
    }
    toast.success('Query copied to Reflect input');
  }, [workspaceSession.setQueryOptions]);

  const handleInspectStep = useCallback((step: ResearchStepSummary) => {
    setInspectingStep(step);
  }, []);

  const handleRenameCuratedPage = useCallback(
    async (stepId: number, title: string, description?: string | null) => {
      // Optimistically update any open curated tab labels.
      setTabs((prev) =>
        prev.map((t) => (t.kind === 'curated' && t.stepId === stepId ? { ...t, label: title } : t))
      );
      try {
        await researchApi.updateCuratedPage(stepId, {
          intent_text: title,
          ...(description !== undefined ? { description } : {}),
        });
        await workspaceSession.refresh();
        toast.success('Page updated');
      } catch (err: unknown) {
        logger.error('Failed to update curated page', err);
        toast.error(`Failed to update page: ${String(err instanceof Error ? err.message : String(err))}`);
      }
    },
    [workspaceSession.refresh]
  );

  const selectCuratedPage = useCallback((stepId: number) => {
    const page = workspaceSession.curatedPages.find((p) => p.id === stepId);
    if (!page) return;
    openCuratedPage(page);
  }, [workspaceSession.curatedPages, openCuratedPage]);

  const toggleEntityExpanded = useCallback((entityId: string) => {
    setExpandedEntityIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) {
        next.delete(entityId);
      } else {
        next.add(entityId);
      }
      return next;
    });
  }, []);

  const loadModelContent = useCallback(async (extId: string) => {
    if (!serverId || !bankId) return;
    setModelContentCache((prev) => {
      const cached = prev[extId];
      const cachedEnvelope = cached?.envelope;
      const cachedEnvelopeEmpty =
        cachedEnvelope != null &&
        (cachedEnvelope.graph?.nodes?.length ?? 0) === 0 &&
        (cachedEnvelope.graph?.edges?.length ?? 0) === 0 &&
        (cachedEnvelope.tables?.length ?? 0) === 0 &&
        (cachedEnvelope.diagrams?.length ?? 0) === 0 &&
        (cachedEnvelope.narratives?.length ?? 0) === 0;
      // Re-fetch if loading, never fetched, or the cached envelope is empty while
      // raw content exists (server may now normalize the same content correctly).
      const needsFetch =
        !cached ||
        cached.loading ||
        cached.content === undefined ||
        cached.envelope === undefined ||
        cachedEnvelopeEmpty;
      if (!needsFetch) return prev;
      return { ...prev, [extId]: { ...prev[extId], loading: true, error: null } };
    });
    try {
      const result = await mentalModelsApi.fetchContent(serverId, bankId, extId);
      setModelContentCache((prev) => ({
        ...prev,
        [extId]: {
          content: result.content ?? null,
          envelope: result.envelope ?? undefined,
          found: result.found,
          loading: false,
          error: null,
        },
      }));
    } catch (err: unknown) {
      setModelContentCache((prev) => ({
        ...prev,
        [extId]: {
          content: prev[extId]?.content ?? null,
          envelope: prev[extId]?.envelope ?? undefined,
          found: prev[extId]?.found ?? false,
          loading: false,
          error: String(err instanceof Error ? err.message : String(err)) || 'Failed to load model content.',
        },
      }));
    }
  }, [serverId, bankId]);

  // Restore the SelectedView that belongs to the active view tab so preview content switches correctly.
  useEffect(() => {
    if (!activeTabId || activeTabId === ANCHOR_TAB_ID) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    if (!tab || tab.kind !== 'view') return;
    const view = tabViews[activeTabId];
    if (!view) return;
    setSelectedView(view);
    if (view.kind === 'model') {
      void loadModelContent(view.extId);
    }
  }, [activeTabId, tabs, tabViews, loadModelContent]);

  const selectEntityModel = useCallback((entityId: string, item: ModelItem, openInNewTab = false) => {
    const view: SelectedView = { kind: 'model', entityId, extId: item.extId, name: item.title };
    setSelectedView(view);
    void loadModelContent(item.extId);

    if (openInNewTab) {
      const id = `view-model-${item.extId}`;
      const label = item.title || item.extId;
      setTabs((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        return [...prev, { id, kind: 'view', label: label.slice(0, 40), sourceId: item.extId }];
      });
      setTabViews((prev) => ({ ...prev, [id]: view }));
      setActiveTabId(id);
    } else {
      updateAnchorTab(item.title || item.extId);
      setTabViews((prev) => ({ ...prev, [ANCHOR_TAB_ID]: view }));
      setActiveTabId(ANCHOR_TAB_ID);
    }
  }, [loadModelContent, updateAnchorTab]);

  useEffect(() => {
    if (!serverId || !bankId || groundedNodeIds.length === 0) {
      setEntityInfoMap(null);
      return;
    }
    let cancelled = false;
    setLoadingEntityInfo(true);

    // The /entities/info route caps requests at 100 ids, so batch large graphs.
    async function loadAllEntityInfo() {
      const mergedEntities: Record<string, EntityInfo> = {};
      const BATCH = 100;
      for (let i = 0; i < groundedNodeIds.length; i += BATCH) {
        if (cancelled) return;
        const batch = groundedNodeIds.slice(i, i + BATCH);
        try {
          const result = await entityInfoApi.info(serverId, bankId, batch, false);
          if (cancelled) return;
          for (const [id, info] of Object.entries(result.entities)) {
            mergedEntities[id] = info;
          }
        } catch (err: unknown) {
          if (cancelled) return;
          logger.error('Failed to load entity info batch', { error: err, serverId, bankId, batchIndex: i / BATCH });
          toast.error(`Failed to load entity info: ${String(err instanceof Error ? err.message : String(err))}`);
        }
      }
      if (!cancelled) {
        setEntityInfoMap(mergedEntities);
        setLoadingEntityInfo(false);
      }
    }

    loadAllEntityInfo();
    return () => {
      cancelled = true;
    };
  }, [serverId, bankId, groundedNodeIds]);

  // Keep curated tabs in sync with the session's curated pages. Preserve the anchor tab.
  // Only auto-open pages that were created after the initial load (i.e. not in the
  // initial curated page set); persisted closed tabs stay closed.
  useEffect(() => {
    if (!tabsHydratedRef.current) return;
    const initialIds = initialCuratedPageIdsRef.current;
    setTabs((prev) => {
      const curatedTabs = prev.filter((t) => t.kind === 'curated' && t.stepId != null);
      const existingCuratedIds = new Set(curatedTabs.map((t) => t.stepId!));
      const currentPageIds = new Set(workspaceSession.curatedPages.map((p) => p.id));

      const tabsToRemove = curatedTabs.filter((t) => !currentPageIds.has(t.stepId!));

      // The first time we see a non-empty page list, treat those pages as the
      // baseline "already existed" set. This prevents auto-opening every
      // existing page on the initial load while still opening pages created later.
      if (initialIds.size === 0 && currentPageIds.size > 0) {
        initialCuratedPageIdsRef.current = new Set(currentPageIds);
        if (tabsToRemove.length === 0) return prev;
      }

      const pagesToAdd = workspaceSession.curatedPages.filter(
        (p) => !existingCuratedIds.has(p.id) && !initialIds.has(p.id)
      );

      if (tabsToRemove.length === 0 && pagesToAdd.length === 0) {
        return prev;
      }

      const anchor = prev.find((t) => t.id === ANCHOR_TAB_ID) ?? makeAnchorTab();
      const cleaned = prev.filter(
        (t) => t.id === ANCHOR_TAB_ID || t.kind !== 'curated' || (t.stepId != null && currentPageIds.has(t.stepId))
      );

      const added = pagesToAdd.map((p) => ({
        id: `curated-${p.id}`,
        kind: 'curated' as const,
        label: p.intent_text || `Page ${p.id}`,
        stepId: p.id,
      }));

      const next = [anchor, ...cleaned.filter((t) => t.id !== ANCHOR_TAB_ID), ...added];

      // Ensure an active tab exists if we have tabs and the current one is stale.
      setActiveTabId((current) => {
        const stillActive = next.some((t) => t.id === current);
        if (!stillActive && next.length > 0) {
          return added[0]?.id || next[0].id;
        }
        return current;
      });

      return next;
    });
  }, [workspaceSession.curatedPages]);

  return (
    <PageShell
      title="Workspace"
      loading={loadingServers || loadingBanks}
      compactHeader
    >
      <div className="flex flex-col flex-1 min-h-0 gap-3">
        {/* Controls */}
        <div className="flex items-center gap-3 flex-wrap justify-between">
          <div className="flex items-center gap-3 flex-wrap">
            <ServerBankSelectors
              servers={servers}
              banks={banks}
              selectedServerId={selectedServerId}
              selectedBankId={selectedBankId}
              setSelectedServerId={setSelectedServerId}
              setSelectedBankId={setSelectedBankId}
              loadingBanks={loadingBanks}
            />
            <SessionSelector
              sessions={workspaceSession.sessions}
              activeSessionId={workspaceSession.activeSessionId}
              loading={workspaceSession.sessionsLoading}
              disabled={!serverId || !bankId}
              glowSelectorClassName={
                sessionGlow.hasChanged
                  ? changeGlowClass(
                      sessionGlow.kindOf([...sessionGlow.removedIds][0] ?? [...sessionGlow.changedIds][0] ?? '') === 'removed' ? 'removed'
                        : sessionGlow.addedIds.size > 0 ? 'added'
                          : 'updated'
                    )
                  : undefined
              }
              glowOf={(id) => sessionGlow.changedIds.has(String(id)) || sessionGlow.removedIds.has(String(id))
                ? sessionGlow.kindOf(String(id)) ?? 'updated'
                : undefined}
              onSelect={async (id) => {
                const session = workspaceSession.sessions.find((s) => s.id === id);
                if (!session) return;
                // Reset hydration so the new session restores its own persisted tabs.
                tabsHydratedRef.current = false;
                initialCuratedPageIdsRef.current = new Set();
                // Reset the page panel for the new session, then load its latest item.
                setTabs([makeAnchorTab()]);
                setActiveTabId(ANCHOR_TAB_ID);
                setSelectedView(null);
                setTabViews({});
                setPendingCuratedEdits({});
                setPendingCuratedDeletions({});
                const trail = await workspaceSession.handleSelectSession(session);
                const latest = trail[0] ?? null;
                if (latest) {
                  setSelectedView({ kind: 'step', step: latest });
                }
              }}
            />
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
              onClick={() => void handleEditSession()}
              disabled={activeSession?.id == null}
              className="h-7 w-7 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default disabled:opacity-30 transition-colors"
              title="Edit selected session"
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setConfirmSessionDelete(true)}
              disabled={activeSession?.id == null}
              className="h-7 w-7 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-destructive-fg hover:bg-destructive-bg-hover hover:border-destructive-bd disabled:opacity-30 transition-colors"
              title="Delete selected session"
            >
              <Trash2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleCreateSession()}
              disabled={sessionActionLoading || !serverId || !bankId}
              className="h-7 w-7 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default disabled:opacity-30 transition-colors"
              title="Add session"
            >
              {sessionActionLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            </button>
          </div>
        </div>
        <div ref={mainRowRef} className="flex-1 min-h-0 flex">
          {showLeftColumn && (
            <div
              ref={leftColumnRef}
              className="flex flex-col min-h-0"
              style={{ flex: visibleColumnFlex.left, minWidth: 220 }}
            >
              <div className="flex flex-col min-h-0" style={{ flex: leftPaneHeights.top, minHeight: 120 }}>
                <ReflectQueryPanel
                  query={reflectQuery}
                  setQuery={setReflectQuery}
                  onSubmit={handleReflect}
                  aqlEntities={aqlEntities}
                  aqlEdges={aqlEdges}
                  loading={reflectLoading}
                  queryOptions={queryOptions}
                  onQueryOptionsChange={setQueryOptions}
                  bankId={bankId}
                  className="flex-1 min-h-0"
                />
              </div>

              <ResizeHandle direction="horizontal" onMouseDown={handleHResizeStart('row1')} onDoubleClick={handleHResizeReset} title="Drag to resize query / lower panels; double-click to reset" />

              <div ref={leftBottomRef} className="flex min-h-0" style={{ flex: leftPaneHeights.bottom, minHeight: 140 }}>
                {serverId && bankId ? (
                  <>
                    <div className="flex flex-col min-h-0" style={{ flex: innerWidths.left, minWidth: 160 }}>
                      <AttachedEntitiesPanel
                        entityIds={groundedNodeIds}
                        entityInfoMap={entityInfoMap}
                        entities={architxtEntities}
                        contextualNodes={entities}
                        modelContentCache={modelContentCache}
                        loading={loadingEntityInfo}
                        expandedEntityIds={expandedEntityIds}
                        selectedModel={selectedModel}
                        onToggleExpand={toggleEntityExpanded}
                        onSelectModel={selectEntityModel}
                      />
                    </div>

                    <ResizeHandle direction="vertical" onMouseDown={handleInnerResizeStart('innerCol')} onDoubleClick={handleInnerResizeReset} title="Drag to resize contextual data / session items; double-click to reset" />

                    <div className="flex flex-col min-h-0" style={{ flex: innerWidths.right, minWidth: 160 }}>
                      <SessionItemsPanel
                        session={workspaceSession.activeSession}
                        items={workspaceItems}
                        loading={workspaceSession.sessionsLoading || workspaceSession.trailLoading}
                        activeStepId={selectedStep?.id}
                        runningStepId={workspaceSession.runningStepId}
                        glowOf={(id) => stepGlow.changedIds.has(String(id)) || stepGlow.removedIds.has(String(id))
                          ? stepGlow.kindOf(String(id)) ?? 'updated'
                          : undefined}
                        onSelectStep={handleSelectStep}
                        onReuseStep={handleReuseStep}
                        onRerunStep={handleRerunStep}
                        onInspectStep={handleInspectStep}
                        onRefresh={workspaceSession.refresh}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-col min-h-0" style={{ flex: innerWidths.left, minWidth: 160 }}>
                      <Panel className="flex-1 min-h-0">
                        <PanelHeader title="Contextual data" />
                        <PanelContent className="p-3">
                          <div className="text-foreground-subtle text-xs">Select a server and bank to load contextual data.</div>
                        </PanelContent>
                      </Panel>
                    </div>

                    <ResizeHandle direction="vertical" onMouseDown={handleInnerResizeStart('innerCol')} onDoubleClick={handleInnerResizeReset} title="Drag to resize contextual data / session items; double-click to reset" />

                    <div className="flex flex-col min-h-0" style={{ flex: innerWidths.right, minWidth: 160 }}>
                      <Panel className="flex-1 min-h-0">
                        <PanelHeader title="Session items" />
                        <PanelContent className="p-3">
                          <div className="text-foreground-subtle text-xs">Select a server and bank to load sessions.</div>
                        </PanelContent>
                      </Panel>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {showLeftColumn && <ResizeHandle direction="vertical" onMouseDown={handleResizeStart('col1')} onDoubleClick={handleResizeReset} title="Drag to resize left/right columns; double-click to reset" />}

          {/* Column 2: result viewer */}
          <div
            ref={rightPanelRef}
            className="flex flex-col min-h-0 rounded-md border border-border-default bg-surface-card overflow-hidden"
            style={{ flex: visibleColumnFlex.right, minWidth: 280 }}
          >
            <WorkspaceResultPanel
              result={previewResult}
              title={previewTitle}
              headerTitle="Pages"
              isRunning={reflectLoading && activeTabId === ANCHOR_TAB_ID}
              error={previewError}
              serverId={serverId}
              bankId={bankId}
              sessionName={activeSession?.title}
              keyPrefix="preview"
              activeCuratedPage={activeCuratedPageWithEdits}
              activeCuratedPageBaseline={activeCuratedPage ? normalizeEnvelope(activeCuratedPage) : undefined}
              curatedPages={workspaceSession.curatedPages}
              onSaveCuratedPage={handleSaveCuratedPage}
              onCuratedPageChange={({ envelope, deletedBlockIds, deletedStructuredKeys, deletedNarrativeIds, dirty }) => {
                if (!activeCuratedPage) return;
                setPendingCuratedDeletions((prev) => {
                  const hasAny = deletedBlockIds.length > 0 || deletedStructuredKeys.length > 0 || deletedNarrativeIds.length > 0;
                  if (!hasAny) {
                    if (!prev[activeCuratedPage.id]) return prev;
                    const next = { ...prev };
                    delete next[activeCuratedPage.id];
                    return next;
                  }
                  const next = { ...prev, [activeCuratedPage.id]: { deletedBlockIds, deletedStructuredKeys, deletedNarrativeIds } };
                  return next;
                });
                if (dirty) {
                  setPendingCuratedEdits((prev) => ({
                    ...prev,
                    [activeCuratedPage.id]: envelope,
                  }));
                  // Auto-save curated-page edits so the user doesn't need to remember to click Save.
                  // The manual Save button remains as a fallback if an auto-save fails.
                  if (savingCuratedPageRef.current !== activeCuratedPage.id) {
                    savingCuratedPageRef.current = activeCuratedPage.id;
                    void handleSaveCuratedPage(activeCuratedPage.id, envelope, { silent: true }).finally(() => {
                      if (savingCuratedPageRef.current === activeCuratedPage.id) {
                        savingCuratedPageRef.current = null;
                      }
                    });
                  }
                } else {
                  setPendingCuratedEdits((prev) => {
                    if (!prev[activeCuratedPage.id]) return prev;
                    const next = { ...prev };
                    delete next[activeCuratedPage.id];
                    return next;
                  });
                }
              }}
              activeCuratedPageDeletions={activeCuratedPage ? pendingCuratedDeletions[activeCuratedPage.id] : undefined}
              onCopyToCuratedPage={handleCopyToCuratedPage}
              onRequestCopySection={handleRequestCopySection}
              onAddToView={handleAddToView}
              tabs={
                <CuratedPageTabs
                  tabs={tabs}
                  activeTabId={activeTabId}
                  curatedPages={workspaceSession.curatedPages}
                  glowOf={(stepId) => pageGlow.changedIds.has(String(stepId)) || pageGlow.removedIds.has(String(stepId))
                    ? pageGlow.kindOf(String(stepId)) ?? 'updated'
                    : undefined}
                  glowSelectorClassName={
                    pageGlow.hasChanged
                      ? changeGlowClass(
                          pageGlow.kindOf([...pageGlow.removedIds][0] ?? [...pageGlow.changedIds][0] ?? '') === 'removed' ? 'removed'
                            : pageGlow.addedIds.size > 0 ? 'added'
                              : 'updated'
                        )
                      : undefined
                  }
                  onSelect={setActiveTabId}
                  onSelectCuratedPage={selectCuratedPage}
                  onCreateCuratedPage={async (title) => {
                    if (!activeSession) return;
                    try {
                      await researchApi.createSessionPage(activeSession.id, title);
                      await workspaceSession.refresh();
                      toast.success(`Created ${title}`);
                    } catch (err: unknown) {
                      logger.error('Failed to create curated page', err);
                      toast.error(`Failed to create page: ${String(err instanceof Error ? err.message : String(err))}`);
                    }
                  }}
                  onRenameCuratedPage={handleRenameCuratedPage}
                  onDeleteCuratedPage={async (stepId) => {
                    try {
                      await researchApi.deleteStep(stepId);
                      await workspaceSession.refresh();
                      toast.success('Page deleted');
                    } catch (err: unknown) {
                      logger.error('Failed to delete curated page', err);
                      toast.error(`Failed to delete page: ${String(err instanceof Error ? err.message : String(err))}`);
                    }
                  }}
                  onCloseTab={(tabId, kind, isEmpty) => {
                    const tab = tabs.find((t) => t.id === tabId);
                    if (!tab || tab.pinned) return;
                    if (kind === 'curated') {
                      if (isEmpty) {
                        if (tab.stepId != null) {
                          void researchApi.deleteStep(tab.stepId).then(() => workspaceSession.refresh());
                        }
                      }
                    }
                    setTabs((prev) => prev.filter((t) => t.id !== tabId));
                    setTabViews((prev) => {
                      const next = { ...prev };
                      delete next[tabId];
                      return next;
                    });
                    if (activeTabId === tabId) {
                      const remaining = tabs.filter((t) => t.id !== tabId);
                      setActiveTabId(remaining[0]?.id ?? ANCHOR_TAB_ID);
                    }
                  }}
                  onCloseAllViews={() => {
                    setTabs((prev) => {
                      const anchor = prev.find((t) => t.id === ANCHOR_TAB_ID) ?? makeAnchorTab();
                      const curated = prev.filter((t) => t.kind === 'curated');
                      return [anchor, ...curated];
                    });
                    setTabViews((prev) => {
                      const next: Record<string, SelectedView> = {};
                      const anchor = prev[ANCHOR_TAB_ID];
                      if (anchor) next[ANCHOR_TAB_ID] = anchor;
                      return next;
                    });
                    setActiveTabId((current) => {
                      const keepCurated = tabs.some((t) => t.id === current && t.kind === 'curated');
                      return keepCurated ? current! : ANCHOR_TAB_ID;
                    });
                  }}
                />
              }
            />
          </div>
        </div>

        <QueryInspectDialog
          open={inspectingStep !== null}
          onOpenChange={(open) => {
            if (!open) setInspectingStep(null);
          }}
          step={inspectingStep}
        />

        <ConfirmDialog
          open={confirmSessionDelete}
          onOpenChange={setConfirmSessionDelete}
          title="Delete Selected Session"
          description={`Are you sure you want to delete the session "${activeSession?.title || 'Untitled'}"? This action cannot be undone.`}
          onConfirm={() => void handleDeleteSession()}
          variant="destructive"
          confirmLabel="Delete"
        />

        <Dialog open={createSessionOpen} onOpenChange={(open) => {
          setCreateSessionOpen(open);
          if (!open) setEditingSession(false);
        }}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-xl font-semibold text-foreground-default">{editingSession ? 'Edit Session' : 'Create Session'}</DialogTitle>
            </DialogHeader>
            <div className="space-y-6 py-4">
              <div className="space-y-2">
                <Label htmlFor="session-title" className="text-xs uppercase text-foreground-subtle font-medium">
                  Session name
                </Label>
                <Input
                  id="session-title"
                  value={newSessionTitle}
                  onChange={(e) => setNewSessionTitle(e.target.value)}
                  placeholder="Workspace session"
                  className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle"
                  style={{
                    '--tw-ring-color': 'var(--focus-ring)',
                    '--tw-ring-opacity': '0.4',
                  } as React.CSSProperties}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateSessionConfirm();
                    }
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="session-desc" className="text-xs uppercase text-foreground-subtle font-medium">
                  Description (optional)
                </Label>
                <Input
                  id="session-desc"
                  value={newSessionDesc}
                  onChange={(e) => setNewSessionDesc(e.target.value)}
                  placeholder="What is this workspace session for?"
                  className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle"
                  style={{
                    '--tw-ring-color': 'var(--focus-ring)',
                    '--tw-ring-opacity': '0.4',
                  } as React.CSSProperties}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateSessionConfirm();
                    }
                  }}
                />
              </div>
              <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setCreateSessionOpen(false);
                    setEditingSession(false);
                  }}
                  className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
                >
                  Cancel
                </Button>
                <Button
                  onClick={() => void handleCreateSessionConfirm()}
                  disabled={sessionActionLoading}
                  className="bg-accent-primary-bd-hover hover:bg-accent-primary-fg text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                >
                  {sessionActionLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                  {editingSession ? 'Save' : 'Create'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {pendingSection && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop-strong"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setPendingSection(null);
              }
            }}
            // Make the overlay focusable so it can receive keyboard events when the user clicks the backdrop.
            tabIndex={-1}
            ref={(el) => {
              if (el) el.focus();
            }}
          >
            <div className="rounded-lg border border-border-default bg-surface-raised p-4 w-80 shadow-lg">
              <div className="text-sm font-medium text-foreground-default mb-2">Add section to page</div>
              <p className="text-xs text-foreground-faint mb-4">
                “{pendingSection.title || 'Untitled section'}”
              </p>
              <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto mb-4">
                {activeSession && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleCreatePageAndApply(pendingSection.events).then(() => setPendingSection(null));
                    }}
                    className="text-left text-xs px-2 py-1.5 rounded border border-dashed border-accent-primary-bd bg-accent-primary-bg/30 text-accent-primary-fg hover:bg-accent-primary-bg transition-colors"
                  >
                    + New page
                  </button>
                )}
                {workspaceSession.curatedPages.length === 0 && (
                  <div className="text-xs text-foreground-subtle">No curated pages yet. Create one from the Pages menu.</div>
                )}
                {workspaceSession.curatedPages.map((page) => (
                  <button
                    key={page.id}
                    type="button"
                    onClick={() => {
                      void handleApplyCopyEvent(page, pendingSection.events);
                      setPendingSection(null);
                    }}
                    className="text-left text-xs px-2 py-1.5 rounded border border-border-default bg-surface-inset text-foreground-faint hover:bg-surface-card hover:text-foreground-default transition-colors"
                  >
                    {page.intent_text || `Page ${page.id}`}
                  </button>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setPendingSection(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}

        <AddToViewModal
          open={addToViewEvent != null}
          onOpenChange={(open) => { if (!open) setAddToViewEvent(null); }}
          event={addToViewEvent}
          serverId={serverId}
          bankId={bankId}
        />

      </div>
    </PageShell>
  );
}

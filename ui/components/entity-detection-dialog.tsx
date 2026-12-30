'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Loader2, ScanSearch, ChevronDown, ChevronUp, ChevronRight, Wrench, Search, Plus, RefreshCw } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { entitiesApi, entityTypesApi, type Entity, documentsApi } from '@/lib/api/client';
import { subscribeChanges } from '@/lib/use-change-monitor';
import { changeGlowClass, type ChangeGlowKind } from '@/lib/use-change-glow';
import type { EntityType } from '@/lib/types';
import { CreateEntityDialog } from './create-entity-dialog';
import { ConfirmDialog } from './confirm-dialog';
import { toast } from 'sonner';
import {
  scanForEntityMatches,
  stripEntityTags,
  insertEntityTags,
  findExistingEntityTags,
  groupExistingTagsByEntity,
  repairMalformedEntityTags,
  type MatchGroup,
  type ExistingTagGroup,
} from './entity-scan-panel';
import {
  EntityTaggedContent,
} from './entity-tagged-content';
import { loadFormatRegistry } from '@/lib/entity-tag-format';
import { colorForType } from '@/lib/graph/render-utils';
import { cn, formatEntityRef } from '@/lib/utils';
import { ResizeHandle } from '@/app/workspace/_components/panel-layout';
import { usePagedScroll } from '@/hooks/usePagedScroll';

interface EntityDetectionDialogProps {
  documentId: number;
  content: string | null;
  isOpen: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

export function EntityDetectionDialog({
  documentId,
  content,
  isOpen,
  onClose,
  onSaved,
}: EntityDetectionDialogProps) {
  const [entities, setEntities] = useState<Entity[]>([]);
  const [entitiesLoading, setEntitiesLoading] = useState(false);
  // Whole helper-pane glow when an MCP call changes entities while open.
  // Colour follows the change op: insert = green, update = orange, delete = red.
  const [entityPaneGlow, setEntityPaneGlow] = useState<ChangeGlowKind | null>(null);
  const paneGlowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scanning, setScanning] = useState(false);
  const [matchGroups, setMatchGroups] = useState<MatchGroup[]>([]);
  // Single source of truth for what gets applied: selected groups + selected
  // per-match ids. Ambiguous texts (same span, multiple scoped entities) may have
  // SEVERAL rival groups selected at once — each tags only its own selected
  // occurrences, so different spans can be assigned to different entities.
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(new Set());
  // Per-match granularity within a selected group: keys are `${groupId}::${i}`.
  const [selectedMatchIds, setSelectedMatchIds] = useState<Set<string>>(new Set());
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [workingContent, setWorkingContent] = useState<string>('');
  const [originalContent, setOriginalContent] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [showPlainText, setShowPlainText] = useState(false);
  const [highlightRange, setHighlightRange] = useState<{ start: number; end: number } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Kick off format registry load (no state needed — getCachedFormat is safe)
  useEffect(() => {
    if (isOpen) {
      loadFormatRegistry().catch(() => { /* silent — default fallback handles it */ });
    }
  }, [isOpen]);

  // Initialise working state when dialog opens — only set when there is no prior
  // working copy so a parent content refresh does not wipe unsaved changes.
  useEffect(() => {
    if (isOpen && content && workingContent === '' && originalContent === '') {
      setOriginalContent(content);
      setWorkingContent(content);
    }
  }, [isOpen, content, workingContent, originalContent]);

  // Track text selected inside the document content pane so the helper pane can
  // show what the user is currently looking at.
  const [selectedText, setSelectedText] = useState('');
  // When on, the document selection mirrors into the helper search box.
  const [mirrorSelectionToSearch, setMirrorSelectionToSearch] = useState(true);
  const contentPaneRef = useRef<HTMLDivElement | null>(null);
  const captureDocumentSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setSelectedText('');
      return;
    }
    const pane = contentPaneRef.current;
    if (!pane) return;
    const range = sel.getRangeAt(0);
    if (!pane.contains(range.commonAncestorContainer)) return; // selection outside the document pane
    setSelectedText(sel.toString().replace(/\s+/g, ' ').trim());
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    document.addEventListener('selectionchange', captureDocumentSelection);
    return () => document.removeEventListener('selectionchange', captureDocumentSelection);
  }, [isOpen, captureDocumentSelection]);

  // Mirror the document selection into the helper search while the toggle is on
  // (both directions: a new selection replaces the search, clearing the selection
  // clears a mirrored search).
  useEffect(() => {
    if (mirrorSelectionToSearch) {
      setHelperSearch(selectedText);
    }
  }, [selectedText, mirrorSelectionToSearch]);

  const handleMirrorToggle = (on: boolean) => {
    setMirrorSelectionToSearch(on);
    if (!on) setHelperSearch('');
  };

  // 3-column resizer state (ratios of the body row width), Views-page pattern.
  const mainRowRef = useRef<HTMLDivElement>(null);
  const [columnWidths, setColumnWidths] = useState({ left: 0.24, middle: 0.52, right: 0.24 });
  const [resizing, setResizing] = useState<null | 'col1' | 'col2'>(null);
  const resizeStartRef = useRef({ x: 0, width: 0, widths: { left: 0.24, middle: 0.52, right: 0.24 } });
  const pendingColumnWidths = useRef<{ left: number; middle: number; right: number } | null>(null);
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
      if (pendingColumnWidths.current != null) scheduleFlushColumnWidths();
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
      const MIN = 0.15;
      if (resizing === 'col1') {
        const nextLeft = Math.max(MIN, Math.min(widths.left + delta, 1 - 2 * MIN));
        const nextMiddle = Math.max(MIN, widths.middle - (nextLeft - widths.left));
        const nextRight = Math.max(MIN, 1 - nextLeft - nextMiddle);
        pendingColumnWidths.current = { left: nextLeft, middle: nextMiddle, right: nextRight };
      } else if (resizing === 'col2') {
        const nextRight = Math.max(MIN, Math.min(widths.right - delta, 1 - 2 * MIN));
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
    setColumnWidths({ left: 0.24, middle: 0.52, right: 0.24 });
  }, []);

  // Reset scan state only when dialog transitions from closed to open
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setMatchGroups([]);
      setSelectedGroupIds(new Set());
      setExpandedGroups(new Set());
      setSelectedMatchIds(new Set());
      setShowPlainText(false);
      setSearchQuery('');
    }
    wasOpenRef.current = isOpen;
    if (!isOpen) {
      setWorkingContent('');
      setOriginalContent('');
      setMatchGroups([]);
      setSelectedGroupIds(new Set());
      setExpandedGroups(new Set());
      setSelectedMatchIds(new Set());
      setShowPlainText(false);
      setSearchQuery('');
      setHelperSearch('');
      setHelperExpandedIds(new Set());
      setSelectedText('');
      setMirrorSelectionToSearch(true);
      setCreateEntityOpen(false);
      setAliasConfirmEntity(null);
    }
  }, [isOpen]);

  // Load all entities when dialog opens
  useEffect(() => {
    if (isOpen && entities.length === 0) {
      setEntitiesLoading(true);
      entitiesApi
        .list()
        .then((data) => setEntities(data))
        .catch(() => { /* silently fail */ })
        .finally(() => setEntitiesLoading(false));
    }
  }, [isOpen, entities.length]);

  // Reload helper: refresh the entity list after a create/alias change
  const reloadEntities = useCallback(() => {
    setEntitiesLoading(true);
    entitiesApi
      .list()
      .then((data) => setEntities(data))
      .catch(() => { /* silently fail */ })
      .finally(() => setEntitiesLoading(false));
  }, []);

  // Auto-reload the entity list when an external (MCP) change-log row touches
  // entities or relations while this dialog is open.
  useEffect(() => {
    if (!isOpen) return;
    const ENTITY_TABLES = new Set(['entities', 'entity_relations']);
    return subscribeChanges((e) => {
      if (e.type !== 'new') return;
      const relevant = e.changes.filter((c) => c.actor === 'mcp' && ENTITY_TABLES.has(c.table));
      if (relevant.length) {
        reloadEntities();
        // Worst-severity op wins: delete (red) > update (orange) > insert (green).
        const opKind: ChangeGlowKind = relevant.some((c) => c.op === 'delete')
          ? 'removed'
          : relevant.some((c) => c.op === 'update' || c.op === 'undo')
            ? 'updated'
            : 'added';
        setEntityPaneGlow(opKind);
        if (paneGlowTimer.current) clearTimeout(paneGlowTimer.current);
        paneGlowTimer.current = setTimeout(() => setEntityPaneGlow(null), 5000);
      }
    });
  }, [isOpen, reloadEntities]);

  // Entity types for the create dialog
  const [entityTypes, setEntityTypes] = useState<EntityType[]>([]);
  useEffect(() => {
    if (isOpen && entityTypes.length === 0) {
      entityTypesApi.list().then(setEntityTypes).catch(() => { /* silently fail */ });
    }
  }, [isOpen, entityTypes.length]);

  // Create-entity modal, prefilled with the current document selection
  const [createEntityOpen, setCreateEntityOpen] = useState(false);

  // Alias-add confirmation (entity the + was clicked on)
  const [aliasConfirmEntity, setAliasConfirmEntity] = useState<Entity | null>(null);
  const [aliasAdding, setAliasAdding] = useState(false);

  const handleConfirmAddAlias = useCallback(async () => {
    const entity = aliasConfirmEntity;
    if (!entity || !selectedText) return;
    // The server uniqueness check excludes the entity's own row, so guard
    // against re-adding an alias this entity already has before calling it.
    if ((entity.aliases ?? []).some((a) => a.toLowerCase() === selectedText.toLowerCase())) {
      toast.info(`"${selectedText}" is already an alias of ${entity.name}`);
      setAliasConfirmEntity(null);
      return;
    }
    setAliasAdding(true);
    try {
      await entitiesApi.update(entity.id, {
        aliases: [...(entity.aliases ?? []), selectedText],
      });
      toast.success(`Alias "${selectedText}" added to ${entity.name}`);
      reloadEntities();
    } catch (err) {
      // Server validation (e.g. alias already in use) lands here
      toast.error(err instanceof Error ? err.message : 'Failed to add alias');
    } finally {
      setAliasAdding(false);
      setAliasConfirmEntity(null);
    }
  }, [aliasConfirmEntity, selectedText, reloadEntities]);

  // ── Selection model ────────────────────────────────────────────────────────
  // selectedGroupIds / selectedMatchIds are the ONLY drivers of handleApply:
  // every selected match is inserted with its own group's entity.

  const handleScan = useCallback(() => {
    // Pass the original tagged content to the shared matcher. It builds the clean
    // text internally and marks existing tag inner-text as tagged, so already-tagged
    // entities are not re-proposed as new matches.
    if (entities.length === 0 || !workingContent) return;
    setScanning(true);
    setTimeout(() => {
      const groups = scanForEntityMatches(entities, workingContent);

      // Merge new groups into existing list — preserve prior selections & expanded state
      setMatchGroups((prev) => {
        const existingIds = new Set(prev.map((g) => g.id));
        const merged = [...prev];
        for (const group of groups) {
          if (!existingIds.has(group.id)) {
            merged.push(group);
          }
        }
        return merged;
      });

      // Auto-select every group. Ambiguous texts (same text, different scopes)
      // keep ALL rival groups selected so apply inserts every candidate
      // occurrence; the user prunes per occurrence in the Ambiguous tab.
      setSelectedGroupIds((prev) => {
        const next = new Set(prev);
        for (const group of groups) next.add(group.id);
        return next;
      });
      setSelectedMatchIds((prev) => {
        const next = new Set(prev);
        // One entity per span even on auto-select: the first group per matched
        // text claims each span; rivals start unclaimed.
        const claimed = new Set<string>();
        for (const group of groups) {
          group.matches.forEach((m, i) => {
            const span = `${m.rawStartIndex}:${m.rawEndIndex}`;
            if (claimed.has(span)) return;
            claimed.add(span);
            next.add(`${group.id}::${i}`);
          });
        }
        return next;
      });

      setScanning(false);
      setActiveSidebarTab('found');
    }, 50);
  }, [entities, workingContent]);

  // One entity per span: when matches of `group` are selected, drop the same
  // raw span from rival groups sharing its matchedText (ambiguous texts).
  const clearRivalSpans = (matchNext: Set<string>, group: MatchGroup) => {
    for (const other of matchGroups) {
      if (other.id === group.id || other.matchedText !== group.matchedText) continue;
      other.matches.forEach((om, oi) => {
        if (group.matches.some((m) => m.rawStartIndex === om.rawStartIndex && m.rawEndIndex === om.rawEndIndex)) {
          matchNext.delete(`${other.id}::${oi}`);
        }
      });
    }
  };

  const toggleGroup = (groupId: string) => {
    const group = matchGroups.find((g) => g.id === groupId);
    if (!group) return;
    const nowSelected = !selectedGroupIds.has(groupId);

    setSelectedGroupIds((prev) => {
      const next = new Set(prev);
      if (nowSelected) next.add(groupId);
      else next.delete(groupId);
      return next;
    });
    setSelectedMatchIds((prev) => {
      const next = new Set(prev);
      if (nowSelected) {
        group.matches.forEach((_, i) => next.add(`${group.id}::${i}`));
        clearRivalSpans(next, group);
      } else {
        group.matches.forEach((_, i) => next.delete(`${group.id}::${i}`));
      }
      return next;
    });
  };

  const toggleGroupExpanded = (groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  // Per-match selection (only when expanded). A group counts as selected while
  // at least one of its matches is selected.
  const toggleMatch = (matchId: string, groupId: string) => {
    setSelectedMatchIds((prev) => {
      const next = new Set(prev);
      const group = matchGroups.find((g) => g.id === groupId);
      if (next.has(matchId)) {
        next.delete(matchId);
      } else {
        next.add(matchId);
        // One entity per span: selecting this occurrence drops the identical
        // span from rival groups with the same matchedText.
        if (group) {
          const [, idx] = matchId.split('::');
          const m = group.matches[Number(idx)];
          if (m) {
            for (const other of matchGroups) {
              if (other.id === groupId || other.matchedText !== group.matchedText) continue;
              other.matches.forEach((om, oi) => {
                if (om.rawStartIndex === m.rawStartIndex && om.rawEndIndex === m.rawEndIndex) {
                  next.delete(`${other.id}::${oi}`);
                }
              });
            }
          }
        }
      }
      // If any match in this group is selected, ensure group is also selected
      setSelectedGroupIds((gPrev) => {
        const groupSelected = Array.from(next).some((id) => id.startsWith(`${groupId}::`));
        const gNext = new Set(gPrev);
        if (groupSelected) gNext.add(groupId);
        else if (!groupSelected) gNext.delete(groupId);
        return gNext;
      });
      return next;
    });
  };

  const handleScrollToMatch = (groupId: string, matchIdx: number) => {
    const group = matchGroups.find((g) => g.id === groupId);
    if (!group) return;
    const match = group.matches[matchIdx];
    if (!match) return;

    setShowPlainText(false);

    // Compute raw end: rawStartIndex + matchedText.length in clean text
    const rawEnd = match.rawEndIndex;
    setHighlightRange({ start: match.rawStartIndex, end: rawEnd });
  };

  const handleApply = () => {
    // Apply every selected group with its selected matches. Safety net: dedupe
    // by raw span so a span can only ever be tagged once (one entity per span),
    // even if rival selections overlap.
    const spanSeen = new Set<string>();
    const groupsToApply = matchGroups
      .filter((g) => selectedGroupIds.has(g.id))
      .map((g) => ({
        ...g,
        matches: g.matches.filter((m, i) => {
          if (!selectedMatchIds.has(`${g.id}::${i}`)) return false;
          const span = `${m.rawStartIndex}:${m.rawEndIndex}`;
          if (spanSeen.has(span)) return false;
          spanSeen.add(span);
          return true;
        }),
      }))
      .filter((g) => g.matches.length > 0);

    if (groupsToApply.length === 0) {
      toast.info('No matches selected to apply');
      return;
    }

    const appliedIds = new Set(groupsToApply.map((g) => g.id));
    // Spans actually inserted — stable keys, immune to match-index bookkeeping.
    const appliedSpans = new Set(
      groupsToApply.flatMap((g) => g.matches.map((m) => `${m.rawStartIndex}:${m.rawEndIndex}`))
    );
    const tagged = insertEntityTags(workingContent, groupsToApply, appliedIds);
    const appliedCount = groupsToApply.reduce((sum, g) => sum + g.matches.length, 0);

    setWorkingContent(tagged);
    setHighlightRange(null); // clear highlight — offsets are now invalid

    // Remove applied spans from every group (a rival may hold the same span),
    // then drop groups with no remaining occurrences. Untagged spans stay.
    setMatchGroups((prev) =>
      prev
        .map((g) => ({
          ...g,
          matches: g.matches.filter(
            (m) => !appliedSpans.has(`${m.rawStartIndex}:${m.rawEndIndex}`)
          ),
        }))
        .filter((g) => g.matches.length > 0)
    );
    // Applied spans are gone; reset selections so surviving untagged spans
    // reappear unselected (their match-index ids were invalidated by removal).
    setSelectedGroupIds(new Set());
    setSelectedMatchIds(new Set());

    toast.success(`${appliedCount} entity tag${appliedCount === 1 ? '' : 's'} applied`);
  };

  const handleUndo = () => {
    const stripped = stripEntityTags(workingContent);
    if (stripped === workingContent) {
      toast.info('No entity tags to remove');
      return;
    }
    setWorkingContent(stripped);
    setHighlightRange(null); // clear highlight — offsets invalidated
    toast.info('Entity markup removed');
  };

  const handleRepairMalformed = () => {
    if (malformedTags.length === 0) return;
    const repaired = repairMalformedEntityTags(workingContent);
    setWorkingContent(repaired);
    setHighlightRange(null); // clear highlight — offsets invalidated
    toast.info(`${malformedTags.length} malformed tag${malformedTags.length === 1 ? '' : 's'} repaired`);
  };

  const hasChanges = useMemo(
    () => workingContent !== originalContent,
    [workingContent, originalContent]
  );

  const handleSave = useCallback(async () => {
    if (!hasChanges) {
      toast.info('No changes to save');
      return;
    }
    setIsSaving(true);
    try {
      await documentsApi.update(documentId, { content: workingContent || null });
      toast.success('Entity markup saved');
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setIsSaving(false);
    }
  }, [documentId, workingContent, hasChanges, onSaved, onClose]);

  // Count existing entity tags already in the working content
  const existingTags = useMemo(
    () => findExistingEntityTags(workingContent),
    [workingContent]
  );

  const malformedTags = useMemo(
    () => existingTags.filter((t) => !t.isValid),
    [existingTags]
  );

  const entityById = useMemo(() => {
    const map = new Map<number, Entity>();
    for (const e of entities) map.set(e.id, e);
    return map;
  }, [entities]);

  const entityByEntityId = useMemo(() => {
    const map = new Map<string, Entity>();
    for (const e of entities) map.set(e.entity_id, e);
    return map;
  }, [entities]);

  const existingTagGroups = useMemo(
    () => groupExistingTagsByEntity(workingContent, existingTags),
    [workingContent, existingTags]
  );

  const validExistingTagCount = useMemo(
    () => existingTagGroups.reduce((sum, g) => sum + g.matches.length, 0),
    [existingTagGroups]
  );

  const formatExistingTag = useCallback((group: ExistingTagGroup) => {
    let entity: Entity | undefined;
    if (/^\d+$/.test(group.id)) {
      entity = entityById.get(parseInt(group.id, 10));
    }
    if (!entity) {
      entity = entityByEntityId.get(group.id) ?? entityByEntityId.get(group.entityName);
    }
    const typeName = entity?.type_name;
    const entityId = entity?.entity_id;
    if (typeName && entityId) return `${typeName}:${entityId}`;
    if (entityId) return entityId;
    if (typeName) return typeName;
    return group.id;
  }, [entityById, entityByEntityId]);

  const entityTypeColor = useCallback((group: ExistingTagGroup) => {
    let entity: Entity | undefined;
    if (/^\d+$/.test(group.id)) {
      entity = entityById.get(parseInt(group.id, 10));
    }
    if (!entity) {
      entity = entityByEntityId.get(group.id) ?? entityByEntityId.get(group.entityName);
    }
    return colorForType(entity?.type_name ?? null);
  }, [entityById, entityByEntityId]);

  const handleScrollToExistingMatch = (groupId: string, matchIdx: number) => {
    const group = existingTagGroups.find((g) => g.id === groupId);
    if (!group) return;
    const match = group.matches[matchIdx];
    if (!match) return;

    setShowPlainText(false);
    setHighlightRange({ start: match.start, end: match.end });
  };

  const handleRemoveExistingMatch = (groupId: string, matchIdx: number) => {
    const group = existingTagGroups.find((g) => g.id === groupId);
    if (!group) return;
    const match = group.matches[matchIdx];
    if (!match) return;

    // Remove only this tag from workingContent
    const before = workingContent.slice(0, match.start);
    const after = workingContent.slice(match.end);
    setWorkingContent(before + match.text + after);
    toast.info(`Removed tag for "${match.text}"`);
  };

  const selectedMatchCount = useMemo(() => matchGroups.reduce(
    (sum, g) => sum + g.matches.filter((_, i) => selectedMatchIds.has(`${g.id}::${i}`)).length,
    0
  ), [matchGroups, selectedMatchIds]);
  const selectedGroupCount = useMemo(
    () => matchGroups.filter((g) => selectedGroupIds.has(g.id)).length,
    [matchGroups, selectedGroupIds]
  );
  const totalMatches = useMemo(() => matchGroups.reduce((sum, g) => sum + g.matches.length, 0), [matchGroups]);
  const filteredExistingGroups = useMemo(() => {
    if (!searchQuery.trim()) return existingTagGroups;
    const q = searchQuery.toLowerCase();
    return existingTagGroups.filter((g) => g.entityName.toLowerCase().includes(q));
  }, [existingTagGroups, searchQuery]);

  // Ambiguous matches: matched text that resolves to more than one entity under
  // DIFFERENT related-entity scopes (e.g. the same route exposed by two components).
  // Same-scope duplicates are the same logical target and do not appear here.
  const ambiguousGroupIds = useMemo(() => {
    const ids = new Set<string>();
    const byText = new Map<string, MatchGroup[]>();
    for (const g of matchGroups) {
      const list = byText.get(g.matchedText) ?? [];
      list.push(g);
      byText.set(g.matchedText, list);
    }
    const byId = new Map(entities.map((e) => [e.id, e]));
    for (const groups of byText.values()) {
      if (groups.length < 2) continue;
      // Without scoped relations every same-text collision is ambiguous.
      groups.forEach((g) => ids.add(g.id));
    }
    return ids;
  }, [matchGroups, entities]);

  const ambiguousGroups = useMemo(() => {
    const byText = new Map<string, MatchGroup[]>();
    for (const g of matchGroups) {
      if (!ambiguousGroupIds.has(g.id)) continue;
      const list = byText.get(g.matchedText) ?? [];
      list.push(g);
      byText.set(g.matchedText, list);
    }
    const out: Array<{ text: string; groups: MatchGroup[] }> = [];
    for (const [text, groups] of byText) out.push({ text, groups });
    return out.sort((a, b) => a.text.localeCompare(b.text));
  }, [matchGroups, ambiguousGroupIds]);

  // Found tab excludes ambiguous groups (they live in the Ambiguous tab only).
  const foundGroups = useMemo(
    () => matchGroups.filter((g) => !ambiguousGroupIds.has(g.id)),
    [matchGroups, ambiguousGroupIds]
  );
  const filteredMatchGroups = useMemo(() => {
    if (!searchQuery.trim()) return foundGroups;
    const q = searchQuery.toLowerCase();
    return foundGroups.filter((g) => g.entityName.toLowerCase().includes(q));
  }, [foundGroups, searchQuery]);

  const [activeSidebarTab, setActiveSidebarTab] = useState<'existing' | 'found' | 'ambiguous'>('existing');
  const contentScroll = usePagedScroll([isOpen, workingContent, showPlainText, activeSidebarTab]);

  // Helper pane: entities as Views-style rows with expandable alias sub-lists.
  // Search haystack covers entity name, entity_id, type name, and aliases.
  const [helperSearch, setHelperSearch] = useState('');
  const [helperExpandedIds, setHelperExpandedIds] = useState<Set<string>>(new Set());

  const sortedEntities = useMemo(
    () => [...entities].sort((a, b) => a.name.localeCompare(b.name)),
    [entities]
  );

  const filteredHelperEntities = useMemo(() => {
    const q = helperSearch.trim().toLowerCase();
    if (!q) return sortedEntities;
    return sortedEntities.filter((e) => {
      if (e.name.toLowerCase().includes(q)) return true;
      if (e.entity_id.toLowerCase().includes(q)) return true;
      if (e.type_name.toLowerCase().includes(q)) return true;
      return e.aliases.some((a) => a.toLowerCase().includes(q));
    });
  }, [sortedEntities, helperSearch]);

  const toggleHelperExpand = (entityId: string) => {
    setHelperExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      return next;
    });
  };

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="!w-[85vw] !max-w-none h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold text-foreground-default">Entity Detection</DialogTitle>
        </DialogHeader>

        <div ref={mainRowRef} className="flex flex-1 min-h-0 gap-0 overflow-hidden">
          {/* Sidebar — Match Review */}
          <div
            className="flex flex-col min-h-0 min-w-0 rounded-lg border border-border-default bg-surface-raised overflow-hidden"
            style={{ flex: columnWidths.left }}
          >
            {/* Header */}
            <div className="px-3 py-2 border-b border-border-default bg-surface-card flex-shrink-0">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground-faint shrink-0">
                  {entities.length} entities loaded
                </span>
                <div className="relative flex-1 max-w-[14rem]">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-foreground-placeholder" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search entities..."
                    className="w-full h-7 pl-7 pr-2 rounded-md bg-surface-card border border-border-default text-xs text-foreground-muted placeholder:text-foreground-placeholder focus:outline-none focus:border-border-strong"
                  />
                </div>
              </div>
              {foundGroups.length > 0 && (
                <div className="flex items-center justify-between mt-2">
                  <span className="text-[10px] text-foreground-subtle">
                    {selectedMatchCount} of {totalMatches} new matches
                  </span>
                  <span className="text-[10px] text-foreground-subtle">
                    {selectedGroupCount} of {foundGroups.length} groups
                  </span>
                </div>
              )}
            </div>

            <Tabs
              value={activeSidebarTab}
              onValueChange={(v) => setActiveSidebarTab(v as 'existing' | 'found' | 'ambiguous')}
              className="flex-1 min-h-0 overflow-hidden"
            >
              <TabsList className="w-full m-1 bg-surface-card rounded-lg h-9" variant="default">
                <TabsTrigger
                  value="existing"
                  className="flex-1 text-xs font-medium text-foreground-subtle data-active:bg-surface-panel data-active:text-foreground-default rounded-md"
                >
                  Existing
                  {validExistingTagCount > 0 && (
                    <span className="ml-1.5 rounded-full bg-surface-panel px-1.5 py-0 text-[10px] text-foreground-faint">
                      {validExistingTagCount}
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger
                  value="found"
                  className="flex-1 text-xs font-medium text-foreground-subtle data-active:bg-surface-panel data-active:text-foreground-default rounded-md"
                >
                  Found
                  {foundGroups.length > 0 && (
                    <span className="ml-1.5 rounded-full bg-surface-panel px-1.5 py-0 text-[10px] text-foreground-faint">
                      {foundGroups.reduce((s, g) => s + g.matches.length, 0)}
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger
                  value="ambiguous"
                  className="flex-1 text-xs font-medium text-foreground-subtle data-active:bg-surface-panel data-active:text-foreground-default rounded-md"
                >
                  Ambiguous
                  {ambiguousGroups.length > 0 && (
                    <span className="ml-1.5 rounded-full bg-badge-caution-bg px-1.5 py-0 text-[10px] text-badge-caution-fg">
                      {ambiguousGroups.length}
                    </span>
                  )}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="existing" className="flex-1 min-h-0 overflow-hidden flex flex-col p-0 m-0" keepMounted>
                {existingTagGroups.length === 0 ? (
                  <div className="flex-1 flex items-center justify-center text-foreground-placeholder text-xs italic p-4">
                    No existing entity tags
                  </div>
                ) : (
                  <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-1">
                    {[...filteredExistingGroups].sort((a, b) =>
                      a.entityName.localeCompare(b.entityName)
                    ).map((group) => {
                      const typeColor = entityTypeColor(group);
                      return (
                        <div
                          key={group.id}
                          className="group flex flex-col gap-1 rounded border bg-surface-card px-2 py-1.5 text-left transition-colors cursor-pointer border-border-subtle hover:bg-surface-hover"
                          style={{ borderLeftColor: typeColor, borderLeftWidth: 3 }}
                          onClick={() => toggleGroupExpanded(`existing-${group.id}`)}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs text-foreground-default truncate">{group.entityName.length > 80 ? `${group.entityName.slice(0, 80)}…` : group.entityName}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[10px] text-foreground-subtle shrink-0">
                                {group.matches.length} occurrence{group.matches.length !== 1 ? 's' : ''}
                              </span>
                              <button
                                onClick={(e) => { e.stopPropagation(); toggleGroupExpanded(`existing-${group.id}`); }}
                                className="text-[10px] text-foreground-placeholder hover:text-foreground-faint flex items-center gap-0.5"
                              >
                                {expandedGroups.has(`existing-${group.id}`) ? (
                                  <>
                                    Collapse <ChevronUp className="h-3 w-3" />
                                  </>
                                ) : (
                                  <>
                                    Expand <ChevronDown className="h-3 w-3" />
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] text-foreground-subtle truncate pr-2">{formatExistingTag(group)}</span>
                          </div>

                          {expandedGroups.has(`existing-${group.id}`) && (
                            <div className="mt-1.5 space-y-1">
                              {group.matches.map((match, i) => {
                                const displayContext = match.lineContext;
                                const idx = displayContext.indexOf(match.text);
                                const before = idx >= 0 ? displayContext.slice(0, idx) : displayContext;
                                const after = idx >= 0 ? displayContext.slice(idx + match.text.length) : '';
                                return (
                                  <div
                                    key={i}
                                    className="group/match rounded border border-border-subtle bg-surface-inset px-2 py-1.5 flex items-start gap-2 text-[11px] text-foreground-faint cursor-pointer hover:border-border-default hover:bg-surface-hover transition-colors"
                                    onClick={(e) => { e.stopPropagation(); handleScrollToExistingMatch(group.id, i); }}
                                  >
                                    <span className="break-all leading-relaxed line-clamp-3">
                                      {before}
                                      <span className="text-badge-entity-fg font-semibold">{match.text}</span>
                                      {after}
                                    </span>
                                    <button
                                      onClick={(e) => { e.stopPropagation(); handleRemoveExistingMatch(group.id, i); }}
                                      className="opacity-0 group-hover/match:opacity-100 text-foreground-placeholder hover:text-destructive-fg transition-opacity p-0.5 shrink-0 mt-0.5"
                                      title="Remove this tag"
                                    >
                                      <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                      </svg>
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="found" className="flex-1 min-h-0 overflow-hidden flex flex-col p-0 m-0" keepMounted>
                <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-1">
                  {entitiesLoading && foundGroups.length === 0 ? (
                    <div className="flex items-center justify-center h-full text-foreground-placeholder">
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                      <span className="text-xs">Loading entities...</span>
                    </div>
                  ) : foundGroups.length === 0 ? (
                    <p className="text-xs text-foreground-placeholder italic p-2 text-center">
                      {scanning ? 'Scanning...' : 'Click Scan to find entity matches'}
                    </p>
                  ) : (
                    [...filteredMatchGroups].sort((a, b) =>
                      a.entityName.localeCompare(b.entityName)
                    ).map((group) => (
                      <div
                        key={group.id}
                        className="group flex items-start gap-2 rounded border bg-surface-card px-2 py-1.5 text-left transition-colors cursor-pointer border-border-subtle hover:bg-surface-hover"
                        style={{ borderLeftColor: colorForType(group.entityType), borderLeftWidth: 3 }}
                        onClick={() => toggleGroupExpanded(group.id)}
                      >
                        <Checkbox
                          checked={selectedGroupIds.has(group.id)}
                          onCheckedChange={() => toggleGroup(group.id)}
                          className="mt-0.5 shrink-0"
                          onClick={(e: React.MouseEvent) => e.stopPropagation()}
                        />
                        <div className="flex-1 min-w-0 flex flex-col gap-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs text-foreground-default truncate">{group.entityName.length > 80 ? `${group.entityName.slice(0, 80)}…` : group.entityName}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[10px] text-foreground-subtle shrink-0">
                                {group.matches.length} occurrence{group.matches.length !== 1 ? 's' : ''}
                              </span>
                              <button
                                onClick={(e) => { e.stopPropagation(); toggleGroupExpanded(group.id); }}
                                className="text-[10px] text-foreground-placeholder hover:text-foreground-faint flex items-center gap-0.5"
                              >
                                {expandedGroups.has(group.id) ? (
                                  <>
                                    Collapse <ChevronUp className="h-3 w-3" />
                                  </>
                                ) : (
                                  <>
                                    Expand <ChevronDown className="h-3 w-3" />
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] text-foreground-subtle truncate pr-2">
                              {group.entityType && group.entityId ? `${group.entityType}:${group.entityId}` : group.entityId}
                              {group.parentName ? ` · ${group.parentName}` : ''}
                            </span>
                          </div>

                          {expandedGroups.has(group.id) && (
                            <div className="mt-1.5 space-y-1">
                              {group.matches.map((match, i) => {
                                const matchId = `${group.id}::${i}`;
                                const isSelected = selectedMatchIds.has(matchId);
                                const displayContext = match.lineContext;
                                const idx = displayContext.indexOf(group.matchedText);
                                const before = idx >= 0 ? displayContext.slice(0, idx) : displayContext;
                                const after = idx >= 0 ? displayContext.slice(idx + group.matchedText.length) : '';
                                return (
                                  <div
                                    key={matchId}
                                    className="group/match rounded border border-border-subtle bg-surface-inset px-2 py-1.5 flex items-start gap-2 text-[11px] text-foreground-faint cursor-pointer hover:border-border-default hover:bg-surface-hover transition-colors"
                                    onClick={(e) => { e.stopPropagation(); handleScrollToMatch(group.id, i); }}
                                  >
                                    <Checkbox
                                      checked={isSelected}
                                      onCheckedChange={() => toggleMatch(matchId, group.id)}
                                      className="mt-0.5 shrink-0"
                                      onClick={(e: React.MouseEvent) => e.stopPropagation()}
                                    />
                                    <span className="break-all leading-relaxed line-clamp-3">
                                      {before}
                                      <span className="font-semibold text-badge-entity-fg">{group.matchedText}</span>
                                      {after}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </TabsContent>

              <TabsContent value="ambiguous" className="flex-1 min-h-0 overflow-hidden flex flex-col p-0 m-0" keepMounted>
                <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-2">
                  {ambiguousGroups.length === 0 ? (
                    <p className="text-xs text-foreground-placeholder italic p-2 text-center">
                      No ambiguous matches — every matched text resolves to a single scoped entity
                    </p>
                  ) : (
                    ambiguousGroups.map(({ text, groups }) => (
                      <div key={text} className="rounded border border-badge-caution-bd bg-surface-card px-2 py-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs text-foreground-default font-medium break-all">"{text}"</div>
                          <span className="text-[10px] text-foreground-faint shrink-0">
                            {groups.reduce((s, g) => s + g.matches.filter((_, i) => selectedMatchIds.has(`${g.id}::${i}`)).length, 0)}
                            /{groups.reduce((s, g) => s + g.matches.length, 0)} selected
                          </span>
                        </div>
                        <div className="mt-1 space-y-1">
                          {groups.map((g) => {
                            const expanded = expandedGroups.has(`amb-${g.id}`);
                            const selectedInGroup = g.matches.filter((_, i) => selectedMatchIds.has(`${g.id}::${i}`)).length;
                            return (
                              <div key={g.id} className="rounded hover:bg-surface-hover">
                                <div className="flex items-center gap-2 px-1.5 py-1">
                                  <Checkbox
                                    checked={selectedInGroup > 0}
                                    onCheckedChange={() => toggleGroup(g.id)}
                                    className="shrink-0"
                                  />
                                  <span className="text-[11px] text-foreground-muted truncate">
                                    {g.entityName}
                                    {g.entityType ? <span className="text-foreground-faint"> ({g.entityType})</span> : null}
                                    {g.parentName ? <span className="text-foreground-faint"> · {g.parentName}</span> : null}
                                    <span className="text-foreground-faint"> [{g.entityId}]</span>
                                  </span>
                                  <span className="ml-auto text-[10px] text-foreground-faint shrink-0">
                                    {selectedInGroup}/{g.matches.length}×
                                  </span>
                                  <button
                                    onClick={(e) => { e.stopPropagation(); toggleGroupExpanded(`amb-${g.id}`); }}
                                    className="text-[10px] text-foreground-placeholder hover:text-foreground-faint flex items-center gap-0.5 shrink-0"
                                  >
                                    {expanded ? <>Hide <ChevronUp className="h-3 w-3" /></> : <>Per occurrence <ChevronDown className="h-3 w-3" /></>}
                                  </button>
                                </div>
                                {expanded && (
                                  <div className="ml-6 mb-1 space-y-1">
                                    {g.matches.map((match, i) => {
                                      const matchId = `${g.id}::${i}`;
                                      const isSelected = selectedMatchIds.has(matchId);
                                      const displayContext = match.lineContext;
                                      const idx = displayContext.indexOf(g.matchedText);
                                      const before = idx >= 0 ? displayContext.slice(0, idx) : displayContext;
                                      const after = idx >= 0 ? displayContext.slice(idx + g.matchedText.length) : '';
                                      return (
                                        <div
                                          key={matchId}
                                          className="group/match rounded border border-border-subtle bg-surface-inset px-2 py-1.5 flex items-start gap-2 text-[11px] text-foreground-faint cursor-pointer hover:border-border-default hover:bg-surface-hover transition-colors"
                                          onClick={(e) => { e.stopPropagation(); handleScrollToMatch(g.id, i); }}
                                        >
                                          <Checkbox
                                            checked={isSelected}
                                            onCheckedChange={() => toggleMatch(matchId, g.id)}
                                            className="mt-0.5 shrink-0"
                                            onClick={(e: React.MouseEvent) => e.stopPropagation()}
                                          />
                                          <span className="break-all leading-relaxed line-clamp-3">
                                            {before}
                                            <span className="font-semibold text-badge-entity-fg">{g.matchedText}</span>
                                            {after}
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </TabsContent>
            </Tabs>

            {/* Footer */}
            <div className="px-3 py-2 border-t border-border-default flex items-center justify-end gap-2 flex-shrink-0">
              {existingTags.length > 0 && (
                <Button
                  onClick={handleUndo}
                  className="h-7 px-2.5 text-xs bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover"
                >
                  Remove Tags
                </Button>
              )}
              {malformedTags.length > 0 && (
                <Button
                  onClick={handleRepairMalformed}
                  className="h-7 px-2.5 text-xs bg-badge-caution-bg border border-badge-caution-bd text-badge-caution-fg hover:bg-badge-caution-bg-hover flex items-center gap-1"
                >
                  <Wrench className="h-3 w-3" />
                  Repair {malformedTags.length} malformed
                </Button>
              )}
              <Button
                onClick={handleApply}
                disabled={matchGroups.length === 0 || selectedMatchCount === 0}
                className="h-7 px-2.5 text-xs bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Insert Tags
              </Button>
              <Button
                onClick={handleScan}
                disabled={entitiesLoading || scanning || entities.length === 0}
                className="h-7 px-2.5 text-xs bg-surface-hover hover:bg-surface-panel text-foreground-muted border border-border-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
              >
                {scanning ? <Loader2 className="h-3 w-3 animate-spin" /> : <ScanSearch className="h-3 w-3" />}
                Scan
              </Button>
            </div>
          </div>

          <ResizeHandle
            direction="vertical"
            onMouseDown={handleResizeStart('col1')}
            onDoubleClick={handleResizeReset}
            title="Drag to resize match review / document columns; double-click to reset"
          />

          {/* Content pane */}
          <div
            className="flex flex-col min-h-0 min-w-0 rounded-lg border border-border-default bg-surface-raised overflow-hidden"
            style={{ flex: columnWidths.middle }}
          >
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-border-default flex-shrink-0">
              <span className="text-[10px] text-foreground-subtle font-sans">
                {showPlainText ? 'Plain text view' : 'Highlighted entities'}
              </span>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setShowPlainText((v) => !v)}
                  className="text-[10px] px-2 py-0.5 rounded border border-border-default text-foreground-subtle hover:text-foreground-muted hover:border-border-strong transition-colors font-sans"
                >
                  {showPlainText ? 'Show Tags' : 'Show Plain'}
                </button>
              </div>
            </div>
            <div
              ref={(el) => {
                contentPaneRef.current = el;
                (contentScroll.ref as React.MutableRefObject<HTMLDivElement | null>).current = el;
              }}
              tabIndex={contentScroll.tabIndex}
              onKeyDown={contentScroll.onKeyDown}
              className="flex-1 p-3 overflow-y-auto custom-scrollbar font-mono text-[13px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-focus-ring"
            >
              {showPlainText ? (
                <pre className="whitespace-pre-wrap text-foreground-muted">{workingContent}</pre>
              ) : (
                <EntityTaggedContent content={workingContent} highlightRange={highlightRange} />
              )}
            </div>
          </div>

          <ResizeHandle
            direction="vertical"
            onMouseDown={handleResizeStart('col2')}
            onDoubleClick={handleResizeReset}
            title="Drag to resize document / helper columns; double-click to reset"
          />

          {/* Helper pane — entity/alias reference while reviewing the document */}
          <div
            className={`flex flex-col min-h-0 min-w-0 rounded-lg border border-border-default bg-surface-raised overflow-hidden ${entityPaneGlow ? changeGlowClass(entityPaneGlow) : ''}`}
            style={{ flex: columnWidths.right }}
          >
            <div className="px-3 py-2 border-b border-border-default bg-surface-card flex-shrink-0">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[10px] text-foreground-faint shrink-0 uppercase tracking-wide">
                  {filteredHelperEntities.length} of {entities.length} entities
                </span>
                <div className="relative flex-1 max-w-[12rem]">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-foreground-placeholder" />
                  <input
                    type="text"
                    value={helperSearch}
                    onChange={(e) => setHelperSearch(e.target.value)}
                    placeholder="Search name, id, type, alias..."
                    className="w-full h-7 pl-7 pr-2 rounded-md bg-surface-card border border-border-default text-xs text-foreground-muted placeholder:text-foreground-placeholder focus:outline-none focus:border-border-strong"
                  />
                </div>
              </div>
            </div>
            {/* Selected text from the document pane */}
            <div className="px-3 py-1.5 border-b border-border-default bg-surface-card flex-shrink-0 min-h-[2rem] flex items-center gap-2">
              {selectedText ? (
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="text-[10px] text-foreground-faint shrink-0 uppercase tracking-wide">Selected</span>
                  <span className="text-xs text-foreground-default truncate font-mono" title={selectedText}>
                    {selectedText}
                  </span>
                </div>
              ) : (
                <span className="text-[10px] text-foreground-placeholder italic flex-1">
                  Select text in the document to see it here
                </span>
              )}
              <label className="flex items-center gap-1.5 shrink-0 cursor-pointer select-none" title="Mirror the selected text into the search box">
                <span className="text-[10px] text-foreground-subtle">Search</span>
                <Switch
                  checked={mirrorSelectionToSearch}
                  onCheckedChange={handleMirrorToggle}
                  size="sm"
                />
              </label>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2 space-y-1">
              {entitiesLoading && entities.length === 0 ? (
                <div className="flex items-center justify-center h-full text-foreground-placeholder">
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  <span className="text-xs">Loading entities...</span>
                </div>
              ) : filteredHelperEntities.length === 0 ? (
                <p className="text-xs text-foreground-placeholder italic p-2 text-center">
                  {entities.length === 0 ? 'No entities loaded' : 'No entities match the search'}
                </p>
              ) : (
                filteredHelperEntities.map((entity) => {
                  const expanded = helperExpandedIds.has(entity.entity_id);
                  const aliases = entity.aliases ?? [];
                  const typeLine = formatEntityRef(entity);
                  return (
                    <div
                      key={entity.entity_id}
                      className="rounded border border-border-subtle bg-surface-inset overflow-hidden"
                    >
                      <div
                        className="w-full px-2 py-1.5 flex items-center gap-2 text-left hover:bg-surface-card transition-colors cursor-pointer"
                        style={{ borderLeftColor: colorForType(entity.type_name), borderLeftWidth: 3 }}
                        onClick={() => toggleHelperExpand(entity.entity_id)}
                      >
                        <button
                          type="button"
                          className="shrink-0 text-foreground-subtle hover:text-foreground-default"
                          title={expanded ? 'Collapse' : 'Expand'}
                        >
                          {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs text-foreground-default truncate">{entity.name}</div>
                          <div className="text-[10px] text-foreground-subtle font-mono truncate">{typeLine}</div>
                        </div>
                        <button
                          type="button"
                          disabled={!selectedText}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (selectedText) setAliasConfirmEntity(entity);
                          }}
                          className="shrink-0 h-5 w-5 inline-flex items-center justify-center rounded text-foreground-subtle hover:text-foreground-default hover:bg-surface-panel disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          title={selectedText ? `Add "${selectedText}" as alias of ${entity.name}` : 'Select text in the document to add an alias'}
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <span className="text-[10px] text-foreground-subtle px-1.5 py-0.5 rounded border border-border-default bg-surface-card shrink-0">
                          {aliases.length}
                        </span>
                      </div>

                      {expanded && (
                        <div className="border-t border-border-default px-1 py-1 space-y-0.5">
                          {aliases.length === 0 ? (
                            <div className="px-2 py-1 text-[10px] text-foreground-placeholder italic">
                              No aliases
                            </div>
                          ) : (
                            aliases.map((alias) => (
                              <div
                                key={alias}
                                className={cn(
                                  'flex items-center gap-2 px-2 py-1 rounded hover:bg-surface-card transition-colors'
                                )}
                                style={{ borderLeftColor: colorForType(entity.type_name), borderLeftWidth: 2 }}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="text-[11px] text-foreground-default truncate" title={alias}>
                                    {alias}
                                  </div>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            {/* Footer — add entity from the current selection */}
            <div className="px-3 py-2 border-t border-border-default flex items-center justify-end gap-2 flex-shrink-0">
              <Button
                onClick={reloadEntities}
                disabled={entitiesLoading}
                variant="ghost"
                className="h-7 px-2 text-xs text-foreground-subtle hover:text-foreground-default hover:bg-surface-card flex items-center gap-1"
                title="Reload entities"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', entitiesLoading && 'animate-spin')} />
                Refresh
              </Button>
              <Button
                onClick={() => setCreateEntityOpen(true)}
                disabled={!selectedText}
                className="h-7 px-2.5 text-xs bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
                title={selectedText ? `Create entity named "${selectedText}"` : 'Select text in the document first'}
              >
                Add Entity
              </Button>
            </div>
          </div>
        </div>

        {/* Actions bar */}
        <div className="flex justify-end gap-2 pt-2 border-t border-border-default">
          <Button
            variant="ghost"
            onClick={onClose}
            className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
          >
            Close
          </Button>
          <Button
            onClick={handleSave}
            disabled={!hasChanges || isSaving}
            className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
          >
            {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isSaving ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>
      </DialogContent>
      </Dialog>
      <CreateEntityDialog
        open={createEntityOpen}
        onOpenChange={setCreateEntityOpen}
        entityTypes={entityTypes}
        defaultName={selectedText}
        onEntityCreated={reloadEntities}
      />
      <ConfirmDialog
        open={aliasConfirmEntity !== null}
        onOpenChange={(open) => { if (!open) setAliasConfirmEntity(null); }}
        title="Add alias"
        description={
          aliasConfirmEntity && selectedText
            ? `Add "${selectedText}" as an alias of ${aliasConfirmEntity.name} (${formatEntityRef(aliasConfirmEntity)})?`
            : ''
        }
        confirmLabel={aliasAdding ? 'Adding…' : 'Add Alias'}
        onConfirm={handleConfirmAddAlias}
      />
    </>
  );
}

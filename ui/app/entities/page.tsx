'use client';

import { useState, useEffect, useMemo } from 'react';
import { PageShell } from '@/app/components/page-shell';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Plus,
  Trash2,
  Box,
  Layers,
  X,
  Search,
  RefreshCw,
  Download,
  Table as TableIcon,
  Settings2,
  FileText,
  GitBranch,
  MessageSquareText,
  Loader2,
} from 'lucide-react';
import { entitiesApi, entityTypesApi, edgeTypesApi, typeRelationsApi, entityRelationsApi, type Entity, type EntityType, type EdgeType, type EntityTypeRelation, type EntityRelation } from '@/lib/api/client';
import { useMultiSelect } from '@/hooks/useMultiSelect';
import { useChangeGlow, changeGlowClass, type ChangeGlowEvent } from '@/lib/use-change-glow';
import { subscribeChanges } from '@/lib/use-change-monitor';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { BatchProgressDialog, type BatchItem, type BatchResult } from '@/components/batch-progress-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CreateEntityDialog } from '@/components/create-entity-dialog';
import { CreateEntityTypeDialog } from '@/components/create-entity-type-dialog';
import { CreateEdgeTypeDialog } from '@/components/create-edge-type-dialog';
import { ViewEntityDialog } from '@/components/view-entity-dialog';
import { ViewEntityTypeDialog } from '@/components/view-entity-type-dialog';
import { ViewEdgeTypeDialog } from '@/components/view-edge-type-dialog';
import { ImportDialog, parseEntityImport } from '@/components/import-dialog';
import { ManageEntityConfigDialog } from '@/components/manage-entity-config-dialog';
import { EntityDocumentsDialog } from '@/components/entity-documents-dialog';
import { EntityRefactorDialog } from '@/components/entity-refactor-dialog';
import { toast } from 'sonner';
import { createLogger } from '@/lib/logger';
import { formatEntityIdPattern } from '@/lib/entity-id-pattern';
import { familyClass } from '@/lib/status-badge';
import { MultiPillCell, useMultiPillMode } from '@/components/multi-pill-cell';

const logger = createLogger('EntitiesPage');

export default function EntitiesPage() {
  const relPills = useMultiPillMode('count');
  const typeRelPills = useMultiPillMode('count');
  const [entities, setEntities] = useState<Entity[]>([]);
  const [entityTypes, setEntityTypes] = useState<EntityType[]>([]);
  const [edgeTypes, setEdgeTypes] = useState<EdgeType[]>([]);
  const [relations, setRelations] = useState<EntityTypeRelation[]>([]);
  const [entityRels, setEntityRels] = useState<EntityRelation[]>([]);
  const [loading, setLoading] = useState(true);

  /* ── Shared modals ── */
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmTitle, setConfirmTitle] = useState('');
  const [confirmDesc, setConfirmDesc] = useState('');
  const [confirmVariant, setConfirmVariant] = useState<'destructive' | 'default'>('destructive');
  const [confirmAction, setConfirmAction] = useState<(() => void) | null>(null);

  /* ── Batch progress ── */
  const [batchProgressOpen, setBatchProgressOpen] = useState(false);
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [batchTitle, setBatchTitle] = useState('');
  const [batchDescription, setBatchDescription] = useState('');
  const [batchOperation, setBatchOperation] = useState<(item: BatchItem) => Promise<void>>(() => async () => {});

  /* ── Import state ── */
  const [importOpen, setImportOpen] = useState(false);

  /* ── Entities tab state ── */
  const [createEntityOpen, setCreateEntityOpen] = useState(false);
  const [selectedEntity, setSelectedEntity] = useState<Entity | null>(null);
  const [viewEntityOpen, setViewEntityOpen] = useState(false);
  const [entitySearch, setEntitySearch] = useState('');
  const [typeSearch, setTypeSearch] = useState('');
  const [edgeTypeSearch, setEdgeTypeSearch] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState<number | 'all'>('all');
  const [manageConfigDialogOpen, setManageConfigDialogOpen] = useState(false);

  const filteredEntityTypes = useMemo(() => {
    if (!typeSearch.trim()) return entityTypes;
    const q = typeSearch.toLowerCase();
    return entityTypes.filter(
      (t) =>
        t.type_name.toLowerCase().includes(q) ||
        String(t.id).includes(q) ||
        (t.description ?? '').toLowerCase().includes(q)
    );
  }, [entityTypes, typeSearch]);

  const filteredEdgeTypes = useMemo(() => {
    if (!edgeTypeSearch.trim()) return edgeTypes;
    const q = edgeTypeSearch.toLowerCase();
    return edgeTypes.filter(
      (t) =>
        (t.type_name ?? '').toLowerCase().includes(q) ||
        String(t.id).includes(q) ||
        (t.description ?? '').toLowerCase().includes(q)
    );
  }, [edgeTypes, edgeTypeSearch]);

  /* ── Freeze panes state ── */
  const [freeze, setFreeze] = useState(false);

  /* ── Entity Types tab state ── */
  const [createTypeOpen, setCreateTypeOpen] = useState(false);
  const [selectedEntityType, setSelectedEntityType] = useState<EntityType | null>(null);
  const [viewTypeOpen, setViewTypeOpen] = useState(false);
  const [entityDocumentsOpen, setEntityDocumentsOpen] = useState(false);
  const [refactorOpen, setRefactorOpen] = useState(false);
   /* ── Edge Types tab state ── */
   const [createEdgeTypeOpen, setCreateEdgeTypeOpen] = useState(false);
   const [selectedEdgeType, setSelectedEdgeType] = useState<EdgeType | null>(null);
   const [viewEdgeTypeOpen, setViewEdgeTypeOpen] = useState(false);
   const [edgeTypePromptPreview, setEdgeTypePromptPreview] = useState<string | null>(null);
   const [edgeTypePreviewLoading, setEdgeTypePreviewLoading] = useState(false);
   const edgeTypeMulti = useMultiSelect(edgeTypes);

  /* ── Derived: filtered entities ── */
  const filteredEntities = useMemo(() => {
    let list = entities;
    if (entityTypeFilter !== 'all') {
      list = list.filter((e) => e.type_id === entityTypeFilter);
    }
    if (!entitySearch.trim()) return list;
    const q = entitySearch.toLowerCase();
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.entity_id.toLowerCase().includes(q) ||
        e.aliases.some((a) => a.toLowerCase().includes(q)) ||
        (entityTypes.find((t) => t.id === e.type_id)?.type_name.toLowerCase().includes(q) || false)
    );
  }, [entities, entityTypeFilter, entitySearch]);

  const entityMulti = useMultiSelect(filteredEntities);

  // Always show selected rows even when filtered out by search
  const displayEntities = useMemo(() => {
    if (!entitySearch.trim()) return filteredEntities;
    const visibleIds = new Set(filteredEntities.map((e) => e.id));
    const selectedHidden = entities.filter((e) => entityMulti.selected.has(e.id) && !visibleIds.has(e.id));
    return [...filteredEntities, ...selectedHidden];
  }, [filteredEntities, entities, entitySearch, entityMulti.selected]);

  const entityMultiAll =
    filteredEntities.length > 0 &&
    filteredEntities.every((e) => entityMulti.selected.has(e.id));

  const toggleEntityMultiAll = () => {
    const next = new Set(entityMulti.selected);
    const allSelected = filteredEntities.every((e) => next.has(e.id));
    for (const ent of filteredEntities) {
      if (allSelected) next.delete(ent.id);
      else next.add(ent.id);
    }
    entityMulti.setSelected(next);
  };

  /* ── Derived: entity types (no search, simple) ── */
  const typeMulti = useMultiSelect(entityTypes);

  /* ── Fetch ── */
  const fetchAll = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [entData, typeData, edgeData, relData, entRelData] = await Promise.all([
        entitiesApi.list(),
        entityTypesApi.list(),
        edgeTypesApi.list(),
        typeRelationsApi.list().catch(() => [] as EntityTypeRelation[]),
        entityRelationsApi.list().catch(() => [] as EntityRelation[]),
      ]);
      setEntities(entData);
      setEntityTypes(typeData);
      setEdgeTypes(edgeData);
      setRelations(relData);
      setEntityRels(entRelData);
    } catch (err: any) {
      logger.error('Failed to fetch', { error: err });
      if (!silent) toast.error(err.message || 'Failed to load data');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  // Change glow on the entity rows + toasts on external (MCP) entity changes.
  const entityGlow = useChangeGlow(
    entities.map((e) => ({ id: String(e.id), updated_at: e.updated_at, label: e.name })),
    {
      externalOnly: true,
      onEvents: (events: ChangeGlowEvent[]) => {
        for (const e of events) {
          const name = e.label ? `“${e.label}”` : 'entity';
          if (e.type === 'added') toast.success(`Entity ${name} added`);
          else if (e.type === 'removed') toast.warning(`Entity removed (${e.id})`);
          else toast.info(`Entity ${name} updated`);
        }
      },
    }
  );

  // Refetch (silently) when an external (MCP) change-log row touches
  // entities or entity relations, so the glow diff above picks it up.
  useEffect(() => {
    const ENTITY_TABLES = new Set(['entities', 'entity_relations']);
    return subscribeChanges((e) => {
      if (e.type !== 'new') return;
      const relevant = e.changes.some((c) => c.actor === 'mcp' && ENTITY_TABLES.has(c.table));
      if (relevant) void fetchAll(true);
    });
  }, []);

  useEffect(() => {
    fetchAll();
  }, []);

  /* ── Delete helpers ── */
  const openDeleteEntities = () => {
    const ids = Array.from(entityMulti.selected) as number[];
    const impactedDocs = ids.reduce((sum, id) => {
      const ent = entities.find((e) => e.id === id);
      return sum + (ent?.usage_count || 0);
    }, 0);
    setConfirmTitle('Delete Selected Entities');
    setConfirmDesc(
      impactedDocs > 0
        ? `Are you sure you want to delete ${entityMulti.selected.size} entity(ies)? This will remove entity references from ${impactedDocs} document${impactedDocs !== 1 ? 's' : ''}. This action cannot be undone.`
        : `Are you sure you want to delete ${entityMulti.selected.size} entity(ies)? This action cannot be undone.`
    );
    setConfirmVariant('destructive');
    setConfirmAction(() => () => {
      setBatchTitle('Deleting Entities');
      setBatchDescription(`${ids.length} entity${ids.length !== 1 ? 'ies' : 'y'}`);
      setBatchItems(ids.map((id) => {
        const ent = entities.find((e) => e.id === id);
        return { id, label: ent?.name || `Entity #${id}` };
      }));
      setBatchOperation(() => async (item: BatchItem) => {
        await entitiesApi.delete(item.id as number);
      });
      setBatchProgressOpen(true);
    });
    setConfirmOpen(true);
  };

  const openDeleteTypes = () => {
    setConfirmTitle('Delete Selected Entity Types');
    setConfirmDesc(`Are you sure you want to delete ${typeMulti.selected.size} type(s)? Entities of these types will become orphaned. This cannot be undone.`);
    setConfirmVariant('destructive');
    setConfirmAction(() => () => {
      const ids = Array.from(typeMulti.selected) as number[];
      setBatchTitle('Deleting Entity Types');
      setBatchDescription(`${ids.length} type${ids.length !== 1 ? 's' : ''}`);
      setBatchItems(ids.map((id) => {
        const t = entityTypes.find((x) => x.id === id);
        return { id, label: t?.type_name || `Type #${id}` };
      }));
      setBatchOperation(() => async (item: BatchItem) => {
        await entityTypesApi.delete(item.id as number);
      });
      setBatchProgressOpen(true);
    });
    setConfirmOpen(true);
  };

  const handleDeleteConfirmed = () => {
    confirmAction?.();
    setConfirmOpen(false);
  };

  const handleBatchComplete = (results: BatchResult[]) => {
    const succeeded = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    if (failed === 0) {
      toast.success(`${succeeded} item${succeeded !== 1 ? 's' : ''} updated`);
    } else if (succeeded === 0) {
      toast.error(`All ${failed} operations failed`);
    } else {
      toast.warning(`${succeeded} updated, ${failed} failed`);
    }
    entityMulti.clearSelection();
    typeMulti.clearSelection();
     edgeTypeMulti.clearSelection();
    fetchAll();
  };

  /* ── Handlers ── */
  const handleEntityClick = (item: Entity) => {
    setSelectedEntity(item);
    setViewEntityOpen(true);
  };

  const handleTypeClick = (type: EntityType, e: React.MouseEvent) => {
    e.preventDefault();
    if ((e.target as HTMLElement).closest('[role="checkbox"]')) return;
    setSelectedEntityType(type);
    setViewTypeOpen(true);
  };
  const handleEdgeTypeClick = (type: EdgeType, e: React.MouseEvent) => {
    e.preventDefault();
    if ((e.target as HTMLElement).closest('[role="checkbox"]')) return;
    setSelectedEdgeType(type);
    setViewEdgeTypeOpen(true);
  };

  const entityTypeName = (typeId: number) =>
    entityTypes.find((t) => t.id === typeId)?.type_name || 'Unknown';

  const openDeleteEdgeTypes = () => {
    setConfirmTitle('Delete Selected Edge Types');
    setConfirmDesc(`Are you sure you want to delete ${edgeTypeMulti.selected.size} edge type(s)? This action cannot be undone.`);
    setConfirmVariant('destructive');
    setConfirmAction(() => () => {
      const ids = Array.from(edgeTypeMulti.selected) as number[];
      setBatchTitle('Deleting Edge Types');
      setBatchDescription(`${ids.length} edge type${ids.length !== 1 ? 's' : ''}`);
      setBatchItems(ids.map((id) => {
        const t = edgeTypes.find((x) => x.id === id);
        return { id, label: t?.type_name || `Edge Type #${id}` };
      }));
      setBatchOperation(() => async (item: BatchItem) => {
        await edgeTypesApi.delete(item.id as number);
      });
      setBatchProgressOpen(true);
    });
    setConfirmOpen(true);
  };

  const handleEdgeTypePromptPreview = async () => {
    setEdgeTypePreviewLoading(true);
    try {
      const { prompt } = await edgeTypesApi.previewPrompt();
      setEdgeTypePromptPreview(prompt);
    } catch (err: any) {
      logger.error('Failed to load edge type prompt preview', { error: err });
      toast.error(err.message || 'Failed to load prompt preview');
    } finally {
      setEdgeTypePreviewLoading(false);
    }
  };

  return (
    <PageShell title="Entities" loading={loading} compactHeader>
      <Tabs defaultValue="entities" className="flex flex-col flex-1 min-h-0">
        <div className="flex items-center justify-between gap-3 border-b border-border-default pb-2 shrink-0">
          <TabsList variant="line" className="shrink-0">
            <TabsTrigger value="entities">Entities</TabsTrigger>
            <TabsTrigger value="types">Entity Types</TabsTrigger>
            <TabsTrigger value="edge-types">Edge Types</TabsTrigger>
          </TabsList>
        </div>

        {/* ═══════════════════════════════════════════════════════════
            TAB: Entities
           ═══════════════════════════════════════════════════════════ */}
        <TabsContent value="entities" className="flex flex-col flex-1 min-h-0 mt-2">
          {/* Action bar */}
          <div className="flex items-center gap-2 mb-2 shrink-0">
            {/* Type filter */}
            <select
              value={entityTypeFilter}
              onChange={(e) => {
                const v = e.target.value;
                setEntityTypeFilter(v === 'all' ? 'all' : Number(v));
              }}
              className="h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none"
            >
              <option value="all">All Types</option>
              {entityTypes.map((t) => (
                <option key={t.id} value={t.id}>{t.type_name}</option>
              ))}
            </select>

            {/* Search */}
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
              <Input
                value={entitySearch}
                onChange={(e) => setEntitySearch(e.target.value)}
                placeholder="Search name, id, aliases, type…"
                className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
              />
              {entitySearch && (
                <button
                  onClick={() => setEntitySearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <Button
              onClick={() => setManageConfigDialogOpen(true)}
              disabled={entityMulti.selected.size === 0}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded text-sm font-medium bg-surface-card border border-border-strong text-foreground-muted hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Settings2 className="h-3.5 w-3.5" />Config
            </Button>

            <Button
              onClick={() => setEntityDocumentsOpen(true)}
              disabled={entityMulti.selected.size === 0}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded text-sm font-medium bg-surface-card border border-border-strong text-foreground-muted hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <FileText className="h-3.5 w-3.5" />Documents
            </Button>

            <Button
              onClick={() => setRefactorOpen(true)}
              disabled={entityMulti.selected.size === 0}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded text-sm font-medium bg-surface-card border border-border-strong text-foreground-muted hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <GitBranch className="h-3.5 w-3.5" />Refactor
            </Button>

            <div className="flex-1" />
            <div className="w-px h-5 bg-surface-panel mx-1" />

            <Button onClick={() => setImportOpen(true)} title="Import" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"><Download className="h-3.5 w-3.5" /></Button>
            <Button onClick={() => fetchAll()} title="Refresh" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"><RefreshCw className="h-3.5 w-3.5" /></Button>
            <Button
              onClick={openDeleteEntities}
              disabled={entityMulti.selected.size === 0}
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Delete"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button
              onClick={() => setCreateEntityOpen(true)}
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"
              title="Add"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>

          {/* Table card */}
          <div className={[
            "rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0 overflow-hidden",
            !freeze ? "max-h-[calc(100vh-240px)]" : "",
          ].filter(Boolean).join(" ")}>
            {/* Header bar */}
            <div className="flex items-center justify-between px-4 py-2 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
              <div className="flex-1" />
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setFreeze(!freeze)}
                  title={!freeze ? 'Unfreeze panes' : 'Freeze panes'}
                  className={["inline-flex items-center justify-center h-6 w-6 rounded transition-colors", !freeze ? "bg-accent-secondary-bg text-accent-secondary-fg border border-accent-secondary-bd" : "text-foreground-subtle hover:text-foreground-faint border border-transparent"].join(" ")}
                >
                  <TableIcon className="h-3.5 w-3.5" />
                </button>
                <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
                  {filteredEntities.length} ({entityMulti.selected.size})
                </span>
              </div>
            </div>

            <div className={["flex-1 overflow-auto", !freeze ? "min-h-0" : ""].filter(Boolean).join(" ")}>
              {displayEntities.length === 0 && !loading ? (
                <div className="text-center py-12">
                  <Box className="h-8 w-8 opacity-30 mx-auto mb-3" />
                  <p className="text-foreground-subtle text-sm">No entities found.</p>
                </div>
              ) : (
                <table className="w-full caption-bottom text-sm">
                  <TableHeader>
                    <TableRow className="border-b border-border-default">
                      <TableHead className={["w-12 py-2 px-4", !freeze && "sticky top-0 left-0 z-30 bg-surface-card border-r border-border-subtle"].filter(Boolean).join(" ")}>
                        <Checkbox
                          checked={entityMultiAll}
                          onCheckedChange={toggleEntityMultiAll}
                        />
                      </TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>ID</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-20", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Pattern</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Name</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-40", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Type</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-40", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Relations</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-16", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Case</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-16", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Boundary</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Documents</TableHead>
                      <TableHead className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Aliases</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {displayEntities.map((item) => (
                      <TableRow
                        key={item.id}
                        className={`border-b border-border-subtle transition-colors cursor-pointer ${
                          entityGlow.changedIds.has(String(item.id)) ? changeGlowClass(entityGlow.kindOf(String(item.id)) ?? 'updated') : ''
                        } ${
                          entityMulti.selected.has(item.id) ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                        }`}
                        onClick={() => handleEntityClick(item)}
                      >
                        <TableCell className={["py-1.5 px-4", !freeze && `sticky left-0 z-10 border-r border-border-subtle ${entityMulti.selected.has(item.id) ? 'bg-accent-primary-bg' : 'bg-surface-card'}`].filter(Boolean).join(" ")} onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={entityMulti.selected.has(item.id)}
                            onCheckedChange={() => entityMulti.toggleSelection(item.id)}
                          />
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-subtle font-mono">{item.entity_id}</TableCell>
                        <TableCell className="py-1.5 px-4 text-xs font-mono text-foreground-faint">
                          {(() => {
                            const type = entityTypes.find((t) => t.id === item.type_id);
                            if (!type?.uses_entity_id_pattern) {
                              return <span className="text-foreground-placeholder text-[10px]">-</span>;
                            }
                            return <span title={formatEntityIdPattern(type)}>{formatEntityIdPattern(type)}</span>;
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          <span
                            className={`${familyClass.entity} text-[10px]`}
                            title={item.name}
                          >
                            {item.name}
                          </span>
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {entityTypeName(item.type_id)}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {(() => {
                            const mine = entityRels.filter((r) => r.from_ent_id === item.id || r.to_ent_id === item.id);
                            const empty = <span className="text-foreground-placeholder text-[10px]">-</span>;
                            return (
                              <MultiPillCell
                                mode={relPills.mode}
                                count={mine.length}
                                label="rels"
                                empty={empty}
                                title={mine.map((r) => `${r.from_entity_id ?? '?'} -[${r.edge_type_name ?? '?'}]-> ${r.to_entity_id ?? '?'}`).join('\n')}
                                renderPill={() => (
                                  <span>
                                    {mine.map((r) => (
                                      <span key={r.id} className="inline-block mr-1 mb-0.5 px-1 py-0.5 rounded-full bg-surface-card border border-border-subtle text-[10px] font-mono" title={r.edge_type_name ?? ''}>
                                        {r.from_ent_id === item.id
                                          ? `${r.from_entity_id ?? '?'} -[${r.edge_type_name ?? '?'}]-> ${r.to_entity_id ?? '?'}`
                                          : `${r.from_entity_id ?? '?'} -[${r.edge_type_name ?? '?'}]-> ${r.to_entity_id ?? '?'}`}
                                      </span>
                                    ))}
                                  </span>
                                )}
                              />
                            );
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {(() => {
                            const entityValue = item.case_match ?? 'insensitive';
                            const typeValue = item.type_case_match ?? 'insensitive';
                            const isSensitive = entityValue === 'sensitive';
                            const differs = entityValue !== typeValue;
                            return (
                              <span
                                title={differs ? `Entity override — entity type: case-${typeValue}` : `Case-${isSensitive ? 'sensitive' : 'insensitive'} match`}
                                className={`inline-flex items-center justify-center px-2 py-0.5 rounded text-[10px] font-mono font-medium border ${
                                  isSensitive
                                    ? 'bg-accent-secondary-bg text-accent-secondary-fg border-accent-secondary-bd'
                                    : 'bg-surface-card text-foreground-subtle border-border-default'
                                } ${differs ? 'ring-1 ring-accent-secondary-fg/40' : ''}`}
                              >
                                {isSensitive ? 'Aa' : 'aa'}
                              </span>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          {(() => {
                            const entityValue = item.word_boundary_match ?? 'boundaries';
                            const typeValue = item.type_word_boundary_match ?? 'boundaries';
                            const hasBoundaries = entityValue === 'boundaries';
                            const differs = entityValue !== typeValue;
                            const typeLabel = typeValue === 'boundaries' ? 'whole-word' : 'no boundaries';
                            return (
                              <span
                                title={differs ? `Entity override — entity type: ${typeLabel}` : `${hasBoundaries ? 'Whole-word' : 'No boundaries'} match`}
                                className={`inline-flex items-center justify-center px-2 py-0.5 rounded text-[10px] font-mono font-medium border ${
                                  !hasBoundaries
                                    ? 'bg-diff-differ-bg text-diff-differ-fg border-diff-differ-bd'
                                    : 'bg-surface-card text-foreground-subtle border-border-default'
                                } ${differs ? 'ring-1 ring-diff-differ-fg/40' : ''}`}
                              >
                                {hasBoundaries ? '∂' : '∞'}
                              </span>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          {item.usage_count ? (
                            <span className="text-foreground-faint text-[10px]">
                              {item.usage_count} document{item.usage_count !== 1 ? 's' : ''}
                            </span>
                          ) : (
                            <span className="text-foreground-placeholder text-[10px]">-</span>
                          )}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          {item.aliases.length > 0 ? (
                            (() => {
                              const full = item.aliases.join(', ');
                              const isHit = entitySearch.trim() && item.aliases.some((a) => a.toLowerCase().includes(entitySearch.toLowerCase()));
                              const truncated = full.length > 50 ? full.slice(0, 50).replace(/,\s*[^,]*$/, '') + '…' : full;
                              return (
                                <span
                                  title={full}
                                  className={`text-[10px] ${isHit ? 'text-badge-entity-fg' : 'text-foreground-faint'}`}
                                >
                                  {truncated}
                                </span>
                              );
                            })()
                          ) : (
                            <span className="text-foreground-placeholder text-[10px]">-</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </table>
              )}
            </div>
          </div>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════
            TAB: Entity Types
           ═══════════════════════════════════════════════════════════ */}
        <TabsContent value="types" className="flex flex-col flex-1 min-h-0 mt-2">
          {/* Action bar */}
          <div className="flex items-center gap-2 mb-2 shrink-0">
            {/* Search */}
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
              <Input
                value={typeSearch}
                onChange={(e) => setTypeSearch(e.target.value)}
                placeholder="Search name, id, description…"
                className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
              />
              {typeSearch && (
                <button
                  onClick={() => setTypeSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="flex-1" />
            <div className="w-px h-5 bg-surface-panel mx-1" />
            <Button onClick={() => fetchAll()} title="Refresh" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"><RefreshCw className="h-3.5 w-3.5" /></Button>
            <Button
              onClick={openDeleteTypes}
              disabled={typeMulti.selected.size === 0}
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Delete"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button
              onClick={() => setCreateTypeOpen(true)}
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"
              title="Add"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>

          {/* Table card */}
          <div className="rounded-md overflow-hidden bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0">
            {/* Header bar */}
            <div className="flex items-center justify-between px-4 py-2 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
              <div className="flex-1" />
              <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
                {filteredEntityTypes.length} ({typeMulti.selected.size})
              </span>
            </div>

            <div className="flex-1 overflow-y-auto">
              {filteredEntityTypes.length === 0 && !loading ? (
                <div className="text-center py-12">
                  <Layers className="h-8 w-8 opacity-30 mx-auto mb-3" />
                  <p className="text-foreground-subtle text-sm">No entity types found.</p>
                  <p className="text-foreground-placeholder text-xs mt-1">Create a type first, then add entities.</p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-border-default">
                      <TableHead className="w-12 py-2 px-4">
                        <Checkbox
                          checked={typeMulti.isAllSelected}
                          onCheckedChange={typeMulti.toggleAll}
                        />
                      </TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left">Type Name</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left">Description</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-20">Pattern</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-16">Case</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-16">Boundary</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-28">C4</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-32">ArchiMate</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-40">Relations</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredEntityTypes.map((type) => (
                      <TableRow
                        key={type.id}
                        className={`border-b border-border-subtle transition-colors cursor-pointer ${
                          typeMulti.selected.has(type.id) ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                        }`}
                        onClick={(e) => handleTypeClick(type, e)}
                      >
                        <TableCell className="py-1.5 px-4" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={typeMulti.selected.has(type.id)}
                            onCheckedChange={() => typeMulti.toggleSelection(type.id)}
                          />
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs font-medium text-foreground-muted">
                          {type.type_name}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {type.description || <span className="text-foreground-placeholder">-</span>}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          {type.uses_entity_id_pattern ? (
                            (() => {
                              const sep = type.id_separator === '-' ? '-' : '';
                              const digits = Math.min(type.min_id_digits ?? 3, 6);
                              const placeholder = '0'.repeat(digits);
                              return (
                                <span
                                  title={`${placeholder.length} digit(s)`}
                                  className="inline-flex items-center justify-center px-2 py-0.5 rounded text-[10px] font-mono font-medium border bg-accent-primary-bg text-accent-primary-fg border-accent-primary-bd"
                                >
                                  {type.id_format_prefix || ''}{sep}{placeholder}
                                </span>
                              );
                            })()
                          ) : (
                            <span className="text-foreground-placeholder text-xs">-</span>
                          )}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          {(() => {
                            const isSensitive = (type.case_match ?? 'insensitive') === 'sensitive';
                            return (
                              <span
                                title={isSensitive ? 'Case-sensitive match (default for entities of this type)' : 'Case-insensitive match (default for entities of this type)'}
                                className={`inline-flex items-center justify-center px-2 py-0.5 rounded text-[10px] font-mono font-medium border ${
                                  isSensitive
                                    ? 'bg-accent-secondary-bg text-accent-secondary-fg border-accent-secondary-bd'
                                    : 'bg-surface-card text-foreground-placeholder border-border-subtle'
                                }`}
                              >
                                {isSensitive ? 'Aa' : 'aa'}
                              </span>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 px-4">
                          {(() => {
                            const hasBoundaries = (type.word_boundary_match ?? 'boundaries') === 'boundaries';
                            return (
                              <span
                                title={hasBoundaries ? 'Respects word boundaries (default)' : 'Substring match'}
                                className={`inline-flex items-center justify-center px-2 py-0.5 rounded text-[10px] font-mono font-medium border ${
                                  hasBoundaries
                                    ? 'bg-surface-card text-foreground-placeholder border-border-subtle'
                                    : 'bg-diff-differ-bg text-diff-differ-fg border-diff-differ-bd'
                                }`}
                              >
                                {hasBoundaries ? '∂' : '∞'}
                              </span>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {type.c4_element || <span className="text-foreground-placeholder">-</span>}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {type.archimate_element || <span className="text-foreground-placeholder">-</span>}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {(() => {
                            const mine = relations.filter((r) => r.from_type_id === type.id || r.to_type_id === type.id);
                            const empty = <span className="text-foreground-placeholder text-[10px]">-</span>;
                            return (
                              <MultiPillCell
                                mode={typeRelPills.mode}
                                count={mine.length}
                                label={mine.length === 1 ? 'rel' : 'rels'}
                                empty={empty}
                                title={mine.map((r) => `${r.from_type_name ?? r.from_type_id} -[${r.edge_type_name ?? r.edge_type_id}]-> ${r.to_type_name ?? r.to_type_id}${r.cardinality ? ` (${r.cardinality}${r.required ? ', required' : ''})` : ''}`).join('\n')}
                                renderPill={() => (
                                  <span>
                                    {mine.map((r) => (
                                      <span key={r.id} className="inline-block mr-1 mb-0.5 px-1 py-0.5 rounded-full bg-surface-card border border-border-subtle text-[10px] font-mono" title={`${r.cardinality}${r.required ? ' · required' : ''}`}>
                                        {`${r.from_type_name ?? r.from_type_id} -[${r.edge_type_name ?? r.edge_type_id}]-> ${r.to_type_name ?? r.to_type_id}`}
                                      </span>
                                    ))}
                                  </span>
                                )}
                              />
                            );
                          })()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
        </TabsContent>

        {/* ═══════════════════════════════════════════════════════════
            TAB: Edge Types
           ═══════════════════════════════════════════════════════════ */}
        <TabsContent value="edge-types" className="flex flex-col flex-1 min-h-0 mt-2">
          {/* Action bar */}
          <div className="flex items-center gap-2 mb-2 shrink-0">
            {/* Search */}
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
              <Input
                value={edgeTypeSearch}
                onChange={(e) => setEdgeTypeSearch(e.target.value)}
                placeholder="Search name, id, description…"
                className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
              />
              {edgeTypeSearch && (
                <button
                  onClick={() => setEdgeTypeSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="flex-1" />
            <Button
              onClick={handleEdgeTypePromptPreview}
              disabled={edgeTypePreviewLoading}
              title="Preview generated prompt vocabulary"
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {edgeTypePreviewLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageSquareText className="h-3.5 w-3.5" />}
            </Button>
            <div className="w-px h-5 bg-surface-panel mx-1" />
            <Button onClick={() => fetchAll()} title="Refresh" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"><RefreshCw className="h-3.5 w-3.5" /></Button>
            <Button
              onClick={openDeleteEdgeTypes}
              disabled={edgeTypeMulti.selected.size === 0}
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title="Delete"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button
              onClick={() => setCreateEdgeTypeOpen(true)}
              className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"
              title="Add"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>

          {/* Table card */}
          <div className="rounded-md overflow-hidden bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0">
            {/* Header bar */}
            <div className="flex items-center justify-between px-4 py-2 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
              <div className="flex-1" />
              <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
                {filteredEdgeTypes.length} ({edgeTypeMulti.selected.size})
              </span>
            </div>

            <div className="flex-1 overflow-y-auto">
              {filteredEdgeTypes.length === 0 && !loading ? (
                <div className="text-center py-12">
                  <Box className="h-8 w-8 opacity-30 mx-auto mb-3" />
                  <p className="text-foreground-subtle text-sm">No edge types found.</p>
                  <p className="text-foreground-placeholder text-xs mt-1">Create edge types that contextual graph edges can reference.</p>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-border-default">
                      <TableHead className="w-12 py-2 px-4">
                        <Checkbox
                          checked={edgeTypeMulti.isAllSelected}
                          onCheckedChange={edgeTypeMulti.toggleAll}
                        />
                      </TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left">Type Name</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left">Description</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-32">C4</TableHead>
                      <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left w-32">ArchiMate</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredEdgeTypes.map((type) => (
                      <TableRow
                        key={type.id}
                        className={`border-b border-border-subtle transition-colors cursor-pointer ${
                          edgeTypeMulti.selected.has(type.id) ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                        }`}
                        onClick={(e) => handleEdgeTypeClick(type, e)}
                      >
                        <TableCell className="py-1.5 px-4" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={edgeTypeMulti.selected.has(type.id)}
                            onCheckedChange={() => edgeTypeMulti.toggleSelection(type.id)}
                          />
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs font-medium text-foreground-muted">
                          {type.type_name}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {type.description || <span className="text-foreground-placeholder">-</span>}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {type.c4_description || <span className="text-foreground-placeholder">-</span>}
                        </TableCell>
                        <TableCell className="py-1.5 px-4 text-xs text-foreground-faint">
                          {type.archimate_relationship || <span className="text-foreground-placeholder">-</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* ═══════════════════════════════════════════════════════════
          MODALS
         ═══════════════════════════════════════════════════════════ */}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={confirmTitle}
        description={confirmDesc}
        onConfirm={handleDeleteConfirmed}
        confirmLabel="Delete"
        variant={confirmVariant}
      />

      <BatchProgressDialog
        open={batchProgressOpen}
        onClose={() => {
          setBatchProgressOpen(false);
          setBatchItems([]);
        }}
        title={batchTitle}
        description={batchDescription}
        items={batchItems}
        operation={batchOperation}
        onComplete={handleBatchComplete}
      />

      <CreateEntityDialog
        open={createEntityOpen}
        onOpenChange={setCreateEntityOpen}
        entityTypes={entityTypes}
        onEntityCreated={fetchAll}
        defaultTypeId={entityTypeFilter !== 'all' ? entityTypeFilter : undefined}
      />

      <ViewEntityDialog
        open={viewEntityOpen}
        onOpenChange={setViewEntityOpen}
        entity={selectedEntity}
        entityTypes={entityTypes}
        entities={entities}
        onEntityUpdated={fetchAll}
      />

      <CreateEntityTypeDialog
        open={createTypeOpen}
        onOpenChange={setCreateTypeOpen}
        onEntityTypeCreated={fetchAll}
      />

      <ViewEntityTypeDialog
        entityType={selectedEntityType}
        open={viewTypeOpen}
        onOpenChange={setViewTypeOpen}
        onEntityTypeUpdated={fetchAll}
        allTypes={entityTypes}
        allRelations={relations}
      />

      <CreateEdgeTypeDialog
        open={createEdgeTypeOpen}
        onOpenChange={setCreateEdgeTypeOpen}
        onEdgeTypeCreated={fetchAll}
      />

      <ViewEdgeTypeDialog
        edgeType={selectedEdgeType}
        open={viewEdgeTypeOpen}
        onOpenChange={setViewEdgeTypeOpen}
        onEdgeTypeUpdated={fetchAll}
      />

      <Dialog open={edgeTypePromptPreview !== null} onOpenChange={(open) => { if (!open) setEdgeTypePromptPreview(null); }}>
        <DialogContent className="!w-[85vw] !max-w-3xl max-h-[85vh] overflow-hidden flex flex-col">
          <DialogHeader className="shrink-0">
            <DialogTitle className="text-lg font-semibold text-foreground-default flex items-center gap-2">
              <MessageSquareText className="h-5 w-5 text-badge-entity-fg" />
              Edge Vocabulary Prompt Preview
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-auto p-3 border border-border-default rounded-md bg-surface-inset my-4">
            <pre className="text-xs font-mono text-foreground-muted whitespace-pre-wrap break-all">
              {edgeTypePromptPreview}
            </pre>
          </div>
          <div className="shrink-0 flex justify-end">
            <Button
              variant="ghost"
              onClick={() => setEdgeTypePromptPreview(null)}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
            >
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ManageEntityConfigDialog
        isOpen={manageConfigDialogOpen}
        onClose={() => setManageConfigDialogOpen(false)}
        selectedEntityIds={useMemo(() => Array.from(entityMulti.selected), [entityMulti.selected])}
        entities={entities}
        entityTypes={entityTypes}
        onConfigUpdated={() => {
          entityMulti.clearSelection();
          fetchAll();
        }}
      />

      <EntityDocumentsDialog
        isOpen={entityDocumentsOpen}
        onClose={() => setEntityDocumentsOpen(false)}
        selectedEntityIds={useMemo(() => Array.from(entityMulti.selected), [entityMulti.selected])}
        selectedEntityLabels={entities.filter((e) => entityMulti.selected.has(e.id)).map((e) => `${e.type_name}:${e.entity_id}`)}
      />

      <EntityRefactorDialog
        open={refactorOpen}
        onOpenChange={setRefactorOpen}
        selectedEntities={entities.filter((e) => entityMulti.selected.has(e.id))}
        allEntities={entities}
        onComplete={fetchAll}
      />

      <ImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        title="Import Entities"
        description="Paste CSV with entity_id, entity_name, entity_type, entity_description, entity_aliases, case_match, word_boundary_match, parent_entity_id. entity_type must match an existing type name. parent_entity_id (optional) is another entity's entity_id, resolved to the parent link. Aliases are a packed CSV string. case_match and word_boundary_match are optional ('insensitive'/'sensitive' and 'boundaries'/'no-boundaries')."
        placeholder={`entity_id,entity_name,entity_type,entity_description,entity_aliases,case_match,word_boundary_match,parent_entity_id\n"COM-AAA","Billing System","ac","Strategic billing platform","BS, Billing System, BillingSys","insensitive","boundaries",\n"COM-AAB","Finance Gateway","ac","Core finance API","FG, Finance API","sensitive","no-boundaries","COM-AAA"`}
        parser={(input) => parseEntityImport(input, entityTypes.map((t) => ({ type_name: t.type_name, id: t.id })), entities.map((e) => ({ id: e.id, entity_id: e.entity_id })))}
        onImport={async (item) => {
          await entitiesApi.create({
            type_id: item.data.type_id,
            entity_id: item.data.entity_id,
            name: item.data.entity_name,
            description: item.data.description,
            aliases: item.data.aliases || [],
            case_match: item.data.case_match,
            word_boundary_match: item.data.word_boundary_match,
            related_entity_id: item.data.related_entity_id ?? null,
            generated_by: 'import',
          });
        }}
        onDone={() => fetchAll()}
        columns={[
          { key: 'entity_id', label: 'Entity ID', width: '100px' },
          { key: 'entity_name', label: 'Name', width: '140px' },
          { key: 'type_name', label: 'Type', width: '70px' },
          { key: 'description', label: 'Description', width: '200px' },
          { key: 'aliases', label: 'Aliases', width: '140px' },
          { key: 'case_match', label: 'Case', width: '60px' },
          { key: 'word_boundary_match', label: 'Boundary', width: '60px' },
          { key: 'related_entity_id', label: 'Parent', width: '80px' },
        ]}
      />
    </PageShell>
  );
}

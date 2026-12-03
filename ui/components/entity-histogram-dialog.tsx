import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { documentsApi, entitiesApi, entityTypesApi } from '@/lib/api/client';
import type { Entity, EntityType, EntityHistogramResult } from '@/lib/types';
import { CreateEntityDialog } from './create-entity-dialog';
import { ConfirmDialog } from './confirm-dialog';
import { ResizeHandle } from '@/app/workspace/_components/panel-layout';
import { colorForType } from '@/lib/graph/render-utils';
import { getCachedFormat, loadFormatRegistry } from '@/lib/entity-tag-format';
import { findExistingEntityTags as sharedFindExistingEntityTags } from '@architxt/entity-matcher';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, Loader2, Plus, RefreshCw, Search, X } from 'lucide-react';

interface EntityHistogramDialogProps {
  isOpen: boolean;
  documentIds: number[];
  onClose: () => void;
}

// Same knob defaults as the trace-profile discovery histogram (server-side
// DEFAULT_ENTITY_HISTOGRAM_KNOBS mirrors these).
const HISTOGRAM_KNOB_DEFAULTS = {
  minSupport: 2,
  minSupportPct: 0,
  constantRatio: 0.9,
  maxEntries: 200,
  contextChars: 120,
  minTokenLength: 2,
};

// Bold the histogram value inside its context cell (trace-profile parity).
function HighlightedContext({ context, value }: { context: string; value: string }) {
  if (!value || !context.includes(value)) return <>{context}</>;
  const parts = context.split(value);
  return (
    <>
      {parts.map((p, i) => (
        <React.Fragment key={i}>
          {p}
          {i < parts.length - 1 && <strong className="font-semibold text-foreground-default">{value}</strong>}
        </React.Fragment>
      ))}
    </>
  );
}

// Safe accessor for the active tag format (used to extract tags from documents)
function getCachedFormatSafe(): { active: { key: string; regexSource: string; regexFlags: string; presentInIndicator: string } } {
  try {
    return getCachedFormat();
  } catch {
    return { active: { key: 'v3-single-entity', regexSource: '\\[\\[(.*?)\\s*(?:\\(([^)]*)\\))?\\]\\]', regexFlags: 'g', presentInIndicator: '[[' } };
  }
}

export function EntityHistogramDialog({ isOpen, documentIds, onClose }: EntityHistogramDialogProps) {
  const [histogram, setHistogram] = useState<EntityHistogramResult | null>(null);
  const [histogramLoading, setHistogramLoading] = useState(false);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [entitiesLoading, setEntitiesLoading] = useState(false);
  const [entityTypes, setEntityTypes] = useState<EntityType[]>([]);
  const [selectedValue, setSelectedValue] = useState<string | null>(null);
  const [helperSearch, setHelperSearch] = useState('');
  const [mirrorSelectionToSearch, setMirrorSelectionToSearch] = useState(true);
  const [helperExpandedIds, setHelperExpandedIds] = useState<Set<string>>(new Set());
  const [createEntityOpen, setCreateEntityOpen] = useState(false);
  const [aliasConfirmEntity, setAliasConfirmEntity] = useState<Entity | null>(null);
  const [aliasAdding, setAliasAdding] = useState(false);
  const [valueSearch, setValueSearch] = useState('');
  const [excludeTagPattern, setExcludeTagPattern] = useState(false);
  // Inner text of every entity tag actually present in the selected documents
  // (built once per open from the documents' content via the shared matcher).
  const [tagValues, setTagValues] = useState<Set<string> | null>(null);

  // Histogram knobs (string inputs, trace-profile parity)
  const [knobs, setKnobs] = useState<Record<keyof typeof HISTOGRAM_KNOB_DEFAULTS, string>>({
    minSupport: String(HISTOGRAM_KNOB_DEFAULTS.minSupport),
    minSupportPct: String(HISTOGRAM_KNOB_DEFAULTS.minSupportPct),
    constantRatio: String(HISTOGRAM_KNOB_DEFAULTS.constantRatio),
    maxEntries: String(HISTOGRAM_KNOB_DEFAULTS.maxEntries),
    contextChars: String(HISTOGRAM_KNOB_DEFAULTS.contextChars),
    minTokenLength: String(HISTOGRAM_KNOB_DEFAULTS.minTokenLength),
  });
  const setKnob = (key: keyof typeof HISTOGRAM_KNOB_DEFAULTS, value: string) =>
    setKnobs((prev) => ({ ...prev, [key]: value }));
  const num = (s: string) => {
    const n = Number(s);
    return s.trim() !== '' && Number.isFinite(n) ? n : undefined;
  };
  const knobOptions = () => ({
    minSupport: num(knobs.minSupport),
    minSupportPct: num(knobs.minSupportPct),
    constantRatio: num(knobs.constantRatio),
    maxEntries: num(knobs.maxEntries),
    contextChars: num(knobs.contextChars),
    minTokenLength: num(knobs.minTokenLength),
  });

  // 2-column resizer state (ratios of the body row width)
  const mainRowRef = useRef<HTMLDivElement>(null);
  const [columnWidths, setColumnWidths] = useState({ left: 0.6, right: 0.4 });
  const [resizing, setResizing] = useState(false);
  const resizeStartRef = useRef({ x: 0, width: 0, widths: { left: 0.6, right: 0.4 } });
  const pendingColumnWidths = useRef<{ left: number; right: number } | null>(null);

  const loadHistogram = useCallback((options?: Record<string, unknown>) => {
    if (!documentIds.length) return;
    setHistogramLoading(true);
    entitiesApi
      .histogram(documentIds, options)
      .then((data) => setHistogram(data))
      .catch((err) => toast.error(err instanceof Error ? err.message : 'Failed to build histogram'))
      .finally(() => setHistogramLoading(false));
  }, [documentIds]);

  const reloadEntities = useCallback(() => {
    setEntitiesLoading(true);
    entitiesApi
      .list()
      .then((data) => setEntities(data))
      .catch(() => { /* silently fail */ })
      .finally(() => setEntitiesLoading(false));
  }, []);

  // Histogram on open + entity list + entity types + tag format registry.
  // Also collect the inner text of every entity tag present in the selected
  // documents so "No tags" can exclude exactly those values.
  useEffect(() => {
    if (!isOpen) return;
    setHistogram(null);
    setSelectedValue(null);
    setHelperSearch('');
    setValueSearch('');
    setMirrorSelectionToSearch(true);
    loadFormatRegistry()
      .catch(() => { /* falls back to default format */ })
      .then(() => {
        if (!documentIds.length) { setTagValues(new Set()); return; }
        const format = getCachedFormat().active;
        Promise.all(documentIds.map((id) => documentsApi.getContent(id).catch(() => null)))
          .then((contents) => {
            const values = new Set<string>();
            for (const c of contents) {
              const text = c?.content;
              if (!text) continue;
              for (const tag of sharedFindExistingEntityTags(format, text)) {
                if (tag.text) values.add(tag.text.toLowerCase());
                if (tag.name) values.add(tag.name.toLowerCase());
                if (tag.id) values.add(tag.id.toLowerCase());
              }
            }
            setTagValues(values);
          })
          .catch(() => setTagValues(new Set()));
      });
    loadHistogram(knobOptions());
    reloadEntities();
    if (entityTypes.length === 0) {
      entityTypesApi.list().then(setEntityTypes).catch(() => { /* silently fail */ });
    }
  }, [isOpen, loadHistogram, reloadEntities, entityTypes.length]);

  // After an entity/alias change, only the matched flags change — recompute
  // them from the freshly loaded entity list without rebuilding the histogram.
  useEffect(() => {
    if (!histogram) return;
    setHistogram((prev) => {
      if (!prev) return prev;
      const index = new Map<string, { entityId: string; entityName: string; via: 'name' | 'alias' }>();
      for (const e of entities) {
        const entry = { entityId: e.entity_id, entityName: e.name, via: 'name' as const };
        const name = (e.name ?? '').trim();
        if (name) index.set(name.toLowerCase(), entry);
        for (const a of e.aliases ?? []) {
          const alias = String(a ?? '').trim();
          if (alias && !index.has(alias.toLowerCase())) index.set(alias.toLowerCase(), { ...entry, via: 'alias' });
        }
      }
      return {
        ...prev,
        entries: prev.entries.map((en) => ({
          ...en,
          matched: index.get(en.value.toLowerCase()) ?? null,
        })),
      };
    });
  }, [entities, histogram?.totalRows]);

  // Mirror the selected histogram value into the helper search while on
  useEffect(() => {
    if (mirrorSelectionToSearch) setHelperSearch(selectedValue ?? '');
  }, [selectedValue, mirrorSelectionToSearch]);

  const handleMirrorToggle = (on: boolean) => {
    setMirrorSelectionToSearch(on);
    if (!on) setHelperSearch('');
  };

  const toggleHelperExpand = useCallback((entityId: string) => {
    setHelperExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      return next;
    });
  }, []);

  const haystack = (e: Entity) =>
    [e.name, e.entity_id, e.type_name, ...(e.aliases ?? [])].join(' ').toLowerCase();
  const filteredHelperEntities = useMemo(() => {
    const q = helperSearch.trim().toLowerCase();
    const sorted = [...entities].sort((a, b) => a.name.localeCompare(b.name));
    if (!q) return sorted;
    return sorted.filter((e) => haystack(e).includes(q));
  }, [entities, helperSearch]);

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setResizing(true);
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
      const nextLeft = Math.max(MIN, Math.min(1 - MIN, widths.left + delta));
      pendingColumnWidths.current = { left: nextLeft, right: 1 - nextLeft };
      requestAnimationFrame(() => {
        if (pendingColumnWidths.current) setColumnWidths(pendingColumnWidths.current);
        pendingColumnWidths.current = null;
      });
    },
    [resizing]
  );

  const handleResizeEnd = useCallback(() => setResizing(false), []);
  const handleResizeReset = useCallback(() => setColumnWidths({ left: 0.6, right: 0.4 }), []);

  useEffect(() => {
    if (!resizing) return;
    window.addEventListener('mousemove', handleResizeMove);
    window.addEventListener('mouseup', handleResizeEnd);
    return () => {
      window.removeEventListener('mousemove', handleResizeMove);
      window.removeEventListener('mouseup', handleResizeEnd);
    };
  }, [resizing, handleResizeMove, handleResizeEnd]);

  const handleConfirmAddAlias = useCallback(async () => {
    const entity = aliasConfirmEntity;
    if (!entity || !selectedValue) return;
    if ((entity.aliases ?? []).some((a) => a.toLowerCase() === selectedValue.toLowerCase())) {
      toast.info(`"${selectedValue}" is already an alias of ${entity.name}`);
      setAliasConfirmEntity(null);
      return;
    }
    setAliasAdding(true);
    try {
      await entitiesApi.update(entity.id, {
        aliases: [...(entity.aliases ?? []), selectedValue],
      });
      toast.success(`Alias "${selectedValue}" added to ${entity.name}`);
      reloadEntities();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add alias');
    } finally {
      setAliasAdding(false);
      setAliasConfirmEntity(null);
    }
  }, [aliasConfirmEntity, selectedValue, reloadEntities]);

  const docName = (id: number) => histogram?.documents.find((d) => d.id === id)?.name ?? `#${id}`;

  // Value-column search + optional "No tags" exclusion. No-tags uses the
  // actual tag inner-texts found in the selected documents (via the shared
  // entity matcher), matched case-insensitively against histogram values.
  const visibleEntries = useMemo(() => {
    if (!histogram) return [];
    const q = valueSearch.trim().toLowerCase();
    let entries = histogram.entries;
    if (excludeTagPattern && tagValues) {
      entries = entries.filter((e) => !tagValues.has(e.value.toLowerCase()));
    }
    if (!q) return entries;
    return entries.filter((e) => e.value.toLowerCase().includes(q));
  }, [histogram, valueSearch, excludeTagPattern, tagValues]);

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
        <DialogContent className="!w-[85vw] !max-w-none h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-foreground-default">Entity Histogram</DialogTitle>
          </DialogHeader>

          <div
            ref={mainRowRef}
            className="flex-1 min-h-0 flex flex-row gap-0"
            style={{ cursor: resizing ? 'col-resize' : undefined, userSelect: resizing ? 'none' : undefined }}
          >
            {/* Left pane — histogram */}
            <div
              className="flex flex-col min-h-0 min-w-0 rounded-lg border border-border-default bg-surface-raised overflow-hidden"
              style={{ flex: columnWidths.left }}
            >
              <div className="px-3 py-2 border-b border-border-default bg-surface-card flex-shrink-0 flex items-center justify-between gap-3">
                <span className="text-[10px] text-foreground-faint shrink-0 uppercase tracking-wide">
                  {histogram
                    ? `${visibleEntries.length} of ${histogram.totalCandidates} values · ${histogram.totalRows} lines · ${histogram.documents.length} doc${histogram.documents.length !== 1 ? 's' : ''}${histogram.truncated ? ' · truncated' : ''}`
                    : 'Building histogram…'}
                </span>
              </div>
              {/* Value-column search — above the knobs, same as the trace-profile histogram */}
              <div className="px-2 py-1.5 border-b border-border-default bg-surface-card shrink-0">
                <div className="relative">
                  <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
                  <Input
                    value={valueSearch}
                    onChange={(e) => setValueSearch(e.target.value)}
                    placeholder="Search values…"
                    className="h-7 pl-7 pr-7 text-xs rounded-md bg-surface-card border border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
                  />
                  {valueSearch && (
                    <button
                      type="button"
                      onClick={() => setValueSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
              {/* Knob bar — Re-generate and No-tags ride the same row (trace-profile layout) */}
              <div className="flex flex-wrap items-end gap-2 px-2 py-2 border-b border-border-default bg-surface-card shrink-0">
                {(
                  [
                    ['minSupport', 'min rows a value must appear in'],
                    ['minSupportPct', 'extra floor: min rows = ceil(rows * this); 0 disables'],
                    ['constantRatio', 'values in >= this fraction of rows are treated as constants'],
                    ['maxEntries', 'max histogram entries returned'],
                    ['contextChars', 'show this many chars before and after each value in the context column'],
                    ['minTokenLength', 'drop tokens shorter than this'],
                  ] as Array<[keyof typeof HISTOGRAM_KNOB_DEFAULTS, string]>
                ).map(([key, title]) => (
                  <div key={key} className="flex flex-col gap-0.5">
                    <Label className="text-[9px] uppercase tracking-wider text-foreground-faint" title={title}>{key}</Label>
                    <Input className="h-6 w-20 text-xs px-1.5" value={knobs[key]} onChange={(e) => setKnob(key, e.target.value)} />
                  </div>
                ))}
                <div className="flex-1" />
                <label className="flex items-center gap-1.5 shrink-0 cursor-pointer select-none pb-0.5" title="Exclude histogram values that would match the active entity tag pattern (e.g. [[TYPE:id]])">
                  <span className="text-[10px] text-foreground-subtle">No tags</span>
                  <Switch
                    checked={excludeTagPattern}
                    onCheckedChange={setExcludeTagPattern}
                    size="sm"
                  />
                </label>
                <Button
                  onClick={() => loadHistogram(knobOptions())}
                  disabled={histogramLoading}
                  title="Re-generate the histogram from the selected documents with the current knobs"
                  className="h-6 px-2 text-xs bg-surface-card border border-border-default text-foreground-muted hover:bg-surface-hover flex items-center gap-1"
                >
                  {histogramLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Re-generate
                </Button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
                {histogramLoading && !histogram ? (
                  <div className="flex items-center justify-center h-full text-foreground-placeholder">
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    <span className="text-xs">Building histogram...</span>
                  </div>
                ) : !histogram || visibleEntries.length === 0 ? (
                  <p className="text-xs text-foreground-placeholder italic p-3 text-center">
                    {histogram && histogram.entries.length > 0 ? 'No values match the search/filter' : 'No repeating values found'}
                  </p>
                ) : (
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-surface-card">
                      <tr className="text-left text-[10px] uppercase tracking-wide text-foreground-faint border-b border-border-default">
                        <th className="px-2 py-1.5 font-medium">Value</th>
                        <th className="px-2 py-1.5 font-medium w-14 text-right">Count</th>
                        <th className="px-2 py-1.5 font-medium w-28">Docs</th>
                        <th className="px-2 py-1.5 font-medium">Context</th>
                        <th className="px-2 py-1.5 font-medium w-24">Matched</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleEntries.map((entry) => (
                        <tr
                          key={entry.value}
                          onClick={() => setSelectedValue(entry.value)}
                          className={cn(
                            'border-b border-border-subtle cursor-pointer hover:bg-surface-hover transition-colors',
                            selectedValue === entry.value && 'bg-surface-inset'
                          )}
                        >
                          <td className="px-2 py-1 font-mono text-foreground-default break-all max-w-0 truncate" title={entry.value}>{entry.value}</td>
                          <td className="px-2 py-1 text-right text-foreground-muted tabular-nums">{entry.count}</td>
                          <td className="px-2 py-1 text-[10px] text-foreground-subtle truncate" title={entry.documents.map(docName).join(', ')}>
                            {entry.documents.length} doc{entry.documents.length !== 1 ? 's' : ''}
                          </td>
                          <td className="px-2 py-1 font-mono text-[10px] text-foreground-subtle truncate max-w-0" title={entry.contexts[0]}>
                            <HighlightedContext context={entry.contexts[0] ?? ''} value={entry.value} />
                          </td>
                          <td className="px-2 py-1 text-[10px]">
                            {entry.matched ? (
                              <span className="text-badge-entity-fg font-medium truncate block" title={`${entry.matched.entityName} (${entry.matched.via})`}>
                                {entry.matched.entityName} · {entry.matched.via}
                              </span>
                            ) : (
                              <span className="text-foreground-placeholder italic">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            <ResizeHandle
              direction="vertical"
              onMouseDown={handleResizeStart}
              onDoubleClick={handleResizeReset}
              title="Drag to resize histogram / entities columns; double-click to reset"
            />

            {/* Right pane — entity/alias helper (same as entity detection modal) */}
            <div
              className="flex flex-col min-h-0 min-w-0 rounded-lg border border-border-default bg-surface-raised overflow-hidden"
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
              {/* Selected histogram value */}
              <div className="px-3 py-1.5 border-b border-border-default bg-surface-card flex-shrink-0 min-h-[2rem] flex items-center gap-2">
                {selectedValue ? (
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="text-[10px] text-foreground-faint shrink-0 uppercase tracking-wide">Selected</span>
                    <span className="text-xs text-foreground-default truncate font-mono" title={selectedValue}>
                      {selectedValue}
                    </span>
                  </div>
                ) : (
                  <span className="text-[10px] text-foreground-placeholder italic flex-1">
                    Click a histogram value to see it here
                  </span>
                )}
                <label className="flex items-center gap-1.5 shrink-0 cursor-pointer select-none" title="Mirror the selected value into the search box">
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
                    const typeLine = `${entity.type_name}:${entity.entity_id}`;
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
                            disabled={!selectedValue}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (selectedValue) setAliasConfirmEntity(entity);
                            }}
                            className="shrink-0 h-5 w-5 inline-flex items-center justify-center rounded text-foreground-subtle hover:text-foreground-default hover:bg-surface-panel disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                            title={selectedValue ? `Add "${selectedValue}" as alias of ${entity.name}` : 'Click a histogram value to add an alias'}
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
                                  className="flex items-center gap-2 px-2 py-1 rounded hover:bg-surface-card transition-colors"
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
              {/* Footer — add entity from the selected histogram value */}
              <div className="px-3 py-2 border-t border-border-default flex items-center justify-end gap-2 flex-shrink-0">
                <Button
                  onClick={() => setCreateEntityOpen(true)}
                  disabled={!selectedValue}
                  className="h-7 px-2.5 text-xs bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
                  title={selectedValue ? `Create entity named "${selectedValue}"` : 'Click a histogram value first'}
                >
                  Add Entity
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <CreateEntityDialog
        open={createEntityOpen}
        onOpenChange={setCreateEntityOpen}
        entityTypes={entityTypes}
        defaultName={selectedValue ?? undefined}
        onEntityCreated={reloadEntities}
      />
      <ConfirmDialog
        open={aliasConfirmEntity !== null}
        onOpenChange={(open) => { if (!open) setAliasConfirmEntity(null); }}
        title="Add alias"
        description={
          aliasConfirmEntity && selectedValue
            ? `Add "${selectedValue}" as an alias of ${aliasConfirmEntity.name} (${aliasConfirmEntity.type_name}:${aliasConfirmEntity.entity_id})?`
            : ''
        }
        confirmLabel={aliasAdding ? 'Adding…' : 'Add Alias'}
        onConfirm={handleConfirmAddAlias}
      />
    </>
  );
}

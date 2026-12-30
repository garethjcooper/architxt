'use client';

import { useState, useEffect, useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { tagsApi } from '@/lib/api/client';
import type { Tag, TaxonomyNode } from '@/lib/types';
import { toast } from 'sonner';
import { Globe, Search, X } from 'lucide-react';
import { taxonomyRootPill } from '@/lib/taxonomy-rules';

export interface ScopeBuilderObject {
  id: number;
  tags?: Array<{
    id: number;
    name: string;
    kind?: string | null;
    display_name?: string | null;
    parent_id?: number | null;
  }>;
}

export interface ScopeBuilderDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  /** Documents: taxonomy is set at upload and immutable — shown disabled. */
  taxonomyLocked?: boolean;
  objects: ScopeBuilderObject[];
  /** Persist per object: add/remove tag ids. */
  save: (id: number, tagsToAdd: number[], tagsToRemove: number[]) => Promise<unknown>;
  onSaved: () => void;
}

type PillState = 'common' | 'partial' | 'none';

interface PillItem {
  id: number;
  name: string;
  display_name?: string | null;
  kind?: string | null;
  originalState: PillState;
  currentState: PillState;
  docsWithTag: number;
  docsCount: number;
}

const labelOf = (t: { name: string; display_name?: string | null }) =>
  t.display_name || t.name.replace(/^ARCHITXT(-SCOPE)?-/, '');

export function ScopeBuilderDialog({
  isOpen,
  onClose,
  title = 'Scope',
  taxonomyLocked = false,
  objects,
  save,
  onSaved,
}: ScopeBuilderDialogProps) {
  const [tree, setTree] = useState<TaxonomyNode[]>([]);
  const [scopes, setScopes] = useState<Tag[]>([]);
  const [taxonomyPills, setTaxonomyPills] = useState<PillItem[]>([]);
  const [scopePills, setScopePills] = useState<PillItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const docsCount = objects.length;

  // Load taxonomy + scopes and build pill states from the objects' common tags.
  useEffect(() => {
    if (!isOpen || objects.length === 0) return;
    const load = async () => {
      try {
        setLoading(true);
        setSearchQuery('');
        const [tax, scp] = await Promise.all([tagsApi.listTaxonomy(), tagsApi.listScopes()]);
        setTree(tax);
        setScopes(scp);

        const objectTagIds = objects.map(
          (o) => new Set((o.tags || []).map((t) => t.id))
        );

        const stateFor = (id: number): PillState => {
          const withTag = objectTagIds.filter((ids) => ids.has(id)).length;
          if (withTag === docsCount) return 'common';
          if (withTag > 0) return 'partial';
          return 'none';
        };

        const taxItems: PillItem[] = [];
        for (const base of tax) {
          // Roots are not offered — models carry taxonomy children only
          // (same rule as documents); only children appear as pills.
          for (const c of base.children) {
            const cs = stateFor(c.id);
            taxItems.push({
              id: c.id, name: c.name, display_name: c.display_name,
              kind: c.kind, originalState: cs, currentState: cs,
              docsWithTag: objectTagIds.filter((ids) => ids.has(c.id)).length, docsCount,
            });
          }
        }
        setTaxonomyPills(taxItems);

        const scopeItems: PillItem[] = scp.map((s) => {
          const st = stateFor(s.id);
          return {
            id: s.id, name: s.name, display_name: s.display_name,
            kind: s.kind, originalState: st, currentState: st,
            docsWithTag: objectTagIds.filter((ids) => ids.has(s.id)).length, docsCount,
          };
        });
        setScopePills(scopeItems);
      } catch {
        toast.error('Failed to load taxonomy and scopes');
      } finally {
        setLoading(false);
      }
    };
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, objects.map((o) => o.id).join(',')]);

  // Scopes offered: all of them, whether taxonomy is locked (documents) or
  // not (models) — scope eligibility is per-child, not per-root.
  const offeredScopeIds = useMemo(() => new Set(scopes.map((s) => s.id)), [scopes]);

  const visibleScopePills = useMemo(
    () => scopePills.filter((p) => offeredScopeIds.has(p.id)),
    [scopePills, offeredScopeIds]
  );

  // Taxonomy pills (models only — documents are locked): children only, roots
  // are never offered (root tags are rejected server-side). Turning a child on
  // needs no counterpart pruning.
  // Root name owning a pill id (its parent root).
  const rootNameForPill = (id: number): string => {
    for (const base of tree) if (base.children.some((c) => c.id === id)) return base.name;
    return 'ARCHITXT-SCOPE';
  };

  /** Apply a taxonomy pill toggle (children only — no root/child pruning needed). */
  const applyTaxonomyToggle = (items: PillItem[], changedId: number, nextState: PillState): PillItem[] =>
    items.map((p) => (p.id === changedId ? { ...p, currentState: nextState } : p));

  const toggle = (list: PillItem[], setList: (l: PillItem[]) => void, id: number, isTaxonomy: boolean) => {
    const current = list.find((p) => p.id === id);
    if (!current) return;
    let next: PillState;
    if (current.currentState === 'none') {
      next = current.originalState === 'none' ? 'common' : current.originalState;
    } else if (current.currentState === 'common') {
      next = 'none';
    } else {
      next = 'common';
    }
    if (isTaxonomy && !taxonomyLocked) {
      setList(applyTaxonomyToggle(list, id, next));
    } else {
      setList(list.map((p) => (p.id === id ? { ...p, currentState: next } : p)));
    }
  };

  const removePill = (list: PillItem[], setList: (l: PillItem[]) => void, id: number, isTaxonomy = false) => {
    const current = list.find((p) => p.id === id);
    if (!current) return;
    let next: PillState;
    if (current.currentState === 'common') {
      next = current.originalState === 'common' ? 'none' : current.originalState;
    } else if (current.currentState === 'partial') {
      next = 'none';
    } else if (current.currentState === 'none' && current.originalState !== 'none') {
      next = current.originalState;
    } else {
      return;
    }
    if (isTaxonomy && !taxonomyLocked) {
      setList(applyTaxonomyToggle(list, id, next));
    } else {
      setList(list.map((p) => (p.id === id ? { ...p, currentState: next } : p)));
    }
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      const editable = taxonomyLocked ? scopePills : [...taxonomyPills, ...scopePills];
      const tagsToAdd: number[] = [];
      const tagsToRemove: number[] = [];
      for (const p of editable) {
        if (p.currentState === 'common' && p.originalState !== 'common') tagsToAdd.push(p.id);
        else if (p.currentState === 'none' && p.originalState !== 'none') tagsToRemove.push(p.id);
      }
      if (tagsToAdd.length === 0 && tagsToRemove.length === 0) {
        toast.info('No changes to save');
        onClose();
        return;
      }
      for (const o of objects) {
        await save(o.id, tagsToAdd, tagsToRemove);
      }
      toast.success(`Updated taxonomy/scope for ${objects.length} item(s)`);
      onSaved();
      onClose();
    } catch {
      toast.error('Failed to save taxonomy/scope');
    } finally {
      setSaving(false);
    }
  };

  const lockedTaxonomyTags = useMemo(() => {
    if (!taxonomyLocked) return [];
    const map = new Map<number, { id: number; name: string; display_name?: string | null }>();
    for (const o of objects)
      for (const t of o.tags || [])
        if (t.kind === 'taxonomy') map.set(t.id, t);
    return [...map.values()].sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
  }, [taxonomyLocked, objects]);

  const renderPill = (
    p: PillItem,
    list: PillItem[],
    setList: (l: PillItem[]) => void,
    isTaxonomy = false
  ) => {
    const isRemoved = p.originalState !== 'none' && p.currentState === 'none';
    const isAdded = p.originalState === 'none' && p.currentState === 'common';
    const isAddedPartial = p.originalState === 'partial' && p.currentState === 'common';

    // Root color: taxonomy pills take their root's color, scope pills the scope color.
    const rootName = isTaxonomy ? rootNameForPill(p.id) : 'ARCHITXT-SCOPE';
    const pillStyle = taxonomyRootPill(rootName);

    let label = labelOf(p);
    if (p.currentState === 'partial') {
      label = `${label} (${p.docsWithTag}/${p.docsCount})`;
    } else if (isAddedPartial) {
      label = `${label} (+${p.docsCount - p.docsWithTag})`;
    } else if (isAdded) {
      label = `${label} (+${p.docsCount})`;
    }

    return (
      <div
        key={p.id}
        onClick={() => {
          if (p.currentState === 'none' || p.currentState === 'partial') {
            toggle(list, setList, p.id, isTaxonomy);
          }
        }}
        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-xs transition-all ${
          p.currentState === 'common' ? '' : 'cursor-pointer'
        } ${
          isRemoved
            ? 'bg-badge-neutral-bg border-border-default text-foreground-subtle line-through hover:bg-surface-card'
            : p.currentState === 'common'
              ? 'border'
              : p.currentState === 'partial'
                ? 'bg-badge-neutral-bg border-badge-neutral-bd text-badge-neutral-fg hover:bg-badge-neutral-bg/70'
                : 'bg-surface-card border-border-default text-foreground-faint hover:bg-surface-hover hover:border-border-strong'
        }`}
        style={
          !isRemoved && p.currentState === 'common'
            ? pillStyle
            : undefined
        }
        title={p.name}
      >
        <span className={isRemoved ? 'line-through' : ''}>{label}</span>
        {p.currentState !== 'none' && !isRemoved && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              removePill(list, setList, p.id, isTaxonomy);
            }}
            className="ml-1 hover:opacity-70 transition-opacity"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>
    );
  };

  const groupPills = (items: PillItem[], list: PillItem[], setList: (l: PillItem[]) => void) => {
    const q = searchQuery.toLowerCase();
    const filtered = items.filter((p) => p.name.toLowerCase().includes(q) || (p.display_name || '').toLowerCase().includes(q));
    const byName = (a: PillItem, b: PillItem) => labelOf(a).localeCompare(labelOf(b));
    return {
      common: filtered.filter((p) => p.currentState === 'common').sort(byName),
      partial: filtered.filter((p) => p.currentState === 'partial').sort(byName),
      removed: filtered.filter((p) => p.currentState === 'none' && p.originalState !== 'none').sort(byName),
      available: filtered.filter((p) => p.currentState === 'none' && p.originalState === 'none').sort(byName),
      list,
      setList,
    };
  };

  const tax = groupPills(taxonomyLocked ? [] : taxonomyPills, taxonomyPills, setTaxonomyPills);
  const scp = groupPills(visibleScopePills, scopePills, setScopePills);

  const pillGroup = (
    heading: string,
    items: PillItem[],
    list: PillItem[],
    setList: (l: PillItem[]) => void,
    emptyText: string,
    isTaxonomy = false
  ) => (
    <div>
      <h3 className="text-sm font-medium text-foreground-muted mb-2">{heading}</h3>
      <div className="max-h-32 overflow-y-auto">
        {loading ? (
          <p className="text-xs text-foreground-subtle italic">Loading...</p>
        ) : items.length > 0 ? (
          <div className="flex flex-wrap gap-2">{items.map((p) => renderPill(p, list, setList, isTaxonomy))}</div>
        ) : (
          <p className="text-xs text-foreground-subtle italic">{emptyText}</p>
        )}
      </div>
    </div>
  );

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="!w-[50vw] !max-w-none max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <p className="text-sm text-foreground-faint mt-2">
            {objects.length} item(s) selected — toggle pills to set taxonomy and scope tags for all of them.
          </p>
        </DialogHeader>

        {/* Search Box */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-foreground-subtle pointer-events-none" />
          <input
            type="text"
            placeholder="Filter by name..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-3 py-2 rounded border border-border-strong bg-surface-card text-foreground-default placeholder-foreground-placeholder focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle transition-colors"
          />
        </div>

        <div className="space-y-6 overflow-y-auto flex-1">
          {/* Taxonomy */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium text-foreground-muted">Taxonomy</h3>
            {taxonomyLocked ? (
              lockedTaxonomyTags.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {lockedTaxonomyTags.map((t) => (
                    <div
                      key={t.id}
                      className="inline-flex items-center px-2 py-0.5 rounded-full border text-xs bg-badge-neutral-bg border-border-default text-foreground-subtle cursor-not-allowed opacity-70"
                      title={`${t.name} (fixed)`}
                    >
                      {labelOf(t)}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-foreground-subtle italic">No taxonomy set (immutable)</p>
              )
            ) : (
              <>
                {pillGroup('On All Items', tax.common, tax.list, tax.setList, 'No taxonomy on all items', true)}
                {pillGroup('On Some Items', tax.partial, tax.list, tax.setList, 'No taxonomy on some items', true)}
                {pillGroup('Marked for Removal', tax.removed, tax.list, tax.setList, 'No taxonomy marked for removal', true)}
                {pillGroup('Available to Add', tax.available, tax.list, tax.setList, 'All taxonomy assigned', true)}
              </>
            )}
          </div>

          {/* Scopes */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium text-foreground-muted flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5" /> Scopes
            </h3>
            {pillGroup('On All Items', scp.common, scp.list, scp.setList, 'No scopes on all items')}
            {pillGroup('On Some Items', scp.partial, scp.list, scp.setList, 'No scopes on some items')}
            {pillGroup('Marked for Removal', scp.removed, scp.list, scp.setList, 'No scopes marked for removal')}
            {pillGroup('Available to Add', scp.available, scp.list, scp.setList,
              taxonomyLocked ? 'No scopes available' : 'Scopes apply to CHANGE taxonomy only')}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-6 border-t border-border-default">
          <Button variant="ghost" onClick={onClose} className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card">
            Close
          </Button>
          <Button onClick={handleSave} disabled={saving || loading} className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default">
            {saving ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

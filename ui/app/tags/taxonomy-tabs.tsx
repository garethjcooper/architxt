'use client';

import { useState, useEffect, useMemo } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { Plus, Trash2, Loader2, RefreshCw, Tags, Search, X, Lock, Table as TableIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { tagsApi } from '@/lib/api/client';
import { useMultiSelect } from '@/hooks/useMultiSelect';
import { toast } from 'sonner';
import type { TaxonomyNode, Tag } from '@/lib/types';
import { taxonomyRootPill } from '@/lib/taxonomy-rules';

const TAXONOMY_PREFIX = 'ARCHITXT-';

interface TaxonomyRow {
  tag: Tag;
  parentName: string | null;
}

interface TaxonomyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parent: TaxonomyNode | null;
  editing: Tag | null;
  /** All taxonomy base types, for the Parent dropdown. */
  baseTypes: TaxonomyNode[];
  onSaved: () => void;
}

function TaxonomyDialog({ open, onOpenChange, parent, editing, baseTypes, onSaved }: TaxonomyDialogProps) {
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState<string>('');
  const [sourceType, setSourceType] = useState<string>('document');
  const [saving, setSaving] = useState(false);

  const isSystem = editing?.generated_by === 'system';
  const isBaseType = editing ? editing.parent_id == null : !parent;

  useEffect(() => {
    if (open) {
      setName(editing?.name ?? '');
      setDisplayName(editing?.display_name ?? '');
      setDescription(editing?.description ?? '');
      setParentId(editing ? String(editing.parent_id ?? parent?.id ?? '') : String(parent?.id ?? ''));
      setSourceType(editing?.source_type ?? 'document');
    }
  }, [open, editing, parent]);

  const trimmedName = name.trim();
  const validName = trimmedName.startsWith(TAXONOMY_PREFIX);
  const validParent = isBaseType || (parentId !== '' && baseTypes.some((b) => String(b.id) === parentId));
  const validSourceType = isBaseType || ['document', 'trace', 'repository'].includes(sourceType);
  const hasChanges = !editing
    ? trimmedName.length > 0 && validName && validParent && validSourceType
    : !isSystem &&
      !isBaseType &&
      (trimmedName !== (editing.name ?? '') ||
        (displayName ?? '') !== (editing.display_name ?? '') ||
        (description ?? '') !== (editing.description ?? ''));

  const handleSave = async () => {
    if (!trimmedName || !validName || !validParent) return;
    if (!editing && !validSourceType) return;
    if (editing && (isSystem || !validParent)) return;
    setSaving(true);
    try {
      if (editing) {
        // Parent is fixed at create time — update never carries parent_id.
        await tagsApi.update(editing.id, {
          name: trimmedName,
          display_name: displayName.trim() || null,
          description: description.trim() || null,
        });
        toast.success('Taxonomy tag updated');
      } else {
        await tagsApi.createTaxonomyChild(Number(parentId), {
          name: trimmedName,
          display_name: displayName.trim() || undefined,
          description: description.trim() || undefined,
          source_type: isBaseType ? null : sourceType || 'document',
        });
        toast.success('Taxonomy tag created');
      }
      onOpenChange(false);
      onSaved();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save taxonomy tag');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold text-foreground-default flex items-center gap-2">
            {editing ? 'Taxonomy Tag Details' : 'Add Taxonomy Tag'}
            {isSystem && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-badge-caution-bg border border-badge-caution-bd text-badge-caution-fg text-[10px] uppercase font-medium">
                <Lock className="h-3 w-3" />
                System — Read Only
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Editable Fields */}
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="tax-name" className="text-xs uppercase text-foreground-subtle font-medium">
                Name *
              </Label>
              <Input
                id="tax-name"
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder={`${TAXONOMY_PREFIX}MY-TYPE`}
                disabled={isSystem}
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-60 disabled:cursor-not-allowed"
              />
              <p className="text-[10px] text-foreground-faint">Must start with {TAXONOMY_PREFIX}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tax-parent" className="text-xs uppercase text-foreground-subtle font-medium">
                Parent *
              </Label>
              <select
                id="tax-parent"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                disabled={isSystem || isBaseType || !!editing}
                className="w-full h-10 rounded-lg border border-border-strong bg-transparent px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="" disabled>Select a parent taxonomy type</option>
                {baseTypes.map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.display_name ? `${b.display_name} (${b.name})` : b.name}
                  </option>
                ))}
              </select>
              {isBaseType && (
                <p className="text-[10px] text-foreground-faint">Base taxonomy types have no parent.</p>
              )}
              {editing && !isBaseType && (
                <p className="text-[10px] text-foreground-faint">Parent is fixed at creation and cannot be changed.</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="tax-display" className="text-xs uppercase text-foreground-subtle font-medium">
                Display Name
              </Label>
              <Input
                id="tax-display"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="My Type"
                disabled={isSystem}
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tax-source-type" className="text-xs uppercase text-foreground-subtle font-medium">
                Document Type
              </Label>
              <select
                id="tax-source-type"
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value)}
                disabled={isSystem || isBaseType || !!editing}
                className="w-full h-10 rounded-lg border border-border-strong bg-transparent px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="document">Document</option>
                <option value="trace">Trace</option>
                <option value="repository">Repository</option>
              </select>
              {isBaseType ? (
                <p className="text-[10px] text-foreground-faint">Base taxonomy types have no document type.</p>
              ) : (
                <p className="text-[10px] text-foreground-faint">
                  Drives upload behavior and the extract pipeline for documents tagged with this type. Fixed at creation like Parent.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="tax-desc" className="text-xs uppercase text-foreground-subtle font-medium">
                Description
              </Label>
              <Textarea
                id="tax-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                disabled={isSystem}
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>
          </div>

          {/* Read-only Metadata */}
          {editing && (
            <div className="grid grid-cols-2 gap-4 pt-2 border-t border-border-default">
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Tag ID</p>
                <p className="text-sm text-foreground-default font-mono">{editing.id}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Generated By</p>
                <p className="text-sm text-foreground-default font-mono">{editing.generated_by}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Documents</p>
                <p className="text-sm text-foreground-default font-mono">
                  {editing.usage_count ? `${editing.usage_count} document${editing.usage_count !== 1 ? 's' : ''}` : 'None'}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Parent</p>
                <p className="text-sm text-foreground-default font-mono">
                  {editing.parent_name ?? (parent?.name ?? 'None')}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Created</p>
                <p className="text-sm text-foreground-faint">
                  {formatDistanceToNow(new Date(editing.created_at), { addSuffix: true })}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Updated</p>
                <p className="text-sm text-foreground-faint">
                  {formatDistanceToNow(new Date(editing.updated_at), { addSuffix: true })}
                </p>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
            <Button
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={saving}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
            >
              Close
            </Button>
            <Button
              onClick={handleSave}
              disabled={!hasChanges || saving}
              className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface TaxonomyTabProps {
  nodes: TaxonomyNode[];
  loading: boolean;
  onRefresh: () => void;
}

export function TaxonomyTab({ nodes, loading, onRefresh }: TaxonomyTabProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [createParent, setCreateParent] = useState<TaxonomyNode | null>(null);
  const [editing, setEditing] = useState<Tag | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deletingIds, setDeletingIds] = useState<number[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [search, setSearch] = useState('');
  const [freeze, setFreeze] = useState(false);

  // Flatten the tree into rows: one row per base type, then one per child.
  const rows = useMemo<TaxonomyRow[]>(() => {
    const out: TaxonomyRow[] = [];
    for (const base of nodes) {
      out.push({ tag: base, parentName: null });
      for (const child of base.children) {
        out.push({ tag: child, parentName: base.name });
      }
    }
    return out;
  }, [nodes]);

  // Search-filtered rows (name, display name, description, parent).
  const filteredRows = useMemo(() => {
    if (!search.trim()) return rows;
    const q = search.toLowerCase();
    return rows.filter(
      (r) =>
        r.tag.name.toLowerCase().includes(q) ||
        (r.tag.display_name ?? '').toLowerCase().includes(q) ||
        (r.tag.description ?? '').toLowerCase().includes(q) ||
        (r.parentName ?? '').toLowerCase().includes(q)
    );
  }, [rows, search]);

  // System rows are read-only: keep them out of the selectable set.
  const selectableRows = useMemo(
    () => filteredRows.filter((r) => r.tag.generated_by !== 'system'),
    [filteredRows]
  );

  const { selected, toggleSelection, toggleAll, clearSelection, isAllSelected } = useMultiSelect(selectableRows.map((r) => r.tag));

  const openCreate = (base: TaxonomyNode) => {
    setEditing(null);
    setCreateParent(base);
    setDialogOpen(true);
  };

  const openEdit = (tag: Tag) => {
    setCreateParent(null);
    setEditing(tag);
    setDialogOpen(true);
  };

  const handleRowClick = (row: TaxonomyRow, e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[role="checkbox"]')) return;
    openEdit(row.tag);
  };

  const openDeleteConfirm = () => {
    const deletable = Array.from(selected).filter((id) => {
      const row = rows.find((r) => r.tag.id === id);
      return row?.tag.generated_by !== 'system';
    });
    if (deletable.length === 0) return;
    setDeletingIds(deletable);
    setConfirmOpen(true);
  };

  const handleDeleteConfirmed = async () => {
    const ids = deletingIds;
    setDeletingIds([]);
    setConfirmOpen(false);
    setDeleting(true);
    try {
      await Promise.all(ids.map((id) => tagsApi.delete(id)));
      toast.success(`${ids.length} taxonomy tag${ids.length !== 1 ? 's' : ''} deleted`);
      clearSelection();
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete');
      onRefresh();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-2 mb-2">
        {/* Search */}
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, display name, parent…"
            className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="flex-1" />
        <div className="w-px h-5 bg-surface-panel mx-1" />
        <Button onClick={onRefresh} disabled={loading} title="Refresh" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
        <Button
          onClick={openDeleteConfirm}
          disabled={selected.size === 0 || deleting}
          className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          title="Delete"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
        <Button
          onClick={() => nodes.length > 0 && openCreate(nodes[0])}
          disabled={nodes.length === 0}
          className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors disabled:opacity-50"
          title="Add"
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>

      <div className="rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0 overflow-hidden">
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
              {filteredRows.length} ({selected.size})
            </span>
          </div>
        </div>
        <div className="flex-1 overflow-auto">
          <table className="w-full caption-bottom text-sm">
            <thead>
              <tr className="border-b border-border-default">
                <th className={["w-12 py-2 px-4 text-left", !freeze && "sticky top-0 left-0 z-30 bg-surface-card border-r border-border-subtle"].filter(Boolean).join(" ")}>
                  <Checkbox checked={isAllSelected} onCheckedChange={toggleAll} />
                </th>
                <th className={["w-16 text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>ID</th>
                <th className={["w-48 text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Name</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Display Name</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Description</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Parent</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Document Type</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Generated By</th>
              </tr>
            </thead>
            <tbody>
              {loading && filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-8 text-foreground-faint">Loading taxonomy…</td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-8 text-foreground-faint">
                    <div className="flex flex-col items-center gap-2">
                      <Tags className="h-8 w-8 opacity-50" />
                      <p>No taxonomy types.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr
                    key={row.tag.id}
                    className={`border-b border-border-subtle transition-colors cursor-pointer ${
                      selected.has(row.tag.id) ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                    }`}
                    onClick={(e) => handleRowClick(row, e)}
                  >
                    <td className={["py-1.5 px-4", freeze && "sticky left-0 z-10 border-r border-border-subtle", selected.has(row.tag.id) ? "bg-accent-primary-bg" : "bg-surface-card"].filter(Boolean).join(" ")} onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(row.tag.id)}
                        disabled={row.tag.generated_by === 'system'}
                        onCheckedChange={() => toggleSelection(row.tag.id)}
                      />
                    </td>
                    <td className="py-1.5 px-4 text-xs text-foreground-subtle font-mono">{row.tag.id}</td>
                    <td className="py-1.5 px-4 text-xs">
                      {row.tag.name ? (
                        <span
                          className="inline-flex truncate max-w-[200px] px-2 py-0.5 rounded-full text-[10px] border"
                          style={taxonomyRootPill(row.parentName ?? row.tag.name)}
                        >
                          {row.tag.name}
                        </span>
                      ) : (
                        <span className="text-foreground-placeholder text-xs">-</span>
                      )}
                    </td>
                    <td className="py-1.5 px-4 text-xs text-foreground-subtle">{row.tag.display_name || '-'}</td>
                    <td className="py-1.5 px-4 text-xs text-foreground-faint max-w-[240px] truncate" title={row.tag.description ?? ''}>{row.tag.description || '-'}</td>
                    <td className="py-1.5 px-4 text-xs text-foreground-subtle font-mono">{row.parentName ?? '-'}</td>
                    <td className="py-1.5 px-4 text-xs text-foreground-subtle">
                      {row.tag.parent_id == null ? '-' : (row.tag.source_type ?? 'document')}
                    </td>
                    <td className="py-1.5 px-4 text-xs text-foreground-faint">{row.tag.generated_by}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <TaxonomyDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        parent={createParent}
        editing={editing}
        baseTypes={nodes}
        onSaved={onRefresh}
      />

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Delete Selected Taxonomy Tags"
        description={`Are you sure you want to delete ${deletingIds.length} taxonomy tag${deletingIds.length !== 1 ? 's' : ''}? This removes them from any tagged items. This action cannot be undone.`}
        onConfirm={handleDeleteConfirmed}
        variant="destructive"
      />
    </div>
  );
}

const SCOPE_PREFIX = 'ARCHITXT-SCOPE-';

interface ScopeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: Tag | null;
  onSaved: () => void;
}

function ScopeDialog({ open, onOpenChange, editing, onSaved }: ScopeDialogProps) {
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const isSystem = editing?.generated_by === 'system';

  useEffect(() => {
    if (open) {
      setName(editing?.name ?? '');
      setDisplayName(editing?.display_name ?? '');
      setDescription(editing?.description ?? '');
    }
  }, [open, editing]);

  const trimmedName = name.trim();
  const validName = trimmedName.startsWith(SCOPE_PREFIX);
  const hasChanges = !editing
    ? trimmedName.length > 0 && validName
    : !isSystem &&
      (trimmedName !== (editing.name ?? '') ||
        (displayName ?? '') !== (editing.display_name ?? '') ||
        (description ?? '') !== (editing.description ?? ''));

  const handleSave = async () => {
    if (!trimmedName || !validName || (editing && isSystem)) return;
    setSaving(true);
    try {
      if (editing) {
        await tagsApi.update(editing.id, {
          name: trimmedName,
          display_name: displayName.trim() || null,
          description: description.trim() || null,
        });
        toast.success('Scope updated');
      } else {
        await tagsApi.createScope({
          name: trimmedName,
          display_name: displayName.trim() || undefined,
          description: description.trim() || undefined,
        });
        toast.success('Scope created');
      }
      onOpenChange(false);
      onSaved();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save scope');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold text-foreground-default flex items-center gap-2">
            {editing ? 'Scope Details' : 'Add Scope'}
            {isSystem && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-badge-caution-bg border border-badge-caution-bd text-badge-caution-fg text-[10px] uppercase font-medium">
                <Lock className="h-3 w-3" />
                System — Read Only
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Editable Fields */}
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="scope-name" className="text-xs uppercase text-foreground-subtle font-medium">
                Name *
              </Label>
              <Input
                id="scope-name"
                value={name}
                onChange={(e) => setName(e.target.value.toUpperCase())}
                placeholder={`${SCOPE_PREFIX}TEAM-A`}
                disabled={isSystem}
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-60 disabled:cursor-not-allowed"
              />
              <p className="text-[10px] text-foreground-faint">Must start with {SCOPE_PREFIX}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="scope-display" className="text-xs uppercase text-foreground-subtle font-medium">
                Display Name
              </Label>
              <Input
                id="scope-display"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Team A"
                disabled={isSystem}
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="scope-desc" className="text-xs uppercase text-foreground-subtle font-medium">
                Description
              </Label>
              <Textarea
                id="scope-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                disabled={isSystem}
                className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>
          </div>

          {/* Read-only Metadata */}
          {editing && (
            <div className="grid grid-cols-2 gap-4 pt-2 border-t border-border-default">
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Tag ID</p>
                <p className="text-sm text-foreground-default font-mono">{editing.id}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Generated By</p>
                <p className="text-sm text-foreground-default font-mono">{editing.generated_by}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Documents</p>
                <p className="text-sm text-foreground-default font-mono">
                  {editing.usage_count ? `${editing.usage_count} document${editing.usage_count !== 1 ? 's' : ''}` : 'None'}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Created</p>
                <p className="text-sm text-foreground-faint">
                  {formatDistanceToNow(new Date(editing.created_at), { addSuffix: true })}
                </p>
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Updated</p>
                <p className="text-sm text-foreground-faint">
                  {formatDistanceToNow(new Date(editing.updated_at), { addSuffix: true })}
                </p>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
            <Button
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={saving}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
            >
              Close
            </Button>
            <Button
              onClick={handleSave}
              disabled={!hasChanges || saving}
              className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ScopesTabProps {
  scopes: Tag[];
  loading: boolean;
  onRefresh: () => void;
}

export function ScopesTab({ scopes, loading, onRefresh }: ScopesTabProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Tag | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deletingIds, setDeletingIds] = useState<number[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [search, setSearch] = useState('');
  const [freeze, setFreeze] = useState(false);

  // Search-filtered scopes (name, display name, description).
  const filteredScopes = useMemo(() => {
    if (!search.trim()) return scopes;
    const q = search.toLowerCase();
    return scopes.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.display_name ?? '').toLowerCase().includes(q) ||
        (s.description ?? '').toLowerCase().includes(q)
    );
  }, [scopes, search]);

  // System rows are read-only: keep them out of the selectable set.
  const selectableScopes = useMemo(
    () => filteredScopes.filter((s) => s.generated_by !== 'system'),
    [filteredScopes]
  );

  const { selected, toggleSelection, toggleAll, clearSelection, isAllSelected } = useMultiSelect(selectableScopes);

  const openCreate = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (scope: Tag) => { setEditing(scope); setDialogOpen(true); };

  const handleRowClick = (scope: Tag, e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[role="checkbox"]')) return;
    openEdit(scope);
  };

  const openDeleteConfirm = () => {
    const deletable = Array.from(selected).filter((id) => {
      const scope = scopes.find((s) => s.id === id);
      return scope?.generated_by !== 'system';
    });
    if (deletable.length === 0) return;
    setDeletingIds(deletable);
    setConfirmOpen(true);
  };

  const handleDeleteConfirmed = async () => {
    const ids = deletingIds;
    setDeletingIds([]);
    setConfirmOpen(false);
    setDeleting(true);
    try {
      await Promise.all(ids.map((id) => tagsApi.delete(id)));
      toast.success(`${ids.length} scope${ids.length !== 1 ? 's' : ''} deleted`);
      clearSelection();
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete scope (system scopes cannot be deleted)');
      onRefresh();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-2 mb-2">
        {/* Search */}
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, display name…"
            className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="flex-1" />
        <div className="w-px h-5 bg-surface-panel mx-1" />
        <Button onClick={onRefresh} disabled={loading} title="Refresh" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
        <Button
          onClick={openDeleteConfirm}
          disabled={selected.size === 0 || deleting}
          className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          title="Delete"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
        <Button
          onClick={openCreate}
          className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"
          title="Add"
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>

      <div className="rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0 overflow-hidden">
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
              {filteredScopes.length} ({selected.size})
            </span>
          </div>
        </div>
        <div className="flex-1 overflow-auto">
          <table className="w-full caption-bottom text-sm">
            <thead>
              <tr className="border-b border-border-default">
                <th className={["w-12 py-2 px-4 text-left", !freeze && "sticky top-0 left-0 z-30 bg-surface-card border-r border-border-subtle"].filter(Boolean).join(" ")}>
                  <Checkbox checked={isAllSelected} onCheckedChange={toggleAll} />
                </th>
                <th className={["w-16 text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>ID</th>
                <th className={["w-48 text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Name</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Display Name</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Description</th>
                <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Generated By</th>
              </tr>
            </thead>
            <tbody>
              {loading && filteredScopes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-8 text-foreground-faint">Loading scopes…</td>
                </tr>
              ) : filteredScopes.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-8 text-foreground-faint">
                    <div className="flex flex-col items-center gap-2">
                      <Tags className="h-8 w-8 opacity-50" />
                      <p>No scopes found.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredScopes.map((scope) => (
                  <tr
                    key={scope.id}
                    className={`border-b border-border-subtle transition-colors cursor-pointer ${
                      selected.has(scope.id) ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                    }`}
                    onClick={(e) => handleRowClick(scope, e)}
                  >
                    <td className={["py-1.5 px-4", freeze && "sticky left-0 z-10 border-r border-border-subtle", selected.has(scope.id) ? "bg-accent-primary-bg" : "bg-surface-card"].filter(Boolean).join(" ")} onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(scope.id)}
                        disabled={scope.generated_by === 'system'}
                        onCheckedChange={() => toggleSelection(scope.id)}
                      />
                    </td>
                    <td className="py-1.5 px-4 text-xs text-foreground-subtle font-mono">{scope.id}</td>
                    <td className="py-1.5 px-4 text-xs">
                      {scope.name ? (
                        <span
                          className="inline-flex truncate max-w-[200px] px-2 py-0.5 rounded-full text-[10px] border"
                          style={taxonomyRootPill('ARCHITXT-SCOPE')}
                        >
                          {scope.name}
                        </span>
                      ) : (
                        <span className="text-foreground-placeholder text-xs">-</span>
                      )}
                    </td>
                    <td className="py-1.5 px-4 text-xs text-foreground-subtle">{scope.display_name || '-'}</td>
                    <td className="py-1.5 px-4 text-xs text-foreground-faint max-w-[240px] truncate" title={scope.description ?? ''}>{scope.description || '-'}</td>
                    <td className="py-1.5 px-4 text-xs text-foreground-faint">{scope.generated_by}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ScopeDialog open={dialogOpen} onOpenChange={setDialogOpen} editing={editing} onSaved={onRefresh} />

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Delete Selected Scopes"
        description={`Are you sure you want to delete ${deletingIds.length} scope${deletingIds.length !== 1 ? 's' : ''}? This removes them from any tagged items. This action cannot be undone.`}
        onConfirm={handleDeleteConfirmed}
        variant="destructive"
      />
    </div>
  );
}

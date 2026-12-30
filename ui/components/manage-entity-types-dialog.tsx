'use client';

import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Loader2, Plus, Trash2, Pencil, X, Layers } from 'lucide-react';
import { entityTypesApi, entitiesApi, typeRelationsApi, edgeTypesApi } from '@/lib/api/client';
import type { EntityType, EntityTypeRelation, EdgeType, C4Element, ArchiMateElement, LikeC4Shape } from '@/lib/types';
import { toast } from 'sonner';
import { createLogger } from '@/lib/logger';
import { CaseMatchToggle } from './case-match-toggle';
import { EntityTypeIdSeparatorSelect } from './entity-type-id-separator-select';
import { C4ElementSelect, ArchiMateElementSelect, LikeC4ShapeSelect, ArchitectureElementSelect } from './architecture-element-select';

const logger = createLogger('ManageEntityTypesDialog');

const WORD_BOUNDARY_LABELS: Record<'boundaries' | 'no-boundaries', string> = {
  boundaries: '\u2202',
  'no-boundaries': '\u221e',
};

const MIN_DIGITS = 1;
const MAX_DIGITS = 10;
const DEFAULT_DIGITS = 3;

/** Relations row with add/delete controls, shown in the edit row of a type. */
function RelationsCell({
  typeId, relations, types, edgeTypes, onChanged,
}: {
  typeId: number;
  relations: EntityTypeRelation[];
  types: EntityType[];
  edgeTypes: EdgeType[];
  onChanged: () => void;
}) {
  const mine = relations.filter((r) => r.from_type_id === typeId || r.to_type_id === typeId);
  const [adding, setAdding] = useState(false);
  const [fromId, setFromId] = useState<number | ''>('');
  const [toId, setToId] = useState<number | ''>(typeId);
  const [edgeId, setEdgeId] = useState<number | ''>('');
  const [required, setRequired] = useState(false);

  const handleAdd = async () => {
    if (fromId === '' || toId === '' || edgeId === '') {
      toast.error('From type, to type and edge type are required');
      return;
    }
    try {
      await typeRelationsApi.create({
        from_type_id: Number(fromId),
        to_type_id: Number(toId),
        edge_type_id: Number(edgeId),
        cardinality: 'many',
        required,
      });
      toast.success('Relation added');
      setAdding(false);
      setFromId(''); setEdgeId(''); setRequired(false);
      onChanged();
    } catch (err: any) {
      toast.error(err.message || 'Failed to add relation');
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await typeRelationsApi.delete(id);
      toast.success('Relation removed');
      onChanged();
    } catch (err: any) {
      toast.error(err.message || 'Failed to remove relation');
    }
  };

  return (
    <div className="space-y-1">
      {mine.length === 0 && !adding && <span className="text-foreground-placeholder">-</span>}
      {mine.map((r) => (
        <span key={r.id} className="inline-flex items-center gap-1 mr-2 mb-0.5 px-1.5 py-0.5 rounded bg-surface-card border border-border-subtle text-[10px] font-mono">
          {`${r.from_type_name ?? r.from_type_id} -[${r.edge_type_name ?? r.edge_type_id}]-> ${r.to_type_name ?? r.to_type_id}`}
          {r.required && <span className="text-accent-secondary-fg" title="required">*</span>}
          <button type="button" onClick={() => handleDelete(r.id)} className="text-foreground-subtle hover:text-destructive-fg" title="Remove relation">
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      {adding ? (
        <div className="flex flex-wrap items-center gap-1 mt-1">
          <select value={fromId} onChange={(e) => setFromId(Number(e.target.value) || '')} className="h-6 rounded border border-border-default bg-surface-card px-1 text-[10px] text-foreground-muted outline-none">
            <option value="">from…</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.type_name}</option>)}
          </select>
          <select value={edgeId} onChange={(e) => setEdgeId(Number(e.target.value) || '')} className="h-6 rounded border border-border-default bg-surface-card px-1 text-[10px] text-foreground-muted outline-none">
            <option value="">edge…</option>
            {edgeTypes.map((et) => <option key={et.id} value={et.id}>{et.type_name}</option>)}
          </select>
          <select value={toId} onChange={(e) => setToId(Number(e.target.value) || '')} className="h-6 rounded border border-border-default bg-surface-card px-1 text-[10px] text-foreground-muted outline-none">
            <option value="">to…</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.type_name}</option>)}
          </select>
          <label className="flex items-center gap-0.5 text-[10px] text-foreground-subtle">
            <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} className="h-3 w-3" />
            req
          </label>
          <button type="button" onClick={handleAdd} className="h-6 px-1.5 rounded bg-accent-primary-solid text-foreground-default text-[10px]">Add</button>
          <button type="button" onClick={() => setAdding(false)} className="h-6 px-1.5 rounded border border-border-default text-foreground-subtle text-[10px]">✕</button>
        </div>
      ) : (
        <button type="button" onClick={() => { setAdding(true); setToId(typeId); }} className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] text-accent-secondary-fg hover:text-accent-primary-fg" title="Add relation">
          <Plus className="h-3 w-3" /> relation
        </button>
      )}
    </div>
  );
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTypesChanged?: () => void;
}

export function ManageEntityTypesDialog({ open, onOpenChange, onTypesChanged }: Props) {
  const [types, setTypes] = useState<EntityType[]>([]);
  const [relations, setRelations] = useState<EntityTypeRelation[]>([]);
  const [edgeTypes, setEdgeTypes] = useState<EdgeType[]>([]);
  const [loading, setLoading] = useState(false);
  const [entityCounts, setEntityCounts] = useState<Record<number, number>>({});

  // Add form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [addTypeName, setAddTypeName] = useState('');
  const [addDescription, setAddDescription] = useState('');
  const [addCaseSensitive, setAddCaseSensitive] = useState(false);
  const [addWordBoundaries, setAddWordBoundaries] = useState(true);
  const [addUsesPattern, setAddUsesPattern] = useState(false);
  const [addIdFormatPrefix, setAddIdFormatPrefix] = useState('');
  const [addMinIdDigits, setAddMinIdDigits] = useState(String(DEFAULT_DIGITS));
  const [addIdSeparator, setAddIdSeparator] = useState<'none' | '-'>('none');
  const [addC4Element, setAddC4Element] = useState<C4Element | null>(null);
  const [addArchimateElement, setAddArchimateElement] = useState<ArchiMateElement | null>(null);
  const [addLikec4Shape, setAddLikec4Shape] = useState<LikeC4Shape | null>(null);
  const [adding, setAdding] = useState(false);

  // Edit state: id -> field values
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTypeName, setEditTypeName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCaseSensitive, setEditCaseSensitive] = useState(false);
  const [editWordBoundaries, setEditWordBoundaries] = useState(true);
  const [editUsesPattern, setEditUsesPattern] = useState(false);
  const [editIdFormatPrefix, setEditIdFormatPrefix] = useState('');
  const [editMinIdDigits, setEditMinIdDigits] = useState(String(DEFAULT_DIGITS));
  const [editIdSeparator, setEditIdSeparator] = useState<'none' | '-'>('none');
  const [editC4Element, setEditC4Element] = useState<C4Element | null>(null);
  const [editArchimateElement, setEditArchimateElement] = useState<ArchiMateElement | null>(null);
  const [editLikec4Shape, setEditLikec4Shape] = useState<LikeC4Shape | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete state
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchTypes = async () => {
    setLoading(true);
    try {
      const [typeData, entityData, relationData, edgeData] = await Promise.all([
        entityTypesApi.list(),
        entitiesApi.list().catch(() => [] as EntityType[]),
        typeRelationsApi.list().catch(() => [] as EntityTypeRelation[]),
        edgeTypesApi.list().catch(() => [] as EdgeType[]),
      ]);
      setTypes(typeData);
      setRelations(relationData);
      setEdgeTypes(edgeData);

      // Count entities per type
      const counts: Record<number, number> = {};
      for (const ent of entityData as any[]) {
        counts[ent.type_id] = (counts[ent.type_id] || 0) + 1;
      }
      setEntityCounts(counts);
    } catch (err: any) {
      logger.error('Failed to fetch types', { error: err });
      toast.error(err.message || 'Failed to load entity types');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      fetchTypes();
    }
  }, [open]);

  const resetAddForm = () => {
    setAddTypeName('');
    setAddDescription('');
    setAddCaseSensitive(false);
    setAddWordBoundaries(true);
    setAddUsesPattern(false);
    setAddIdFormatPrefix('');
    setAddMinIdDigits(String(DEFAULT_DIGITS));
    setAddIdSeparator('none');
    setAddC4Element(null);
    setAddArchimateElement(null);
    setAddLikec4Shape(null);
    setShowAddForm(false);
  };

  const handlePrefixChange = (setter: (v: string) => void) => (value: string) => {
    setter(value.replace(/[^a-zA-Z0-9]/g, ''));
  };

  const handleDigitsChange = (setter: (v: string) => void) => (value: string) => {
    if (value === '') {
      setter('');
      return;
    }
    const num = Number(value);
    if (Number.isNaN(num)) return;
    setter(String(Math.max(MIN_DIGITS, Math.min(MAX_DIGITS, num))));
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = addTypeName.trim();
    if (!name) {
      toast.error('Type name is required');
      return;
    }

    if (addUsesPattern) {
      const prefix = addIdFormatPrefix.trim();
      if (!prefix) {
        toast.error('Id Format Prefix is required when Entity Id Pattern is enabled');
        return;
      }
      const digits = Number(addMinIdDigits || DEFAULT_DIGITS);
      if (!Number.isInteger(digits) || digits < MIN_DIGITS || digits > MAX_DIGITS) {
        toast.error(`Minimum Number Of Id Digits must be between ${MIN_DIGITS} and ${MAX_DIGITS}`);
        return;
      }
    }

    setAdding(true);
    try {
      await entityTypesApi.create({
        type_name: name,
        description: addDescription.trim() || undefined,
        case_match: addCaseSensitive ? 'sensitive' : 'insensitive',
        word_boundary_match: addWordBoundaries ? 'boundaries' : 'no-boundaries',
        uses_entity_id_pattern: addUsesPattern,
        id_format_prefix: addUsesPattern ? addIdFormatPrefix.trim() || undefined : undefined,
        min_id_digits: addUsesPattern ? Number(addMinIdDigits || DEFAULT_DIGITS) : undefined,
        id_separator: addUsesPattern ? addIdSeparator : undefined,
        c4_element: addC4Element || undefined,
        archimate_element: addArchimateElement || undefined,
        likec4_shape: addLikec4Shape || undefined,
      });
      toast.success('Entity type created');
      resetAddForm();
      await fetchTypes();
      onTypesChanged?.();
    } catch (err: any) {
      toast.error(err.message || 'Failed to create type');
    } finally {
      setAdding(false);
    }
  };

  const startEdit = (t: EntityType) => {
    setEditingId(t.id);
    setEditTypeName(t.type_name || '');
    setEditDescription(t.description || '');
    setEditCaseSensitive(t.case_match === 'sensitive');
    setEditWordBoundaries((t.word_boundary_match ?? 'boundaries') === 'boundaries');
    setEditUsesPattern(t.uses_entity_id_pattern ?? false);
    setEditIdFormatPrefix(t.id_format_prefix || '');
    setEditMinIdDigits(String(t.min_id_digits ?? DEFAULT_DIGITS));
    setEditIdSeparator(t.id_separator ?? 'none');
    setEditC4Element(t.c4_element);
    setEditArchimateElement(t.archimate_element);
    setEditLikec4Shape(t.likec4_shape);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditTypeName('');
    setEditDescription('');
    setEditCaseSensitive(false);
    setEditWordBoundaries(true);
    setEditUsesPattern(false);
    setEditIdFormatPrefix('');
    setEditMinIdDigits(String(DEFAULT_DIGITS));
    setEditIdSeparator('none');
    setEditC4Element(null);
    setEditArchimateElement(null);
    setEditLikec4Shape(null);
  };

  const handleSaveEdit = async (id: number) => {
    const name = editTypeName.trim();
    if (!name) {
      toast.error('Type name is required');
      return;
    }

    if (editUsesPattern) {
      const prefix = editIdFormatPrefix.trim();
      if (!prefix) {
        toast.error('Id Format Prefix is required when Entity Id Pattern is enabled');
        return;
      }
      const digits = Number(editMinIdDigits || DEFAULT_DIGITS);
      if (!Number.isInteger(digits) || digits < MIN_DIGITS || digits > MAX_DIGITS) {
        toast.error(`Minimum Number Of Id Digits must be between ${MIN_DIGITS} and ${MAX_DIGITS}`);
        return;
      }
    }

    setSavingEdit(true);
    try {
      await entityTypesApi.update(id, {
        type_name: name,
        description: editDescription.trim() || undefined,
        case_match: editCaseSensitive ? 'sensitive' : 'insensitive',
        word_boundary_match: editWordBoundaries ? 'boundaries' : 'no-boundaries',
        uses_entity_id_pattern: editUsesPattern,
        id_format_prefix: editUsesPattern ? editIdFormatPrefix.trim() || undefined : undefined,
        min_id_digits: editUsesPattern ? Number(editMinIdDigits || DEFAULT_DIGITS) : undefined,
        id_separator: editUsesPattern ? editIdSeparator : undefined,
        c4_element: editC4Element ?? null,
        archimate_element: editArchimateElement ?? null,
        likec4_shape: editLikec4Shape ?? null,
      });
      toast.success('Entity type updated');
      setEditingId(null);
      await fetchTypes();
      onTypesChanged?.();
    } catch (err: any) {
      toast.error(err.message || 'Failed to update type');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (id: number) => {
    const count = entityCounts[id] || 0;
    if (count > 0) {
      toast.error(`Cannot delete: ${count} entity(ies) use this type. Delete or reassign them first.`);
      return;
    }
    setDeletingId(id);
    setDeleting(true);
    try {
      await entityTypesApi.delete(id);
      toast.success('Entity type deleted');
      await fetchTypes();
      onTypesChanged?.();
    } catch (err: any) {
      toast.error(err.message || 'Failed to delete type');
    } finally {
      setDeleting(false);
      setDeletingId(null);
    }
  };

  const renderPatternPreview = (t: EntityType) => {
    if (!t.uses_entity_id_pattern) return <span className="text-foreground-placeholder">-</span>;
    const digits = t.min_id_digits ?? DEFAULT_DIGITS;
    const placeholder = '0'.repeat(Math.min(digits, 6));
    const sep = t.id_separator === '-' ? '-' : '';
    const text = `${t.id_format_prefix || ''}${sep}${placeholder}`;
    return <span title={`${digits} digit(s)`} className="text-foreground-faint text-xs">{text}</span>;
  };

  const disabledClass = "opacity-50 pointer-events-none";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-semibold text-foreground-default">
            <Layers className="h-5 w-5 text-accent-secondary-fg" />
            Manage Entity Types
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Header bar */}
          <div className="flex items-center justify-between">
            <span className="text-xs text-foreground-subtle">{types.length} type(s)</span>
            <Button
              type="button"
              size="sm"
              onClick={() => setShowAddForm((v) => !v)}
              className="inline-flex items-center gap-1 bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default"
            >
              <Plus className="h-3.5 w-3.5" />
              {showAddForm ? 'Cancel' : 'Add Type'}
            </Button>
          </div>

          {/* Add form */}
          {showAddForm && (
            <form onSubmit={handleAdd} className="space-y-3 rounded-lg border border-accent-secondary-bd/50 bg-accent-primary-bg/50 p-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">Type Name *</Label>
                  <Input
                    value={addTypeName}
                    onChange={(e) => setAddTypeName(e.target.value)}
                    placeholder="e.g. Application Component"
                    className="h-8 text-sm"
                    autoFocus
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">Description</Label>
                  <Input
                    value={addDescription}
                    onChange={(e) => setAddDescription(e.target.value)}
                    placeholder="Optional"
                    className="h-8 text-sm"
                  />
                </div>
              </div>

              <div className={`space-y-2 transition-opacity ${!addUsesPattern ? disabledClass : ''}`}>
                <div className="flex gap-3 items-end">
                  <div className="space-y-1 shrink-0">
                    <Label className="text-xs text-foreground-faint">Use pattern</Label>
                    <div className="flex items-center h-8">
                      <Switch checked={addUsesPattern} onCheckedChange={(v) => setAddUsesPattern(v)} />
                    </div>
                  </div>
                  <div className="flex-1 space-y-1 min-w-0">
                    <Label className="text-xs text-foreground-faint">Id Prefix *</Label>
                    <Input
                      value={addIdFormatPrefix}
                      onChange={(e) => handlePrefixChange(setAddIdFormatPrefix)(e.target.value)}
                      placeholder="e.g. APP"
                      className="h-8 text-sm"
                      disabled={!addUsesPattern}
                    />
                  </div>
                  <div className="w-20 space-y-1">
                    <Label className="text-xs text-foreground-faint">Separator *</Label>
                    <EntityTypeIdSeparatorSelect
                      value={addIdSeparator}
                      onChange={setAddIdSeparator}
                      disabled={!addUsesPattern}
                    />
                  </div>
                  <div className="w-24 space-y-1">
                    <Label className="text-xs text-foreground-faint">Digits *</Label>
                    <Input
                      type="number"
                      min={MIN_DIGITS}
                      max={MAX_DIGITS}
                      value={addMinIdDigits}
                      onChange={(e) => handleDigitsChange(setAddMinIdDigits)(e.target.value)}
                      placeholder="3"
                      className="h-8 text-sm"
                      disabled={!addUsesPattern}
                    />
                  </div>
                </div>
                <p className="text-[10px] text-foreground-subtle">Alphanumeric prefix; separator; {MIN_DIGITS}–{MAX_DIGITS} digits.</p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">Case-Sensitive</Label>
                  <div className="flex items-center h-8">
                    <CaseMatchToggle checked={addCaseSensitive} onChange={setAddCaseSensitive} />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">Word Boundaries</Label>
                  <div className="flex items-center h-8">
                    <CaseMatchToggle checked={addWordBoundaries} onChange={setAddWordBoundaries} />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">Relations</Label>
                  <p className="text-[11px] text-foreground-subtle px-1 py-1">
                    Managed via the entity type relations catalog (API/MCP).
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">C4 Element</Label>
                  <C4ElementSelect
                    value={addC4Element}
                    onChange={setAddC4Element}
                    placeholder="None"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">ArchiMate Element</Label>
                  <ArchiMateElementSelect
                    value={addArchimateElement}
                    onChange={setAddArchimateElement}
                    placeholder="None"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-foreground-faint">LikeC4 Shape</Label>
                  <LikeC4ShapeSelect
                    value={addLikec4Shape}
                    onChange={setAddLikec4Shape}
                    placeholder="None (rectangle)"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="ghost" size="sm" onClick={resetAddForm}>Close</Button>
                <Button type="submit" size="sm" disabled={adding} className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default">
                  {adding && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
                  Create
                </Button>
              </div>
            </form>
          )}

          {/* Types table */}
          <div className="rounded-md overflow-hidden border border-on-dark/[0.08]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border-default bg-surface-card">
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">Type Name</th>
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">Description</th>
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">Pattern</th>
                  <th className="text-center py-2 px-3 text-xs uppercase text-foreground-subtle font-medium w-12">Case</th>
                  <th className="text-center py-2 px-3 text-xs uppercase text-foreground-subtle font-medium w-12">Boundary</th>
                  <th className="text-center py-2 px-3 text-xs uppercase text-foreground-subtle font-medium w-12">Entities</th>
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">C4</th>
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">ArchiMate</th>
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">LikeC4</th>
                  <th className="text-left py-2 px-3 text-xs uppercase text-foreground-subtle font-medium">Relations</th>
                  <th className="text-right py-2 px-3 text-xs uppercase text-foreground-subtle font-medium w-24">Actions</th>
                </tr>
              </thead>
              <tbody>
                {types.length === 0 && !loading ? (
                  <tr>
                    <td colSpan={10} className="text-center py-8 text-foreground-subtle">
                      <div className="flex flex-col items-center gap-2">
                        <Layers className="h-6 w-6 opacity-40" />
                        <p>No entity types found.</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  types.map((t) => (
                    <tr key={t.id} className="border-b border-border-subtle hover:bg-surface-card transition-colors">
                      {editingId === t.id ? (
                        <>
                          <td className="py-2 px-3">
                            <Input
                              value={editTypeName}
                              onChange={(e) => setEditTypeName(e.target.value)}
                              className="h-7 text-sm px-2"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') { e.preventDefault(); handleSaveEdit(t.id); }
                                if (e.key === 'Escape') cancelEdit();
                              }}
                            />
                          </td>
                          <td className="py-2 px-3">
                            <Input
                              value={editDescription}
                              onChange={(e) => setEditDescription(e.target.value)}
                              className="h-7 text-sm px-2"
                              placeholder="Description"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <div className={`space-y-2 ${!editUsesPattern ? disabledClass : ''}`}>
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] text-foreground-subtle">Use pattern</span>
                                <Switch checked={editUsesPattern} onCheckedChange={(v) => setEditUsesPattern(v)} size="sm" />
                              </div>
                              <div className="flex gap-2 items-start">
                                <Input
                                  value={editIdFormatPrefix}
                                  onChange={(e) => handlePrefixChange(setEditIdFormatPrefix)(e.target.value)}
                                  className="h-6 text-xs px-2 flex-1 min-w-0"
                                  placeholder="Prefix"
                                  disabled={!editUsesPattern}
                                />
                                <EntityTypeIdSeparatorSelect
                                  value={editIdSeparator}
                                  onChange={setEditIdSeparator}
                                  disabled={!editUsesPattern}
                                  compact
                                />
                                <Input
                                  type="number"
                                  min={MIN_DIGITS}
                                  max={MAX_DIGITS}
                                  value={editMinIdDigits}
                                  onChange={(e) => handleDigitsChange(setEditMinIdDigits)(e.target.value)}
                                  className="h-6 text-xs px-2 w-16"
                                  placeholder="Digits"
                                  disabled={!editUsesPattern}
                                />
                              </div>
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <div className="flex items-center justify-center">
                              <CaseMatchToggle checked={editCaseSensitive} onChange={setEditCaseSensitive} />
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <div className="flex items-center justify-center">
                              <CaseMatchToggle checked={editWordBoundaries} onChange={setEditWordBoundaries} />
                            </div>
                          </td>
                          <td className="py-2 px-3 text-center text-xs text-foreground-subtle">{entityCounts[t.id] || 0}</td>
                          <td className="py-2 px-3">
                            <C4ElementSelect
                              value={editC4Element}
                              onChange={setEditC4Element}
                              placeholder="None"
                              compact
                            />
                          </td>
                          <td className="py-2 px-3">
                            <ArchiMateElementSelect
                              value={editArchimateElement}
                              onChange={setEditArchimateElement}
                              placeholder="None"
                              compact
                            />
                          </td>
                          <td className="py-2 px-3">
                            <LikeC4ShapeSelect
                              value={editLikec4Shape}
                              onChange={setEditLikec4Shape}
                              placeholder="None"
                              compact
                            />
                          </td>
                          <td className="py-2 px-3 text-foreground-subtle text-xs">
                            <RelationsCell typeId={t.id} relations={relations} types={types} edgeTypes={edgeTypes} onChanged={fetchTypes} />
                          </td>
                          <td className="py-2 px-3 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 w-6 p-0 text-accent-secondary-fg hover:text-accent-primary-fg"
                                onClick={() => handleSaveEdit(t.id)}
                                disabled={savingEdit}
                                title="Save"
                              >
                                {savingEdit ? <Loader2 className="h-3 w-3 animate-spin" /> : <span className="text-xs font-bold">✓</span>}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 w-6 p-0 text-foreground-subtle hover:text-foreground-faint"
                                onClick={cancelEdit}
                                title="Cancel"
                              >
                                <X className="h-3 w-3" />
                              </Button>
                            </div>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="py-2 px-3 text-foreground-muted font-medium">{t.type_name}</td>
                          <td className="py-2 px-3 text-foreground-subtle text-xs">{t.description || <span className="text-foreground-placeholder">-</span>}</td>
                          <td className="py-2 px-3">{renderPatternPreview(t)}</td>
                          <td className="py-2 px-3 text-center">
                            <span
                              title={(t.case_match ?? 'insensitive') === 'sensitive' ? 'Case-sensitive match' : 'Case-insensitive match'}
                              className={`inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium border ${
                                (t.case_match ?? 'insensitive') === 'sensitive'
                                  ? 'bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd/50'
                                  : 'bg-surface-card text-foreground-placeholder border-border-subtle'
                              }`}
                            >
                              {(t.case_match ?? 'insensitive') === 'sensitive' ? 'Aa' : 'aa'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <span
                              title={(t.word_boundary_match ?? 'boundaries') === 'boundaries' ? 'Whole-word match' : 'Substring match'}
                              className={`inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium border ${
                                (t.word_boundary_match ?? 'boundaries') === 'boundaries'
                                  ? 'bg-badge-info-bg text-badge-info-fg border-badge-info-bd/50'
                                  : 'bg-surface-card text-foreground-placeholder border-border-subtle'
                              }`}
                            >
                              {WORD_BOUNDARY_LABELS[(t.word_boundary_match ?? 'boundaries')]}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <span className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono ${(entityCounts[t.id] || 0) > 0 ? 'bg-badge-success-bg text-accent-secondary-fg border border-accent-primary-bd/50' : 'bg-surface-card text-foreground-placeholder border border-border-subtle'}`}>
                              {entityCounts[t.id] || 0}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-foreground-subtle text-xs">{t.c4_element || <span className="text-foreground-placeholder">-</span>}</td>
                          <td className="py-2 px-3 text-foreground-subtle text-xs">{t.archimate_element || <span className="text-foreground-placeholder">-</span>}</td>
                          <td className="py-2 px-3 text-foreground-subtle text-xs">{t.likec4_shape || <span className="text-foreground-placeholder">-</span>}</td>
                          <td className="py-2 px-3 text-foreground-subtle text-xs">
                            <RelationsCell typeId={t.id} relations={relations} types={types} edgeTypes={edgeTypes} onChanged={fetchTypes} />
                          </td>
                          <td className="py-2 px-3 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 w-6 p-0 text-foreground-subtle hover:text-foreground-faint"
                                onClick={() => startEdit(t)}
                                title="Edit"
                              >
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 w-6 p-0 text-destructive-fg/60 hover:text-destructive-fg"
                                onClick={() => handleDelete(t.id)}
                                disabled={deleting && deletingId === t.id}
                                title="Delete"
                              >
                                {deleting && deletingId === t.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                              </Button>
                            </div>
                          </td>
                        </>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Close */}
          <div className="flex justify-end pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

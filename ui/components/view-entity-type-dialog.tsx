'use client';

import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Loader2 } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { entityTypesApi } from '@/lib/api/client';
import type { EntityType, EntityTypeRelation } from '@/lib/types';
import { toast } from 'sonner';
import { CaseMatchToggle } from './case-match-toggle';
import { EntityTypeIdSeparatorSelect } from './entity-type-id-separator-select';
import { C4ElementSelect, ArchiMateElementSelect, LikeC4ShapeSelect } from './architecture-element-select';
import { EntityTypeRelationsEditor, type DraftRelation } from './entity-type-relations-editor';
import type { C4Element, ArchiMateElement, LikeC4Shape } from '@/lib/types';

interface ViewEntityTypeDialogProps {
  entityType: EntityType | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEntityTypeUpdated?: () => void;
  allTypes?: EntityType[];
  allRelations?: EntityTypeRelation[];
}

const MIN_DIGITS = 1;
const MAX_DIGITS = 10;
const DEFAULT_DIGITS = 3;


export function ViewEntityTypeDialog({
  entityType,
  open,
  onOpenChange,
  onEntityTypeUpdated,
  allTypes = [],
  allRelations = [],
}: ViewEntityTypeDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [typeName, setTypeName] = useState('');
  const [description, setDescription] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wordBoundaries, setWordBoundaries] = useState(true);
  const [usesPattern, setUsesPattern] = useState(false);
  const [idFormatPrefix, setIdFormatPrefix] = useState('');
  const [minIdDigits, setMinIdDigits] = useState(String(DEFAULT_DIGITS));
  const [idSeparator, setIdSeparator] = useState<'none' | '-'>('none');
  const [c4Element, setC4Element] = useState<C4Element | null>(null);
  const [archimateElement, setArchimateElement] = useState<ArchiMateElement | null>(null);
  const [likec4Shape, setLikec4Shape] = useState<LikeC4Shape | null>(null);
  const [draftRelations, setDraftRelations] = useState<DraftRelation[]>([]);

  useEffect(() => {
    if (entityType) {
      setDraftRelations(
        allRelations.filter((r) => r.from_type_id === entityType.id || r.to_type_id === entityType.id),
      );
      setTypeName(entityType.type_name || '');
      setDescription(entityType.description || '');
      setCaseSensitive(entityType.case_match === 'sensitive');
      setWordBoundaries((entityType.word_boundary_match ?? 'boundaries') === 'boundaries');
      setUsesPattern(entityType.uses_entity_id_pattern ?? false);
      setIdFormatPrefix(entityType.id_format_prefix || '');
      setMinIdDigits(String(entityType.min_id_digits ?? DEFAULT_DIGITS));
      setIdSeparator(entityType.id_separator ?? 'none');
      setC4Element((entityType.c4_element as C4Element | null) || null);
      setArchimateElement((entityType.archimate_element as ArchiMateElement | null) || null);
      setLikec4Shape((entityType.likec4_shape as LikeC4Shape | null) || null);
    }
  }, [entityType, open, allRelations]);

  if (!entityType) return null;

  const relationsKey = (r: DraftRelation) => `${r.id ?? 'new'}:${r.from_type_id}-${r.edge_type_id}-${r.to_type_id}:${r.cardinality}:${r.required ? 1 : 0}`;
  const baseRelations = allRelations.filter((r) => r.from_type_id === entityType.id || r.to_type_id === entityType.id);
  const relationsChanged =
    draftRelations.length !== baseRelations.length ||
    draftRelations.some((r, i) => relationsKey(r) !== relationsKey(baseRelations[i]));

  const hasChanges =
    typeName !== (entityType.type_name || '') ||
    description !== (entityType.description || '') ||
    caseSensitive !== (entityType.case_match === 'sensitive') ||
    wordBoundaries !== ((entityType.word_boundary_match ?? 'boundaries') === 'boundaries') ||
    usesPattern !== (entityType.uses_entity_id_pattern ?? false) ||
    idFormatPrefix.trim() !== (entityType.id_format_prefix || '') ||
    Number(minIdDigits || DEFAULT_DIGITS) !== (entityType.min_id_digits ?? DEFAULT_DIGITS) ||
    idSeparator !== (entityType.id_separator ?? 'none') ||
    c4Element !== (entityType.c4_element ?? null) ||
    archimateElement !== (entityType.archimate_element ?? null) ||
    likec4Shape !== (entityType.likec4_shape ?? null) ||
    relationsChanged;

  const handlePrefixChange = (value: string) => {
    setIdFormatPrefix(value.replace(/[^a-zA-Z0-9]/g, ''));
  };

  const handleDigitsChange = (value: string) => {
    if (value === '') {
      setMinIdDigits('');
      return;
    }
    const num = Number(value);
    if (Number.isNaN(num)) return;
    setMinIdDigits(String(Math.max(MIN_DIGITS, Math.min(MAX_DIGITS, num))));
  };

  const handleSave = async () => {
    if (!typeName.trim()) {
      toast.error('Type name is required');
      return;
    }

    if (usesPattern) {
      const prefix = idFormatPrefix.trim();
      if (!prefix) {
        toast.error('Id Format Prefix is required when Entity Id Pattern is enabled');
        return;
      }
      const digits = Number(minIdDigits || DEFAULT_DIGITS);
      if (!Number.isInteger(digits) || digits < MIN_DIGITS || digits > MAX_DIGITS) {
        toast.error(`Minimum Number Of Id Digits must be between ${MIN_DIGITS} and ${MAX_DIGITS}`);
        return;
      }
    }

    setIsSaving(true);
    try {
      const updates: Record<string, any> = {};
      if (typeName.trim() !== entityType.type_name) {
        updates.type_name = typeName.trim();
      }
      if (description.trim() !== (entityType.description || '')) {
        updates.description = description.trim() || null;
      }
      if (caseSensitive !== (entityType.case_match === 'sensitive')) {
        updates.case_match = caseSensitive ? 'sensitive' : 'insensitive';
      }
      if (wordBoundaries !== ((entityType.word_boundary_match ?? 'boundaries') === 'boundaries')) {
        updates.word_boundary_match = wordBoundaries ? 'boundaries' : 'no-boundaries';
      }
      if (usesPattern !== (entityType.uses_entity_id_pattern ?? false)) {
        updates.uses_entity_id_pattern = usesPattern;
      }
      if (usesPattern && idFormatPrefix.trim() !== (entityType.id_format_prefix || '')) {
        updates.id_format_prefix = idFormatPrefix.trim();
      }
      if (usesPattern && Number(minIdDigits || DEFAULT_DIGITS) !== (entityType.min_id_digits ?? DEFAULT_DIGITS)) {
        updates.min_id_digits = Number(minIdDigits || DEFAULT_DIGITS);
      }
      if (usesPattern && idSeparator !== (entityType.id_separator ?? 'none')) {
        updates.id_separator = idSeparator;
      }
      if (c4Element !== (entityType.c4_element ?? null)) {
        updates.c4_element = c4Element;
      }
      if (archimateElement !== (entityType.archimate_element ?? null)) {
        updates.archimate_element = archimateElement;
      }
      if (likec4Shape !== (entityType.likec4_shape ?? null)) {
        updates.likec4_shape = likec4Shape;
      }
      if (relationsChanged) {
        updates.relations = draftRelations.map((r) => ({
          ...(r.id !== undefined ? { id: r.id } : {}),
          from_type_id: r.from_type_id,
          to_type_id: r.to_type_id,
          edge_type_id: r.edge_type_id,
          cardinality: r.cardinality,
          required: r.required,
        }));
      }

      if (Object.keys(updates).length > 0) {
        await entityTypesApi.update(entityType.id, updates);
        toast.success('Entity type updated');
        onEntityTypeUpdated?.();
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setIsSaving(false);
    }
  };

  const inputClass = "!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle";
  const disabledClass = "opacity-50 pointer-events-none";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[737px]">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold text-foreground-default">
            Entity Type Details
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Editable Fields */}
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="et-name" className="text-xs uppercase text-foreground-subtle font-medium">
                Type Name
              </Label>
              <Input
                id="et-name"
                value={typeName}
                onChange={(e) => setTypeName(e.target.value)}
                placeholder="e.g. Application Component"
                className={inputClass}
                
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="et-desc" className="text-xs uppercase text-foreground-subtle font-medium">
                Description
              </Label>
              <Input
                id="et-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional description"
                className={inputClass}
                
              />
            </div>

            {/* Pattern Fields */}
            <div className={`space-y-3 transition-opacity ${!usesPattern ? disabledClass : ''}`}>
              <div className="flex gap-3 items-end">
                <div className="space-y-2 shrink-0">
                  <Label className="text-xs uppercase text-foreground-subtle font-medium">Use Pattern</Label>
                  <div className="flex items-center h-8">
                    <Switch checked={usesPattern} onCheckedChange={(v) => setUsesPattern(v)} />
                  </div>
                </div>
                <div className="flex-1 space-y-2 min-w-0">
                  <Label htmlFor="et-prefix" className="text-xs uppercase text-foreground-subtle font-medium">
                    Id Prefix
                  </Label>
                  <Input
                    id="et-prefix"
                    value={idFormatPrefix}
                    onChange={(e) => handlePrefixChange(e.target.value)}
                    placeholder="e.g. APP"
                    className={inputClass}
                    disabled={!usesPattern}
                  />
                </div>
                <div className="w-20 space-y-2">
                  <Label htmlFor="et-separator" className="text-xs uppercase text-foreground-subtle font-medium">
                    Separator
                  </Label>
                  <EntityTypeIdSeparatorSelect
                    id="et-separator"
                    value={idSeparator}
                    onChange={setIdSeparator}
                    disabled={!usesPattern}
                  />
                </div>
                <div className="w-24 space-y-2">
                  <Label htmlFor="et-digits" className="text-xs uppercase text-foreground-subtle font-medium">
                    Digits
                  </Label>
                  <Input
                    id="et-digits"
                    type="number"
                    min={MIN_DIGITS}
                    max={MAX_DIGITS}
                    value={minIdDigits}
                    onChange={(e) => handleDigitsChange(e.target.value)}
                    placeholder="3"
                    className={inputClass}
                    disabled={!usesPattern}
                  />
                </div>
              </div>
              <p className="text-[10px] text-foreground-subtle">Alphanumeric prefix; separator between prefix and number; {MIN_DIGITS}–{MAX_DIGITS} digits.</p>
            </div>

            {/* Case Match Toggle */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">Case-Sensitive Match</Label>
                <p className="text-[10px] text-foreground-subtle">OFF = insensitive (default), ON = exact case</p>
              </div>
              <CaseMatchToggle
                checked={caseSensitive}
                onChange={setCaseSensitive}
              />
            </div>

            {/* Word Boundary Toggle */}
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">Respect Word Boundaries</Label>
                <p className="text-[10px] text-foreground-subtle">OFF = substring match, ON = whole-word match (default)</p>
              </div>
              <CaseMatchToggle
                checked={wordBoundaries}
                onChange={setWordBoundaries}
              />
            </div>

            {/* Relations editor — declare/edit type-level relations for this type */}
            <EntityTypeRelationsEditor
              typeId={entityType.id}
              relations={draftRelations}
              onRelationsChange={setDraftRelations}
            />

            {/* Architecture mapping */}
            <div className="grid grid-cols-3 gap-3 pt-2">
              <div className="space-y-2">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">C4 Element (optional)</Label>
                <C4ElementSelect
                  value={c4Element}
                  onChange={setC4Element}
                  placeholder="None"
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">ArchiMate Element (optional)</Label>
                <ArchiMateElementSelect
                  value={archimateElement}
                  onChange={setArchimateElement}
                  placeholder="None"
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">LikeC4 Shape (optional)</Label>
                <LikeC4ShapeSelect
                  value={likec4Shape}
                  onChange={setLikec4Shape}
                  placeholder="None (rectangle)"
                />
              </div>
            </div>
          </div>

          {/* Read-only Metadata */}
          <div className="grid grid-cols-2 gap-4 pt-2 border-t border-border-default">
            <div className="space-y-1">
              <p className="text-xs uppercase text-foreground-subtle font-medium">ID</p>
              <p className="text-sm text-foreground-default font-mono">{entityType.id}</p>
            </div>
            <div className="space-y-1">
              <p className="text-xs uppercase text-foreground-subtle font-medium">Created</p>
              <p className="text-sm text-foreground-faint">
                {formatDistanceToNow(new Date(entityType.created_at), { addSuffix: true })}
              </p>
            </div>
            <div className="space-y-1">
              <p className="text-xs uppercase text-foreground-subtle font-medium">Updated</p>
              <p className="text-sm text-foreground-faint">
                {formatDistanceToNow(new Date(entityType.updated_at), { addSuffix: true })}
              </p>
            </div>
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
            <Button
              variant="ghost"
              onClick={() => onOpenChange(false)}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
            >
              Close
            </Button>
            <Button
              onClick={handleSave}
              disabled={!hasChanges || isSaving}
              className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              {isSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { entityTypesApi, edgeTypesApi } from '@/lib/api/client';
import type { EntityType, EntityTypeRelation, EdgeType } from '@/lib/types';

/** Draft relation entry: persisted rows carry an id + names; new (unsaved) ones only the required fields. */
export type DraftRelation = Pick<EntityTypeRelation, 'from_type_id' | 'to_type_id' | 'edge_type_id' | 'cardinality' | 'required'> & {
  id?: number;
  from_type_name?: string | null;
  to_type_name?: string | null;
  edge_type_name?: string | null;
  created_at?: string;
};

interface Props {
  typeId: number;
  relations: DraftRelation[];
  onRelationsChange: (next: DraftRelation[]) => void;
}

/**
 * Draft-only relations editor for a single entity type, embedded in the type
 * details modal. Add/remove mutate the draft list only — nothing is persisted
 * until the parent form's save, which submits the whole list atomically with
 * the type's fields.
 */
export function EntityTypeRelationsEditor({ typeId, relations, onRelationsChange }: Props) {
  const [types, setTypes] = useState<EntityType[]>([]);
  const [edgeTypes, setEdgeTypes] = useState<EdgeType[]>([]);
  const [adding, setAdding] = useState(false);

  // Add-row form state
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [otherId, setOtherId] = useState<number | ''>('');
  const [edgeId, setEdgeId] = useState<number | ''>('');
  const [cardinality, setCardinality] = useState('many');
  const [required, setRequired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [typeData, edgeData] = await Promise.all([
          entityTypesApi.list().catch(() => [] as EntityType[]),
          edgeTypesApi.list().catch(() => [] as EdgeType[]),
        ]);
        if (cancelled) return;
        setTypes(typeData);
        setEdgeTypes(edgeData);
      } catch { /* names fall back to ids */ }
    })();
    return () => { cancelled = true; };
  }, [typeId]);

  const mine = useMemo(
    () => relations.filter((r) => r.from_type_id === typeId || r.to_type_id === typeId),
    [relations, typeId],
  );
  const outgoing = mine.filter((r) => r.from_type_id === typeId);
  const incoming = mine.filter((r) => r.to_type_id === typeId && r.from_type_id !== typeId);

  const typeName = (id: number | string) =>
    types.find((t) => t.id === Number(id))?.type_name ?? String(id);
  const edgeName = (id: number | string) =>
    edgeTypes.find((e) => e.id === Number(id))?.type_name ?? String(id);

  const resetAddForm = () => {
    setAdding(false);
    setDirection('out');
    setOtherId('');
    setEdgeId('');
    setCardinality('many');
    setRequired(false);
  };

  const handleAdd = () => {
    if (otherId === '' || edgeId === '') return;
    onRelationsChange([...relations, {
      from_type_id: direction === 'out' ? typeId : Number(otherId),
      to_type_id: direction === 'out' ? Number(otherId) : typeId,
      edge_type_id: Number(edgeId),
      cardinality: cardinality || 'many',
      required,
    }]);
    resetAddForm();
  };

  const handleRemove = (target: DraftRelation) => {
    onRelationsChange(relations.filter((r) => r !== target));
  };

  const renderChip = (r: DraftRelation) => (
    <span
      key={r.id ?? `${r.from_type_id}-${r.edge_type_id}-${r.to_type_id}`}
      className="inline-flex items-center gap-1.5 mr-1 mb-1 px-2 py-0.5 rounded bg-surface-card border border-border-subtle text-xs font-mono"
      title={`${r.cardinality}${r.required ? ' · required' : ''}`}
    >
      {`${typeName(r.from_type_id)} -[${edgeName(r.edge_type_id)}]-> ${typeName(r.to_type_id)}`}
      {r.cardinality && r.cardinality !== 'many' && (
        <span className="text-foreground-subtle">({r.cardinality})</span>
      )}
      {r.required && <span className="text-accent-secondary-fg" title="required">*</span>}
      <button
        type="button"
        onClick={() => handleRemove(r)}
        className="text-foreground-subtle hover:text-destructive-fg"
        title="Remove relation"
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );

  const selectClass =
    'h-7 rounded border border-border-default bg-surface-card px-1.5 text-xs text-foreground-muted outline-none focus:border-focus-ring';
  return (
    <div className="space-y-3 pt-2 border-t border-border-default">
      <div className="flex items-center justify-between">
        <p className="text-xs uppercase text-foreground-subtle font-medium">Relations</p>
        {!adding && (
          <button
            type="button"
            onClick={() => { setAdding(true); setDirection('out'); }}
            className="inline-flex items-center gap-1 text-xs text-accent-secondary-fg hover:text-accent-primary-fg"
          >
            <Plus className="h-3 w-3" /> Add relation
          </button>
        )}
      </div>

      {mine.length === 0 && !adding ? (
        <p className="text-xs text-foreground-placeholder">No relations declared for this type.</p>
      ) : (
        <div className="space-y-2">
          {outgoing.length > 0 && (
            <div>
              <p className="text-[10px] uppercase text-foreground-faint mb-1">Outgoing (this type →)</p>
              <div>{outgoing.map(renderChip)}</div>
            </div>
          )}
          {incoming.length > 0 && (
            <div>
              <p className="text-[10px] uppercase text-foreground-faint mb-1">Incoming (→ this type)</p>
              <div>{incoming.map(renderChip)}</div>
            </div>
          )}
        </div>
      )}

      {adding && (
        <div className="space-y-2 rounded-md border border-border-default bg-surface-card p-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as 'out' | 'in')}
              className={selectClass}
              title="Relation direction"
            >
              <option value="out">this → other</option>
              <option value="in">other → this</option>
            </select>
            <select
              value={otherId}
              onChange={(e) => setOtherId(Number(e.target.value) || '')}
              className={selectClass}
            >
              <option value="">other type…</option>
              {types.filter((t) => t.id !== typeId).map((t) => (
                <option key={t.id} value={t.id}>{t.type_name}</option>
              ))}
            </select>
            <select
              value={edgeId}
              onChange={(e) => setEdgeId(Number(e.target.value) || '')}
              className={selectClass}
            >
              <option value="">edge type…</option>
              {edgeTypes.map((et) => (
                <option key={et.id} value={et.id}>{et.type_name}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              value={cardinality}
              onChange={(e) => setCardinality(e.target.value)}
              className={selectClass}
              title="Cardinality"
            >
              <option value="many">many</option>
              <option value="one">one</option>
              <option value="one-to-many">one-to-many</option>
              <option value="many-to-one">many-to-one</option>
            </select>
            <label className="flex items-center gap-1 text-xs text-foreground-subtle">
              <input
                type="checkbox"
                checked={required}
                onChange={(e) => setRequired(e.target.checked)}
                className="h-3 w-3"
              />
              required
            </label>
            <span className="flex-1" />
            <button
              type="button"
              onClick={handleAdd}
              disabled={otherId === '' || edgeId === ''}
              className="h-7 px-2 rounded bg-accent-primary-solid text-foreground-default text-xs disabled:opacity-50 inline-flex items-center gap-1"
            >
              Add
            </button>
            <button
              type="button"
              onClick={resetAddForm}
              className="h-7 px-2 rounded border border-border-default text-foreground-subtle text-xs"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

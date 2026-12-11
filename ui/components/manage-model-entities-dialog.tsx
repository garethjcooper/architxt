'use client';

import { useState, useEffect, useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { mentalModelsApi, entitiesApi } from '@/lib/api/client';
import { formatEntityRef } from '@/lib/utils';
import type { MentalModel, MentalModelEdgeEntityPair } from '@/lib/types/index';
import { toast } from 'sonner';
import { X, Boxes, ArrowRight, Plus } from 'lucide-react';

interface ManageModelEntitiesDialogProps {
  isOpen: boolean;
  onClose: () => void;
  selectedModelIds: number[];
  /** All models, used to detect whether the selection contains edge-scope templates. */
  models?: MentalModel[];
  onEntitiesUpdated: () => void;
}

interface EntityState {
  id: number;
  entityId: string;
  name: string;
  typeName: string;
  originalState: 'common' | 'partial' | 'none';
  currentState: 'common' | 'partial' | 'none';
  modelsWithEntity: number;
  modelsCount: number;
}

interface PairState {
  pair: MentalModelEdgeEntityPair;
  /** model ids the pair was originally attached to when the dialog opened */
  originalModelIds: number[];
  current: boolean;    // still attached after user edits
}

export function ManageModelEntitiesDialog({
  isOpen,
  onClose,
  selectedModelIds,
  models = [],
  onEntitiesUpdated,
}: ManageModelEntitiesDialogProps) {
  const edgeModelIds = useMemo(
    () => selectedModelIds.filter((id) => models.find((m) => m.id === id)?.derivation_scope === 'edge'),
    [selectedModelIds, models]
  );
  const nodeModelIds = useMemo(
    () => selectedModelIds.filter((id) => models.find((m) => m.id === id)?.derivation_scope !== 'edge'),
    [selectedModelIds, models]
  );
  const pairMode = edgeModelIds.length > 0 && nodeModelIds.length === 0;

  const [entities, setEntities] = useState<EntityState[]>([]);
  const [allEntities, setAllEntities] = useState<Array<{ id: number; entity_id: string; name: string; type_name: string }>>([]);
  const [pairs, setPairs] = useState<PairState[]>([]);
  const [fromPick, setFromPick] = useState<number | null>(null);
  const [toPick, setToPick] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!isOpen || selectedModelIds.length === 0) return;

    setSearchQuery('');
    setFromPick(null);
    setToPick(null);

    const loadData = async () => {
      try {
        setLoading(true);

        const entitiesList = await entitiesApi.list();
        setAllEntities(entitiesList.map((e) => ({
          id: e.id,
          entity_id: e.entity_id,
          name: e.name,
          type_name: e.type_name,
        })));

        if (pairMode) {
          const pairLists = await Promise.all(edgeModelIds.map((mmId) => mentalModelsApi.getEdgeEntityPairs(mmId)));
          const byKey = new Map<string, PairState>();
          pairLists.forEach((list, i) => {
            const mmId = edgeModelIds[i];
            for (const pair of list) {
              const key = `${pair.from_ent_id}:${pair.to_ent_id}`;
              const existing = byKey.get(key);
              if (existing) {
                existing.originalModelIds.push(mmId);
              } else {
                byKey.set(key, { pair, originalModelIds: [mmId], current: true });
              }
            }
          });
          setPairs(Array.from(byKey.values()));
          return;
        }

        const modelEntityMap = new Map<number, number[]>();
        for (const mmId of nodeModelIds) {
          const modelEntities = await mentalModelsApi.getEntities(mmId);
          modelEntityMap.set(mmId, modelEntities.map((e) => e.id));
        }

        const entityStates: EntityState[] = entitiesList.map((entity) => {
          let modelsWithEntity = 0;
          for (const mmId of nodeModelIds) {
            if (modelEntityMap.get(mmId)?.includes(entity.id)) {
              modelsWithEntity++;
            }
          }

          let originalState: 'common' | 'partial' | 'none';
          if (nodeModelIds.length > 0 && modelsWithEntity === nodeModelIds.length) {
            originalState = 'common';
          } else if (modelsWithEntity > 0) {
            originalState = 'partial';
          } else {
            originalState = 'none';
          }

          return {
            id: entity.id,
            entityId: entity.entity_id,
            name: entity.name,
            typeName: entity.type_name,
            originalState,
            currentState: originalState,
            modelsWithEntity,
            modelsCount: nodeModelIds.length,
          };
        });

        setEntities(entityStates);
      } catch (err) {
        toast.error('Failed to load entities');
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [isOpen, selectedModelIds, pairMode, edgeModelIds, nodeModelIds]);

  /* ── node mode handlers ── */

  const handleEntityToggle = (entityId: number) => {
    setEntities((prev) =>
      prev.map((entity) => {
        if (entity.id !== entityId) return entity;

        const newState = (() => {
          if (entity.currentState === 'none') {
            return entity.originalState === 'none' ? 'common' : entity.originalState;
          } else if (entity.currentState === 'common') {
            return 'none';
          } else {
            return 'common';
          }
        })();

        return { ...entity, currentState: newState };
      })
    );
  };

  const handleRemoveEntity = (entityId: number) => {
    setEntities((prev) =>
      prev.map((entity) => {
        if (entity.id !== entityId) return entity;

        if (entity.currentState === 'common') {
          return entity.originalState === 'common'
            ? { ...entity, currentState: 'none' }
            : { ...entity, currentState: entity.originalState };
        }

        if (entity.currentState === 'partial') {
          return { ...entity, currentState: 'none' };
        }

        if (entity.currentState === 'none' && entity.originalState !== 'none') {
          return { ...entity, currentState: entity.originalState };
        }

        return entity;
      })
    );
  };

  const handleSaveNodeMode = async () => {
    try {
      setLoading(true);

      const entitiesToAdd: number[] = [];
      const entitiesToRemove: number[] = [];

      for (const entity of entities) {
        if (entity.currentState === 'common' && entity.originalState !== 'common') {
          entitiesToAdd.push(entity.id);
        } else if (entity.currentState === 'none' && entity.originalState !== 'none') {
          entitiesToRemove.push(entity.id);
        }
      }

      if (entitiesToAdd.length === 0 && entitiesToRemove.length === 0) {
        toast.info('No changes to save');
        onClose();
        return;
      }

      await mentalModelsApi.batchUpdateEntities(nodeModelIds, entitiesToAdd, entitiesToRemove);

      toast.success(`Updated entities for ${nodeModelIds.length} mental model(s)`);
      onEntitiesUpdated();
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update entities';
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  /* ── pair mode handlers ── */

  const handleTogglePair = (fromEntId: number, toEntId: number) => {
    setPairs((prev) =>
      prev.map((p) =>
        p.pair.from_ent_id === fromEntId && p.pair.to_ent_id === toEntId
          ? { ...p, current: !p.current }
          : p
      )
    );
  };

  const handleAddPair = () => {
    if (fromPick == null || toPick == null) return;
    if (fromPick === toPick) {
      toast.error('Source and target must be different entities');
      return;
    }
    const exists = pairs.some(
      (p) => p.pair.from_ent_id === fromPick && p.pair.to_ent_id === toPick
    );
    if (!exists) {
      const fromEnt = allEntities.find((e) => e.id === fromPick);
      const toEnt = allEntities.find((e) => e.id === toPick);
      setPairs((prev) => [
        ...prev,
        {
          pair: {
            from_ent_id: fromPick,
            to_ent_id: toPick,
            from_entity_id: fromEnt?.entity_id,
            from_name: fromEnt?.name,
            to_entity_id: toEnt?.entity_id,
            to_name: toEnt?.name,
          },
          originalModelIds: [],
          current: true,
        },
      ]);
    }
    setFromPick(null);
    setToPick(null);
  };

  const handleSavePairMode = async () => {
    try {
      setLoading(true);
      for (const mmId of edgeModelIds) {
        for (const p of pairs) {
          const wasAttached = p.originalModelIds.includes(mmId);
          if (!p.current && wasAttached) {
            await mentalModelsApi.removeEdgeEntityPair(mmId, p.pair.from_ent_id, p.pair.to_ent_id);
          } else if (p.current && !wasAttached) {
            await mentalModelsApi.addEdgeEntityPair(mmId, p.pair.from_ent_id, p.pair.to_ent_id);
          }
        }
      }
      toast.success(`Updated edge-entity pairs for ${edgeModelIds.length} mental model(s)`);
      onEntitiesUpdated();
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update edge-entity pairs';
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  /* ── render helpers ── */

  const allFiltered = entities.filter((e) =>
    e.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    e.entityId.toLowerCase().includes(searchQuery.toLowerCase()) ||
    e.typeName.toLowerCase().includes(searchQuery.toLowerCase())
  );
  const commonEntities = allFiltered.filter((e) => e.currentState === 'common').sort((a, b) => a.name.localeCompare(b.name));
  const partialEntities = allFiltered.filter((e) => e.currentState === 'partial').sort((a, b) => a.name.localeCompare(b.name));
  const removedEntities = allFiltered.filter((e) => e.currentState === 'none' && e.originalState !== 'none').sort((a, b) => a.name.localeCompare(b.name));
  const availableEntities = allFiltered.filter((e) => e.currentState === 'none' && e.originalState === 'none').sort((a, b) => a.name.localeCompare(b.name));

  const entityLabel = (e: { entity_id?: string; id: number; name?: string; type_name?: string }) =>
    `${formatEntityRef(e)} — ${e.name ?? ''}`.trim();

  const filteredAllEntities = allEntities.filter((e) =>
    e.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    e.entity_id.toLowerCase().includes(searchQuery.toLowerCase()) ||
    e.type_name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const renderPill = (entity: EntityState) => {
    const isRemoved = entity.originalState !== 'none' && entity.currentState === 'none';
    const isAdded = entity.originalState === 'none' && entity.currentState === 'common';
    const isAddedPartial = entity.originalState === 'partial' && entity.currentState === 'common';

    const ref = formatEntityRef({ entity_id: entity.entityId, type_name: entity.typeName });
    let label = `${ref} — ${entity.name}`;

    if (entity.currentState === 'partial') {
      label = `${ref} — ${entity.name} (${entity.modelsWithEntity}/${entity.modelsCount})`;
    } else if (isAddedPartial) {
      label = `${ref} — ${entity.name} (+${entity.modelsCount - entity.modelsWithEntity})`;
    } else if (isAdded) {
      label = `${ref} — ${entity.name} (+${entity.modelsCount})`;
    }

    return (
      <span
        key={entity.id}
        onClick={() => {
          if (entity.currentState === 'none' || entity.currentState === 'partial') {
            handleEntityToggle(entity.id);
          }
        }}
        title={label}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] border truncate max-w-[200px] transition-all ${
          entity.currentState === 'common' ? '' : 'cursor-pointer'
        } ${
          isRemoved
            ? 'bg-badge-entity-bg/40 text-badge-entity-fg/40 border-badge-entity-bd/30 line-through hover:bg-badge-entity-bg/60'
            : entity.currentState === 'common'
              ? 'bg-badge-entity-bg text-badge-entity-fg border-badge-entity-bd/50'
              : entity.currentState === 'partial'
                ? 'bg-badge-entity-bg/70 text-badge-entity-fg/90 border-badge-entity-bd/40 border-dashed hover:bg-badge-entity-bg'
                : 'bg-badge-entity-bg/60 text-badge-entity-fg/80 border-badge-entity-bd/40 hover:bg-badge-entity-bg hover:border-badge-entity-bd'
        }`}
      >
        <span className={isRemoved ? 'line-through' : 'truncate'}>{label}</span>

        {entity.currentState !== 'none' && !isRemoved && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleRemoveEntity(entity.id);
            }}
            className="ml-1 hover:opacity-70 transition-opacity shrink-0"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </span>
    );
  };

  const entityTypeById = useMemo(() => {
    const map = new Map<number, string>();
    for (const e of allEntities) map.set(e.id, e.type_name);
    return map;
  }, [allEntities]);

  const resolvePairRef = (entId: number, entityId?: string, typeName?: string) =>
    formatEntityRef({ entity_id: entityId, type_name: typeName ?? entityTypeById.get(entId), id: entId });

  const renderPairPill = (p: PairState) => {
    const isRemoved = p.originalModelIds.length > 0 && !p.current;
    const isAdded = p.originalModelIds.length === 0 && p.current;
    const fromRef = resolvePairRef(p.pair.from_ent_id, p.pair.from_entity_id, p.pair.from_type_name);
    const toRef = resolvePairRef(p.pair.to_ent_id, p.pair.to_entity_id, p.pair.to_type_name);
    const label = `${fromRef} → ${toRef}`;
    return (
      <span
        key={`${p.pair.from_ent_id}:${p.pair.to_ent_id}`}
        onClick={() => handleTogglePair(p.pair.from_ent_id, p.pair.to_ent_id)}
        title={`${label}${p.pair.from_name ? ` (${p.pair.from_name} → ${p.pair.to_name ?? ''})` : ''}`}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] border truncate max-w-[260px] cursor-pointer transition-all ${
          isRemoved
            ? 'bg-badge-entity-bg/40 text-badge-entity-fg/40 border-badge-entity-bd/30 line-through hover:bg-badge-entity-bg/60'
            : isAdded
              ? 'bg-badge-entity-bg text-badge-entity-fg border-badge-entity-bd/50'
              : 'bg-badge-entity-bg/60 text-badge-entity-fg/80 border-badge-entity-bd/40 hover:bg-badge-entity-bg hover:border-badge-entity-bd'
        }`}
      >
        <span className={isRemoved ? 'line-through' : 'truncate'}>{label}</span>
        <button
          onClick={(e) => {
            e.stopPropagation();
            handleTogglePair(p.pair.from_ent_id, p.pair.to_ent_id);
          }}
          className="ml-1 hover:opacity-70 transition-opacity shrink-0"
        >
          <X className="w-3 h-3" />
        </button>
      </span>
    );
  };

  const renderEntitySelect = (
    label: string,
    value: number | null,
    onChange: (v: number | null) => void
  ) => (
    <div className="flex-1">
      <label className="text-xs text-foreground-subtle mb-1 block">{label}</label>
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        className="w-full px-2 py-1.5 rounded border border-border-strong bg-surface-card text-foreground-default text-sm focus:outline-none focus:border-focus-ring"
      >
        <option value="">Select entity…</option>
        {filteredAllEntities.map((e) => (
          <option key={e.id} value={e.id}>{entityLabel(e)}</option>
        ))}
      </select>
    </div>
  );

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="!w-[60vw] !max-w-none max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{pairMode ? 'Manage Edge-Entity Pairs' : 'Manage Model Entities'}</DialogTitle>
          <p className="text-sm text-foreground-faint mt-2">
            {selectedModelIds.length} mental model(s) selected
            {pairMode && ' — edge-scope: exact (source → target) entity pairs'}
          </p>
        </DialogHeader>

        <div className="relative">
          <Boxes className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-foreground-subtle pointer-events-none" />
          <input
            type="text"
            placeholder={pairMode ? 'Filter by entity id, name or type...' : 'Filter by entity id, name or type...'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-3 py-2 rounded border border-border-strong bg-surface-card text-foreground-default placeholder-foreground-placeholder focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle transition-colors"
          />
        </div>

        {pairMode ? (
          <div className="space-y-6 overflow-y-auto flex-1">
            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">Attached Pairs</h3>
              <div className="max-h-40 overflow-y-auto">
                {loading ? (
                  <p className="text-xs text-foreground-subtle italic">Loading pairs...</p>
                ) : pairs.filter((p) => p.current).length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {pairs.filter((p) => p.current).map(renderPairPill)}
                  </div>
                ) : (
                  <p className="text-xs text-foreground-subtle italic">No pairs attached — template expands to all edges</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">Marked for Removal</h3>
              <div className="max-h-32 overflow-y-auto">
                {pairs.filter((p) => p.originalModelIds.length > 0 && !p.current).length > 0 ? (
                  <div className="flex flex-wrap gap-2 opacity-60">
                    {pairs.filter((p) => p.originalModelIds.length > 0 && !p.current).map(renderPairPill)}
                  </div>
                ) : (
                  <p className="text-xs text-foreground-subtle italic">No pairs marked for removal</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">Add Pair</h3>
              <div className="flex items-end gap-2">
                {renderEntitySelect('Source (from)', fromPick, setFromPick)}
                <ArrowRight className="w-4 h-4 text-foreground-subtle mb-2 shrink-0" />
                {renderEntitySelect('Target (to)', toPick, setToPick)}
                <Button
                  onClick={handleAddPair}
                  disabled={fromPick == null || toPick == null || loading}
                  className="h-8 px-3 inline-flex items-center gap-1 border border-accent-primary-bd text-accent-primary-fg bg-surface-card hover:bg-surface-hover disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </Button>
              </div>
            </div>

            <p className="text-xs text-foreground-faint">
              Pairs are exact (from, to) entity combinations. With no pairs attached, the template applies to all edges in the graph.
            </p>
          </div>
        ) : (
          <div className="space-y-6 overflow-y-auto flex-1">
            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">On All Models</h3>
              <div className="max-h-32 overflow-y-auto">
                {loading ? (
                  <p className="text-xs text-foreground-subtle italic">Loading entities...</p>
                ) : commonEntities.length > 0 ? (
                  <div className="flex flex-wrap gap-2">{commonEntities.map(renderPill)}</div>
                ) : (
                  <p className="text-xs text-foreground-subtle italic">No entities on all models</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">On Some Models</h3>
              <div className="max-h-32 overflow-y-auto">
                {loading ? (
                  <p className="text-xs text-foreground-subtle italic">Loading entities...</p>
                ) : partialEntities.length > 0 ? (
                  <div className="flex flex-wrap gap-2">{partialEntities.map(renderPill)}</div>
                ) : (
                  <p className="text-xs text-foreground-subtle italic">No entities on some models</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">Marked for Removal</h3>
              <div className="max-h-32 overflow-y-auto">
                {loading ? (
                  <p className="text-xs text-foreground-subtle italic">Loading entities...</p>
                ) : removedEntities.length > 0 ? (
                  <div className="flex flex-wrap gap-2 opacity-60">{removedEntities.map(renderPill)}</div>
                ) : (
                  <p className="text-xs text-foreground-subtle italic">No entities marked for removal</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">Available to Add</h3>
              <div className="max-h-32 overflow-y-auto">
                {loading ? (
                  <p className="text-xs text-foreground-subtle italic">Loading entities...</p>
                ) : availableEntities.length > 0 ? (
                  <div className="flex flex-wrap gap-2">{availableEntities.map(renderPill)}</div>
                ) : (
                  <p className="text-xs text-foreground-subtle italic">All entities are assigned</p>
                )}
              </div>
            </div>

            {entities.length === 0 && !loading && (
              <div className="text-center text-foreground-subtle py-8">No entities available</div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-6 border-t border-border-default">
          <Button variant="ghost" onClick={onClose} className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card">
            Close
          </Button>
          <Button
            onClick={pairMode ? handleSavePairMode : handleSaveNodeMode}
            disabled={loading}
            className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default"
          >
            {loading ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

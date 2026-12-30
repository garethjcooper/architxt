'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { mentalModelsApi } from '@/lib/api/client';
import {
  type DerivedMentalModel,
  type Entity,
  type MentalModel,
  type MentalModelEntityOverrides,
} from '@/lib/types/index';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatEntityRef } from '@/lib/utils';
import { AqlEditor, type EntityLike as AqlEntityLike, type EdgeLike as AqlEdgeLike } from '@/components/aql-editor';
import { taxonomyRootPill, TAXONOMY_ROOTS } from '@/lib/taxonomy-rules';

const ROOT_NAMES = new Set<string>(Object.values(TAXONOMY_ROOTS));
import { DerivedModelsPanel } from '@/components/derived-models-panel';

import { ManageDerivedModelConfigDialog } from '@/components/manage-derived-model-config-dialog';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { DerivedModelHealthDialog } from '@/components/derived-model-health-dialog';


const inputClass =
  '!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle';

const ENTITY_NAME_PLACEHOLDER = '{entity-name}';
const ENTITY_ID_PLACEHOLDER = '{entity-id}';
const ENTITY_TYPE_PLACEHOLDER = '{entity-type}';

export interface BaseConfig {
  ext_id: string | null;
  name: string | null;
  source_query: string | null;
  refresh_mode: 'full' | 'delta';
  refresh_after_consolidation: boolean;
  exclude_all_mental_models: boolean;
  max_tokens: number;
  budget: 'low' | 'mid' | 'high';
  fact_types: string[];
}

interface ModelDetailsDialogProps {
  model: MentalModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => void;
  availableEntities?: AqlEntityLike[];
  availableEdges?: AqlEdgeLike[];
}

function substitutePlaceholders(template: string | null, entity: Entity): string {
  if (!template) return '';
  return template
    .replaceAll(ENTITY_NAME_PLACEHOLDER, entity.name ?? '')
    .replaceAll(ENTITY_ID_PLACEHOLDER, entity.entity_id ?? '')
    .replaceAll(ENTITY_TYPE_PLACEHOLDER, entity.type_name ?? '');
}

function parseMaxTokens(value: string, fallback: number): number {
  const n = Number(value.trim());
  if (Number.isInteger(n) && n >= 1 && n <= 8192) return n;
  return fallback;
}

function buildBaseConfig(
  model: MentalModel,
  local: Partial<BaseConfig> = {}
): BaseConfig {
  return {
    ext_id: local.ext_id ?? model.ext_id ?? null,
    name: local.name ?? model.name ?? null,
    source_query: local.source_query ?? model.source_query ?? null,
    refresh_mode: local.refresh_mode ?? model.refresh_mode ?? 'full',
    refresh_after_consolidation:
      local.refresh_after_consolidation ?? model.refresh_after_consolidation ?? false,
    exclude_all_mental_models:
      local.exclude_all_mental_models ?? model.exclude_all_mental_models ?? false,
    max_tokens: local.max_tokens ?? model.max_tokens ?? 2048,
    budget: local.budget ?? model.budget ?? 'mid',
    fact_types: local.fact_types ?? model.fact_types ?? ['observation'],
  };
}

function buildDerivedRow(
  entity: Entity,
  model: MentalModel,
  baseConfig: BaseConfig
): DerivedMentalModel {
  const overrides = entity.overrides ?? {};
  return {
    id: -(entity.id),
    ext_id: substitutePlaceholders(baseConfig.ext_id, entity),
    name: substitutePlaceholders(baseConfig.name, entity),
    source_query: substitutePlaceholders(baseConfig.source_query, entity),
    viewp_description: model.viewp_description ?? null,
    viewp_meta: null,
    refresh_mode: overrides.refresh_mode ?? baseConfig.refresh_mode,
    refresh_after_consolidation:
      overrides.refresh_after_consolidation ?? baseConfig.refresh_after_consolidation,
    exclude_all_mental_models:
      overrides.exclude_all_mental_models ?? baseConfig.exclude_all_mental_models,
    exclude_mental_model_list: null,
    max_tokens: overrides.max_tokens ?? baseConfig.max_tokens,
    budget: baseConfig.budget,
    fact_types: baseConfig.fact_types,
    tags_match_mode: model.tags_match_mode,
    is_template: false,
    is_system_template: false,
    is_derived: true,
    derived_entity: entity,
    tags: [],
    entities: [],
    created_at: model.created_at,
    updated_at: model.updated_at,
  };
}

function buildDerivedRows(model: MentalModel, baseConfig: BaseConfig): DerivedMentalModel[] {
  return (model.entities ?? []).map((entity) => buildDerivedRow(entity, model, baseConfig));
}

export function ModelDetailsDialog({ model, open, onOpenChange, onUpdated, availableEntities = [], availableEdges = [] }: ModelDetailsDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [name, setName] = useState(model.name ?? '');
  const [sourceQuery, setSourceQuery] = useState(model.source_query ?? '');
  const [description, setDescription] = useState(model.viewp_description ?? '');
  const [systemTemplateDefaults, setSystemTemplateDefaults] = useState<
    { role: string; ext_id: string; name: string; source_query: string }[] | null
  >(null);
  const [refreshMode, setRefreshMode] = useState<'full' | 'delta'>(model.refresh_mode ?? 'full');
  const [refreshAfterConsolidation, setRefreshAfterConsolidation] = useState(
    model.refresh_after_consolidation ?? false
  );
  const [excludeAll, setExcludeAll] = useState(model.exclude_all_mental_models ?? false);
  const [excludeList, setExcludeList] = useState(model.exclude_mental_model_list ?? '');
  const [maxTokens, setMaxTokens] = useState(model.max_tokens?.toString() ?? '2048');
  const [maxTokensError, setMaxTokensError] = useState<string | null>(null);
  const [budget, setBudget] = useState<'low' | 'mid' | 'high'>(model.budget ?? 'mid');
  const [factTypes, setFactTypes] = useState<string[]>(model.fact_types ?? ['observation']);
  const [tagsMatchMode, setTagsMatchMode] = useState<
    'all_strict' | 'any_strict' | 'all' | 'any' | 'exact'
  >(model.tags_match_mode ?? 'any_strict');
  const [isTemplate, setIsTemplate] = useState(model.is_template ?? false);
  const isSystemTemplate = model.is_system_template;
  // Derived panel only applies to standard ('none'-scope) templates bound to
  // entities. Contextual (node/edge-scope) templates are managed solely by
  // the contextual graph sync, so they don't get the derived-instances panel.
  const isContextualScope = (model.derivation_scope ?? 'none') !== 'none';
  const showDerivedPanel = model.is_template === true && !isContextualScope && (model.entities?.length ?? 0) > 0 && !isSystemTemplate;

  // Scope lives on the model.
  const [derivationScope, setDerivationScope] = useState<'node' | 'edge' | 'none'>(
    () => model.derivation_scope ?? 'none'
  );

  const effectiveName = name;

  const [derived, setDerived] = useState<DerivedMentalModel[]>(() =>
    showDerivedPanel ? buildDerivedRows(model, buildBaseConfig(model)) : []
  );
  const [selectedDerived, setSelectedDerived] = useState<DerivedMentalModel[]>([]);
  const [derivedConfigOpen, setDerivedConfigOpen] = useState(false);
  const [derivedHealthOpen, setDerivedHealthOpen] = useState(false);
  const [confirmTemplateOffOpen, setConfirmTemplateOffOpen] = useState(false);

  const baseConfig: BaseConfig = useMemo(
    () => ({
      ext_id: model.ext_id,
      name: effectiveName.trim() || null,
      source_query: sourceQuery.trim() || null,
      refresh_mode: refreshMode,
      refresh_after_consolidation: refreshAfterConsolidation,
      exclude_all_mental_models: excludeAll,
      max_tokens: parseMaxTokens(maxTokens, model.max_tokens ?? 2048),
      budget,
      fact_types: factTypes,
    }),
    [model.ext_id, effectiveName, sourceQuery, refreshMode, refreshAfterConsolidation, excludeAll, maxTokens, model.max_tokens, budget, factTypes]
  );

  const derivedRef = useRef(derived);
  derivedRef.current = derived;

  const baseConfigRef = useRef(baseConfig);
  baseConfigRef.current = baseConfig;

  // When the modal opens, reset all local state from the model.
  useEffect(() => {
    if (!open || !model) return;
    setName(model.name ?? '');
    setSourceQuery(model.source_query ?? '');
    setDescription(model.viewp_description ?? '');
    setRefreshMode(model.refresh_mode ?? 'full');
    setRefreshAfterConsolidation(model.refresh_after_consolidation ?? false);
    setExcludeAll(model.exclude_all_mental_models ?? false);
    setExcludeList(model.exclude_mental_model_list ?? '');
    setMaxTokens(model.max_tokens?.toString() ?? '2048');
    setMaxTokensError(null);
    setTagsMatchMode(model.tags_match_mode ?? 'all_strict');
    setIsTemplate(model.is_template ?? false);
    setDerivationScope(model.derivation_scope ?? 'none');
    setDerived(
      showDerivedPanel ? buildDerivedRows(model, buildBaseConfig(model)) : []
    );
    setSelectedDerived([]);
    setDerivedConfigOpen(false);
    setDerivedHealthOpen(false);
    if (model.is_system_template) {
      mentalModelsApi
        .getSystemTemplateDefaults()
        .then((defaults) => setSystemTemplateDefaults(defaults))
        .catch(() => setSystemTemplateDefaults(null));
    } else {
      setSystemTemplateDefaults(null);
    }
  }, [open, model]);

  // If entities are added/removed while the modal is open, rebuild derived
  // rows. Existing rows are preserved so live edits survive. Skip when the
  // derived panel is not shown for this template role.
  useEffect(() => {
    if (!open || !model || !showDerivedPanel) return;
    setDerived((prev) => {
      const existingById = new Map(prev.map((d) => [d.derived_entity.id, d]));
      const next: DerivedMentalModel[] = [];
      for (const entity of model.entities ?? []) {
        const existing = existingById.get(entity.id);
        next.push(existing ?? buildDerivedRow(entity, model, baseConfigRef.current));
      }
      return next;
    });
  }, [model.entities, open]);

  const baselineDerived = useMemo(
    () => (showDerivedPanel ? buildDerivedRows(model, buildBaseConfig(model)) : []),
    [model, showDerivedPanel]
  );

  const derivedChanged = useMemo(() => {
    if (derived.length !== baselineDerived.length) return true;
    for (let i = 0; i < derived.length; i++) {
      const a = derived[i];
      const b = baselineDerived[i];
      if (
        a.refresh_mode !== b.refresh_mode ||
        a.refresh_after_consolidation !== b.refresh_after_consolidation ||
        a.exclude_all_mental_models !== b.exclude_all_mental_models ||
        a.max_tokens !== b.max_tokens ||
        a.ext_id !== b.ext_id ||
        a.name !== b.name ||
        a.source_query !== b.source_query
      ) {
        return true;
      }
    }
    return false;
  }, [derived, baselineDerived]);

  const parsedMaxTokens = parseMaxTokens(maxTokens, model.max_tokens ?? 2048);

  const hasChanges =
    (!isSystemTemplate && effectiveName.trim() !== (model.name ?? '').trim()) ||
    sourceQuery.trim() !== (model.source_query ?? '').trim() ||
    (description ?? '').trim() !== (model.viewp_description ?? '').trim() ||
    refreshMode !== (model.refresh_mode ?? 'full') ||
    refreshAfterConsolidation !== (model.refresh_after_consolidation ?? false) ||
    excludeAll !== (model.exclude_all_mental_models ?? false) ||
    excludeList !== (model.exclude_mental_model_list ?? '') ||
    parsedMaxTokens !== (model.max_tokens ?? 2048) ||
    tagsMatchMode !== (model.tags_match_mode ?? 'all_strict') ||
    budget !== (model.budget ?? 'mid') ||
    JSON.stringify([...factTypes].sort()) !== JSON.stringify([...(model.fact_types ?? ['observation'])].sort()) ||
    (!isSystemTemplate && isTemplate !== (model.is_template ?? false)) ||
    (showDerivedPanel && derivedChanged);

  const templateValidation = useMemo(() => {
    if (!isTemplate) return null;
    if (isSystemTemplate) return null;
    if (!/\{entity-(id|name|type)|node-(id|name)|source-(id|name)|target-(id|name)|seed-(id|name)|batch\}/.test(model.ext_id ?? '')) {
      return 'Template mode requires a supported placeholder in External ID. Supported: {entity-id}, {entity-name}, {entity-type}, {node-id}, {node-name}, {source-id}, {source-name}, {target-id}, {target-name}, {seed-id}, {seed-name}, {batch}.';
    }
    return null;
  }, [isTemplate, isSystemTemplate, model.ext_id]);

  // Collect all form-level validation messages for the top banner.
  const formValidationItems = useMemo(() => {
    const items: string[] = [];
    if (!effectiveName.trim()) items.push('Name is required.');
    if (!sourceQuery.trim()) items.push('Source query is required.');
    if (maxTokensError) items.push(maxTokensError);
    if (templateValidation) items.push(templateValidation);
    return items;
  }, [effectiveName, sourceQuery, maxTokensError, templateValidation]);

  const hasFormValidationErrors = formValidationItems.length > 0;

  const handleScopeChange = (value: string) => {
    const scope = value as 'node' | 'edge' | 'none';
    setDerivationScope(scope);
    if (scope !== 'none' && !isTemplate) setIsTemplate(true);
  };

  const willDisableTemplateOnSave =
    model.is_template === true && isTemplate === false && (model.entities?.length ?? 0) > 0;

  const updateDerivedPlaceholders = (nextBaseConfig: BaseConfig) => {
    setDerived((prev) =>
      prev.map((d) => ({
        ...d,
        ext_id: substitutePlaceholders(nextBaseConfig.ext_id, d.derived_entity),
        name: substitutePlaceholders(nextBaseConfig.name, d.derived_entity),
        source_query: substitutePlaceholders(nextBaseConfig.source_query, d.derived_entity),
      }))
    );
  };

  const handleNameChange = (value: string) => {
    setName(value);
    updateDerivedPlaceholders({
      ...baseConfig,
      name: value.trim() || null,
    });
  };

  const handleSourceQueryChange = (value: string) => {
    setSourceQuery(value);
    updateDerivedPlaceholders({
      ...baseConfig,
      source_query: value.trim() || null,
    });
  };

  const handleResetSourceQuery = () => {
    const defaultDef = systemTemplateDefaults?.find((d) => d.ext_id === model.ext_id);
    if (!defaultDef) return;
    handleSourceQueryChange(defaultDef.source_query);
  };

  const handleRefreshModeChange = (value: 'full' | 'delta') => {
    setRefreshMode(value);
    setDerived((prev) => prev.map((d) => ({ ...d, refresh_mode: value })));
  };

  const handleRefreshAfterConsolidationChange = (value: boolean) => {
    setRefreshAfterConsolidation(value);
    setDerived((prev) => prev.map((d) => ({ ...d, refresh_after_consolidation: value })));
  };

  const handleExcludeAllChange = (value: boolean) => {
    setExcludeAll(value);
    setDerived((prev) => prev.map((d) => ({ ...d, exclude_all_mental_models: value })));
  };

  const handleMaxTokensChange = (value: string) => {
    setMaxTokens(value);
    const parsed = parseMaxTokens(value, model.max_tokens ?? 2048);
    setMaxTokensError(
      Number(value.trim()) === parsed ? null : 'Max tokens must be an integer between 1 and 8192'
    );
    setDerived((prev) => prev.map((d) => ({ ...d, max_tokens: parsed })));
  };

  const handleIsTemplateChange = (value: boolean) => {
    if (isSystemTemplate) return;
    setIsTemplate(value);
    if (value && derived.length === 0) {
      setDerived(buildDerivedRows(model, baseConfig));
    }
    if (!value) {
      setDerivationScope('none');
    }
  };

  const handleSave = async () => {
    if (!effectiveName.trim() || !sourceQuery.trim()) {
      toast.error('Name and Source Query are required');
      return;
    }
    const parsed = parseMaxTokens(maxTokens, model.max_tokens ?? 2048);
    if (Number(maxTokens.trim()) !== parsed) {
      toast.error('Max tokens must be an integer between 1 and 8192');
      setMaxTokensError('Max tokens must be an integer between 1 and 8192');
      return;
    }
    if (willDisableTemplateOnSave) {
      setConfirmTemplateOffOpen(true);
      return;
    }
    await executeSave();
  };

  const executeSave = async () => {
    if (!effectiveName.trim() || !sourceQuery.trim()) {
      toast.error('Name and Source Query are required');
      return;
    }
    const parsed = parseMaxTokens(maxTokens, model.max_tokens ?? 2048);
    if (Number(maxTokens.trim()) !== parsed) {
      toast.error('Max tokens must be an integer between 1 and 8192');
      setMaxTokensError('Max tokens must be an integer between 1 and 8192');
      return;
    }
    setIsSaving(true);
    try {
      const updates: Record<string, any> = {};
      if (!isSystemTemplate && effectiveName.trim() !== (model.name ?? '')) updates.name = effectiveName.trim();
      if (sourceQuery.trim() !== (model.source_query ?? '')) updates.source_query = sourceQuery.trim();
      const nextDescription = (description ?? '').trim();
      if (nextDescription !== (model.viewp_description ?? '').trim()) {
        updates.viewp_description = nextDescription || null;
      }
      if (refreshMode !== (model.refresh_mode ?? 'full')) updates.refresh_mode = refreshMode;
      if (refreshAfterConsolidation !== (model.refresh_after_consolidation ?? false)) {
        updates.refresh_after_consolidation = refreshAfterConsolidation;
      }
      if (excludeAll !== (model.exclude_all_mental_models ?? false)) updates.exclude_all_mental_models = excludeAll;
      if (parsed !== (model.max_tokens ?? 2048)) updates.max_tokens = parsed;
      const nextExcludeList = excludeList.trim();
      const currentExcludeList = model.exclude_mental_model_list ?? '';
      if (nextExcludeList !== currentExcludeList) {
        updates.exclude_mental_model_list = nextExcludeList || null;
      }
      if (tagsMatchMode !== (model.tags_match_mode ?? 'all_strict')) updates.tags_match_mode = tagsMatchMode;
      if (budget !== (model.budget ?? 'mid')) updates.budget = budget;
      const currentFactTypes = model.fact_types ?? ['observation'];
      if (JSON.stringify([...factTypes].sort()) !== JSON.stringify([...currentFactTypes].sort())) {
        updates.fact_types = factTypes;
      }
      if (!isSystemTemplate && isTemplate !== (model.is_template ?? false)) updates.is_template = isTemplate;
      // derivation_scope is immutable after creation (enforced server-side);
      // the details dialog never sends it.

      if (Object.keys(updates).length > 0) {
        await mentalModelsApi.update(model.id, updates);
        toast.success('Mental model updated');
      }

      if (isTemplate && derived.length > 0) {
        const groups = new Map<string, { entityIds: number[]; overrides: MentalModelEntityOverrides }>();
        for (const d of derived) {
          const overrides: MentalModelEntityOverrides = {
            refresh_mode: d.refresh_mode,
            refresh_after_consolidation: d.refresh_after_consolidation,
            exclude_all_mental_models: d.exclude_all_mental_models,
            max_tokens: d.max_tokens,
          };
          const key = JSON.stringify(overrides);
          if (!groups.has(key)) {
            groups.set(key, { entityIds: [], overrides });
          }
          groups.get(key)!.entityIds.push(d.derived_entity.id);
        }
        await Promise.all(
          Array.from(groups.values()).map((group) =>
            mentalModelsApi.batchUpdateEntityOverrides(model.id, group.entityIds, group.overrides)
          )
        );
        toast.success('Derived instance settings updated');
      }

      onUpdated();
    } catch (err: any) {
      toast.error(err.message || 'Failed to update');
    } finally {
      setIsSaving(false);
    }
  };

  const formBody = (
    <div className="flex flex-col gap-6">
      {/* Editable Fields */}
      <div className="space-y-6 shrink-0">
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Label className="text-xs uppercase text-foreground-subtle font-medium">Entity Template</Label>
              {isSystemTemplate && (
                <span className="text-[10px] px-1.5 py-0.5 rounded border bg-badge-neutral-bg text-badge-neutral-fg border-badge-neutral-bd">
                  System template
                </span>
              )}
            </div>
            <p className="text-[10px] text-foreground-subtle">Derive one mental model per related entity</p>
            {templateValidation && (
              <p className="text-[10px] text-destructive-fg mt-0.5">{templateValidation}</p>
            )}
          </div>
          <Switch checked={isTemplate} onCheckedChange={handleIsTemplateChange} disabled={isSystemTemplate} />
        </div>

          {isTemplate && (
          <div className="space-y-2">
            <Label htmlFor="mm-detail-derivation-scope" className="text-xs uppercase text-foreground-subtle font-medium">
              Derivation Scope
            </Label>
            <select
              id="mm-detail-derivation-scope"
              value={derivationScope}
              disabled
              onChange={(e) => handleScopeChange(e.target.value)}
              className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-50"
            >
              <option value="none">None</option>
              <option value="node">Node</option>
              <option value="edge">Edge</option>
            </select>
            <p className="text-[10px] text-foreground-subtle">
              Where this template's patches attach in the contextual graph: a node ref, an undirected edge, or none. Fixed at creation — the server rejects scope changes (409 SCOPE_IMMUTABLE).
            </p>
          </div>
          )}

        {hasFormValidationErrors ? (
          <div className="rounded-md border border-destructive-border bg-destructive-bg p-3 text-xs text-destructive-fg">
            <p className="font-medium">Validation required</p>
            <ul className="mt-1 list-disc list-inside space-y-0.5">
              {formValidationItems.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="mm-detail-ext-id" className="text-xs uppercase text-foreground-subtle font-medium">
              External ID
            </Label>
            <p id="mm-detail-ext-id" className="text-sm text-foreground-default font-mono truncate">
              {model.ext_id || '-'}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="mm-detail-name" className="text-xs uppercase text-foreground-subtle font-medium">
              Name *
            </Label>
            <Input
              id="mm-detail-name"
              value={name}
              disabled={isSystemTemplate}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="Display name"
              className={inputClass}
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="mm-detail-source-query" className="text-xs uppercase text-foreground-subtle font-medium">
              Source Query *
            </Label>
          </div>
          <AqlEditor
            id="mm-detail-source-query"
            value={sourceQuery}
            onChange={(value) => handleSourceQueryChange(value)}
            disabled={false}
            placeholder="AQL query used to source this model"
            availableEntities={availableEntities}
            availableEdges={availableEdges}
            className={inputClass}
            style={{ minHeight: '80px' }}
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="mm-detail-description" className="text-xs uppercase text-foreground-subtle font-medium">
              Description
            </Label>
          </div>
          <textarea
            id="mm-detail-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What this model's patches contain and which question they answer (shown to MCP callers)"
            className={`${inputClass} w-full min-h-0 h-[68px] resize-y`}
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="mm-detail-refresh-mode" className="text-xs uppercase text-foreground-subtle font-medium">
              Refresh Mode
            </Label>
            <select
              id="mm-detail-refresh-mode"
              value={refreshMode}
              onChange={(e) => handleRefreshModeChange(e.target.value as 'full' | 'delta')}
              className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle focus:ring-focus-ring-subtle outline-none"
            >
              <option value="full">Full</option>
              <option value="delta">Delta</option>
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="mm-detail-tags-match-mode" className="text-xs uppercase text-foreground-subtle font-medium">
              Tags Match
            </Label>
            <select
              id="mm-detail-tags-match-mode"
              value={tagsMatchMode}
              onChange={(e) => setTagsMatchMode(e.target.value as 'all_strict' | 'any_strict' | 'all' | 'any' | 'exact')}
              className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle focus:ring-focus-ring-subtle outline-none"
            >
              <option value="all_strict">All Strict</option>
              <option value="any_strict">Any Strict</option>
              <option value="all">All</option>
              <option value="any">Any</option>
              <option value="exact">Exact</option>
            </select>
            <p className="text-[10px] text-foreground-subtle">How tags on this model must match document tags</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="mm-detail-budget" className="text-xs uppercase text-foreground-subtle font-medium">Budget</Label>
            <select
              id="mm-detail-budget"
              value={budget}
              onChange={(e) => setBudget(e.target.value as 'low' | 'mid' | 'high')}
              className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none"
            >
              <option value="low">Low</option>
              <option value="mid">Mid</option>
              <option value="high">High</option>
            </select>
            <p className="text-[10px] text-foreground-subtle">Synthesis depth when this model runs</p>
          </div>
          <div className="space-y-2">
            <Label className="text-xs uppercase text-foreground-subtle font-medium">Fact Types</Label>
            <div className="flex flex-wrap items-center gap-3 border border-border-default rounded-lg p-3">
              {['world', 'experience', 'observation'].map((t) => (
                <label key={t} className="inline-flex items-center gap-1.5 text-xs text-foreground-faint cursor-pointer">
                  <Checkbox
                    checked={factTypes.includes(t)}
                    onCheckedChange={(checked) =>
                      setFactTypes((prev) =>
                        checked === true ? [...prev, t] : prev.filter((x) => x !== t)
                      )
                    }
                  />
                  {t}
                </label>
              ))}
            </div>
            <p className="text-[10px] text-foreground-subtle">Fact categories the model may draw on</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="flex items-center justify-between border border-border-default rounded-lg p-3">
            <div className="space-y-0.5">
              <Label className="text-xs uppercase text-foreground-subtle font-medium">Refresh after consolidation</Label>
              <p className="text-[10px] text-foreground-subtle">Run a refresh once consolidation completes</p>
            </div>
            <Switch
              checked={refreshAfterConsolidation}
              onCheckedChange={handleRefreshAfterConsolidationChange}
            />
          </div>
          <div className="flex items-center justify-between border border-border-default rounded-lg p-3">
            <div className="space-y-0.5">
              <Label className="text-xs uppercase text-foreground-subtle font-medium">Exclude All Mental Models</Label>
              <p className="text-[10px] text-foreground-subtle">Hide every other mental model from this one</p>
            </div>
            <Switch checked={excludeAll} onCheckedChange={handleExcludeAllChange} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="mm-detail-exclude-list" className="text-xs uppercase text-foreground-subtle font-medium">
              Exclude List
            </Label>
            <Input
              id="mm-detail-exclude-list"
              value={excludeList}
              onChange={(e) => setExcludeList(e.target.value)}
              placeholder="Comma-separated model IDs"
              className={inputClass}
              
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="mm-detail-max-tokens" className="text-xs uppercase text-foreground-subtle font-medium">
              Max Tokens
            </Label>
            <Input
              id="mm-detail-max-tokens"
              type="number"
              min={1}
              max={8192}
              step={1}
              value={maxTokens}
              onChange={(e) => handleMaxTokensChange(e.target.value)}
              placeholder="2048"
              className={inputClass}
              
            />
            {maxTokensError && (
              <p className="text-[10px] text-destructive-fg">{maxTokensError}</p>
            )}
          </div>
        </div>
      </div>

      {/* Read-only Metadata */}
      <div className="space-y-4 pt-2 border-t border-border-default shrink-0">
        <div className="space-y-2">
          <Label className="text-xs uppercase text-foreground-subtle font-medium">Taxonomy</Label>
          {(() => {
            const tax = (model.tags || []).filter((t) => t.kind === 'taxonomy');
            return tax.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {tax.map((t) => (
                  <span
                    key={t.id}
                    title={t.name}
                    className="px-2 py-0.5 rounded-full text-xs border"
                    style={taxonomyRootPill(t.parent_name ?? (ROOT_NAMES.has(t.name) ? t.name : null) ?? t.name)}
                  >
                    {t.display_name || t.name.replace(/^ARCHITXT-/, '')}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm text-foreground-subtle italic">-</p>
            );
          })()}
        </div>

        <div className="space-y-2">
          <Label className="text-xs uppercase text-foreground-subtle font-medium">Scopes</Label>
          {(() => {
            const scp = (model.tags || []).filter((t) => t.kind === 'scope');
            return scp.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {scp.map((t) => (
                  <span
                    key={t.id}
                    title={t.name}
                    className="px-2 py-0.5 rounded-full text-xs border"
                    style={taxonomyRootPill('ARCHITXT-SCOPE')}
                  >
                    {t.display_name || t.name.replace(/^ARCHITXT-SCOPE-/, '')}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm text-foreground-subtle italic">-</p>
            );
          })()}
        </div>

        <div className="space-y-2">
          <Label className="text-xs uppercase text-foreground-subtle font-medium">Tags</Label>
          {(() => {
            const plain = (model.tags || []).filter((t) => t.kind !== 'taxonomy' && t.kind !== 'scope');
            return plain.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {plain.map((t) => (
                  <span key={t.id} title={t.name} className="px-2.5 py-1 rounded-full bg-badge-caution-bg text-badge-caution-fg text-xs border border-badge-caution-bd">
                    {t.display_name || t.name}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm text-foreground-subtle italic">-</p>
            );
          })()}
        </div>

        <div className="space-y-2">
          <Label className="text-xs uppercase text-foreground-subtle font-medium">Entities</Label>
          {model.entities?.length ? (
            <div className="flex flex-wrap gap-1.5">
              {model.entities.map((e) => (
                <span
                  key={e.id}
                  className="px-2.5 py-1 rounded-full bg-badge-entity-bg text-badge-entity-fg text-xs border border-badge-entity-bd/50"
                >
                  {formatEntityRef(e)} — {e.name}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-sm text-foreground-subtle italic">-</p>
          )}
        </div>

        <div className="grid grid-cols-3 gap-4">
          <div className="space-y-1">
            <p className="text-xs uppercase text-foreground-subtle font-medium">ID</p>
            <p className="text-sm text-foreground-default font-mono">{model.id}</p>
          </div>
          <div className="space-y-1">
            <p className="text-xs uppercase text-foreground-subtle font-medium">Created</p>
            <p className="text-sm text-foreground-faint">
              {formatDistanceToNow(new Date(model.created_at), { addSuffix: true })}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-xs uppercase text-foreground-subtle font-medium">Updated</p>
            <p className="text-sm text-foreground-faint">
              {formatDistanceToNow(new Date(model.updated_at), { addSuffix: true })}
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  const actionBar = (
    <div className="shrink-0 px-6 py-4 border-t border-border-default flex justify-end gap-3">
      {isSystemTemplate && (
        <Button
          type="button"
          variant="outline"
          onClick={handleResetSourceQuery}
          disabled={!systemTemplateDefaults}
          className="text-foreground-muted border-border-strong hover:bg-surface-panel hover:text-foreground-default flex items-center gap-2 mr-auto"
        >
          <RotateCcw className="h-4 w-4" />
          Reset query to default
        </Button>
      )}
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
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && (derivedConfigOpen || derivedHealthOpen)) return;
    onOpenChange(nextOpen);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className={`${
            showDerivedPanel ? '!w-[85vw] !max-w-none' : 'sm:max-w-4xl'
          } max-h-[85vh] overflow-hidden p-0 flex flex-col`}
        >
          <DialogHeader className="shrink-0 px-6 pt-6">
            <DialogTitle className="text-xl font-semibold text-foreground-default">Mental Model Details</DialogTitle>
          </DialogHeader>

          {showDerivedPanel ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex-1 min-h-0 flex flex-row overflow-hidden">
                <div className="flex-1 min-w-0 overflow-y-auto py-4 px-6">{formBody}</div>
                <div className="w-1/2 min-w-[480px] p-4 flex flex-col gap-4 overflow-hidden">
                  <div className="shrink-0 border border-border-default rounded-lg p-3 bg-on-dark/[0.02]">
                    <p className="text-xs uppercase text-foreground-subtle font-medium">
                      Derived instances inherit the template configuration above.
                    </p>
                  </div>

                  <DerivedModelsPanel
                    model={model}
                    derived={derived}
                    className="flex-1 border border-border-default rounded-md overflow-hidden"
                    onConfigure={(selected) => {
                      setSelectedDerived(selected);
                      setDerivedConfigOpen(true);
                    }}
                    onHealth={(selected) => {
                      setSelectedDerived(selected);
                      setDerivedHealthOpen(true);
                    }}
                  />
                </div>
              </div>
              {actionBar}
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex-1 overflow-y-auto py-4 px-6">{formBody}</div>
              {actionBar}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ManageDerivedModelConfigDialog
        isOpen={derivedConfigOpen}
        onClose={() => {
          setDerivedConfigOpen(false);
          setSelectedDerived([]);
        }}
        derived={selectedDerived}
        onApply={(patch) => {
          setDerived((prev) =>
            prev.map((d) =>
              selectedDerived.some((sd) => sd.id === d.id) ? { ...d, ...patch } : d
            )
          );
        }}
      />

      <DerivedModelHealthDialog
        isOpen={derivedHealthOpen}
        onClose={() => {
          setDerivedHealthOpen(false);
          setSelectedDerived([]);
        }}
        derived={selectedDerived}
      />

      <ConfirmDialog
        open={confirmTemplateOffOpen}
        onOpenChange={setConfirmTemplateOffOpen}
        title="Turn off Entity Template?"
        description={`Turning off Entity Template will reset any per-entity override settings for ${
          model.entities?.length ?? 0
        } related ${model.entities?.length === 1 ? 'entity' : 'entities'}. The entity associations themselves will remain and can still be managed separately. Derived instances will no longer be generated.`}
        onConfirm={executeSave}
        confirmLabel="Turn Off & Save"
        cancelLabel="Cancel"
        variant="destructive"
      />
    </>
  );
}

export default ModelDetailsDialog;

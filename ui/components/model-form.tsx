'use client';

import { useState, useMemo, useEffect } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import type { MentalModel } from '@/lib/types/index';
import { AqlEditor, type EntityLike as AqlEntityLike, type EdgeLike as AqlEdgeLike } from '@/components/aql-editor';
import {
  getRoleTemplateRule,
  getRoleTemplateInstructions,
  extractRoleTemplatePrefix,
  buildRoleTemplateValue,
  validateRoleBasedTemplate,
} from '@/lib/validation/contextual-template';

const USER_ENTITY_DERIVED_ROLE = 'user_entity_derived';
const USER_ENTITY_DERIVED_LABEL = 'User entity derived';


const inputClass = "!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle";

interface ModelFormProps {
  initial?: MentalModel | null;
  mode: 'create' | 'edit';
  templateRoles?: { value: string; label: string; derivation_scope: string }[];
  availableEntities?: AqlEntityLike[];
  availableEdges?: AqlEdgeLike[];
  onSubmit: (data: {
    ext_id: string;
    name: string;
    source_query: string;
    refresh_mode: 'full' | 'delta';
    refresh_after_consolidation: boolean;
    exclude_all_mental_models: boolean;
    exclude_mental_model_list?: string;
    max_tokens: number;
    budget: 'low' | 'mid' | 'high';
    fact_types: string[];
    tags_match_mode: 'all_strict' | 'any_strict' | 'all' | 'any' | 'exact';
    is_template: boolean;
    template_role?: string;
    viewp_description?: string | null;
  }) => Promise<void>;
  onCancel: () => void;
  submitLabel: string;
}

function validateMaxTokens(value: string): { valid: true; value: number } | { valid: false; error: string } {
  const trimmed = value.trim();
  if (trimmed === '') {
    return { valid: false, error: 'Max tokens is required' };
  }
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1 || n > 8192) {
    return { valid: false, error: 'Max tokens must be an integer between 1 and 8192' };
  }
  return { valid: true, value: n };
}

export function ModelForm({ initial, mode, templateRoles, availableEntities = [], availableEdges = [], onSubmit, onCancel, submitLabel }: ModelFormProps) {
  const isSystemTemplate = initial?.is_system_template ?? false;

  const [sourceQuery, setSourceQuery] = useState(initial?.source_query ?? '');
  const [description, setDescription] = useState(initial?.viewp_description ?? '');
  const [refreshMode, setRefreshMode] = useState<'full' | 'delta'>(initial?.refresh_mode ?? 'full');
  const [refreshAfterConsolidation, setRefreshAfterConsolidation] = useState(initial?.refresh_after_consolidation ?? false);
  const [excludeAll, setExcludeAll] = useState(initial?.exclude_all_mental_models ?? false);
  const [excludeList, setExcludeList] = useState(initial?.exclude_mental_model_list ?? '');
  const [maxTokens, setMaxTokens] = useState(initial?.max_tokens?.toString() ?? '2048');
  const [maxTokensError, setMaxTokensError] = useState<string | null>(null);
  const [budget, setBudget] = useState<'low' | 'mid' | 'high'>(initial?.budget ?? 'mid');
  const [factTypes, setFactTypes] = useState<string[]>(initial?.fact_types ?? ['observation']);
  const [tagsMatchMode, setTagsMatchMode] = useState<'all_strict' | 'any_strict' | 'all' | 'any' | 'exact'>(initial?.tags_match_mode ?? 'all_strict');
  const [isTemplate, setIsTemplate] = useState(initial?.is_template ?? false);
  const [templateRole, setTemplateRole] = useState(initial?.template_role || '');
  const [submitting, setSubmitting] = useState(false);

  // Reserved system roles cannot be minted manually; hide them from the create dropdown.
  const availableRoles = useMemo(() => {
    if (mode === 'edit') return templateRoles ?? [];
    return (templateRoles ?? []).filter((r) => !r.value.startsWith('sys_'));
  }, [templateRoles, mode]);

  const selectedRole = useMemo(
    () => availableRoles.find((r) => r.value === templateRole) ?? null,
    [availableRoles, templateRole]
  );

  const roleScope = selectedRole?.derivation_scope ?? null;
  const roleRule = roleScope ? getRoleTemplateRule(roleScope) : null;

  // For role-based templates the user edits a prefix and the mandatory tail is appended.
  const [rawExtId, setRawExtId] = useState(initial?.ext_id ?? '');
  const [rawName, setRawName] = useState(initial?.name ?? '');
  const [extIdPrefix, setExtIdPrefix] = useState('');
  const [namePrefix, setNamePrefix] = useState('');

  useEffect(() => {
    if (!roleScope) {
      setExtIdPrefix('');
      setNamePrefix('');
      return;
    }
    const nextExtPrefix = extractRoleTemplatePrefix(roleScope, 'extId', initial?.ext_id ?? '') ?? '';
    const nextNamePrefix = extractRoleTemplatePrefix(roleScope, 'name', initial?.name ?? '') ?? '';
    setExtIdPrefix(nextExtPrefix);
    setNamePrefix(nextNamePrefix);
  }, [roleScope, initial?.ext_id, initial?.name]);

  const effectiveExtId = useMemo(() => {
    if (!roleScope || !roleRule) return rawExtId;
    return buildRoleTemplateValue(roleScope, 'extId', extIdPrefix) ?? roleRule.extIdTail;
  }, [roleScope, roleRule, extIdPrefix, rawExtId]);

  const effectiveName = useMemo(() => {
    if (!roleScope || !roleRule) return rawName;
    return buildRoleTemplateValue(roleScope, 'name', namePrefix) ?? roleRule.nameTail;
  }, [roleScope, roleRule, namePrefix, rawName]);

  const effectiveIsTemplate = isTemplate || !!templateRole;
  const roleControlsTemplate = !!templateRole;

  const genericTemplateValidation = useMemo(() => {
    if (!effectiveIsTemplate) return null;
    if (isSystemTemplate) return null;
    if (roleRule) return null; // role-based validation takes over
    if (!/\{entity-(id|name|type)|node-(id|name)|source-(id|name)|target-(id|name)|seed-(id|name)|batch\}/.test(`${effectiveExtId}${effectiveName}`)) {
      return "Template mode requires a supported placeholder in Template Id (External ID) or Name. Supported: {entity-id}, {entity-name}, {entity-type}, {node-id}, {node-name}, {source-id}, {source-name}, {target-id}, {target-name}, {seed-id}, {seed-name}, {batch}.";
    }
    return null;
  }, [effectiveIsTemplate, isSystemTemplate, roleRule, effectiveExtId, effectiveName]);

  const roleTemplateValidation = useMemo(() => {
    if (!roleScope) return null;
    return validateRoleBasedTemplate(roleScope, {
      extId: effectiveExtId,
      name: effectiveName,
      sourceQuery,
    });
  }, [roleScope, effectiveExtId, effectiveName, sourceQuery]);

  const roleRequirementHint = useMemo(() => {
    if (!selectedRole) return null;
    return `Role "${selectedRole.label}" (${selectedRole.derivation_scope}) requires Entity Template mode.`;
  }, [selectedRole]);

  const roleInstructions = useMemo(() => {
    if (!roleScope) return null;
    return getRoleTemplateInstructions(roleScope);
  }, [roleScope]);

  const handleIsTemplateChange = (v: boolean) => {
    if (isSystemTemplate || roleControlsTemplate) return;
    setIsTemplate(v);
    if (v && !templateRole) {
      const exists = availableRoles.find((r) => r.value === USER_ENTITY_DERIVED_ROLE);
      if (exists) {
        setTemplateRole(USER_ENTITY_DERIVED_ROLE);
      }
    }
    if (!v) {
      setTemplateRole('');
    }
  };

  const handleTemplateRoleChange = (value: string) => {
    setTemplateRole(value);
    if (value && !isTemplate) {
      setIsTemplate(true);
    }
    if (!value && isTemplate) {
      // Switching to Generic/no-role turns off Entity Template mode by default.
      // The user can re-enable it intentionally if they want a generic template.
      setIsTemplate(false);
    }
  };

  const canSubmit =
    effectiveExtId.trim() !== '' &&
    effectiveName.trim() !== '' &&
    sourceQuery.trim() !== '' &&
    !genericTemplateValidation &&
    !(roleTemplateValidation && !roleTemplateValidation.valid) &&
    !maxTokensError;

  // Collect all form-level validation messages for the top banner.
  const formValidationItems = useMemo(() => {
    const items: string[] = [];
    if (!effectiveExtId.trim()) items.push('External ID is required.');
    if (!effectiveName.trim()) items.push('Name is required.');
    if (!sourceQuery.trim()) items.push('Source query is required.');
    if (maxTokensError) items.push(maxTokensError);
    if (genericTemplateValidation) items.push(genericTemplateValidation);
    if (roleTemplateValidation && !roleTemplateValidation.valid) {
      items.push(...roleTemplateValidation.errors);
    }
    return items;
  }, [effectiveExtId, effectiveName, sourceQuery, maxTokensError, genericTemplateValidation, roleTemplateValidation]);

  const hasFormValidationErrors = formValidationItems.length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveExtId.trim() || !effectiveName.trim() || !sourceQuery.trim()) {
      toast.error('External ID, Name and Source Query are required');
      return;
    }
    const maxTokensValidation = validateMaxTokens(maxTokens);
    if (!maxTokensValidation.valid) {
      toast.error(maxTokensValidation.error);
      setMaxTokensError(maxTokensValidation.error);
      return;
    }
    if (genericTemplateValidation) {
      toast.error(genericTemplateValidation);
      return;
    }
    if (roleTemplateValidation && !roleTemplateValidation.valid) {
      toast.error(roleTemplateValidation.errors.join(' '));
      return;
    }
    try {
      setSubmitting(true);
      await onSubmit({
        ext_id: effectiveExtId.trim(),
        name: effectiveName.trim(),
        source_query: sourceQuery.trim(),
        refresh_mode: refreshMode,
        refresh_after_consolidation: refreshAfterConsolidation,
        exclude_all_mental_models: excludeAll,
        exclude_mental_model_list: excludeList.trim() || undefined,
        max_tokens: maxTokensValidation.value,
        budget,
        fact_types: factTypes,
        tags_match_mode: tagsMatchMode,
        is_template: effectiveIsTemplate,
        template_role: templateRole === USER_ENTITY_DERIVED_ROLE ? templateRole : templateRole || undefined,
        viewp_description: description.trim() || null,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save mental model');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 py-4">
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
          {roleInstructions ? (
            <div
              className={cn(
                'rounded-md border p-3 text-xs mt-2',
                hasFormValidationErrors
                  ? 'border-destructive-border bg-destructive-bg text-destructive-fg'
                  : 'border-badge-caution-bd bg-badge-caution-bg/50 text-badge-caution-fg'
              )}
            >
              <p className="font-medium">
                {hasFormValidationErrors ? 'Validation required' : `${selectedRole?.label} format requirements`}
              </p>
              <ul className="mt-1 list-disc list-inside space-y-0.5">
                {hasFormValidationErrors ? (
                  formValidationItems.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))
                ) : (
                  <li>{roleInstructions}</li>
                )}
              </ul>
            </div>
          ) : hasFormValidationErrors ? (
            <div className="rounded-md border border-destructive-border bg-destructive-bg p-3 text-xs text-destructive-fg mt-2">
              <p className="font-medium">Validation required</p>
              <ul className="mt-1 list-disc list-inside space-y-0.5">
                {formValidationItems.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {!genericTemplateValidation && !roleScope && isTemplate && (
            <p className="text-[10px] text-foreground-subtle mt-0.5">Generic templates also require a placeholder.</p>
          )}
        </div>
        <Switch
          checked={effectiveIsTemplate}
          onCheckedChange={(v) => handleIsTemplateChange(!!v)}
          disabled={isSystemTemplate || roleControlsTemplate}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="mm-ext-id" className="text-xs uppercase text-foreground-subtle font-medium">External ID *</Label>
          {roleRule ? (
            <div className="flex items-stretch rounded-lg overflow-hidden border border-border-strong focus-within:border-focus-ring focus-within:ring-2 focus-within:ring-focus-ring-subtle">
              <Input
                id="mm-ext-id"
                value={extIdPrefix}
                onChange={(e) => setExtIdPrefix(e.target.value)}
                placeholder="prefix"
                className="!rounded-none !border-0 !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle flex-1 min-w-0"
                
              />
              <span className="inline-flex items-center px-3 bg-surface-card text-foreground-faint text-xs font-mono whitespace-nowrap border-l border-border-default">
                {roleRule.extIdTail}
              </span>
            </div>
          ) : (
            <Input
              id="mm-ext-id"
              value={effectiveExtId}
              onChange={(e) => setRawExtId(e.target.value)}
              placeholder="e.g. mental-model-001"
              className={inputClass}
              
            />
          )}
          <p className="text-[10px] text-foreground-subtle font-mono">{effectiveExtId}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="mm-name" className="text-xs uppercase text-foreground-subtle font-medium">Name *</Label>
          {roleRule ? (
            <div className="flex items-stretch rounded-lg overflow-hidden border border-border-strong focus-within:border-focus-ring focus-within:ring-2 focus-within:ring-focus-ring-subtle">
              <Input
                id="mm-name"
                value={namePrefix}
                onChange={(e) => setNamePrefix(e.target.value)}
                placeholder="prefix"
                disabled={isSystemTemplate}
                className="!rounded-none !border-0 !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle flex-1 min-w-0"
                
              />
              <span className="inline-flex items-center px-3 bg-surface-card text-foreground-faint text-xs whitespace-nowrap border-l border-border-default">
                {roleRule.nameTail}
              </span>
            </div>
          ) : (
            <Input
              id="mm-name"
              value={effectiveName}
              disabled={isSystemTemplate}
              onChange={(e) => setRawName(e.target.value)}
              placeholder="Display name"
              className={inputClass}
              
            />
          )}
          <p className="text-[10px] text-foreground-subtle">{effectiveName}</p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="mm-source-query" className="text-xs uppercase text-foreground-subtle font-medium">Source Query *</Label>
        </div>
        <AqlEditor
          id="mm-source-query"
          value={sourceQuery}
          onChange={(value) => setSourceQuery(value)}
          disabled={false}
          placeholder="Query used to source this model"
          availableEntities={availableEntities}
          availableEdges={availableEdges}
          className={inputClass}
          style={{ minHeight: '80px' }}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="mm-description" className="text-xs uppercase text-foreground-subtle font-medium">Description</Label>
        </div>
        <textarea
          id="mm-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What this model's patches contain and which question they answer (shown to MCP callers)"
          className={`${inputClass} w-full min-h-0 h-[68px] resize-y`}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="mm-template-role" className="text-xs uppercase text-foreground-subtle font-medium">Template Role</Label>
          <select
          id="mm-template-role"
          value={templateRole}
          disabled={mode === 'edit' || isSystemTemplate}
          onChange={(e) => handleTemplateRoleChange(e.target.value)}
          className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle focus:ring-focus-ring-subtle outline-none disabled:opacity-50"
          >
          <option value="">Generic / no role</option>
          {availableRoles?.map((role) => (
            <option key={role.value} value={role.value}>
              {role.label} ({role.derivation_scope})
            </option>
          ))}
          </select>
          <p className="text-[10px] text-foreground-subtle">
          {mode === 'edit' ? 'Role is immutable after creation.' : 'Assigns derivation scope and contextual behavior. Reserved system roles are hidden because they cannot be created manually.'}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="mm-refresh-mode" className="text-xs uppercase text-foreground-subtle font-medium">Refresh Mode</Label>
          <select
            id="mm-refresh-mode"
            value={refreshMode}
            onChange={(e) => setRefreshMode(e.target.value as 'full' | 'delta')}
            className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle focus:ring-focus-ring-subtle outline-none"
          >
            <option value="full">Full</option>
            <option value="delta">Delta</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="mm-tags-match-mode" className="text-xs uppercase text-foreground-subtle font-medium">Tags Match</Label>
          <select
            id="mm-tags-match-mode"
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
        <div className="flex items-center justify-between border border-border-default rounded-lg p-3">
          <div className="space-y-0.5">
            <Label className="text-xs uppercase text-foreground-subtle font-medium">Refresh after consolidation</Label>
            <p className="text-[10px] text-foreground-subtle">Run a refresh once consolidation completes</p>
          </div>
          <Switch
            checked={refreshAfterConsolidation}
            onCheckedChange={(v) => setRefreshAfterConsolidation(!!v)}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="mm-budget" className="text-xs uppercase text-foreground-subtle font-medium">Budget</Label>
          <select
            id="mm-budget"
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
            <Label className="text-xs uppercase text-foreground-subtle font-medium">Exclude All Mental Models</Label>
            <p className="text-[10px] text-foreground-subtle">Hide every other mental model from this one</p>
          </div>
          <Switch
            checked={excludeAll}
            onCheckedChange={(v) => setExcludeAll(!!v)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="mm-max-tokens" className="text-xs uppercase text-foreground-subtle font-medium">Max Tokens</Label>
          <Input
            id="mm-max-tokens"
            type="number"
            min={1}
            max={8192}
            step={1}
            value={maxTokens}
            onChange={(e) => {
              setMaxTokens(e.target.value);
              setMaxTokensError(null);
            }}
            placeholder="2048"
            className={inputClass}
            
          />
          {maxTokensError && (
            <p className="text-[10px] text-destructive-fg">{maxTokensError}</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4">
        <div className="space-y-2">
          <Label htmlFor="mm-exclude-list" className="text-xs uppercase text-foreground-subtle font-medium">Exclude List</Label>
          <Input
            id="mm-exclude-list"
            value={excludeList}
            onChange={(e) => setExcludeList(e.target.value)}
            placeholder="Comma-separated model IDs"
            className={inputClass}
            
          />
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
        <Button type="button" variant="ghost" onClick={onCancel} className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card">Close</Button>
        <Button type="submit" disabled={submitting || !canSubmit} className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2">
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

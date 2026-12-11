'use client';

import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { ChevronDown, ChevronRight, Loader2, Save, Lock } from 'lucide-react';
import { serversApi, mentalModelsApi } from '@/lib/api/client';
import { toast } from 'sonner';
import type { MentalModel, Server, ContextualGraphBankConfig } from '@/lib/types';

interface PatchesTabProps {
  server: Server | null;
  bankId: string | null;
  isActive: boolean;
  onSaved?: () => void;
}

interface TemplateModelRow {
  ext_id: string;
  name: string;
  description: string | null;
  scope: 'node' | 'edge' | 'none';
  system: boolean;
}

const GROUPS: Array<{ key: string; title: string }> = [
  { key: 'node', title: 'Nodes' },
  { key: 'edge', title: 'Edges' },
];

/** Ext_ids of the seeded system contextual-graph templates (see server CONTEXTUAL_GRAPH_TEMPLATES). */
const SYSTEM_TEMPLATE_EXT_IDS = new Set([
  'entity-summary-{entity-id}',
  'entity-capabilities-{entity-id}',
  'edge-ctx-{source-id}|{target-id}',
  'discover-{seed-id}',
]);

/**
 * Patches tab on the Context Graph page: which mental-model templates are
 * enabled for this bank's contextual graph, as a single collapsible list with
 * Nodes / Edges top-level groups (grouped by the model's derivation scope) and
 * the template models as sub-items. Both system and user-defined templates are
 * listed (discovery/seed-scoped models are intentionally excluded for now).
 * The checked set is persisted as restriction.deploy.allowed_models (a list of
 * template ext_ids) and is the scope the sync job uses when building the graph
 * (see addContext / cleanupDisallowedModels).
 */
export function PatchesTab({ server, bankId, isActive, onSaved }: PatchesTabProps) {
  const [models, setModels] = useState<TemplateModelRow[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  const [initialEnabled, setInitialEnabled] = useState<Set<string> | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set(['node', 'edge']));
  const [selectedExtId, setSelectedExtId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    setLoadingModels(true);
    mentalModelsApi
      .list()
      .then((list) => {
        if (cancelled) return;
        const seen = new Set<string>();
        setModels(
          (list || [])
            .filter((m): m is MentalModel & { is_template: true } => m.is_template === true)
            .filter((m) => (m.derivation_scope || 'none') !== 'none')
            .filter((m) => {
              if (seen.has(m.ext_id)) return false;
              seen.add(m.ext_id);
              return true;
            })
            .map((m) => ({
              ext_id: m.ext_id,
              name: m.name || m.ext_id,
              description: m.viewp_description || null,
              scope: (m.derivation_scope || 'none') as 'node' | 'edge' | 'none',
              system: m.is_system_template || SYSTEM_TEMPLATE_EXT_IDS.has(m.ext_id),
            })),
        );
      })
      .catch(() => {
        if (!cancelled) setModels([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isActive]);

  useEffect(() => {
    if (!server || !bankId) {
      setEnabled(new Set());
      setInitialEnabled(null);
      return;
    }
    const cfg = (server.contextual_graph_banks || []).find((c) => c.bank_id === bankId);
    const raw = cfg?.restriction?.deploy?.allowed_models || cfg?.restriction?.deploy?.allowed_model_types || [];
    // Legacy stored configs hold slug/role entries; map them to the system
    // template ext_ids the checkboxes are keyed on so they render as checked.
    const LEGACY_TO_EXT_ID: Record<string, string> = {
      'entity-summary': 'entity-summary-{entity-id}',
      'entity-capabilities': 'entity-capabilities-{entity-id}',
      'edge-ctx': 'edge-ctx-{source-id}|{target-id}',
      discover: 'discover-{seed-id}',
      sys_entity_summary: 'entity-summary-{entity-id}',
      sys_entity_capabilities: 'entity-capabilities-{entity-id}',
      sys_edge_context: 'edge-ctx-{source-id}|{target-id}',
      sys_discovery_context: 'discover-{seed-id}',
    };
    const set = new Set<string>(raw.map((e: string) => LEGACY_TO_EXT_ID[e] || e));
    setEnabled(set);
    setInitialEnabled(new Set(set));
  }, [server, bankId]);

  const modelsByGroup = useMemo(() => {
    const map = new Map<string, TemplateModelRow[]>();
    for (const g of GROUPS) map.set(g.key, []);
    for (const m of models) {
      const list = map.get(m.scope);
      if (list) list.push(m);
    }
    return map;
  }, [models]);

  // Deploy restrictions that can apply to a template row, from the bank config.
  // A row is restricted when it is NOT in allowed_models, or when
  // include_node_ids / exclude_node_ids constrain which nodes get patched.
  const deployRestriction = useMemo(() => {
    const cfg = (server?.contextual_graph_banks || []).find((c) => c.bank_id === bankId);
    return cfg?.restriction?.deploy || {};
  }, [server, bankId]);

  const allowedModelSet = useMemo(() => {
    const raw = deployRestriction.allowed_models || deployRestriction.allowed_model_types || [];
    return new Set<string>(raw);
  }, [deployRestriction]);

  const includeNodeIds = deployRestriction.include_node_ids;
  const excludeNodeIds = deployRestriction.exclude_node_ids;
  const hasNodeScopeRestriction =
    (Array.isArray(includeNodeIds) && includeNodeIds.length > 0) ||
    (Array.isArray(excludeNodeIds) && excludeNodeIds.length > 0);

  const isRestricted = (extId: string): boolean => {
    if (allowedModelSet.size > 0 && !allowedModelSet.has(extId)) return true;
    return hasNodeScopeRestriction;
  };

  /** Human-readable restriction entries related to a template row. */
  const restrictionsFor = (extId: string): string[] => {
    const items: string[] = [];
    if (allowedModelSet.size > 0 && !allowedModelSet.has(extId)) {
      items.push('not in deploy.allowed_models');
    }
    if (Array.isArray(includeNodeIds) && includeNodeIds.length > 0) {
      items.push(`deploy.include_node_ids (${includeNodeIds.length} node${includeNodeIds.length === 1 ? '' : 's'})`);
    }
    if (Array.isArray(excludeNodeIds) && excludeNodeIds.length > 0) {
      items.push(`deploy.exclude_node_ids (${excludeNodeIds.length} node${excludeNodeIds.length === 1 ? '' : 's'})`);
    }
    return items;
  };

  const hasChanges =
    initialEnabled !== null &&
    (enabled.size !== initialEnabled.size || [...enabled].some((id) => !initialEnabled.has(id)));

  const toggleGroup = (key: string) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggle = (extId: string) =>
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(extId)) next.delete(extId);
      else next.add(extId);
      return next;
    });

  const selectedModel = selectedExtId ? models.find((m) => m.ext_id === selectedExtId) ?? null : null;

  const handleSave = async () => {
    if (!server || !bankId) return;
    const others = (server.contextual_graph_banks || []).filter((c) => c.bank_id !== bankId);
    const existing = (server.contextual_graph_banks || []).find((c) => c.bank_id === bankId);
    if (!existing) {
      toast.error(`Bank ${bankId} is not managed by the contextual graph. Enable it via the edit (pencil) control first.`);
      return;
    }
    const nextConfigs: ContextualGraphBankConfig[] = [
      ...others,
      {
        ...existing,
        restriction: {
          ...(existing.restriction || {}),
          deploy: {
            ...(existing.restriction?.deploy || {}),
            allowed_models: [...enabled],
          },
        },
      },
    ];

    setSaving(true);
    try {
      await serversApi.update(server.id, { contextual_graph_banks: nextConfigs });
      setInitialEnabled(new Set(enabled));
      toast.success(`Patches saved for ${bankId}`);
      onSaved?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-3 pb-2 border-b border-border-default shrink-0">
        <p className="text-xs text-foreground-subtle flex-1">
          Mental-model templates enabled for this bank's contextual graph. Checked models define the patch scope used when building the graph.
        </p>
        <span className="text-xs font-mono text-accent-primary-fg bg-surface-inset border border-accent-primary-bd px-2 py-0.5 rounded">
          {enabled.size} enabled
        </span>
        <Button
          size="sm"
          onClick={handleSave}
          disabled={!server || !bankId || saving || !hasChanges}
          className="h-8 px-2.5 bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>

      <div className="flex-1 min-h-0 flex mt-2 gap-2">
        <div className="min-h-0 rounded-md overflow-hidden bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-w-0">
          <div className="h-10 px-3 border-b border-border-default bg-accent-primary-bg text-accent-primary-fg flex items-center justify-between shrink-0">
            <span className="font-medium text-sm">Patches</span>
            <span className="text-xs font-mono text-accent-primary-fg bg-surface-inset border border-accent-primary-bd px-2 py-0.5 rounded">
              {enabled.size}/{models.length}
            </span>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-1.5">
            {loadingModels ? (
              <div className="p-3 space-y-2">
                <Skeleton className="h-8 w-full bg-surface-panel" />
                <Skeleton className="h-8 w-full bg-surface-panel" />
                <Skeleton className="h-8 w-full bg-surface-panel" />
              </div>
            ) : models.length === 0 ? (
              <div className="text-[11px] text-foreground-subtle px-2 py-3">No contextual-graph mental-model templates defined.</div>
            ) : (
              <div className="space-y-0.5">
                {GROUPS.map((group) => {
                  const groupModels = modelsByGroup.get(group.key) || [];
                  const groupExpanded = expandedGroups.has(group.key);
                  const checkedCount = groupModels.filter((m) => enabled.has(m.ext_id)).length;
                  return (
                    <div key={group.key} className="rounded overflow-hidden">
                      <div
                        className="flex items-center gap-2 px-2 py-1.5 text-left hover:bg-surface-panel transition-colors cursor-pointer"
                        onClick={() => toggleGroup(group.key)}
                      >
                        <button
                          type="button"
                          className="shrink-0 text-foreground-subtle hover:text-foreground-default"
                          title={groupExpanded ? 'Collapse' : 'Expand'}
                        >
                          {groupExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-foreground-default truncate">{group.title}</div>
                        </div>
                        <span className="text-[10px] text-foreground-subtle px-1.5 py-0.5 rounded border border-border-default bg-surface-card shrink-0">
                          {checkedCount}/{groupModels.length}
                        </span>
                      </div>

                      {groupExpanded && groupModels.length > 0 && (
                        <div className="pl-6 pr-1 pb-1 space-y-0.5">
                          {groupModels.map((model) => {
                            const active = selectedExtId === model.ext_id;
                            return (
                              <div
                                key={model.ext_id}
                                onClick={() => setSelectedExtId(model.ext_id)}
                                className={
                                  'flex items-center gap-2 px-2 py-1 rounded cursor-pointer transition-colors ' +
                                  (active ? 'bg-accent-primary-bg' : 'hover:bg-surface-panel')
                                }
                              >
                                <Checkbox
                                  checked={enabled.has(model.ext_id)}
                                  onCheckedChange={() => toggle(model.ext_id)}
                                  onClick={(e) => e.stopPropagation()}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs text-foreground-default truncate" title={model.name}>{model.name}</div>
                                  {model.description && (
                                    <div className="text-[10px] text-foreground-subtle truncate" title={model.description}>{model.description}</div>
                                  )}
                                  <div className="text-[10px] text-foreground-faint font-mono truncate">{model.ext_id}</div>
                                </div>
                                {model.system && (
                                  <span className="text-[9px] uppercase tracking-wide text-accent-secondary-fg bg-accent-secondary-bg border border-accent-secondary-bd px-1 py-px rounded shrink-0">
                                    system
                                  </span>
                                )}
                                {isRestricted(model.ext_id) && (
                                  <span
                                    className="flex items-center gap-0.5 text-[9px] uppercase tracking-wide text-badge-caution-fg bg-badge-caution-bg border border-badge-caution-bd px-1 py-px rounded shrink-0"
                                    title={restrictionsFor(model.ext_id).join('\n')}
                                  >
                                    <Lock className="w-2.5 h-2.5" />
                                    restricted
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <Card className="min-h-0 border-border-default bg-surface-card flex flex-col overflow-hidden pt-0 flex-1 min-w-0">
          {selectedModel ? (
            <div className="h-full overflow-y-auto p-4 space-y-2">
              <h2 className="text-lg font-semibold text-foreground-default">{selectedModel.name}</h2>
              <div className="text-xs text-foreground-subtle font-mono">{selectedModel.ext_id}</div>
              {selectedModel.description && (
                <p className="text-xs text-foreground-subtle">{selectedModel.description}</p>
              )}
              <div className="text-xs text-foreground-subtle">
                {selectedModel.system ? 'System template' : 'User-defined template'} · scope: {selectedModel.scope} ·{' '}
                {enabled.has(selectedModel.ext_id) ? 'enabled for this graph' : 'disabled for this graph'}
              </div>
              {(() => {
                const items = restrictionsFor(selectedModel.ext_id);
                if (items.length === 0) return null;
                return (
                  <div className="pt-1 border-t border-border-default">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground-muted uppercase tracking-wide">
                      <Lock className="w-3 h-3 text-badge-caution-fg" />
                      Related restrictions
                    </div>
                    <ul className="mt-1 space-y-1">
                      {items.map((item) => (
                        <li
                          key={item}
                          className="text-[11px] font-mono text-badge-caution-fg bg-badge-caution-bg border border-badge-caution-bd rounded px-1.5 py-0.5"
                        >
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })()}
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-foreground-subtle text-sm px-6 text-center">
              <p>Select a model from the list to view its related data.</p>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

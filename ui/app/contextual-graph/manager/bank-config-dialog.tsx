'use client';

import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, Network, AlertTriangle } from 'lucide-react';
import { serversApi } from '@/lib/api/client';
import { toast } from 'sonner';
import type { Server, ContextualGraphBankConfig } from '@/lib/types';

interface BankConfigDialogProps {
  server: Server | null;
  bankId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}

/** Ext_ids of the seeded system contextual-graph templates (discovery excluded — it is opt-in). */
const DEFAULT_ALLOWED_MODELS = [
  'entity-summary-{entity-id}',
  'entity-capabilities-{entity-id}',
  'edge-ctx-{source-id}|{target-id}',
];

function ensureRestriction(cfg: ContextualGraphBankConfig | undefined): NonNullable<ContextualGraphBankConfig['restriction']> {
  return cfg?.restriction || { import: {}, deploy: {} };
}

function isAutoWithNoRestriction(cfg: ContextualGraphBankConfig): boolean {
  if (cfg.mode !== 'auto') return false;
  const r = cfg.restriction;
  if (!r) return true;
  const deploy = r.deploy || {};
  const importR = r.import || {};
  const hasDeployCap = typeof deploy.max_models_per_run === 'number';
  const hasImportCap = typeof importR.top_k_nodes === 'number';
  return !hasDeployCap && !hasImportCap;
}

const parsePatternCsv = (value: string): string[] =>
  value.split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Single-bank view of the per-bank contextual graph configuration.
 * Same backend (serversApi.update with the full contextual_graph_banks
 * array), scoped to the currently selected bank: on/off, Manual/Auto mode +
 * interval, and the Import/Deploy restriction limits.
 */
export function BankConfigDialog({ server, bankId, open, onOpenChange, onSaved }: BankConfigDialogProps) {
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<'manual' | 'auto'>('manual');
  const [interval, setInterval] = useState('');
  const [importR, setImportR] = useState<NonNullable<NonNullable<ContextualGraphBankConfig['restriction']>['import']>>({});
  const [deploy, setDeploy] = useState<NonNullable<NonNullable<ContextualGraphBankConfig['restriction']>['deploy']>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !server || !bankId) return;
    const cfg = (server.contextual_graph_banks || []).find((c) => c.bank_id === bankId);
    setEnabled(!!cfg);
    setMode(cfg?.mode === 'auto' ? 'auto' : 'manual');
    setInterval(cfg?.refresh_interval || '');
    const restriction = ensureRestriction(cfg);
    setImportR({ ...(restriction.import || {}) });
    // allowed_models is managed on the Patches tab; preserved here as-is.
    setDeploy({ ...(restriction.deploy || {}) });
  }, [open, server, bankId]);

  if (!server || !bankId) return null;

  const setImportRestriction = (key: string, value: unknown) =>
    setImportR((prev) => ({ ...prev, [key]: value }));

  const setDeployRestriction = (key: string, value: unknown) =>
    setDeploy((prev) => ({ ...prev, [key]: value }));

  const handleSave = async () => {
    if (enabled && mode === 'auto' && (!interval || !/^(\d+)([mhdw])$/.test(interval))) {
      toast.error(`Invalid refresh interval. Use format like 5m, 2h, 1d, 1w.`);
      return;
    }

    const others = (server.contextual_graph_banks || []).filter((c) => c.bank_id !== bankId);
    let nextConfigs: ContextualGraphBankConfig[];
    if (!enabled) {
      nextConfigs = others;
    } else {
      const existing = (server.contextual_graph_banks || []).find((c) => c.bank_id === bankId);
      nextConfigs = [
        ...others,
        {
          ...(existing || {}),
          bank_id: bankId,
          mode,
          refresh_interval: mode === 'auto' ? interval || '10m' : undefined,
          restriction: {
            import: { ...importR },
            deploy: { ...deploy },
          },
        },
      ];
      if (!existing) {
        // New bank defaults: discovery opt-out.
        nextConfigs[nextConfigs.length - 1].restriction = {
          ...nextConfigs[nextConfigs.length - 1].restriction,
          deploy: {
            allowed_models: DEFAULT_ALLOWED_MODELS,
            ...deploy,
          },
        };
      }
    }

    setSaving(true);
    try {
      await serversApi.update(server.id, { contextual_graph_banks: nextConfigs });
      toast.success(`Graph settings saved for ${bankId}`);
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const draftConfig: ContextualGraphBankConfig = {
    bank_id: bankId,
    mode,
    refresh_interval: mode === 'auto' ? interval || '10m' : undefined,
    restriction: { import: importR, deploy },
  };
  const needsWarning = enabled && isAutoWithNoRestriction(draftConfig);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh]">
        <DialogHeader className="shrink-0">
          <DialogTitle className="text-xl font-semibold text-foreground-default flex items-center gap-2">
            <Network className="h-5 w-5 text-accent-secondary-fg" />
            Graph Settings — {bankId}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 py-4 pr-1">
          <p className="text-sm text-foreground-faint">
            Manage this bank for the contextual graph. Manual banks appear in the Context Manager but never auto-sync. Auto banks sync on a refresh interval when the sync daemon is enabled.
          </p>

          <label className="flex items-center gap-2 text-sm text-foreground-default cursor-pointer">
            <Checkbox checked={enabled} onCheckedChange={(v) => setEnabled(!!v)} />
            Managed by contextual graph
          </label>

          {enabled && (
            <div className="rounded-lg border border-border-default bg-on-dark/[0.03] p-3 space-y-4">
              <div className="flex items-center gap-4 flex-wrap">
                <div className="flex items-center gap-2">
                  <Label className="text-xs text-foreground-subtle whitespace-nowrap">Mode</Label>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as 'manual' | 'auto')}
                    className="h-7 w-[110px] rounded-md border border-border-default bg-surface-card px-2 text-xs text-foreground-muted focus:border-accent-primary-bd focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                  >
                    <option value="manual">Manual</option>
                    <option value="auto">Auto</option>
                  </select>
                </div>

                {mode === 'auto' && (
                  <div className="flex items-center gap-2">
                    <Label className="text-xs text-foreground-subtle whitespace-nowrap">Interval</Label>
                    <Input
                      value={interval}
                      onChange={(e) => setInterval(e.target.value)}
                      placeholder="10m"
                      className="h-8 w-20 !text-xs !rounded-md !border-border-strong !bg-transparent !text-foreground-default"
                    />
                  </div>
                )}
              </div>

              {needsWarning && (
                <div className="flex items-start gap-2 rounded-md bg-badge-caution-bg/50 border border-badge-caution-bd p-2.5 text-badge-caution-fg text-xs">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    Auto-sync with no restrictions can provision many mental models. Set import limits and deploy caps below.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4 pt-2 border-t border-border-default">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-foreground-muted uppercase tracking-wide">Import limits</p>
                  <div>
                    <Label className="text-xs text-foreground-subtle">Top K nodes</Label>
                    <Input
                      type="number"
                      min={1}
                      value={importR.top_k_nodes ?? ''}
                      onChange={(e) =>
                        setImportRestriction('top_k_nodes', e.target.value === '' ? undefined : parseInt(e.target.value, 10))
                      }
                      placeholder="100"
                      className="h-8 !text-xs !rounded-md !border-border-strong !bg-transparent !text-foreground-default"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-foreground-subtle">Min edge weight</Label>
                    <Input
                      type="number"
                      min={0}
                      step={0.1}
                      value={importR.min_weight ?? ''}
                      onChange={(e) =>
                        setImportRestriction('min_weight', e.target.value === '' ? undefined : parseFloat(e.target.value))
                      }
                      placeholder="0"
                      className="h-8 !text-xs !rounded-md !border-border-strong !bg-transparent !text-foreground-default"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-foreground-subtle">Include patterns (comma-separated regex)</Label>
                    <Input
                      value={(importR.include_patterns || []).join(', ')}
                      onChange={(e) => setImportRestriction('include_patterns', parsePatternCsv(e.target.value))}
                      placeholder="e.g. ^API:, Service"
                      className="h-8 !text-xs !rounded-md !border-border-strong !bg-transparent !text-foreground-default"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-foreground-subtle">Exclude patterns (comma-separated regex)</Label>
                    <Input
                      value={(importR.exclude_patterns || []).join(', ')}
                      onChange={(e) => setImportRestriction('exclude_patterns', parsePatternCsv(e.target.value))}
                      placeholder="e.g. temp-, noise"
                      className="h-8 !text-xs !rounded-md !border-border-strong !bg-transparent !text-foreground-default"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-foreground-muted uppercase tracking-wide">Deploy limits</p>
                  <div>
                    <Label className="text-xs text-foreground-subtle">Max models per run</Label>
                    <Input
                      type="number"
                      min={1}
                      value={deploy.max_models_per_run ?? ''}
                      onChange={(e) =>
                        setDeployRestriction('max_models_per_run', e.target.value === '' ? undefined : parseInt(e.target.value, 10))
                      }
                      placeholder="50"
                      className="h-8 !text-xs !rounded-md !border-border-strong !bg-transparent !text-foreground-default"
                    />
                  </div>
                  <div className="text-[11px] text-foreground-subtle italic">
                    Models are managed on the Patches tab.
                  </div>
                </div>
              </div>

              <div className="text-xs text-foreground-subtle pt-2 border-t border-border-default">
                Auto defaults: top 100 nodes, no model types deployed.
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0">
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? 'Saving...' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

'use client';

import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Loader2, Trash2, Bomb, AlertTriangle } from 'lucide-react';
import { contextualGraphApi, hindsightApi, viewsApi } from '@/lib/api/client';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import type { Server } from '@/lib/types';

interface BankDestructiveDialogProps {
  server: Server | null;
  bankId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}

/**
 * Destructive actions for a single contextual-graph bank — clear bank,
 * clean local graph, and clear contextual graph + views — scoped to the
 * currently selected bank on the Context Graph page.
 */
export function BankDestructiveDialog({ server, bankId, open, onOpenChange, onChanged }: BankDestructiveDialogProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);

  if (!server || !bankId) return null;

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
      setConfirmAction(null);
    }
  };

  const handleDryRunClean = () =>
    run('dry-run', async () => {
      const result = await contextualGraphApi.undeployBank(server.id, bankId, {
        dry_run: true,
        delete_local_graph: false,
      });
      if (!result.success) {
        toast.error(result.error || 'Clean failed');
        return;
      }
      toast.info(
        `Dry run for ${bankId}: ${result.target_count ?? 0} generated mental models would be deleted. Local graph would be preserved.`,
      );
    });

  const handleCleanModels = () =>
    run('clean-models', async () => {
      const result = await contextualGraphApi.undeployBank(server.id, bankId, {
        dry_run: false,
        delete_local_graph: false,
      });
      if (!result.success) {
        toast.error(result.error || 'Clean failed');
        return;
      }
      toast.success(
        `Cleaned ${bankId}: deleted ${result.deleted_count ?? 0} models, cleared ${result.cleared?.nodes ?? 0} nodes / ${result.cleared?.edges ?? 0} edges, marked ${result.marked_stale?.nodes ?? 0} stale.`,
      );
      onChanged?.();
    });

  const handleCleanEverything = () =>
    run('clean-everything', async () => {
      const result = await contextualGraphApi.undeployBank(server.id, bankId, {
        dry_run: false,
        delete_local_graph: true,
      });
      if (!result.success) {
        toast.error(result.error || 'Clean failed');
        return;
      }
      toast.success(
        `Cleaned ${bankId}: deleted ${result.deleted_count ?? 0} models and removed ${result.deleted_local_graph?.nodes ?? 0} nodes / ${result.deleted_local_graph?.edges ?? 0} edges locally.`,
      );
      onChanged?.();
    });

  const handleCleanLocalGraph = () =>
    run('clean-local', async () => {
      const result = await contextualGraphApi.clear(server.id, bankId);
      if (!result.success) {
        toast.error(result.error || 'Failed to clean local graph');
        return;
      }
      toast.success(
        `Cleaned local graph for ${bankId}: removed ${result.cleared?.nodes ?? 0} nodes / ${result.cleared?.edges ?? 0} edges.`,
      );
      onChanged?.();
    });

  const handleClearGraphAndViews = () =>
    run('clear-graph-views', async () => {
      const graphResult = await contextualGraphApi.clear(server.id, bankId);
      if (!graphResult.success) {
        toast.error(graphResult.error || 'Failed to clear context graph');
        return;
      }
      const viewsResult = await viewsApi.clearAll(server.id, bankId);
      toast.success(
        `Cleared ${bankId}: removed ${graphResult.cleared?.nodes ?? 0} nodes / ${graphResult.cleared?.edges ?? 0} edges and ${viewsResult.deleted ?? 0} view(s).`,
      );
      onChanged?.();
    });

  const handleClearAllMentalModels = () =>
    run('clear-models', async () => {
      const result = await hindsightApi.clearAllMentalModels(server.id, bankId);
      if (!result.success) {
        toast.error(result.error || 'Failed to clear mental models');
        return;
      }
      toast.success(
        `Cleared ${result.deleted_count ?? 0} of ${result.total ?? 0} mental models from ${bankId}` +
          (result.failed_count ? ` (${result.failed_count} failed)` : ''),
      );
      onChanged?.();
    });

  const ACTION_LABELS: Record<string, string> = {
    'dry-run': 'Dry-run clean',
    'clean-models': 'Clean models',
    'clean-everything': 'Clean everything',
    'clean-local': 'Clean local graph',
    'clear-graph-views': 'Clear graph & views',
    'clear-models': 'Clear all mental models',
  };

  const CONFIRM_COPY: Record<string, { title: string; description: string; confirmLabel: string }> = {
    'clean-models': {
      title: 'Clean models?',
      description: `Delete all contextual-graph mental models from ${bankId}? Local graph nodes will be marked stale but kept. Auto-sync will be disabled for this bank.`,
      confirmLabel: 'Clean models',
    },
    'clean-everything': {
      title: 'Clean everything?',
      description: `Delete all contextual-graph mental models AND remove the entire local context graph from ${bankId}? Auto-sync will be disabled for this bank.`,
      confirmLabel: 'Clean everything',
    },
    'clean-local': {
      title: 'Clean local context graph?',
      description: `This will remove every node and edge in the local contextual graph for bank "${bankId}". Hindsight mental models will not be affected. Auto-sync settings are unchanged.`,
      confirmLabel: 'Clean local graph',
    },
    'clear-graph-views': {
      title: 'Clear context graph and views?',
      description: `This will remove every node and edge in the local contextual graph for bank "${bankId}" AND delete all views. Hindsight mental models will not be affected. Auto-sync settings are unchanged.`,
      confirmLabel: 'Clear graph & views',
    },
    'clear-models': {
      title: 'Clear all mental models?',
      description: `This will permanently delete all mental models from the Hindsight bank "${bankId}". This action cannot be undone and will break any contextual graph or research features relying on them.`,
      confirmLabel: 'Clear all',
    },
  };

  const actions: Array<{ key: string; label: string; icon: typeof Trash2; destructive: boolean; needsConfirm: boolean; handler: () => void }> = [
    { key: 'dry-run', label: 'Dry-run clean', icon: AlertTriangle, destructive: false, needsConfirm: false, handler: () => void handleDryRunClean() },
    { key: 'clean-models', label: 'Clean models', icon: Trash2, destructive: true, needsConfirm: true, handler: () => setConfirmAction('clean-models') },
    { key: 'clean-local', label: 'Clean local graph', icon: Trash2, destructive: true, needsConfirm: true, handler: () => setConfirmAction('clean-local') },
    { key: 'clean-everything', label: 'Clean everything', icon: Trash2, destructive: true, needsConfirm: true, handler: () => setConfirmAction('clean-everything') },
    { key: 'clear-graph-views', label: 'Clear graph & views', icon: Bomb, destructive: true, needsConfirm: true, handler: () => setConfirmAction('clear-graph-views') },
    { key: 'clear-models', label: 'Clear all mental models', icon: Bomb, destructive: true, needsConfirm: true, handler: () => setConfirmAction('clear-models') },
  ];

  const confirm = confirmAction ? CONFIRM_COPY[confirmAction] : null;
  const confirmHandler = confirmAction
    ? {
        'clean-models': handleCleanModels,
        'clean-everything': handleCleanEverything,
        'clean-local': handleCleanLocalGraph,
        'clear-graph-views': handleClearGraphAndViews,
        'clear-models': handleClearAllMentalModels,
      }[confirmAction]
    : undefined;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="shrink-0">
            <DialogTitle className="text-xl font-semibold text-foreground-default flex items-center gap-2">
              <Trash2 className="h-5 w-5 text-destructive-fg" />
              Graph Actions — {bankId}
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto space-y-4 py-4 pr-1">
            <p className="text-sm text-foreground-faint">
              Destructive operations on the contextual graph and mental models for this bank. These cannot be undone.
            </p>
            <div className="flex flex-col gap-2">
              {actions.map((a) => (
                <Button
                  key={a.key}
                  variant="ghost"
                  size="sm"
                  disabled={busy !== null}
                  onClick={a.handler}
                  className={
                    a.destructive
                      ? 'h-8 justify-start text-[13px] text-destructive-fg hover:text-destructive-fg hover:bg-destructive-bg'
                      : 'h-8 justify-start text-[13px] text-badge-caution-fg hover:text-badge-caution-fg hover:bg-badge-caution-bg/50'
                  }
                >
                  {busy === a.key ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-2" /> : <a.icon className="h-3.5 w-3.5 mr-2" />}
                  {a.label}
                </Button>
              ))}
            </div>
          </div>

          <DialogFooter className="shrink-0">
            <Button
              variant="ghost"
              onClick={() => onOpenChange(false)}
              className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => {
          if (!o) setConfirmAction(null);
        }}
        title={confirm?.title ?? ''}
        description={confirm?.description ?? ''}
        confirmLabel={confirm?.confirmLabel ?? 'Confirm'}
        cancelLabel="Cancel"
        variant="destructive"
        onConfirm={() => {
          if (confirmHandler) void confirmHandler();
        }}
      />
    </>
  );
}

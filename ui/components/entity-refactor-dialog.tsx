'use client';

import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, AlertTriangle, Search, X } from 'lucide-react';
import { entitiesApi, documentsApi, mentalModelsApi, type RefactorImpact, type RefactorResult } from '@/lib/api/client';
import { EntityDetectionDialog } from './entity-detection-dialog';
import { ModelDetailsDialog } from './model-details-dialog';
import type { Entity, MentalModel } from '@/lib/types';
import { toast } from 'sonner';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedEntities: Entity[];
  allEntities: Entity[];
  onComplete?: () => void;
}

type Action = 'remove' | 'replace' | 'identity';
type AffectedFilter = 'all' | 'document' | 'model' | 'relation';

const AFFECTED_FILTERS: Array<{ value: AffectedFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'document', label: 'Docs' },
  { value: 'model', label: 'Models' },
  { value: 'relation', label: 'Relations' },
];

export function EntityRefactorDialog({ open, onOpenChange, selectedEntities, allEntities, onComplete }: Props) {
  const [action, setAction] = useState<Action>('remove');
  const [affectedFilter, setAffectedFilter] = useState<AffectedFilter>('all');
  const [affectedSearch, setAffectedSearch] = useState('');
  const [targetEntityId, setTargetEntityId] = useState('');
  const [deleteEntities, setDeleteEntities] = useState(false);
  const [harvestAliases, setHarvestAliases] = useState(true);
  const [toEntityId, setToEntityId] = useState('');
  const [toTypeName, setToTypeName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<RefactorResult | null>(null);
  const [activeDoc, setActiveDoc] = useState<{ id: number; content: string } | null>(null);
  const [fetchingDocId, setFetchingDocId] = useState<number | null>(null);
  const [activeModel, setActiveModel] = useState<MentalModel | null>(null);
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [fetchingModelId, setFetchingModelId] = useState<number | null>(null);

  const handleAffectedRowClick = async (row: NonNullable<RefactorImpact['affected']>[number]) => {
    if (row.kind === 'document') {
      if (fetchingDocId === row.id || activeDoc) return;
      setFetchingDocId(row.id);
      try {
        const fullDoc = await documentsApi.get(row.id);
        if (fullDoc.content) {
          setActiveDoc({ id: fullDoc.id, content: fullDoc.content });
        } else {
          toast.error('Document has no content to scan');
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to open document');
      } finally {
        setFetchingDocId(null);
      }
    } else if (row.kind === 'model') {
      if (fetchingModelId === row.id || activeModel) return;
      setFetchingModelId(row.id);
      try {
        const model = await mentalModelsApi.get(row.id);
        setActiveModel(model);
        setModelDialogOpen(true);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to open mental model');
      } finally {
        setFetchingModelId(null);
      }
    }
  };
  const [loadingImpact, setLoadingImpact] = useState(false);
  const [impact, setImpact] = useState<RefactorImpact | null>(null);

  const sourceIds = useMemo(
    () => selectedEntities.map((e) => e.entity_id),
    [selectedEntities]
  );

  const targetCandidates = useMemo(
    () => allEntities.filter((e) => !sourceIds.includes(e.entity_id)),
    [allEntities, sourceIds]
  );

  const affectedCounts = useMemo(() => {
    const rows = impact?.affected ?? [];
    return {
      all: rows.length,
      document: rows.filter((r) => r.kind === 'document').length,
      model: rows.filter((r) => r.kind === 'model').length,
      relation: rows.filter((r) => r.kind === 'relation').length,
    };
  }, [impact]);

  const filteredAffected = useMemo(() => {
    const q = affectedSearch.trim().toLowerCase();
    return (impact?.affected ?? []).filter((r) => {
      if (affectedFilter !== 'all' && r.kind !== affectedFilter) return false;
      if (q && !`${r.label} ${r.detail} ${r.refs}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [impact, affectedFilter, affectedSearch]);

  // Load impact whenever the dialog opens or the selection changes.
  // Loading state is derived: no synchronous setState in the effect body.
  const sourceKey = sourceIds.join('|');
  const openKey = open ? 'open' : 'closed';
  useEffect(() => {
    if (openKey !== 'open' || sourceIds.length === 0) return;
    let cancelled = false;
    const run = async () => {
      setLoadingImpact(true);
      try {
        const data = await entitiesApi.refactorPreview(sourceIds);
        if (!cancelled) { setImpact(data); setResult(null); }
      } catch (err) {
        if (!cancelled) toast.error(`Impact preview failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (!cancelled) setLoadingImpact(false);
      }
    };
    void run();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey, sourceKey]);

  const reset = () => {
    setAction('remove');
    setTargetEntityId('');
    setDeleteEntities(false);
    setToEntityId('');
    setToTypeName('');
    setResult(null);
  };

  const handleClose = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setResult(null);
    try {
      let res: RefactorResult;
      if (action === 'remove') {
        res = await entitiesApi.refactorRemove(sourceIds, { deleteEntities, confirmModels: true });
      } else if (action === 'replace') {
        if (!targetEntityId) { toast.error('Select a target entity'); return; }
        res = await entitiesApi.refactorReplace(sourceIds, targetEntityId, { harvestAliases });
      } else {
        if (!toEntityId.trim()) { toast.error('Enter the new entity id'); return; }
        res = await entitiesApi.refactorIdentity(sourceIds[0], toEntityId.trim(), toTypeName.trim() || undefined);
      }
      setResult(res);
      if (res.failed.length === 0) {
        toast.success(`Refactor applied: ${res.updated.length} document(s) updated`);
        onComplete?.();
      } else {
        toast.warning(`Applied to ${res.updated.length} document(s); ${res.failed.length} skipped (malformed)`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Refactor failed');
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    !submitting && !loadingImpact && !result &&
    (action !== 'replace' || !!targetEntityId) &&
    (action !== 'identity' || !!toEntityId.trim());

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-5xl h-[80vh] flex flex-col overflow-hidden p-0 bg-surface-card border-on-dark/[0.08] text-foreground-default">
        <DialogHeader className="shrink-0 px-4 pt-4">
          <DialogTitle>Refactor entities</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 px-4 min-h-0 flex-1 flex flex-col overflow-hidden">
          {/* Source summary */}
          <div className="text-sm text-foreground-muted">
            {selectedEntities.length === 1 ? 'Entity' : `${selectedEntities.length} entities`}:{' '}
            {selectedEntities.map((e) => `${e.type_name}:${e.entity_id}`).join(', ')}
          </div>

          {/* Action picker */}
          <div className="space-y-2">
            <Label className="text-xs uppercase text-foreground-subtle font-medium">Action</Label>
            <select
              value={action}
              onChange={(e) => { setAction(e.target.value as Action); setResult(null); }}
              className="w-full h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-accent-primary-bd outline-none"
            >
              <option value="remove">Remove from documents (keep text)</option>
              <option value="replace">Replace / collapse into another entity</option>
            </select>
          </div>

          {/* Action-specific inputs */}
          {action === 'replace' && (
            <div className="space-y-2">
              <Label className="text-xs uppercase text-foreground-subtle font-medium">Target entity</Label>
              <select
                value={targetEntityId}
                onChange={(e) => setTargetEntityId(e.target.value)}
                className="w-full h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-accent-primary-bd outline-none"
              >
                <option value="">Select target…</option>
                {targetCandidates.map((e) => (
                  <option key={e.id} value={e.entity_id}>{e.type_name}:{e.entity_id} — {e.name}</option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-sm text-foreground-muted cursor-pointer">
                <Checkbox checked={harvestAliases} onCheckedChange={(v) => setHarvestAliases(v === true)} />
                Add source names + aliases to target's alias list (repeatable on future scans)
              </label>
            </div>
          )}

          {action === 'remove' && (
            <label className="flex items-center gap-2 text-sm text-foreground-muted cursor-pointer">
              <Checkbox checked={deleteEntities} onCheckedChange={(v) => setDeleteEntities(v === true)} />
              Also delete the entity from the catalog
            </label>
          )}

          {action === 'identity' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">New entity id</Label>
                <Input value={toEntityId} onChange={(e) => setToEntityId(e.target.value)} placeholder={sourceIds[0]} className="h-8" />
              </div>
              <div className="space-y-2">
                <Label className="text-xs uppercase text-foreground-subtle font-medium">New type name (optional)</Label>
                <Input value={toTypeName} onChange={(e) => setToTypeName(e.target.value)} placeholder="e.g. Component" className="h-8" />
              </div>
            </div>
          )}

          {/* Impact panel */}
          {loadingImpact && (
            <div className="flex items-center gap-2 text-sm text-foreground-subtle">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Analyzing impact…
            </div>
          )}
          {impact && !loadingImpact && (
            <div className="space-y-2 text-sm flex-1 min-h-0 flex flex-col">
              <div className="relative max-w-xs shrink-0">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
                <Input
                  value={affectedSearch}
                  onChange={(e) => setAffectedSearch(e.target.value)}
                  placeholder="Search name, matched / refs…"
                  className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
                />
                {affectedSearch && (
                  <button
                    onClick={() => setAffectedSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              {(impact.affected ?? []).length > 0 ? (
                <div className="flex-1 min-h-0 rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-1.5 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
                    <div className="flex items-center gap-1">
                      {AFFECTED_FILTERS.map((f) => (
                        <button
                          key={f.value}
                          onClick={() => setAffectedFilter(f.value)}
                          className={`text-xs px-2 py-0.5 rounded border transition-colors ${affectedFilter === f.value ? 'bg-accent-secondary-bg border-accent-secondary-bd text-accent-secondary-fg' : 'bg-surface-card border-border-default text-foreground-subtle hover:bg-surface-panel'}`}
                        >
                          {f.label} ({affectedCounts[f.value]})
                        </button>
                      ))}
                    </div>
                    <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
                      {impact.totals.tagCount} tags
                    </span>
                  </div>
                  <div className="overflow-auto min-h-0">
                  <table className="w-full caption-bottom text-sm">
                    <TableHeader>
                      <TableRow className="border-b border-border-default">
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left w-24 bg-surface-card">Type</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left">Name</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left w-28 bg-surface-card">Detail</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left w-32 bg-surface-card">Entities</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left">Matched / refs</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(filteredAffected).map((row) => (
                        <TableRow
                          key={row.key ?? `${row.kind}-${row.id}`}
                          onClick={() => handleAffectedRowClick(row)}
                          className={`border-b border-border-subtle hover:bg-surface-card ${row.kind !== 'relation' ? 'cursor-pointer' : ''}`}
                        >
                          <TableCell className="py-1.5 px-3 text-xs text-foreground-muted capitalize">
                            {row.kind}
                          </TableCell>
                          <TableCell className="py-1.5 px-3 text-xs text-foreground-default truncate max-w-[240px]" title={row.label}>
                            {row.kind === 'document' && fetchingDocId === row.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-secondary-fg" />
                            ) : row.kind === 'model' && fetchingModelId === row.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-secondary-fg" />
                            ) : (
                              row.label
                            )}
                          </TableCell>
                          <TableCell className="py-1.5 px-3 text-xs text-foreground-muted">{row.detail}</TableCell>
                          <TableCell className="py-1.5 px-3 text-xs text-foreground-muted truncate max-w-[140px]" title={(row.sourceIds ?? []).join(', ')}>
                            {(row.sourceIds ?? []).join(', ') || '—'}
                          </TableCell>
                          <TableCell className="py-1.5 px-3 text-xs text-foreground-subtle truncate max-w-[280px]" title={row.refs}>{row.refs}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </table>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-foreground-subtle">No documents, models, or relations reference these entities.</div>
              )}
              {impact.totals.mentalModelCount > 0 && action === 'remove' && deleteEntities && (
                <div className="flex items-start gap-1.5 text-xs text-amber-500">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  Entity is referenced by {impact.totals.mentalModelCount} mental model(s) / {impact.totals.relationCount} relation(s) — deletion will orphan those refs.
                </div>
              )}
            </div>
          )}

          {/* Result */}
          {result && (
            <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
              <div className="rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0 overflow-hidden">
                <div className="flex items-center justify-between px-3 py-1.5 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
                  <span className="text-xs font-medium text-accent-primary-fg">Applied</span>
                  <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
                    {result.updated.length} doc(s)
                    {result.junctionRemoved !== undefined && result.junctionRemoved > 0 ? ` · ${result.junctionRemoved} link(s) removed` : ''}
                    {result.harvestedAliases && result.harvestedAliases.length > 0 ? ` · ${result.harvestedAliases.length} alias(es) added to target` : ''}
                    {result.deletedEntities && result.deletedEntities.length > 0 ? ` · deleted: ${result.deletedEntities.join(', ')}` : ''}
                  </span>
                </div>
                <div className="overflow-auto min-h-0">
                  <table className="w-full caption-bottom text-sm">
                    <thead className="sticky top-0 bg-surface-card">
                      <tr className="border-b border-border-default">
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left w-16 bg-surface-card">ID</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left bg-surface-card">Document</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left w-24 bg-surface-card">Tags removed</TableHead>
                        <TableHead className="text-xs uppercase text-foreground-faint font-medium py-2 px-3 text-left bg-surface-card">Entities</TableHead>
                      </tr>
                    </thead>
                    <tbody>
                      {result.updated.map((u) => (
                        <tr key={u.doc_id} className="border-b border-border-subtle hover:bg-surface-card">
                          <td className="py-1.5 px-3 text-xs font-mono text-foreground-faint">{u.doc_id}</td>
                          <td className="py-1.5 px-3 text-xs text-foreground-default truncate max-w-[240px]" title={u.name}>{u.name ?? `doc ${u.doc_id}`}</td>
                          <td className="py-1.5 px-3 text-xs text-foreground-muted shrink-0">{u.changed}</td>
                          <td className="py-1.5 px-3 text-xs text-foreground-subtle truncate max-w-[280px]" title={Object.entries(u.entityCounts ?? {}).map(([id, n]) => `${id} (${n})`).join(', ')}>
                            {Object.entries(u.entityCounts ?? {}).map(([id, n]) => `${id} (${n})`).join(', ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {result.failed.length > 0 && (
                <div className="rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col max-h-40 overflow-hidden shrink-0">
                  <div className="flex items-center justify-between px-3 py-1.5 bg-surface-inset border-b border-border-default shrink-0">
                    <span className="text-xs font-medium text-destructive-fg">Skipped (would be malformed)</span>
                    <span className="text-xs font-mono text-foreground-muted bg-surface-card border border-border-default px-2 py-0.5 rounded">{result.failed.length} doc(s)</span>
                  </div>
                  <div className="overflow-auto min-h-0">
                    {result.failed.map((f) => (
                      <div key={f.doc_id} className="px-3 py-1.5 text-xs text-destructive-fg border-b border-border-subtle last:border-0">
                        {f.name ?? `doc ${f.doc_id}`} — {f.problems.join('; ')}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.coverageWarnings && result.coverageWarnings.length > 0 && (
                <div className="flex items-start gap-1.5 text-xs text-amber-500 shrink-0 px-1">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <div>
                    Replacement does not cover all original matched text in {result.coverageWarnings.length} doc(s):
                    {' '}{[...new Set(result.coverageWarnings.flatMap((w) => w.uncovered))].slice(0, 5).join(', ')}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="flex justify-end gap-2 px-4 py-3 shrink-0 border-t border-border-default bg-surface-card">
            <Button variant="outline" onClick={() => handleClose(false)} disabled={submitting}>
              {result ? 'Close' : 'Cancel'}
            </Button>
            {!result && (
              <Button onClick={submit} disabled={!canSubmit} className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default disabled:opacity-50 disabled:cursor-not-allowed">
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                Apply
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
      {activeDoc && (
        <EntityDetectionDialog
          documentId={activeDoc.id}
          content={activeDoc.content}
          isOpen={true}
          onClose={() => setActiveDoc(null)}
        />
      )}
      {activeModel && (
        <ModelDetailsDialog
          model={activeModel}
          open={modelDialogOpen}
          onOpenChange={(open) => { setModelDialogOpen(open); if (!open) setActiveModel(null); }}
          onUpdated={() => {}}
        />
      )}
    </Dialog>
  );
}

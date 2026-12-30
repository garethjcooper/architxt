/**
 * Upload Component — multi-file support with shared context & tags
 * Phased UX matching ImportDialog: select → running → done
 */

'use client';

import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Upload,
  Loader2,
  X,
  FileText,
  AlertCircle,
  CheckCircle2,
  Tag,
  FolderOpen,
  Braces,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { toast } from 'sonner';
import { createLogger } from '@/lib/logger';
import { contextsApi, tagsApi, metadataApi, documentsApi, traceProfilesApi } from '@/lib/api/client';
import type { Context, Tag as TagType, TaxonomyNode, Metadata, TraceProfile } from '@/lib/types/index';
import { docTypeOptionsFromTree, allowedScopesForRoot, defaultScopeIdsForRoot, tagLabel, taxonomyRootPill } from '@/lib/taxonomy-rules';

const logger = createLogger('UploadDialog');

type UploadPhase = 'select' | 'running' | 'done';

type UploadSourceType = 'document' | 'trace' | 'repository';

interface UploadFileItem {
  id: string;
  file: File;
  status: 'pending' | 'uploading' | 'success' | 'error';
  error?: string;
}

// Repository uploads reuse the same list workflow as files: each entry is a
// repo URI shown as a row. `file.name` carries a friendly name and
// `file.size` is 0 (no bytes — nothing is uploaded for a repo ref).
interface RepoEntry {
  id: string;
  uri: string;
}

interface UploadDialogProps {
  onUploadComplete?: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

let _idCounter = 0;
function nextId(): string {
  return `uf-${++_idCounter}-${Date.now().toString(36)}`;
}

function filenameToExtId(name: string): string {
  return name.replace(/\.[^/.]+$/, '');
}

// Derive a friendly display name + ext_id from a repo URI/path.
function repoDisplayName(uri: string): string {
  return uri.trim().replace(/\.git$/, '').replace(/\/+$/, '').split('/').pop() || 'repo';
}

// isRepoRef removed — no client-side repo URI validation; the server is the authority.

export function UploadDialog({ onUploadComplete, open: controlledOpen, onOpenChange }: UploadDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = onOpenChange || setInternalOpen;

  const [items, setItems] = useState<UploadFileItem[]>([]);
  const [phase, setPhase] = useState<UploadPhase>('select');
  const [progress, setProgress] = useState({ current: 0, total: 0, succeeded: 0, failed: 0 });
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef(false);

  // Shared context & metadata for the batch
  const [allContexts, setAllContexts] = useState<Context[]>([]);
  const [allTags, setAllTags] = useState<TagType[]>([]);
  const [allMetadata, setAllMetadata] = useState<Metadata[]>([]);
  const [selectedContextId, setSelectedContextId] = useState<number | null>(null);
  const [selectedPlainTagIds, setSelectedPlainTagIds] = useState<Set<number>>(new Set());
  const [selectedMetaIds, setSelectedMetaIds] = useState<Set<number>>(new Set());
  const [prefsLoading, setPrefsLoading] = useState(false);

  // Taxonomy & scopes for the tag column
  const [taxonomyTree, setTaxonomyTree] = useState<TaxonomyNode[]>([]);
  const [scopes, setScopes] = useState<TagType[]>([]);
  const [selectedDocTypeId, setSelectedDocTypeId] = useState<number | null>(null);
  const [selectedScopeIds, setSelectedScopeIds] = useState<Set<number>>(new Set());

  // Profile selection for trace uploads
  const [traceProfiles, setTraceProfiles] = useState<TraceProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');

  // Repository URIs for repository uploads (one entry per repo, list-style
  // like files). Replaces the single repoUri text field.
  const [repoEntries, setRepoEntries] = useState<RepoEntry[]>([]);
  const [repoUriInput, setRepoUriInput] = useState('');

  /* ── Reset on open ─────────────────────── */
  useEffect(() => {
    if (open) {
      setItems([]);
      setPhase('select');
      setProgress({ current: 0, total: 0, succeeded: 0, failed: 0 });
      abortRef.current = false;
      setSelectedContextId(null);
      setSelectedPlainTagIds(new Set());
      setSelectedScopeIds(new Set());
      setSelectedMetaIds(new Set());
      setSelectedDocTypeId(null);
      setTraceProfiles([]);
      setSelectedProfileId('');
      setRepoEntries([]);
      setRepoUriInput('');
    }
  }, [open]);

  // Load contexts, tags, metadata, taxonomy, scopes & trace profiles once when dialog opens
  useEffect(() => {
    if (!open) return;
    setPrefsLoading(true);
    Promise.all([
      contextsApi.list().catch(() => [] as Context[]),
      tagsApi.list().catch(() => [] as TagType[]),
      metadataApi.list().catch(() => [] as Metadata[]),
      tagsApi.listTaxonomy().catch(() => [] as TaxonomyNode[]),
      tagsApi.listScopes().catch(() => [] as TagType[]),
      traceProfilesApi.list().catch(() => [] as TraceProfile[]),
    ])
      .then(([ctxs, tgs, mds, tax, scp, profiles]) => {
        // System contexts are derived from the document source type — not user-selectable.
        setAllContexts(ctxs.filter((c) => c.generated_by !== 'system'));
        setAllTags(tgs);
        setAllMetadata(mds);
        setTaxonomyTree(tax);
        setScopes(scp);
        setTraceProfiles(profiles);
      })
      .catch(() => {
        // non-fatal — user can still upload without tags/context/metadata
      })
      .finally(() => setPrefsLoading(false));
  }, [open]);

  const addFiles = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    const newItems: UploadFileItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      newItems.push({ id: nextId(), file, status: 'pending' });
    }
    setItems((prev) => [...prev, ...newItems]);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    addFiles(e.dataTransfer.files);
  }, [addFiles]);

  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(e.target.files);
    e.target.value = '';
  }, [addFiles]);

  const removeItem = useCallback((id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  const handleClose = useCallback(() => {
    if (phase === 'running') return;
    setOpen(false);
    if (phase === 'done' && progress.succeeded > 0) {
      onUploadComplete?.();
    }
  }, [phase, progress.succeeded, setOpen, onUploadComplete]);

  const togglePlainTag = useCallback((tagId: number) => {
    setSelectedPlainTagIds((prev) => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  }, []);

  const toggleScope = useCallback((tagId: number) => {
    setSelectedScopeIds((prev) => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  }, []);

  const toggleMeta = useCallback((metaId: number) => {
    setSelectedMetaIds((prev) => {
      const next = new Set(prev);
      if (next.has(metaId)) next.delete(metaId);
      else next.add(metaId);
      return next;
    });
  }, []);

  // ── Taxonomy document type ──────────────────────────────────────────
  // Second-level taxonomy entries (base root -> child) become the document
  // type options: "Change — DSD — Detailed design documents".
  const docTypeOptions = useMemo(() => docTypeOptionsFromTree(taxonomyTree), [taxonomyTree]);

  const selectedDocType = docTypeOptions.find((o) => o.id === selectedDocTypeId) ?? null;

  // Source type is mastered by the selected taxonomy child's tag (feat/v057):
  // ARCHITXT-TRACE -> trace, ARCHITXT-REPO -> repository, everything else -> document.
  const uploadSourceType: UploadSourceType =
    selectedDocType?.child.source_type === 'trace' ? 'trace'
    : selectedDocType?.child.source_type === 'repository' ? 'repository'
    : 'document';
  const isRepositoryUpload = uploadSourceType === 'repository';
  const isTraceUpload = uploadSourceType === 'trace';

  // Scopes offered for the selected root: CHANGE -> user-defined scopes only;
  // MODEL/REFERENCE get none (their scope is implied by the root tag).
  const offeredScopes = useMemo(
    () => allowedScopesForRoot(selectedDocType?.root ?? null, scopes),
    [selectedDocType, scopes]
  );

  // Selecting a document type sets taxonomy tags; scope selection is manual and
  // optional (no default, no minimum) — scopes only apply to CHANGE docs.
  const handleDocTypeChange = useCallback((idStr: string) => {
    const id = idStr === '' ? null : parseInt(idStr, 10);
    setSelectedDocTypeId(id);
    const opt = docTypeOptions.find((o) => o.id === id);
    setSelectedScopeIds(defaultScopeIdsForRoot(opt?.root ?? null, scopes));
    // Clear type-specific fields that don't belong to the newly selected type,
    // so stale values never leak across document types.
    const nextType: UploadSourceType =
      opt?.child.source_type === 'trace' ? 'trace'
      : opt?.child.source_type === 'repository' ? 'repository'
      : 'document';
    if (nextType !== 'trace') setSelectedProfileId('');
    if (nextType !== 'repository') { setRepoEntries([]); setRepoUriInput(''); }
    if (nextType === 'repository') setItems([]); // repo mode has no file list
  }, [docTypeOptions, scopes]);

  // Keep scope selection valid if the document type changes root: drop scopes
  // no longer offered (e.g. when switching away from CHANGE).
  // Guarded by a ref so it only runs when the offered set actually changes.
  const offeredIdsKey = offeredScopes.map((s) => s.id).sort((a, b) => a - b).join(',');
  const prevOfferedKey = useRef('');
  useEffect(() => {
    if (prevOfferedKey.current === offeredIdsKey) return;
    prevOfferedKey.current = offeredIdsKey;
    const allowed = new Set(offeredScopes.map((s) => s.id));
    setSelectedScopeIds((prev) => {
      const next = new Set([...prev].filter((id) => allowed.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [offeredIdsKey, offeredScopes]);

  // Effective tags sent on upload: taxonomy child only (from doc type) + scopes + plain tags.
  // The root is NOT added — root and child are mutually exclusive server-side.
  const effectiveTagIds = useMemo(() => {
    const ids = new Set<number>();
    if (selectedDocType) {
      ids.add(selectedDocType.id);
    }
    selectedScopeIds.forEach((id) => ids.add(id));
    selectedPlainTagIds.forEach((id) => ids.add(id));
    return ids;
  }, [selectedDocType, taxonomyTree, selectedScopeIds, selectedPlainTagIds]);

  // Plain tags = all tags excluding taxonomy and scope meta tags
  const plainTags = useMemo(
    () => allTags.filter((t) => t.kind !== 'taxonomy' && t.kind !== 'scope'),
    [allTags]
  );

  // Scopes are optional — upload is never blocked for scope reasons.
  const uploadBlocked = false;

  const uploadAll = useCallback(async () => {
    if (uploadBlocked) {
      return;
    }
    if (isRepositoryUpload) {
      // Repository mode: one "document" per repo ref, list-style like files.
      // No client-side validation — any non-empty text is sent; the server is the authority.
      if (repoEntries.length === 0) {
        toast.error('Add at least one repository URI or local path');
        return;
      }
    } else if (items.length === 0) {
      return;
    }

    // In repository mode the repo entries become list items (synthetic empty
    // File carrying the display name) so all phases render them like files.
    const effectiveItems: UploadFileItem[] = isRepositoryUpload
      ? repoEntries.map((e) => ({
          id: e.id,
          file: new File([], repoDisplayName(e.uri)) as File,
          status: 'pending' as const,
        }))
      : items.filter((it) => it.status === 'pending');
    if (effectiveItems.length === 0) return;
    if (isRepositoryUpload) {
      setItems(effectiveItems);
    }

    setPhase('running');
    abortRef.current = false;
    setProgress({ current: 0, total: effectiveItems.length, succeeded: 0, failed: 0 });

    let succeeded = 0;
    let failed = 0;

    const profile = isTraceUpload
      ? traceProfiles.find((p) => String(p.id) === selectedProfileId)
      : undefined;
    const profileName = profile?.name;

    let current = 0;
    for (const item of effectiveItems) {
      if (abortRef.current) break;

      current++;
      setItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, status: 'uploading' } : it))
      );
      setProgress((p) => ({ ...p, current }));

      try {
        const extId = filenameToExtId(item.file.name);
        const repoUriForItem = isRepositoryUpload
          ? repoEntries.find((e) => e.id === item.id)?.uri.trim()
          : undefined;
        let response: Response;
        if (isTraceUpload) {
          response = await documentsApi.create(item.file, extId, {
            trace_profile: profileName,
            context_id: selectedContextId,
            tags_to_add: [...effectiveTagIds],
            metadata_to_add: selectedMetaIds.size > 0 ? [...selectedMetaIds] : undefined,
          });
        } else if (isRepositoryUpload) {
          response = await documentsApi.create(null, extId, {
            source_type: 'repository',
            repo_uri: repoUriForItem,
            context_id: selectedContextId,
            tags_to_add: [...effectiveTagIds],
            metadata_to_add: selectedMetaIds.size > 0 ? [...selectedMetaIds] : undefined,
          });
        } else {
          response = await documentsApi.create(item.file, extId, {
            context_id: selectedContextId,
            tags_to_add: [...effectiveTagIds],
            metadata_to_add: selectedMetaIds.size > 0 ? [...selectedMetaIds] : undefined,
          });
        }
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || `Upload failed: ${response.status}`);
        }
        setItems((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'success' } : it))
        );
        succeeded++;
        setProgress((p) => ({ ...p, succeeded }));
      } catch (err: any) {
        const message = err?.message || String(err) || 'Failed';
        logger.warn('Upload failed', { file: item.file.name, error: message });
        setItems((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: message } : it))
        );
        failed++;
        setProgress((p) => ({ ...p, failed }));
      }
    }

    setPhase('done');
    if (succeeded > 0) toast.success(`${succeeded} file(s) uploaded`);
    if (failed > 0) toast.error(`${failed} upload(s) failed`);
  }, [
    items,
    isRepositoryUpload,
    isTraceUpload,
    repoEntries,
    selectedProfileId,
    selectedContextId,
    effectiveTagIds,
    selectedMetaIds,
    traceProfiles,
    uploadBlocked
  ]);

  const pendingCount = items.filter((it) => it.status === 'pending').length;
  const pendingRepoCount = repoEntries.length;
  const hasErrors = items.some((it) => it.status === 'error');
  const doneSuccess = progress.succeeded > 0 && progress.failed === 0;
  const doneFailed = progress.succeeded === 0 && progress.failed > 0;
  const percent = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      {controlledOpen === undefined && (
        <DialogTrigger
          render={
            <Button>
              <Upload className="mr-2 h-4 w-4" />
              Upload Document
            </Button>
          }
        />
      )}

      <DialogContent className="sm:max-w-[880px] h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Upload Documents</DialogTitle>
        </DialogHeader>

        <div className="py-2 flex-1 min-h-0 grid grid-cols-2 gap-3 overflow-hidden">
          {/* ═══════════════ SELECT PHASE ═══════════════ */}
          {phase === 'select' && (
            <>
              {/* ── LEFT COLUMN: document type + taxonomy + scope/tags ── */}
              <div className="rounded-lg border border-border-default bg-surface-card p-3 flex flex-col gap-3 overflow-hidden min-h-0">
                {/* Document + Taxonomy + Scope (1/3) */}
                <div className="flex flex-col gap-3 min-h-0 overflow-y-auto" style={{ flex: "1 1 33.333%" }}>
                {/* Document type (second-level taxonomy) */}
                <div className="space-y-1.5">
                  <Label className="text-xs text-foreground-faint">Document</Label>
                  {prefsLoading ? (
                    <div className="h-8 bg-surface-card rounded animate-pulse" />
                  ) : (
                    <select
                      value={selectedDocTypeId ?? ''}
                      onChange={(e) => handleDocTypeChange(e.target.value)}
                      className="w-full h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-accent-primary-bd focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                    >
                      <option value="">None</option>
                      {docTypeOptions.map((o) => (
                        <option key={o.id} value={o.id}>
                          {(o.rootDisplay || o.root.replace('ARCHITXT-', ''))} — {o.child.display_name || o.child.name.replace('ARCHITXT-', '')}{o.child.description ? ` — ${o.child.description}` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {/* Taxonomy tags (read-only, derived 1-1 from the Document type above) */}
                <div className="space-y-1.5">
                  <Label className="text-xs text-foreground-faint flex items-center gap-1.5">
                    <Tag className="h-3 w-3" /> Taxonomy
                  </Label>
                  {prefsLoading ? (
                    <div className="h-6 bg-surface-card rounded animate-pulse" />
                  ) : selectedDocType ? (
                    <div className="flex flex-wrap gap-1.5">
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border"
                        style={taxonomyRootPill(selectedDocType.root)}
                      >
                        ✓ {tagLabel(selectedDocType.child)}
                      </span>
                    </div>
                  ) : (
                    <p className="text-xs text-foreground-subtle italic">Set by selecting a Document type</p>
                  )}
                </div>

                {/* Scope tags */}
                <div className="space-y-1.5">
                  <Label className="text-xs text-foreground-faint flex items-center gap-1.5">
                    <Tag className="h-3 w-3" /> Scope
                  </Label>
                  {prefsLoading ? (
                    <div className="h-6 bg-surface-card rounded animate-pulse" />
                  ) : offeredScopes.length === 0 ? (
                    <p className="text-xs text-foreground-subtle italic">No scopes available</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {offeredScopes.map((scope) => {
                        const active = selectedScopeIds.has(scope.id);
                        return (
                          <button
                            key={scope.id}
                            type="button"
                            onClick={() => toggleScope(scope.id)}
                            className={`
                              inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs
                              transition-colors border
                              ${active
                                ? 'border'
                                : 'bg-surface-card text-foreground-subtle border-border-default hover:bg-surface-panel hover:text-foreground-faint'
                              }
                              `}
                              style={active ? taxonomyRootPill('ARCHITXT-SCOPE') : undefined}
                          >
                            {active && <span>✓</span>}
                            {tagLabel(scope)}
                            {scope.generated_by === 'system' && (
                              <span className="text-[9px] text-badge-neutral-fg">(system)</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                </div>
                {/* Tags (1/3) */}
                <div className="flex flex-col min-h-0" style={{ flex: "1 1 33.333%" }}>
                <div className="space-y-1.5 min-h-0 flex flex-col flex-1">
                  <Label className="text-xs text-foreground-faint flex items-center gap-1.5 shrink-0">
                    <Tag className="h-3 w-3" /> Tags
                  </Label>
                  {prefsLoading ? (
                    <div className="h-6 bg-surface-card rounded animate-pulse" />
                  ) : plainTags.length === 0 ? (
                    <p className="text-xs text-foreground-subtle italic">No tags available</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 content-start overflow-y-auto min-h-0 flex-1">
                      {plainTags.map((tag) => {
                        const active = selectedPlainTagIds.has(tag.id);
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => togglePlainTag(tag.id)}
                            className={`
                              inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs
                              transition-colors border
                              ${active
                                ? 'bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd'
                                : 'bg-surface-card text-foreground-subtle border-border-default hover:bg-surface-panel hover:text-foreground-faint'
                              }
                            `}
                          >
                            {active && <span>✓</span>}
                            {tag.name}
                            {tag.generated_by === 'system' && (
                              <span className="text-[9px] text-badge-neutral-fg">(system)</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                </div>
                {/* Metadata (1/3) */}
                <div className="flex flex-col min-h-0" style={{ flex: "1 1 33.333%" }}>
                <div className="space-y-1.5 min-h-0 flex flex-col flex-1">
                  <Label className="text-xs text-foreground-faint flex items-center gap-1.5 shrink-0">
                    <Braces className="h-3 w-3" /> Metadata
                  </Label>
                  {prefsLoading ? (
                    <div className="h-6 bg-surface-card rounded animate-pulse" />
                  ) : allMetadata.length === 0 ? (
                    <p className="text-xs text-foreground-subtle italic">No metadata available</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 content-start overflow-y-auto min-h-0 flex-1">
                      {allMetadata.map((meta) => {
                        const active = selectedMetaIds.has(meta.id);
                        const isSystem = meta.generated_by === 'system';
                        return (
                          <button
                            key={meta.id}
                            type="button"
                            onClick={() => toggleMeta(meta.id)}
                            className={`
                              inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs
                              transition-colors border
                              ${active
                                ? isSystem
                                  ? 'bg-badge-neutral-bg text-badge-neutral-fg border-badge-neutral-bd'
                                  : 'bg-badge-info-bg text-badge-info-fg border-badge-info-bd'
                                : isSystem
                                  ? 'bg-surface-card text-foreground-subtle border-border-default hover:bg-surface-panel hover:text-foreground-faint'
                                  : 'bg-surface-card text-foreground-subtle border-border-default hover:bg-surface-panel hover:text-foreground-faint'
                              }
                            `}
                          >
                            {active && <span>✓</span>}
                            <span className="font-mono text-[10px]">{meta.key}</span>
                            {meta.value && <span className="text-foreground-subtle">={meta.value}</span>}
                            {isSystem && <span className="text-[9px] text-badge-neutral-fg ml-0.5">(system)</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                </div>
              </div>

              {/* ── RIGHT COLUMN: document settings ── */}
              <div className="space-y-3 overflow-y-auto min-h-0 flex flex-col">
                <div className="rounded-lg border border-border-default bg-surface-card p-3 space-y-3">
                {/* Context selector */}
                <div className="space-y-1.5">
                  <Label className="text-xs text-foreground-faint flex items-center gap-1.5">
                    <FolderOpen className="h-3 w-3" /> Context (applies to all)
                  </Label>
                  {prefsLoading ? (
                    <div className="h-8 bg-surface-card rounded animate-pulse" />
                  ) : (
                    <select
                      value={selectedContextId ?? ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        setSelectedContextId(v === '' ? null : parseInt(v, 10));
                      }}
                      className="w-full h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-accent-primary-bd focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                    >
                      <option value="">None</option>
                      {allContexts.map((ctx) => (
                        <option key={ctx.id} value={ctx.id}>{ctx.description || `Context ${ctx.id}`}</option>
                      ))}
                    </select>
                  )}
                  {(isTraceUpload || isRepositoryUpload) && (
                    <p className="text-[11px] text-foreground-subtle italic">
                      A system {isTraceUpload ? 'system-trace' : 'system-repository'} context is prepended automatically (read-only) — it is not part of the selector above.
                    </p>
                  )}
                </div>
              </div>

              {/* Per-type options driven by the selected Document type's taxonomy tag — placed just above the file drop zone */}
              <div className="rounded-lg border border-border-default bg-surface-card p-3 space-y-3">
                {isTraceUpload && (
                <div className="space-y-3 border-t border-border-default pt-3">
                  <div className="space-y-2">
                    <Label className="text-xs text-foreground-faint">Trace profile (optional)</Label>
                    <select
                      value={selectedProfileId}
                      onChange={(e) => setSelectedProfileId(e.target.value)}
                      disabled={prefsLoading}
                      className="w-full h-10 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-accent-primary-bd focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-50"
                    >
                      <option value="">Select a profile if needed</option>
                      {traceProfiles.length === 0 && (
                        <option value="" disabled>No profiles configured</option>
                      )}
                      {traceProfiles.map((profile) => (
                        <option key={profile.id} value={String(profile.id)}>
                          {profile.name} ({profile.config?.parser?.module || '—'})
                        </option>
                      ))}
                    </select>
                  </div>

                  <p className="text-[10px] text-foreground-subtle italic">
                    Each file becomes a separate trace document. Leave the profile unset if the file does not need one.
                  </p>
                </div>
                )}

                {isRepositoryUpload && (
                <div className="space-y-3 border-t border-border-default pt-3">
                  <div className="space-y-2">
                    <Label className="text-xs text-foreground-faint">Repositories</Label>
                    <div className="flex gap-2">
                      <Input
                        value={repoUriInput}
                        onChange={(e) => setRepoUriInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const uri = repoUriInput.trim();
                            if (!uri) return;
                            setRepoEntries((prev) => [...prev, { id: nextId(), uri }]);
                            setRepoUriInput('');
                          }
                        }}
                        placeholder="https://github.com/org/repo  or  /host-repos/myrepo"
                        className="h-10 font-mono text-sm"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 border-border-on-dark text-foreground-default hover:bg-surface-card"
                        disabled={!repoUriInput.trim()}
                        onClick={() => {
                          const uri = repoUriInput.trim();
                          if (!uri) return;
                          setRepoEntries((prev) => [...prev, { id: nextId(), uri }]);
                          setRepoUriInput('');
                        }}
                      >
                        Add
                      </Button>
                    </div>
                  </div>
                  <p className="text-[10px] text-foreground-subtle italic">
                    One document per repository — each is cloned/cached by architxt-repo and analyzed into an architecture document. Press Enter or “Add” to queue another.
                  </p>
                </div>
                )}
              </div>

              {/* Drag & Drop Zone (hidden in repository mode — no file upload) */}
              {!isRepositoryUpload && (
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                onClick={() => inputRef.current?.click()}
                className={`
                  border-2 border-dashed rounded-lg p-6 text-center cursor-pointer
                  transition-colors hover:bg-surface-card
                  ${items.length > 0 ? 'border-accent-secondary-bd bg-accent-primary-bg/50' : 'border-border-on-dark'}
                `}
              >
                <div className="flex flex-col items-center gap-2">
                  <Upload className="h-8 w-8 text-foreground-faint" />
                  <p className="font-medium text-foreground-default text-sm">Drag & drop files here, or click to select</p>
                  <p className="text-xs text-foreground-subtle">Multiple files supported</p>
                </div>
                <input
                  ref={inputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={handleInputChange}
                />
              </div>
              )}

              {/* Repository list (repository mode mirrors the file list) */}
              {isRepositoryUpload && repoEntries.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs text-foreground-faint uppercase tracking-wider">
                      {repoEntries.length} {repoEntries.length !== 1 ? 'repositories' : 'repository'} queued
                    </Label>
                    <button
                      type="button"
                      onClick={() => setRepoEntries([])}
                      className="text-xs text-destructive-fg hover:text-destructive-fg"
                    >
                      Clear all
                    </button>
                  </div>

                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {repoEntries.map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded-lg border border-border-default bg-surface-card p-3 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <FileText className="h-4 w-4 text-foreground-subtle shrink-0" />
                          <span className="text-sm font-mono text-foreground-default truncate min-w-0" title={entry.uri}>
                            {entry.uri}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setRepoEntries((prev) => prev.filter((e) => e.id !== entry.id))}
                          className="text-foreground-placeholder hover:text-destructive-fg shrink-0 p-0.5"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* File list */}
              {!isRepositoryUpload && items.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs text-foreground-faint uppercase tracking-wider">
                      {items.length} file{items.length !== 1 ? 's' : ''} selected
                    </Label>
                    <button
                      type="button"
                      onClick={() => setItems([])}
                      className="text-xs text-destructive-fg hover:text-destructive-fg"
                    >
                      Clear all
                    </button>
                  </div>

                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {items.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-lg border border-border-default bg-surface-card p-3 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <FileText className="h-4 w-4 text-foreground-subtle shrink-0" />
                          <span className="text-sm font-medium text-foreground-default truncate min-w-0">
                            {item.file.name}
                          </span>
                          <span className="text-xs text-foreground-subtle shrink-0">
                            {(item.file.size / 1024).toFixed(0)} KB
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeItem(item.id)}
                          className="text-foreground-placeholder hover:text-destructive-fg shrink-0 p-0.5"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              </div>
            </>
          )}

          {/* ═══════════════ RUNNING PHASE ═══════════════ */}
          {phase === 'running' && (
            <div className="col-span-2 space-y-4 overflow-y-auto min-h-0">
              {/* Progress bar */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-foreground-faint">
                  <span>Uploading {progress.current} of {progress.total}…</span>
                  <span className="font-mono">{progress.current}/{progress.total}</span>
                </div>
                <div className="h-2 bg-surface-panel rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300 bg-accent-primary-solid"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex items-center gap-4 text-xs">
                  <div className="flex items-center gap-1.5 text-accent-secondary-fg">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span className="font-medium">{progress.succeeded} succeeded</span>
                  </div>
                  {progress.failed > 0 && (
                    <div className="flex items-center gap-1.5 text-destructive-fg">
                      <XCircle className="h-3.5 w-3.5" />
                      <span className="font-medium">{progress.failed} failed</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Running file list */}
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className={`
                      rounded-lg border p-3 transition-colors
                      ${
                        item.status === 'success'
                          ? 'border-accent-secondary-bd/50 bg-accent-primary-bg/50'
                          : item.status === 'error'
                            ? 'border-destructive-bd/50 bg-destructive-fg/5'
                            : item.status === 'uploading'
                              ? 'border-badge-caution-bd/50 bg-badge-caution-fg/5'
                              : 'border-border-default bg-surface-card'
                      }
                    `}
                  >
                    <div className="flex items-center gap-2">
                      {item.status === 'success' ? (
                        <CheckCircle2 className="h-4 w-4 text-accent-secondary-fg shrink-0" />
                      ) : item.status === 'error' ? (
                        <AlertCircle className="h-4 w-4 text-destructive-fg shrink-0" />
                      ) : item.status === 'uploading' ? (
                        <Loader2 className="h-4 w-4 text-badge-caution-fg shrink-0 animate-spin" />
                      ) : (
                        <FileText className="h-4 w-4 text-foreground-placeholder shrink-0" />
                      )}
                      <span className="text-sm text-foreground-default truncate flex-1 min-w-0">
                        {item.file.name}
                      </span>
                      <span className="text-xs text-foreground-subtle shrink-0">
                        {(item.file.size / 1024).toFixed(0)} KB
                      </span>
                    </div>
                    {item.status === 'error' && item.error && (
                      <p className="text-xs text-destructive-fg mt-1 break-all">{item.error}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ═══════════════ DONE PHASE ═══════════════ */}
          {phase === 'done' && (
            <div className="col-span-2 space-y-3 overflow-y-auto min-h-0">
              {/* Status header */}
              <div className="flex items-center gap-3">
                {doneSuccess ? (
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-primary-bg">
                    <CheckCircle2 className="h-5 w-5 text-accent-secondary-fg" />
                  </div>
                ) : doneFailed ? (
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive-bg">
                    <XCircle className="h-5 w-5 text-destructive-fg" />
                  </div>
                ) : (
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-badge-caution-bg">
                    <AlertTriangle className="h-5 w-5 text-badge-caution-fg" />
                  </div>
                )}
                <div>
                  <p className="text-sm font-medium text-foreground-default">
                    {doneSuccess
                      ? 'Upload Complete'
                      : doneFailed
                        ? 'Upload Failed'
                        : 'Upload Partial'}
                  </p>
                  <p className="text-xs text-foreground-faint">
                    {progress.succeeded} succeeded · {progress.failed} failed · {progress.total} total
                  </p>
                </div>
              </div>

              {/* Failure list */}
              {items.some((it) => it.status === 'error') && (
                <div className="max-h-[140px] overflow-y-auto rounded-lg bg-destructive-bg border border-destructive-bd/50 p-2.5 space-y-1.5">
                  {items
                    .filter((it) => it.status === 'error')
                    .map((item) => (
                      <div key={item.id} className="flex items-start gap-2 text-xs text-destructive-fg">
                        <XCircle className="h-3 w-3 mt-0.5 shrink-0" />
                        <span className="break-all">
                          <span className="font-mono text-foreground-faint">{item.file.name}</span>
                          {item.error && <span className="ml-1">— {item.error}</span>}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ═══════════════ FOOTER ═══════════════ */}
        <div className="shrink-0 flex justify-end gap-3 pt-2 border-t border-border-default">
          {phase === 'select' && (
            <>
              <Button
                variant="outline"
                onClick={handleClose}
                className="border-border-on-dark text-foreground-default hover:bg-surface-card"
              >
                Close
              </Button>
              {(items.length > 0 || (isRepositoryUpload && repoEntries.length > 0)) && (
                <Button
                  onClick={uploadAll}
                  disabled={uploadBlocked || (isRepositoryUpload ? repoEntries.length === 0 : pendingCount === 0)}
                  className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default"
                >
                  {isRepositoryUpload
                    ? `Upload ${pendingRepoCount}`
                    : hasErrors && pendingCount === 0
                      ? 'Retry failed'
                      : `Upload ${pendingCount}`}
                </Button>
              )}
            </>
          )}

          {phase === 'running' && (
            <Button
              disabled
              className="bg-accent-primary-bg/500 text-foreground-default flex items-center gap-2 cursor-not-allowed"
            >
              <Loader2 className="h-4 w-4 animate-spin" />
              Uploading…
            </Button>
          )}

          {phase === 'done' && (
            <Button
              onClick={handleClose}
              className={`text-foreground-default flex items-center gap-2 ${
                doneSuccess
                  ? 'bg-accent-primary-solid hover:bg-accent-primary-solid-hover'
                  : doneFailed
                    ? 'bg-destructive-fg hover:bg-destructive-fg'
                    : 'bg-badge-caution-fg hover:bg-badge-caution-fg'
              }`}
            >
              {doneSuccess ? (
                <>
                  <CheckCircle2 className="h-4 w-4" /> Close
                </>
              ) : doneFailed ? (
                <>
                  <XCircle className="h-4 w-4" /> Close
                </>
              ) : (
                <>
                  <AlertTriangle className="h-4 w-4" /> Close
                </>
              )}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

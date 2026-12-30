'use client';

import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, ChevronDown, Check, FileText, Clock, ArrowRight, ChevronRight, ChevronUp, Calendar as CalendarIcon, X, Sparkles, AlertCircle } from 'lucide-react';
import { ArchitxtIcon } from './icons/architxt-icon';
import { formatDistanceToNow, format, parseISO } from 'date-fns';
import { Switch } from '@/components/ui/switch';
import { documentsApi, traceProfilesApi, type Document, type Metadata, configApi, type SettingsSnapshot } from '@/lib/api/client';
import type { TraceProfile } from '@/lib/types';
import { toast } from 'sonner';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { taxonomyRootPill, TAXONOMY_ROOTS } from '@/lib/taxonomy-rules';

const ROOT_NAMES = new Set<string>(Object.values(TAXONOMY_ROOTS));
import { SmartEditDialog } from './smart-edit-dialog';
import { EntityDetectionDialog } from './entity-detection-dialog';
import { DryRunExtractDialog } from './dry-run-extract-dialog';
import { EntityTaggedContent } from './entity-tagged-content';
import { loadFormatRegistry } from '@/lib/entity-tag-format';
import { formatErrorValue } from '@/lib/error-format';
import { HindsightIcon } from './icons/hindsight-icon';
import { usePagedScroll } from '@/hooks/usePagedScroll';

interface Context {
  id: number;
  description: string;
}

interface ProcessingHistoryEntry {
  timestamp: string;
  from: string;
  to: string;
  success: boolean;
  error?: string;
  reason?: string;
  metrics?: Record<string, any>;
}

interface ViewDocumentDialogProps {
  document: Document | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDocumentUpdated?: () => void;
  contexts?: Context[];
}

const statusColors: Record<string, string> = {
  uploaded:              'bg-badge-entity-bg text-badge-entity-fg border-badge-entity-bd/50',
  ready_to_extract:      'bg-badge-info-bg text-badge-info-fg border-badge-info-bd',
  processing_extract:    'bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd/50',
  request_release:       'bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd/50',
  processed_extract_success: 'bg-badge-success-bg text-accent-secondary-fg border-accent-primary-bd/50',
  processed_extract_failed:  'bg-badge-danger-bg text-destructive-fg border-destructive-bd/50',
  publishing:            'bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd/50',
  published:             'bg-badge-success-bg text-accent-secondary-fg border-accent-primary-bd/50',
};

const statusLabels: Record<string, string> = {
  uploaded: 'uploaded',
  ready_to_extract: 'ready to extract',
  processing_extract: 'extracting',
  request_release: 'releasing',
  processed_extract_success: 'extracted',
  processed_extract_failed: 'extracted - failed',
  publishing: 'publishing',
  published: 'published',
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function MetricBadge({ label, value }: { label: string; value: string | number }) {
  return (
    <span className="inline-flex items-center gap-1 rounded bg-surface-card px-2 py-0.5 text-[11px] text-foreground-faint">
      <span className="text-foreground-subtle">{label}:</span>
      <span className="text-foreground-faint font-mono">{value}</span>
    </span>
  );
}

export function ViewDocumentDialog({
  document,
  open,
  onOpenChange,
  onDocumentUpdated,
  contexts = [],
}: ViewDocumentDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [extId, setExtId] = useState('');
  const [timestamp, setTimestamp] = useState('');
  const [fullPath, setFullPath] = useState('');
  const [authors, setAuthors] = useState<string[]>([]);
  const [authorInput, setAuthorInput] = useState('');

  // Processing options state (extract always enabled; denoise/denoise-llm/vision override global config)
  const [extractEnabled, setExtractEnabled] = useState(true);
  const [denoiseEnabled, setDenoiseEnabled] = useState(true);
  const [denoiseLlmEnabled, setDenoiseLlmEnabled] = useState(true);
  const [visionEnabled, setVisionEnabled] = useState(true);

  // Trace profile state (trace documents only)
  const [traceProfileName, setTraceProfileName] = useState<string | null>(null);
  // architxt-repo per-document overrides (repository documents only); '' = blank = service default
  const [repoOverrides, setRepoOverrides] = useState<Record<string, string>>({
    maxFiles: '', explain: '',
  });
  const [traceProfiles, setTraceProfiles] = useState<TraceProfile[]>([]);
  const isTraceDoc = document?.source_type === 'trace';
  const isRepositoryDoc = document?.source_type === 'repository';
  // Trace & repository docs run a fixed single-stage pipeline — the extra
  // stage toggles (denoise/denoise-llm/vision) don't apply to them.
  const isFixedPipelineDoc = isTraceDoc || isRepositoryDoc;

  // Global stage availability from server config
  const [globalStages, setGlobalStages] = useState({
    extract: true,
    denoise: true,
    'denoise-llm': true,
    vision: true,
  });

  // Tab state
  const [activeTab, setActiveTab] = useState<'content' | 'history' | 'expandedMetadata'>('content');

  // Smart edit dialog state
  const [smartEditOpen, setSmartEditOpen] = useState(false);

  // Entity detection dialog state
  const [entityDetectionOpen, setEntityDetectionOpen] = useState(false);

  // Dry-run extraction dialog state
  const [dryRunOpen, setDryRunOpen] = useState(false);

  // Expanded metadata state
  const [metadata, setMetadata] = useState<Metadata[]>([]);
  const [metadataLoading, setMetadataLoading] = useState(false);

  // Document content state
  const [content, setContent] = useState<string | null>(null);
  const [contentHash, setContentHash] = useState<string | null>(null);
  const [contentBlocks, setContentBlocks] = useState<any[] | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [showPlainText, setShowPlainText] = useState(false);

  const contentScroll = usePagedScroll([activeTab === 'content', contentLoading, content]);

  // Processing history state
  const [history, setHistory] = useState<ProcessingHistoryEntry[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [expandedHistoryIdx, setExpandedHistoryIdx] = useState<number | null>(null);

  // Kick off format registry load (no state needed — getCachedFormat is safe)
  useEffect(() => {
    if (open) {
      loadFormatRegistry().catch(() => { /* silent — default fallback handles it */ });
    }
  }, [open]);

  // Load global stage availability when the dialog opens or the document changes
  useEffect(() => {
    if (!open || !document) return;

    let cancelled = false;
    configApi
      .settings()
      .then((settings: SettingsSnapshot) => {
        if (cancelled) return;
        const prompts = settings.prompts;
        const isEnabled = (section: { enabled?: { value: boolean | '—'; envVar: string } } | null | undefined) =>
          section?.enabled?.value === true;
        setGlobalStages({
          extract: true,
          denoise: isEnabled(prompts?.document_denoise),
          'denoise-llm': isEnabled(prompts?.document_denoise_llm),
          vision: isEnabled(prompts?.diagram_description),
        });
      })
      .catch(() => {
        if (cancelled) return;
        // Keep defaults (all enabled) so the UI remains usable on error
      });

    return () => {
      cancelled = true;
    };
  }, [open, document?.id]);

  useEffect(() => {
    if (!document) return;
    setExtId(document.ext_id || '');
    setTimestamp(document.timestamp || '');
    setFullPath(document.full_path || '');
    setAuthors(document.authors || []);
    setAuthorInput('');
    const opts = document.processing_options || {};
    const stages = opts.stages || {};
    setExtractEnabled(true);
    setDenoiseEnabled(globalStages.denoise && stages.denoise !== false);
    setDenoiseLlmEnabled(globalStages['denoise-llm'] && stages['denoise-llm'] !== false);
    setVisionEnabled(globalStages.vision && stages.vision !== false);
    setTraceProfileName(opts.trace_profile ?? null);
    const r = opts.architxt_repo || {};
    setRepoOverrides({
      maxFiles: r.maxFiles != null ? String(r.maxFiles) : '',
      explain: r.explain != null ? String(r.explain) : '',
    });
  }, [document, open, globalStages]);

  // Load trace profiles for the trace-profile picker (trace documents only)
  useEffect(() => {
    if (!open || document?.source_type !== 'trace') return;
    traceProfilesApi.list()
      .then(setTraceProfiles)
      .catch(() => setTraceProfiles([]));
  }, [open, document?.id, document?.source_type]);

  // Fetch document content when dialog opens
  useEffect(() => {
    if (!open || !document) {
      setContent(null);
      setContentHash(null);
      setContentBlocks(null);
      setHistory(null);
      setMetadata([]);
      setActiveTab('content');
      setExpandedHistoryIdx(null);
      return;
    }

    const loadContent = async () => {
      setContentLoading(true);
      try {
        const data = await documentsApi.getContent(document.id);
        setContent(data.content);
        setContentHash(data.content_hash);
        setContentBlocks(data.content_blocks);
      } catch (err) {
        setContent(null);
        setContentHash(null);
        setContentBlocks(null);
      } finally {
        setContentLoading(false);
      }
    };

    loadContent();
  }, [open, document?.id]);

  // Fetch processing history when switching to history tab
  useEffect(() => {
    if (!open || !document || activeTab !== 'history') return;

    const loadHistory = async () => {
      setHistoryLoading(true);
      try {
        const data = await documentsApi.getProcessingHistory(document.id);
        setHistory(data.processing_history);
      } catch (err) {
        setHistory(null);
      } finally {
        setHistoryLoading(false);
      }
    };

    loadHistory();
  }, [open, document?.id, activeTab]);

  // Fetch expanded metadata when switching to expanded metadata tab
  useEffect(() => {
    if (!open || !document || activeTab !== 'expandedMetadata') return;

    const loadMetadata = async () => {
      setMetadataLoading(true);
      try {
        const data = await documentsApi.getExpandedMetadata(document.id);
        setMetadata(data);
      } catch (err) {
        setMetadata([]);
      } finally {
        setMetadataLoading(false);
      }
    };

    loadMetadata();
  }, [open, document?.id, activeTab]);

  if (!document) return null;

  // True when any architxt-repo override field differs from the stored value (blank = unset)
  const repoOverridesChanged = () => {
    const r = document.processing_options?.architxt_repo || {};
    const stored: Record<string, string> = {
      maxFiles: r.maxFiles != null ? String(r.maxFiles) : '',
      explain: r.explain != null ? String(r.explain) : '',
    };
    return JSON.stringify(stored) !== JSON.stringify(repoOverrides);
  };

  const hasChanges =
    extId !== (document.ext_id || '') ||
    timestamp !== (document.timestamp || '') ||
    (!isRepositoryDoc && fullPath !== (document.full_path || '')) ||
    JSON.stringify(authors) !== JSON.stringify(document.authors || []) ||
    (!isFixedPipelineDoc && denoiseEnabled !== (document.processing_options?.stages?.denoise !== false)) ||
    (!isFixedPipelineDoc && denoiseLlmEnabled !== (document.processing_options?.stages?.['denoise-llm'] !== false)) ||
    (!isFixedPipelineDoc && visionEnabled !== (document.processing_options?.stages?.vision !== false)) ||
    (isTraceDoc && traceProfileName !== (document.processing_options?.trace_profile ?? null)) ||
    (isRepositoryDoc && repoOverridesChanged());

  // Re-extraction with a different profile may invalidate existing extracted data
  const traceProfileChanges =
    isTraceDoc && traceProfileName !== (document.processing_options?.trace_profile ?? null);

  const buildProcessingOptions = () => {
    const opts: NonNullable<Document['processing_options']> = {
      stages: isFixedPipelineDoc
        ? { extract: true }
        : {
            extract: true,
            denoise: globalStages.denoise ? denoiseEnabled : true,
            'denoise-llm': globalStages['denoise-llm'] ? denoiseLlmEnabled : true,
            vision: globalStages.vision ? visionEnabled : true,
          },
    };
    return opts;
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const updates: Record<string, any> = {};

      if (extId !== (document.ext_id || '')) {
        updates.ext_id = extId || null;
      }

      if (timestamp !== (document.timestamp || '')) {
        updates.timestamp = timestamp || null;
      }

      if (!isRepositoryDoc && fullPath !== (document.full_path || '')) {
        updates.full_path = fullPath || null;
      }

      const authorsChanged = JSON.stringify(authors) !== JSON.stringify(document.authors || []);
      if (authorsChanged) {
        updates.authors = authors.length > 0 ? authors : null;
      }

      const repoChanged = isRepositoryDoc && repoOverridesChanged();
      if ((!isFixedPipelineDoc && (denoiseEnabled !== (document.processing_options?.stages?.denoise !== false) ||
          denoiseLlmEnabled !== (document.processing_options?.stages?.['denoise-llm'] !== false) ||
          visionEnabled !== (document.processing_options?.stages?.vision !== false))) ||
          traceProfileChanges || repoChanged) {
        const numField = (v: string) => {
          if (v.trim() === '') return null;
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
        };
        updates.processing_options = {
          ...buildProcessingOptions(),
          ...(document.processing_options?.trace_profile !== undefined || traceProfileChanges
            ? { trace_profile: traceProfileChanges ? traceProfileName : document.processing_options?.trace_profile ?? null }
            : {}),
          ...(isRepositoryDoc
            ? {
                repo_uri: document.processing_options?.repo_uri,
                architxt_repo: {
                  maxFiles: numField(repoOverrides.maxFiles),
                  explain: repoOverrides.explain === '' ? null : repoOverrides.explain === 'true',
                },
              }
            : {}),
        };
      }

      if (Object.keys(updates).length > 0) {
        await documentsApi.update(document.id, updates);
        toast.success('Document updated');
        onDocumentUpdated?.();
        onOpenChange(false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!w-[85vw] !max-w-none h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold text-foreground-default">
            Document Details
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-6 overflow-hidden flex-1 min-h-0">
          {/* Left Column — Details */}
          <div className="space-y-6 overflow-y-auto custom-scrollbar min-h-0">
            {/* Status Badge */}
            <div className="flex items-center gap-3">
            <span className="text-sm text-foreground-faint">Status:</span>
            <Badge className={`text-[10px] px-1.5 py-0.5 border inline-flex items-center gap-1 ${statusColors[document.status] || 'bg-badge-neutral-bg/50 text-badge-neutral-fg border-badge-neutral-bd/50'}`}>
              <ArchitxtIcon className="h-3 w-3" />
              {statusLabels[document.status] || document.status}
            </Badge>
            {(document.tags || []).filter((t) => t.kind === 'taxonomy').map((t) => (
              <Badge
                key={t.id}
                className="text-[10px] px-1.5 py-0.5 border inline-flex items-center gap-1"
                style={taxonomyRootPill(t.parent_name ?? (ROOT_NAMES.has(t.name) ? t.name : null) ?? t.name)}
                title={t.name}
              >
                {t.display_name || t.name.replace(/^ARCHITXT-/, '')}
              </Badge>
            ))}
            {(document.tags || []).filter((t) => t.kind === 'scope').map((t) => (
              <Badge
                key={t.id}
                className="text-[10px] px-1.5 py-0.5 border inline-flex items-center gap-1"
                style={taxonomyRootPill('ARCHITXT-SCOPE')}
                title={t.name}
              >
                {t.display_name || t.name.replace(/^ARCHITXT-SCOPE-/, '')}
              </Badge>
            ))}
            </div>

            {/* Editable Fields */}
            <div className="space-y-4">
              {/* External ID */}
              <div className="space-y-2">
                <Label htmlFor="ext-id" className="text-xs uppercase text-foreground-subtle font-medium">
                  External ID
                </Label>
                <Input
                  id="ext-id"
                  value={extId}
                  onChange={(e) => setExtId(e.target.value)}
                  placeholder="Enter external ID"
                  className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle"
                />
              </div>

              {/* Document Date + Full Path */}
              <div className="flex gap-4">
                {/* Document Date */}
                <div className="space-y-2 shrink-0 w-[240px]">
                  <Label className="text-xs uppercase text-foreground-subtle font-medium">Document Date</Label>
                  <Popover>
                    <PopoverTrigger>
                      <div
                        className={cn(
                          "w-full justify-start text-left font-normal cursor-pointer inline-flex items-center rounded-lg border border-border-strong bg-transparent px-3 py-2 text-foreground-default hover:bg-surface-card transition-colors",
                          !timestamp && "text-foreground-subtle"
                        )}
                      >
                        <CalendarIcon className="mr-2 h-4 w-4 text-foreground-subtle shrink-0" />
                        {timestamp ? (
                          <span className="text-foreground-default">{(() => {
                            try {
                              const d = parseISO(timestamp);
                              if (isNaN(d.getTime())) throw new Error('invalid');
                              return format(d, 'dd/MM/yyyy HH:mm:ss');
                            } catch {
                              return timestamp;
                            }
                          })()}</span>
                        ) : (
                          <span>dd/mm/yyyy hh:mm</span>
                        )}
                      </div>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0">
                      <div className="p-3">
                        <Calendar
                          mode="single"
                          selected={(() => {
                            try {
                              const d = parseISO(timestamp);
                              return isNaN(d.getTime()) ? undefined : d;
                            } catch {
                              return undefined;
                            }
                          })()}
                          onSelect={(date) => {
                            if (date) {
                              // Preserve existing time when selecting a new date
                              const current = (() => {
                                try {
                                  const d = parseISO(timestamp);
                                  return isNaN(d.getTime()) ? undefined : d;
                                } catch {
                                  return undefined;
                                }
                              })();
                              const result = new Date(date);
                              if (current) {
                                result.setHours(current.getHours(), current.getMinutes(), current.getSeconds(), 0);
                              }
                              setTimestamp(result.toISOString());
                            }
                          }}
                          className="text-foreground-default"
                        />
                        {/* Time inputs */}
                        <div className="flex items-center gap-2 px-2 pt-2 border-t border-border-default">
                          <div className="flex items-center gap-1.5">
                            <label className="text-[11px] text-foreground-subtle uppercase">Time</label>
                            <input
                              type="text"
                              pattern="[0-9]{2}:[0-9]{2}:[0-9]{2}"
                              placeholder="HH:MM:SS"
                              value={(() => {
                                try {
                                  const d = parseISO(timestamp);
                                  return isNaN(d.getTime()) ? '' : format(d, 'HH:mm:ss');
                                } catch {
                                  return '';
                                }
                              })()}
                              onChange={(e) => {
                                const [hours, minutes, seconds] = e.target.value.split(':').map(Number);
                                const base = (() => {
                                  try {
                                    const d = parseISO(timestamp);
                                    return isNaN(d.getTime()) ? new Date() : d;
                                  } catch {
                                    return new Date();
                                  }
                                })();
                                base.setHours(hours || 0, minutes || 0, seconds || 0, 0);
                                setTimestamp(base.toISOString());
                              }}
                              className="bg-surface-overlay border border-border-default rounded px-2 py-1 text-xs text-foreground-default focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle w-[90px]"
                            />
                          </div>
                          <div className="flex items-center gap-1 ml-auto">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-badge-info-fg hover:text-badge-info-fg hover:bg-transparent"
                              onClick={() => setTimestamp('')}
                            >
                              Clear
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-badge-info-fg hover:text-badge-info-fg hover:bg-transparent"
                              onClick={() => setTimestamp(new Date().toISOString())}
                            >
                              Now
                            </Button>
                          </div>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>

                {/* Full Path */}
                <div className="space-y-2 flex-1">
                  <Label htmlFor="full-path" className="text-xs uppercase text-foreground-subtle font-medium">
                    Full Path
                  </Label>
                  <Input
                    id="full-path"
                    value={fullPath}
                    onChange={(e) => setFullPath(e.target.value)}
                    placeholder="e.g. https://..."
                    disabled={isRepositoryDoc}
                    readOnly={isRepositoryDoc}
                    className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle disabled:opacity-70"
                  />
                </div>
              </div>
            </div>

            {/* Authors */}
            <div className="space-y-2">
              <Label className="text-xs uppercase text-foreground-subtle font-medium">Authors</Label>
              <div className="flex gap-2 items-start">
                <div className="flex flex-wrap gap-1.5 flex-1 min-w-0">
                  {authors.map((a, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-badge-entity-bg text-badge-entity-fg border border-badge-entity-bd/50"
                    >
                      {a}
                      <button
                        type="button"
                        onClick={() => setAuthors((prev) => prev.filter((_, idx) => idx !== i))}
                        className="text-badge-entity-fg/60 hover:text-badge-entity-fg"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-2 shrink-0" style={{ width: '30%' }}>
                  <Input
                    value={authorInput}
                    onChange={(e) => setAuthorInput(e.target.value)}
                    placeholder="Add author…"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const trimmed = authorInput.trim();
                        if (trimmed && !authors.includes(trimmed)) {
                          setAuthors((prev) => [...prev, trimmed]);
                          setAuthorInput('');
                        }
                      }
                    }}
                    className="!rounded-lg !border !border-border-strong !bg-transparent !text-foreground-default !placeholder:text-foreground-subtle focus:!border-focus-ring focus:!ring-2 focus:!ring-focus-ring-subtle"
                  />
                  <Button type="button" variant="outline" size="sm" onClick={() => {
                    const trimmed = authorInput.trim();
                    if (trimmed && !authors.includes(trimmed)) {
                      setAuthors((prev) => [...prev, trimmed]);
                      setAuthorInput('');
                    }
                  }}>
                    Add
                  </Button>
                </div>
              </div>
            </div>

            <div className="space-y-3 pt-2 border-t border-border-default">
              {/* Row 1: ID, Generated By, Created */}
              <div className="grid grid-cols-3 gap-4">
                <div className="space-y-1">
                  <p className="text-xs uppercase text-foreground-subtle font-medium">Document ID</p>
                  <p className="text-sm text-foreground-default font-mono">{document.id}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs uppercase text-foreground-subtle font-medium">Generated By</p>
                  <p className="text-sm text-foreground-default font-mono">{document.generated_by}</p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs uppercase text-foreground-subtle font-medium">Created</p>
                  <p className="text-sm text-foreground-faint">
                    {formatDistanceToNow(new Date(document.created_at), { addSuffix: true })}
                  </p>
                </div>
              </div>

              {/* Row 2: Filename — full width */}
              <div className="space-y-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium">Filename</p>
                <p className="text-sm text-foreground-default font-mono break-all">{document.filename || '-'}</p>
              </div>
            </div>

            {/* Tags, Context & Metadata */}
            <div className="space-y-3 pt-2 border-t border-border-default">
              {/* Context */}
              <div>
                <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Context</p>
                {document.context_id ? (
                  <span className="px-2 py-0.5 rounded-full bg-badge-context-bg text-badge-context-fg text-xs border border-badge-context-bd">
                    {contexts.find(c => c.id === document.context_id)?.description || `ID ${document.context_id}`}
                  </span>
                ) : (
                  <span className="text-sm text-foreground-subtle italic">-</span>
                )}
              </div>

              {/* System context (read-only, derived from document type) + combined effective context */}
              {document.system_context_id != null && (
                <div className="space-y-1.5">
                  <div>
                    <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">System Context (read-only)</p>
                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border-default bg-surface-inset p-2 text-[11px] text-foreground-subtle">
                      {document.system_context?.description ?? `system (ID ${document.system_context_id})`}
                    </pre>
                  </div>
                  {document.context?.description && (
                    <div>
                      <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Effective context (system + user, as pushed to Hindsight)</p>
                      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border-default bg-surface-inset p-2 text-[11px] text-foreground-subtle">
                        {document.context.description}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* Taxonomy */}
              <div>
                <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Taxonomy</p>
                {(() => {
                  const tax = (document.tags || []).filter((t) => t.kind === 'taxonomy');
                  return tax.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {tax.map((tag) => (
                        <span
                          key={tag.id}
                          className="px-2 py-0.5 rounded-full text-xs border"
                          style={taxonomyRootPill(tag.parent_name ?? (ROOT_NAMES.has(tag.name) ? tag.name : null) ?? tag.name)}
                          title={tag.name}
                        >
                          {tag.display_name || tag.name.replace(/^ARCHITXT-/, '')}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-sm text-foreground-subtle italic">-</span>
                  );
                })()}
              </div>

              {/* Scopes */}
              <div>
                <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Scopes</p>
                {(() => {
                  const scopes = (document.tags || []).filter((t) => t.kind === 'scope');
                  return scopes.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {scopes.map((tag) => (
                        <span
                          key={tag.id}
                          className="px-2 py-0.5 rounded-full text-xs border"
                          style={taxonomyRootPill('ARCHITXT-SCOPE')}
                          title={tag.name}
                        >
                          {tag.display_name || tag.name.replace(/^ARCHITXT-SCOPE-/, '')}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-sm text-foreground-subtle italic">-</span>
                  );
                })()}
              </div>

              {/* Tags */}
              <div>
                <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Tags</p>
                {(() => {
                  const plain = (document.tags || []).filter((t) => t.kind !== 'taxonomy' && t.kind !== 'scope');
                  return plain.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {plain.map((tag) => (
                        <span
                          key={tag.id}
                          className="px-2 py-0.5 rounded-full bg-badge-caution-bg text-badge-caution-fg text-xs border border-badge-caution-bd"
                        >
                          {tag.display_name || tag.name}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-sm text-foreground-subtle italic">-</span>
                  );
                })()}
              </div>

              {/* Metadata */}
              <div>
                <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Metadata</p>
                {document.metadata && document.metadata.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {document.metadata.map((m) => (
                      <span
                        key={m.id}
                        className="px-2 py-0.5 rounded-full bg-badge-info-bg text-badge-info-fg text-xs border border-badge-info-bd"
                      >
                        {m.value !== undefined && m.value !== null ? `${m.key}=${m.value}` : m.key}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-sm text-foreground-subtle italic">-</span>
                )}
              </div>

              {/* Processing Options */}
              <div className="pt-1">
                <p className="text-xs uppercase text-foreground-subtle font-medium mb-2">Processing Options</p>
                <p className="text-[11px] text-foreground-faint mb-2">
                  {isFixedPipelineDoc
                    ? 'Trace and repository documents use a fixed pipeline (extract-repository / extract-trace) — no additional stages apply.'
                    : 'Override extract pipeline stages for this document. Extract is always run. Stages disabled globally in server config cannot be toggled here.'}
                </p>
                {/* Trace Profile picker — trace documents only */}
                {isTraceDoc && (
                <div className="space-y-2 mb-3">
                  <Label htmlFor="trace-profile" className="text-xs uppercase text-foreground-subtle font-medium">
                    Trace Profile
                  </Label>
                  <select
                    id="trace-profile"
                    value={traceProfileName ?? '__none__'}
                    onChange={(e) => setTraceProfileName(e.target.value === '__none__' ? null : e.target.value)}
                    className="w-full h-10 rounded-lg border border-border-strong bg-surface-card px-3 text-sm text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                  >
                    <option value="__none__">— none —</option>
                    {traceProfiles.map((p) => (
                      <option key={p.id} value={p.name}>{p.name}</option>
                    ))}
                  </select>
                  {traceProfileChanges && (
                    <p className="text-xs text-badge-caution-fg flex items-center gap-1">
                      <AlertCircle className="h-3 w-3 shrink-0" />
                      Changing the trace profile may invalidate existing extracted data on re-extraction.
                    </p>
                  )}
                </div>
                )}
                {/* architxt-repo overrides — repository documents only */}
                {isRepositoryDoc && (
                <div className="space-y-2 mb-3">
                  <Label className="text-xs uppercase text-foreground-subtle font-medium">
                    architxt-repo overrides
                  </Label>
                  <p className="text-[11px] text-foreground-faint">
                    Blank = use the service defaults (env). Set a value to override for this document only.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      ['maxFiles', 'Max files scanned', 'default: 100000'],
                    ] as const).map(([key, label, hint]) => (
                      <div key={key}>
                        <Label htmlFor={`repo-${key}`} className="text-[10px] text-foreground-subtle">{label}</Label>
                        <input
                          id={`repo-${key}`}
                          type="number"
                          min={1}
                          placeholder={hint}
                          value={repoOverrides[key]}
                          onChange={(e) => setRepoOverrides((s) => ({ ...s, [key]: e.target.value }))}
                          className="w-full h-8 rounded-md border border-border-strong bg-surface-card px-2 text-xs text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                        />
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <div>
                      <Label htmlFor="repo-explain" className="text-[10px] text-foreground-subtle">LLM explanation paragraph</Label>
                      <select
                        id="repo-explain"
                        value={repoOverrides.explain}
                        onChange={(e) => setRepoOverrides((s) => ({ ...s, explain: e.target.value }))}
                        className="w-full h-8 rounded-md border border-border-strong bg-surface-card px-2 text-xs text-foreground-default focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none"
                      >
                        <option value="">default: off</option>
                        <option value="true">on — one-paragraph LLM summary</option>
                        <option value="false">off</option>
                      </select>
                    </div>
                  </div>
                </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <label className={`flex items-center justify-between gap-2 rounded-lg border border-border-default bg-on-dark/[0.02] px-3 py-2 ${globalStages.denoise && !isFixedPipelineDoc ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                    <span className="text-sm text-foreground-default">Denoise</span>
                    <Switch
                      checked={denoiseEnabled}
                      onCheckedChange={(checked) => setDenoiseEnabled(Boolean(checked))}
                      disabled={!globalStages.denoise || isFixedPipelineDoc}
                      size="sm"
                    />
                  </label>
                  <label className={`flex items-center justify-between gap-2 rounded-lg border border-border-default bg-on-dark/[0.02] px-3 py-2 ${globalStages['denoise-llm'] && !isFixedPipelineDoc ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                    <span className="text-sm text-foreground-default">Denoise LLM</span>
                    <Switch
                      checked={denoiseLlmEnabled}
                      onCheckedChange={(checked) => setDenoiseLlmEnabled(Boolean(checked))}
                      disabled={!globalStages['denoise-llm'] || isFixedPipelineDoc}
                      size="sm"
                    />
                  </label>
                  <label className={`flex items-center justify-between gap-2 rounded-lg border border-border-default bg-on-dark/[0.02] px-3 py-2 ${globalStages.vision && !isFixedPipelineDoc ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                    <span className="text-sm text-foreground-default">Vision</span>
                    <Switch
                      checked={visionEnabled}
                      onCheckedChange={(checked) => setVisionEnabled(Boolean(checked))}
                      disabled={!globalStages.vision || isFixedPipelineDoc}
                      size="sm"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-border-default bg-on-dark/[0.02] px-3 py-2 cursor-not-allowed opacity-60">
                    <span className="text-sm text-foreground-default">Extract</span>
                    <Switch checked={true} disabled size="sm" />
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column — Tabs + Content */}
          <div className="flex flex-col gap-2 min-h-0 overflow-hidden">
            {/* Tab Bar */}
            <div className="flex gap-1 rounded-lg bg-surface-card p-1">
              <button
                onClick={() => setActiveTab('content')}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'content'
                    ? 'bg-surface-panel text-foreground-default'
                    : 'text-foreground-subtle hover:text-foreground-faint'
                }`}
              >
                Document Content
              </button>
              <button
                onClick={() => setActiveTab('expandedMetadata')}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'expandedMetadata'
                    ? 'bg-surface-panel text-foreground-default'
                    : 'text-foreground-subtle hover:text-foreground-faint'
                }`}
              >
                Expanded Metadata
                {metadata && metadata.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-surface-panel px-1.5 py-0.5 text-[10px] text-foreground-faint">
                    {metadata.length}
                  </span>
                )}
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === 'history'
                    ? 'bg-surface-panel text-foreground-default'
                    : 'text-foreground-subtle hover:text-foreground-faint'
                }`}
              >
                Processing History
                {history && history.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-surface-panel px-1.5 py-0.5 text-[10px] text-foreground-faint">
                    {history.length}
                  </span>
                )}
              </button>
            </div>

            {/* Tab Content */}
            <div className="flex flex-col flex-1 rounded-lg border border-border-strong bg-surface-overlay p-3 overflow-hidden">
              {activeTab === 'content' ? (
                /* Content Tab */
                contentLoading ? (
                  <div className="flex items-center justify-center h-full">
                    <Loader2 className="h-5 w-5 text-foreground-subtle animate-spin" />
                    <span className="ml-2 text-sm text-foreground-subtle">Loading content...</span>
                  </div>
                ) : content ? (
                  <div className="flex flex-col h-full overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-1.5 border-b border-border-default flex-shrink-0">
                      <span className="text-[10px] text-foreground-subtle font-sans">
                        {showPlainText ? 'Plain text view' : 'Highlighted entities'}
                      </span>
                      <button
                        onClick={() => setShowPlainText((v) => !v)}
                        className="text-[10px] px-2 py-0.5 rounded border border-border-default text-foreground-subtle hover:text-foreground-muted hover:border-border-strong transition-colors font-sans"
                      >
                        {showPlainText ? 'Show Tags' : 'Show Plain'}
                      </button>
                    </div>
                    <div
                      {...contentScroll}
                      className="flex-1 p-3 overflow-y-auto custom-scrollbar font-mono text-[13px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-focus-ring"
                    >
                      {showPlainText ? (
                        <pre className="whitespace-pre-wrap text-foreground-muted">{content}</pre>
                      ) : (
                        <EntityTaggedContent content={content} />
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full text-foreground-subtle">
                    <FileText className="h-8 w-8 mb-2 opacity-50" />
                    <p className="text-sm">No content available</p>
                    <p className="text-xs mt-1">Content appears after extraction</p>
                  </div>
                )
              ) : activeTab === 'expandedMetadata' ? (
                /* Expanded Metadata Tab */
                metadataLoading ? (
                  <div className="flex items-center justify-center h-full">
                    <Loader2 className="h-5 w-5 text-foreground-subtle animate-spin" />
                    <span className="ml-2 text-sm text-foreground-subtle">Loading metadata...</span>
                  </div>
                ) : metadata.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-foreground-subtle">
                    <FileText className="h-8 w-8 mb-2 opacity-50" />
                    <p className="text-sm">No metadata available</p>
                  </div>
                ) : (
                  <div className="h-full overflow-y-auto custom-scrollbar space-y-2 pr-1">
                    {metadata.map((m) => (
                      <div
                        key={m.id}
                        className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 ${
                          m.expanded
                            ? 'bg-badge-caution-bg/50 border-badge-caution-bd/50'
                            : 'bg-on-dark/[0.03] border-border-default'
                        }`}
                      >
                        <span className="text-xs font-mono text-foreground-faint shrink-0 w-40 truncate">
                          {m.key}
                        </span>
                        <span className="text-xs text-foreground-muted flex-1 min-w-0 whitespace-normal break-words">
                          {m.value ?? '-'}
                        </span>
                        <div className="flex items-start gap-1.5 shrink-0">
                          {m.expanded && (
                            <Badge className="bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd/50 text-[10px] px-1.5 py-0">
                              <Sparkles className="h-3 w-3 mr-1" />
                              Computed
                            </Badge>
                          )}
                          {m.generated_by === 'user' && (
                            <Badge className="bg-badge-info-bg text-badge-info-fg border-badge-info-bd/50 text-[10px] px-1.5 py-0">
                              User
                            </Badge>
                          )}
                          {m.generated_by === 'import' && (
                            <Badge className="bg-badge-entity-bg text-badge-entity-fg border-badge-entity-bd/50 text-[10px] px-1.5 py-0">
                              Import
                            </Badge>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                /* History Tab */
                historyLoading ? (
                  <div className="flex items-center justify-center h-full">
                    <Loader2 className="h-5 w-5 text-foreground-subtle animate-spin" />
                    <span className="ml-2 text-sm text-foreground-subtle">Loading history...</span>
                  </div>
                ) : history && history.length > 0 ? (
                  <div className="h-full overflow-y-auto custom-scrollbar space-y-3 pr-1">
                    {history.map((entry, idx) => {
                      const isExpanded = expandedHistoryIdx === idx;
                      const hasMetrics = entry.metrics && Object.keys(entry.metrics).length > 0;

                      return (
                        <div
                          key={idx}
                          className="rounded-lg bg-on-dark/[0.03] border border-border-default overflow-hidden"
                        >
                          {/* Header row */}
                          <button
                            onClick={() => setExpandedHistoryIdx(isExpanded ? null : idx)}
                            className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-on-dark/[0.02] transition-colors"
                          >
                            {/* Success / Failure icon */}
                            <div
                              className={`flex-shrink-0 h-6 w-6 rounded-full flex items-center justify-center ${
                                entry.success
                                  ? 'bg-accent-primary-bg text-accent-primary-fg'
                                  : 'bg-destructive-fg/15 text-destructive-fg'
                              }`}
                            >
                              {entry.success ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <span className="text-xs font-bold">!</span>
                              )}
                            </div>

                            {/* Transition */}
                            <div className="flex-1 min-w-0 flex items-center gap-2 text-xs">
                              <span className="text-foreground-subtle font-mono truncate">{entry.from}</span>
                              <ArrowRight className="h-3 w-3 text-foreground-placeholder flex-shrink-0" />
                              <span className="text-foreground-subtle font-mono truncate">{entry.to}</span>
                            </div>

                            {/* Timestamp */}
                            <div className="flex items-center gap-1 text-[11px] text-foreground-subtle flex-shrink-0">
                              <Clock className="h-3 w-3" />
                              <span>
                                {formatDistanceToNow(new Date(entry.timestamp), { addSuffix: true })}
                              </span>
                            </div>

                            {/* Expand chevron */}
                            {hasMetrics && (
                              <div className="flex-shrink-0 text-foreground-placeholder">
                                {isExpanded ? (
                                  <ChevronUp className="h-4 w-4" />
                                ) : (
                                  <ChevronDown className="h-4 w-4" />
                                )}
                              </div>
                            )}
                          </button>

                          {/* Expanded metrics */}
                          {isExpanded && hasMetrics && (
                            <div className="px-3 pb-3 pt-1 border-t border-on-dark/[0.04] space-y-3">
                              {entry.error && (
                                <div className="rounded bg-destructive-bg border border-destructive-bd/50 px-2.5 py-2">
                                  <div className="flex items-start gap-2">
                                    <AlertCircle className="h-3.5 w-3.5 text-destructive-fg mt-0.5 shrink-0" />
                                    <p className="text-xs text-destructive-fg/80 leading-relaxed whitespace-pre-wrap">
                                      {formatErrorValue(entry.error)}
                                    </p>
                                  </div>
                                </div>
                              )}

                              {entry.reason && !entry.error && (
                                <div className="text-xs text-foreground-subtle italic">
                                  Reason: {formatErrorValue(entry.reason)}
                                </div>
                              )}

                              {Object.entries(entry.metrics!).map(([stageKey, stageMetrics]: [string, any]) => (
                                <div key={stageKey} className="space-y-1">
                                  {stageKey === 'errorDetails' && Array.isArray(stageMetrics) ? (
                                    <>
                                      <div className="flex items-center gap-2">
                                        <ChevronRight className="h-3 w-3 text-foreground-placeholder" />
                                        <span className="text-[11px] uppercase font-medium text-foreground-subtle">
                                          Error Details
                                        </span>
                                      </div>
                                      <div className="ml-5 space-y-2">
                                        {stageMetrics.map((detail: any, dIdx: number) => (
                                          <div key={dIdx} className="rounded bg-on-dark/[0.03] border border-on-dark/[0.06] px-2 py-1.5 space-y-1">
                                            <div className="flex items-center gap-2">
                                              <span className="text-[11px] uppercase font-medium text-foreground-subtle">{detail.stage || 'unknown'}</span>
                                              {detail.metrics?.durationMs !== undefined && (
                                                <span className="text-[11px] text-foreground-placeholder">{formatDuration(detail.metrics.durationMs)}</span>
                                              )}
                                            </div>
                                            {detail.error && (
                                              <p className="text-[11px] text-destructive-fg/80 leading-relaxed whitespace-pre-wrap">{formatErrorValue(detail.error)}</p>
                                            )}
                                            {detail.metrics?.doclingStatus && (
                                              <MetricBadge label="status" value={String(detail.metrics.doclingStatus)} />
                                            )}
                                            {Array.isArray(detail.metrics?.doclingErrors) && detail.metrics.doclingErrors.length > 0 && (
                                              <div className="flex flex-col gap-0.5">
                                                {detail.metrics.doclingErrors.map((err: any, eIdx: number) => (
                                                  <span key={eIdx} className="text-[11px] text-foreground-subtle leading-relaxed">• {formatErrorValue(err)}</span>
                                                ))}
                                              </div>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    </>
                                  ) : (
                                    <>
                                      <div className="flex items-center gap-2">
                                        <ChevronRight className="h-3 w-3 text-foreground-placeholder" />
                                        <span className="text-[11px] uppercase font-medium text-foreground-subtle">
                                          {stageKey}
                                        </span>
                                        {stageMetrics.durationMs !== undefined && (
                                          <span className="text-[11px] text-foreground-placeholder">
                                            {formatDuration(stageMetrics.durationMs)}
                                          </span>
                                        )}
                                      </div>
                                      <div className="ml-5 flex flex-wrap gap-1.5">
                                        {stageMetrics.fileSize !== undefined && (
                                          <MetricBadge label="file" value={stageMetrics.fileSize.toLocaleString()} />
                                        )}
                                        {stageMetrics.markdownLength !== undefined && (
                                          <MetricBadge label="md" value={stageMetrics.markdownLength.toLocaleString()} />
                                        )}
                                        {stageMetrics.imageCount !== undefined && (
                                          <MetricBadge label="images" value={stageMetrics.imageCount} />
                                        )}
                                        {stageMetrics.originalLength !== undefined && (
                                          <MetricBadge label="orig" value={stageMetrics.originalLength.toLocaleString()} />
                                        )}
                                        {stageMetrics.cleanedLength !== undefined && (
                                          <MetricBadge label="clean" value={stageMetrics.cleanedLength.toLocaleString()} />
                                        )}
                                        {stageMetrics.reductionPercent !== undefined && (
                                          <MetricBadge label="reduction" value={`${stageMetrics.reductionPercent}%`} />
                                        )}
                                        {stageMetrics.stats?.inputLength !== undefined && (
                                          <MetricBadge label="in" value={stageMetrics.stats.inputLength.toLocaleString()} />
                                        )}
                                        {stageMetrics.stats?.outputLength !== undefined && (
                                          <MetricBadge label="out" value={stageMetrics.stats.outputLength.toLocaleString()} />
                                        )}
                                        {stageMetrics.stats?.chunkCount !== undefined && (
                                          <MetricBadge label="chunks" value={stageMetrics.stats.chunkCount} />
                                        )}
                                        {stageMetrics.avgDurationMs !== undefined && (
                                          <MetricBadge label="avg" value={formatDuration(stageMetrics.avgDurationMs)} />
                                        )}
                                        {stageMetrics.minDurationMs !== undefined && stageMetrics.maxDurationMs !== undefined && (
                                          <MetricBadge label="range" value={`${formatDuration(stageMetrics.minDurationMs)}–${formatDuration(stageMetrics.maxDurationMs)}`} />
                                        )}
                                        {stageMetrics.totalItems !== undefined && (
                                          <MetricBadge label="items" value={stageMetrics.totalItems} />
                                        )}
                                        {stageMetrics.totalTokens !== undefined && (
                                          <MetricBadge label="tokens" value={stageMetrics.totalTokens.toLocaleString()} />
                                        )}
                                        {stageMetrics.error && (
                                          <MetricBadge label="error" value={formatErrorValue(stageMetrics.error)} />
                                        )}
                                        {stageMetrics.doclingStatus && (
                                          <MetricBadge label="docling status" value={String(stageMetrics.doclingStatus)} />
                                        )}
                                        {Array.isArray(stageMetrics.doclingErrors) && stageMetrics.doclingErrors.map((err: any, eIdx: number) => (
                                          <span key={eIdx} className="inline-flex items-center gap-1 rounded bg-destructive-bg px-2 py-0.5 text-[11px] text-destructive-fg/80">
                                            docling: {formatErrorValue(err)}
                                          </span>
                                        ))}
                                      </div>
                                    </>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full text-foreground-subtle">
                    <Clock className="h-8 w-8 mb-2 opacity-50" />
                    <p className="text-sm">No processing history</p>
                    <p className="text-xs mt-1">History appears after pipeline runs</p>
                  </div>
                )
              )}
            </div>

            {/* Bottom info bar */}
            {activeTab === 'expandedMetadata' && metadata && metadata.length > 0 && (
              <div className="flex justify-between items-center">
                <p className="text-xs text-foreground-subtle">
                  {metadata.length} tag{metadata.length !== 1 ? 's' : ''}
                </p>
                <p className="text-xs text-foreground-placeholder">
                  {metadata.filter(m => m.expanded).length} computed
                </p>
              </div>
            )}
            {activeTab === 'content' && (
              <div className="flex justify-between items-center">
                <p className="text-xs text-foreground-subtle">
                  {content ? `${content.length.toLocaleString()} chars` : ''}
                </p>
                {content && (
                  <p className="text-xs text-foreground-subtle">
                    {(() => {
                      const tokens = Math.round(content.length / 4 / 1000) * 1000;
                      return `~${tokens.toLocaleString()} tokens`;
                    })()}
                  </p>
                )}
                {contentHash && (
                  <p className="text-xs text-foreground-placeholder font-mono truncate max-w-[200px]" title={contentHash}>
                    {contentHash.slice(0, 8)}...{contentHash.slice(-8)}
                  </p>
                )}
              </div>
            )}
            {activeTab === 'history' && history && history.length > 0 && (
              <div className="flex justify-between items-center">
                <p className="text-xs text-foreground-subtle">
                  {history.length} run{history.length !== 1 ? 's' : ''}
                </p>
                <p className="text-xs text-foreground-placeholder">
                  {history.filter(h => h.success).length} succeeded, {history.filter(h => !h.success).length} failed
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-3 pt-4 border-t border-border-default">
          <Button
            variant="ghost"
            onClick={() => setDryRunOpen(true)}
            className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card flex items-center gap-2"
          >
            <HindsightIcon className="h-4 w-4" />
            Dry-Run
          </Button>
          <Button
            variant="ghost"
            onClick={() => setEntityDetectionOpen(true)}
            className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card flex items-center gap-2"
          >
            <ArchitxtIcon className="h-4 w-4" />
            Entities
          </Button>
          <Button
            variant="ghost"
            onClick={() => setSmartEditOpen(true)}
            className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card flex items-center gap-2"
          >
            <ArchitxtIcon className="h-4 w-4" />
            Smart Edit
          </Button>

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

        <SmartEditDialog
          documentId={document.id}
          content={content}
          contentBlocks={contentBlocks}
          contentLoading={contentLoading}
          isOpen={smartEditOpen}
          onClose={() => setSmartEditOpen(false)}
          onSaved={async () => {
            try {
              const data = await documentsApi.getContent(document.id);
              setContent(data.content);
              setContentHash(data.content_hash);
              setContentBlocks(data.content_blocks);
            } catch {
              // Best-effort refresh
            }
            onDocumentUpdated?.();
          }}
        />
        <EntityDetectionDialog
          documentId={document.id}
          content={content}
          isOpen={entityDetectionOpen}
          onClose={() => setEntityDetectionOpen(false)}
          onSaved={async () => {
            try {
              const data = await documentsApi.getContent(document.id);
              setContent(data.content);
              setContentHash(data.content_hash);
              setContentBlocks(data.content_blocks);
            } catch {
              // Best-effort refresh
            }
            onDocumentUpdated?.();
          }}
        />
        <DryRunExtractDialog
          open={dryRunOpen}
          onOpenChange={setDryRunOpen}
          initialContent={content}
          initialContext={document?.context?.description ?? null}
          initialTimestamp={document?.timestamp ?? null}
          contexts={contexts}
          documentId={document.id}
        />
      </DialogContent>
    </Dialog>
  );
}

'use client';

import { useState, useMemo } from 'react';
import {
  MoreHorizontal,
  ChevronDown,
  ChevronUp,
  Trash2,
  Info,
  ClipboardList,
  RefreshCw,
  ExternalLink,
  Type,
  Search,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { AqlView } from '@/components/aql-view';
import { researchApi, type ResearchSession, type ResearchStepSummary } from '@/lib/api/client';
import { changeGlowClass, type ChangeGlowKind } from '@/lib/use-change-glow';
import { createLogger } from '@/lib/logger';
import { toast } from 'sonner';
import { Panel, PanelHeader, PanelContent } from './panel-layout';

const logger = createLogger('SessionItemsPanel');

export interface SessionItemsPanelProps {
  session?: ResearchSession | null;
  items: ResearchStepSummary[];
  loading?: boolean;
  activeStepId?: number | null;
  runningStepId?: number | null;
  onSelectStep: (step: ResearchStepSummary, openInNewTab?: boolean) => void;
  onReuseStep?: (step: ResearchStepSummary) => void;
  onRerunStep?: (stepId: number) => Promise<unknown>;
  onInspectStep?: (step: ResearchStepSummary) => void;
  onRefresh?: () => void | Promise<void>;
  onUpdateTitle?: (stepId: number, title: string | null) => void;
  /** Per-step glow kind, from the change-glow diff over the trail. */
  glowOf?: (stepId: number) => ChangeGlowKind | undefined;
}

function formatCreatedAt(value?: string | null): string | null {
  if (!value) return null;
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function firstLinePreview(query: string): string {
  const lines = query.split('\n');
  for (const line of lines) {
    if (line.trim().length > 0) return line;
  }
  return query;
}

export function SessionItemsPanel({
  session,
  items,
  loading = false,
  activeStepId,
  runningStepId,
  onSelectStep,
  onReuseStep,
  onRerunStep,
  onInspectStep,
  onRefresh,
  onUpdateTitle,
  glowOf,
}: SessionItemsPanelProps) {
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [editTitleStep, setEditTitleStep] = useState<ResearchStepSummary | null>(null);
  const [editTitleValue, setEditTitleValue] = useState('');
  const [isSavingTitle, setIsSavingTitle] = useState(false);
  const [filterText, setFilterText] = useState('');

  const filteredItems = useMemo(() => {
    const rawQuery = filterText.trim().toLowerCase();
    const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    if (tokens.length === 0) return items;
    return items.filter((step) => {
      const text = [
        step.title,
        step.raw_query,
        step.intent_text,
        step.status,
        step.created_at ? new Date(step.created_at).toLocaleString() : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((t) => text.includes(t));
    });
  }, [items, filterText]);

  const count = items.length > 0 ? `${items.length} (${filteredItems.length})` : undefined;

  const toggleExpanded = (stepId: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) {
        next.delete(stepId);
      } else {
        next.add(stepId);
      }
      return next;
    });
  };

  const handleDeleteStep = async (stepId: number) => {
    try {
      await researchApi.deleteStep(stepId);
      toast.success('Item deleted');
      await onRefresh?.();
    } catch (err) {
      logger.error('Failed to delete step', err);
      toast.error('Failed to delete item');
    }
  };

  const handleEditTitleOpen = (step: ResearchStepSummary) => {
    setEditTitleStep(step);
    setEditTitleValue(step.title ?? '');
  };

  const handleEditTitleClose = () => {
    setEditTitleStep(null);
    setEditTitleValue('');
    setIsSavingTitle(false);
  };

  const handleSaveTitle = async () => {
    if (!editTitleStep) return;
    const trimmed = editTitleValue.trim();
    const newTitle = trimmed || null;
    if (newTitle === editTitleStep.title) {
      handleEditTitleClose();
      return;
    }
    setIsSavingTitle(true);
    try {
      const updated = await researchApi.updateStepTitle(editTitleStep.id, newTitle);
      toast.success(newTitle ? 'Title updated' : 'Title removed');
      onUpdateTitle?.(editTitleStep.id, newTitle);
      await onRefresh?.();
      handleEditTitleClose();
    } catch (err) {
      logger.error('Failed to update step title', err);
      toast.error('Failed to update title');
    } finally {
      setIsSavingTitle(false);
    }
  };

  const anyRunning = runningStepId != null;

  return (
    <Panel className="flex-1 min-h-0">
      <PanelHeader title="Session items" count={count} />
      <div className="px-2 py-1 border-b border-border-default bg-surface-card shrink-0">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
          <Input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Search..."
            className="h-7 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => setFilterText('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
      <PanelContent className="p-0">
        <div className="absolute inset-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-1">
            {filteredItems.map((step) => {
              const isActive = activeStepId === step.id;
              const isExpanded = expandedIds.has(step.id);
              const isRunning = step.status === 'running' || runningStepId === step.id;
              const createdAt = formatCreatedAt(step.created_at);
              const query = step.raw_query || step.intent_text || '';
              const previewQuery = firstLinePreview(query);
              const hasMultipleLines = query.split('\n').filter((l) => l.trim().length > 0).length > 1;
              const canExpand = hasMultipleLines;

              return (
                <div
                  key={step.id}
                  className={`rounded border overflow-hidden transition-colors ${
                    glowOf?.(step.id) ? changeGlowClass(glowOf(step.id)) : ''
                  } ${
                    isActive
                      ? 'bg-accent-primary-bg border-accent-primary-bd'
                      : 'bg-surface-inset border-border-subtle hover:bg-surface-card'
                  }`}
                >
                  <div
                    className={`flex items-center gap-2 px-2 pt-1.5 min-h-[2.8125rem] ${
                      isExpanded ? 'pb-0.5' : 'pb-1.5'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpanded(step.id)}
                      className={`shrink-0 h-6 w-6 inline-flex items-center justify-center rounded text-foreground-subtle hover:text-foreground-default hover:bg-surface-panel ${
                        !canExpand ? 'invisible' : ''
                      }`}
                      title={isExpanded ? 'Collapse query' : 'Expand query'}
                      disabled={!canExpand}
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectStep(step)}
                      className="flex-1 text-left min-w-0 flex flex-col gap-0.5"
                      title={query || 'Untitled query'}
                    >
                      <div className="flex items-center justify-between text-xs text-foreground-default">
                        <span className="truncate flex items-center gap-2 min-w-0">
                          {createdAt && (
                            <span className="text-[10px] text-foreground-subtle whitespace-nowrap">{createdAt}</span>
                          )}
                          {step.status === 'running' && (
                            <span className="text-accent-tertiary-fg animate-pulse">● running</span>
                          )}
                          {step.status === 'failed' && (
                            <span className="text-destructive-fg">● failed</span>
                          )}
                        </span>
                      </div>                        
                      <div className="text-[10px] text-foreground-subtle font-mono truncate">
                        {step.title ? (
                          <span className="font-medium text-foreground-default">{step.title}</span>
                        ) : (
                          <AqlView query={previewQuery} compact className="text-[10px] leading-tight" />
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectStep(step, true)}
                      className="shrink-0 h-6 w-6 inline-flex items-center justify-center rounded text-foreground-subtle hover:text-foreground-default hover:bg-surface-panel"
                      title="Open in new tab"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </button>

                    <DropdownMenu>
                      <DropdownMenuTrigger>
                        <span
                          className="shrink-0 h-6 w-6 inline-flex items-center justify-center rounded text-foreground-subtle hover:text-foreground-default hover:bg-surface-panel cursor-pointer"
                          onClick={(e) => e.stopPropagation()}
                          aria-label="Query actions"
                          role="button"
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </span>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="w-36 bg-surface-raised border-border-default text-foreground-default"
                      >
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectStep(step, true);
                          }}
                        >
                          <ExternalLink className="h-3 w-3 mr-2" /> Open in new tab
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEditTitleOpen(step);
                          }}
                        >
                          <Type className="h-3 w-3 mr-2" /> Edit title
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            onReuseStep?.(step);
                          }}
                          disabled={isRunning}
                        >
                          <ClipboardList className="h-3 w-3 mr-2" /> Re-use
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            onRerunStep?.(step.id);
                          }}
                          disabled={isRunning || anyRunning}
                        >
                          <RefreshCw className="h-3 w-3 mr-2" /> Re-run
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectStep?.(step);
                          }}
                        >
                          <Info className="h-3 w-3 mr-2" /> Provenance
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-destructive-fg focus:text-destructive-fg focus:bg-destructive-bg"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteStep(step.id);
                          }}
                        >
                          <Trash2 className="h-3 w-3 mr-2" /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {isExpanded && canExpand && (
                    <div
                      className="px-2 pb-2 border-t border-border-subtle cursor-pointer hover:bg-surface-panel/50"
                      onClick={() => onSelectStep(step)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectStep(step);
                        }
                      }}
                      title="Show contents"
                    >
                      <div className="pt-0.5 pl-8 text-[10px] text-foreground-subtle font-mono">
                        <AqlView
                          query={query}
                          className="text-[10px] leading-tight whitespace-pre-wrap"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {items.length === 0 && !loading && (
              <div className="text-foreground-subtle text-xs px-3 py-2">
                No workspace items yet.
              </div>
            )}
            {loading && items.length === 0 && (
              <div className="text-foreground-subtle text-xs px-3 py-2">Loading session items…</div>
            )}
          </div>
        </div>
      </PanelContent>

      <Dialog open={editTitleStep != null} onOpenChange={(open) => !open && handleEditTitleClose()}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Edit title</DialogTitle>
            <DialogDescription>
              {editTitleStep ? `Update the display title for this ${editTitleStep.action_type === 'curated_page' ? 'page' : 'query'}.` : ''}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={editTitleValue}
            onChange={(e) => setEditTitleValue(e.target.value)}
            placeholder="Title"
            maxLength={120}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSaveTitle();
              }
              if (e.key === 'Escape') {
                handleEditTitleClose();
              }
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={handleEditTitleClose} disabled={isSavingTitle}>Cancel</Button>
            <Button onClick={handleSaveTitle} disabled={isSavingTitle || editTitleValue.trim() === (editTitleStep?.title ?? '').trim()}>
              {isSavingTitle ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

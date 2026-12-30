'use client';

import { useState, useCallback } from 'react';
import { Plus, X, Trash2, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/confirm-dialog';
import type { ResearchStepSummary } from '@/lib/api/client';
import type { ChangeGlowKind } from '@/lib/use-change-glow';
import { changeGlowClass, changeGlowOptionBg } from '@/lib/use-change-glow';
import { cn } from '@/lib/utils';

export type TabKind = 'curated' | 'view';

export interface WorkspaceTab {
  /** Unique local id for React keys. */
  id: string;
  kind: TabKind;
  /** Display label. */
  label: string;
  /** For curated tabs: the underlying step id. */
  stepId?: number;
  /** For view tabs: optional source identifier for restoring selection. */
  sourceId?: string;
  /** Pinned tabs cannot be closed by the user. */
  pinned?: boolean;
  /** For curated tabs: true when the page has unsaved edits. */
  dirty?: boolean;
}

export const ANCHOR_TAB_ID = 'view-anchor';

export function makeAnchorTab(label = 'Preview'): WorkspaceTab {
  return { id: ANCHOR_TAB_ID, kind: 'view', label, pinned: true };
}

export function generateNewPageName(tabs: WorkspaceTab[], curatedPages: ResearchStepSummary[]): string {
  const base = 'Page';
  let index = 1;
  while (
    tabs.some((t) => t.kind === 'curated' && t.label === `${base} ${index}`) ||
    curatedPages.some((p) => p.intent_text === `${base} ${index}`)
  ) {
    index++;
  }
  return `${base} ${index}`;
}

interface CuratedPageTabsProps {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  curatedPages: ResearchStepSummary[];
  onSelect: (tabId: string) => void;
  onSelectCuratedPage: (stepId: number) => void;
  onCreateCuratedPage: (title: string) => Promise<void>;
  onRenameCuratedPage: (stepId: number, title: string, description?: string | null) => Promise<void>;
  onDeleteCuratedPage: (stepId: number) => Promise<void>;
  onCloseTab: (tabId: string, kind: TabKind, isEmpty: boolean) => void;
  onCloseAllViews?: () => void;
  /** Per-curated-page glow kind, from the change-glow diff over curatedPages. */
  glowOf?: (stepId: number) => ChangeGlowKind | undefined;
  /** Whole-dropdown glow class while any page change is active (like the session selector). */
  glowSelectorClassName?: string;
}

export function CuratedPageTabs({
  tabs,
  activeTabId,
  curatedPages,
  onSelect,
  onSelectCuratedPage,
  onCreateCuratedPage,
  onRenameCuratedPage,
  onDeleteCuratedPage,
  onCloseTab,
  onCloseAllViews,
  glowOf,
  glowSelectorClassName,
}: CuratedPageTabsProps) {
  const [confirmDelete, setConfirmDelete] = useState<{ stepId: number; title: string } | null>(null);
  const [renamingPage, setRenamingPage] = useState<{ stepId: number; title: string; description: string } | null>(null);

  const activeCuratedTab = tabs.find((t) => t.id === activeTabId && t.kind === 'curated' && t.stepId != null);

  const curatedTabIds = new Set(
    tabs.filter((t) => t.kind === 'curated' && t.stepId != null).map((t) => t.stepId!)
  );

  const handleCreate = useCallback(async () => {
    await onCreateCuratedPage(generateNewPageName(tabs, curatedPages));
  }, [tabs, curatedPages, onCreateCuratedPage]);

  const handleConfirmRename = useCallback(async () => {
    if (!renamingPage) return;
    const next = renamingPage.title.trim();
    if (!next) {
      setRenamingPage(null);
      return;
    }
    const page = curatedPages.find((p) => p.id === renamingPage.stepId);
    const nextDesc = renamingPage.description.trim();
    const descChanged = (nextDesc || null) !== (page?.description ?? null);
    await onRenameCuratedPage(renamingPage.stepId, next, descChanged ? (nextDesc || null) : undefined);
    setRenamingPage(null);
  }, [renamingPage, curatedPages, onRenameCuratedPage]);

  const handleConfirmDelete = useCallback(async () => {
    if (!confirmDelete) return;
    await onDeleteCuratedPage(confirmDelete.stepId);
    setConfirmDelete(null);
  }, [confirmDelete, onDeleteCuratedPage]);

  const tabList = (
    <>
      <div className="flex-1 min-w-0 flex items-start gap-1 overflow-x-auto custom-scrollbar pt-2 pb-2">
        {tabs.map((tab) => {
          const isActive = activeTabId === tab.id;
          const isCurated = tab.kind === 'curated';
          const tabGlow = isCurated && tab.stepId != null ? glowOf?.(tab.stepId) : undefined;
          return (
            <div
              key={tab.id}
              onClick={() => onSelect(tab.id)}
              className={cn(
                'group/tab relative flex items-center gap-1.5 pr-7 pl-2 py-1 rounded border text-[11px] cursor-pointer shrink-0 select-none transition-colors max-w-[18rem]',
                tabGlow ? changeGlowClass(tabGlow) : '',
                isActive
                  ? 'bg-accent-primary-bg border-accent-primary-bd text-accent-primary-fg'
                  : 'bg-surface-inset border-border-subtle text-foreground-faint hover:bg-surface-card hover:text-foreground-muted'
              )}
            >
              <span
                className={cn(
                  'absolute left-0 top-0 bottom-0 w-[3px] rounded-l shrink-0',
                  isCurated ? 'bg-accent-primary-fg' : 'bg-surface-overlay'
                )}
              />
              <span className={cn('truncate min-w-0', tab.kind === 'curated' && tab.dirty && 'italic pr-1')} title={tab.label}>
                {tab.label}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (tab.pinned) return;
                  onCloseTab(tab.id, tab.kind, false);
                }}
                className={cn(
                  'absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded text-foreground-subtle hover:text-foreground-default hover:bg-surface-panel transition-opacity',
                  tab.pinned ? 'opacity-0 cursor-default pointer-events-none' : 'opacity-0 group-hover/tab:opacity-100'
                )}
                title={tab.pinned ? 'Pinned' : isCurated ? 'Close tab' : 'Close view'}
                disabled={tab.pinned}
              >
                {tab.pinned ? null : <X className="h-3 w-3" />}
              </button>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-1 shrink-0 pl-2 border-l border-border-default">
        {onCloseAllViews && (
          <button
            type="button"
            onClick={() => onCloseAllViews()}
            disabled={tabs.filter((t) => t.kind === 'view' && !t.pinned).length === 0}
            className="h-6 w-6 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default disabled:opacity-30 transition-colors"
            title="Close all view tabs"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        <select
          value={activeTabId ?? ''}
          onChange={(e) => {
            const value = e.target.value;
            if (!value) return;
            if (tabs.some((t) => t.id === value)) {
              onSelect(value);
            } else if (value.startsWith('page-')) {
              const pageId = Number(value.slice('page-'.length));
              if (!Number.isNaN(pageId)) {
                onSelectCuratedPage(pageId);
              }
            }
          }}
          className={cn(
            'h-6 rounded-md border border-border-default bg-surface-panel px-1.5 text-[11px] text-foreground-muted focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none min-w-[6rem] max-w-[10rem]',
            glowSelectorClassName
          )}
        >
          <option value="">Pages...</option>
          {tabs.map((tab) => {
            const tabGlow = tab.kind === 'curated' && tab.stepId != null ? glowOf?.(tab.stepId) : undefined;
            return (
            <option
              key={tab.id}
              value={tab.id}
              className={tabGlow ? changeGlowClass(tabGlow) : undefined}
              style={{ fontWeight: 600, background: changeGlowOptionBg(tabGlow) }}
            >
              {tab.label}
            </option>
            );
          })}
          {curatedPages
            .filter((p) => p.id != null && !curatedTabIds.has(p.id))
            .map((p) => {
              const glow = p.id != null ? glowOf?.(p.id) : undefined;
              return (
              <option
                key={`page-${p.id}`}
                value={`page-${p.id}`}
                className={glow ? changeGlowClass(glow) : undefined}
                style={{ fontWeight: 600, background: changeGlowOptionBg(glow) }}
              >
                {p.intent_text || `Page ${p.id}`}
              </option>
              );
            })}
        </select>
        <button
          type="button"
          onClick={() => {
            if (!activeCuratedTab?.stepId) return;
            const page = curatedPages.find((p) => p.id === activeCuratedTab.stepId);
            setRenamingPage({ stepId: activeCuratedTab.stepId, title: activeCuratedTab.label, description: page?.description ?? '' });
          }}
          disabled={!activeCuratedTab}
          className="h-6 w-6 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default disabled:opacity-30 transition-colors"
          title="Edit active page"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            if (!activeCuratedTab?.stepId) return;
            setConfirmDelete({ stepId: activeCuratedTab.stepId, title: activeCuratedTab.label });
          }}
          disabled={!activeCuratedTab}
          className="h-6 w-6 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-destructive-fg hover:bg-destructive-bg-hover hover:border-destructive-bd disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:border-border-default transition-colors"
          title="Delete active page"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleCreate()}
          className="h-6 w-6 inline-flex items-center justify-center rounded bg-surface-panel border border-border-default text-foreground-faint hover:bg-surface-panel hover:text-foreground-default transition-colors"
          title="Add page"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
        title="Delete curated page?"
        description={confirmDelete ? `“${confirmDelete.title}” will be removed from the session.` : ''}
        confirmLabel="Delete"
        onConfirm={() => void handleConfirmDelete()}
        variant="destructive"
      />

      {renamingPage && (
        <Dialog open={!!renamingPage} onOpenChange={(open) => !open && setRenamingPage(null)}>
          <DialogContent showCloseButton={false} className="max-w-md">
            <DialogHeader>
              <DialogTitle>Edit curated page</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="rename-page-title">Title</Label>
                <Input
                  id="rename-page-title"
                  value={renamingPage.title}
                  onChange={(e) => setRenamingPage({ ...renamingPage, title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleConfirmRename();
                    } else if (e.key === 'Escape') {
                      setRenamingPage(null);
                    }
                  }}
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rename-page-desc">Description (optional)</Label>
                <Input
                  id="rename-page-desc"
                  value={renamingPage.description}
                  onChange={(e) => setRenamingPage({ ...renamingPage, description: e.target.value })}
                  placeholder="What is this page for?"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleConfirmRename();
                    } else if (e.key === 'Escape') {
                      setRenamingPage(null);
                    }
                  }}
                />
              </div>
            </div>
            <DialogFooter showCloseButton={false}>
              <Button variant="outline" onClick={() => setRenamingPage(null)}>
                Cancel
              </Button>
              <Button onClick={() => void handleConfirmRename()} disabled={!renamingPage.title.trim()}>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );

  return (
    <div className="flex items-stretch gap-1 px-2 h-12 border-b border-border-default bg-surface-overlay">
      {tabList}
    </div>
  );
}

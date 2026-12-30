'use client';

import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Search, X } from 'lucide-react';
import { taxonomyRootPill } from '@/lib/taxonomy-rules';
import type { TagsMatchMode } from '@/app/research-shared/use-research-session';
import type { TaxonomyTagOption } from '@/lib/use-reflect-tag-filter';

export const TAGS_MATCH_OPTIONS: Array<{ value: TagsMatchMode; label: string }> = [
  { value: 'any', label: 'Any' },
  { value: 'all', label: 'All' },
  { value: 'any_strict', label: 'Any (strict)' },
  { value: 'all_strict', label: 'All (strict)' },
  { value: 'exact', label: 'Exact' },
];

function labelOf(t: { name: string; displayName?: string | null }) {
  return t.displayName || t.name.replace(/^ARCHITXT(-SCOPE)?-/, '');
}

export interface ReflectTagFilterDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  options: TaxonomyTagOption[];
  selectedTags: string[];
  tagsMatch: TagsMatchMode;
  onApply: (tags: string[], tagsMatch: TagsMatchMode) => void;
}

/**
 * Tag filter picker for the reflect query. Pills reuse the scope-builder
 * visual language (taxonomy root colour per pill) but select tag *names* —
 * no persistence to architxt tags, just the filter values.
 */
export function ReflectTagFilterDialog({
  isOpen,
  onClose,
  title = 'Filter by tags',
  options,
  selectedTags,
  tagsMatch,
  onApply,
}: ReflectTagFilterDialogProps) {
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (isOpen) {
      setDraftTags(selectedTags);
      setSearchQuery('');
    }
    // Key off serialized values, not array identity: the parent re-renders on
    // every change-monitor refresh with a fresh array reference, which would
    // otherwise wipe in-progress selections each poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, selectedTags.join('\u0001'), tagsMatch]);

  const selectedSet = useMemo(() => new Set(draftTags), [draftTags]);

  const toggle = (name: string) => {
    setDraftTags((prev) => (prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]));
  };

  const q = searchQuery.toLowerCase();
  const visible = useMemo(
    () =>
      options
        .filter((o) => o.name.toLowerCase().includes(q) || (o.displayName || '').toLowerCase().includes(q))
        .sort((a, b) => labelOf(a).localeCompare(labelOf(b))),
    [options, q],
  );

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="!w-[50vw] !max-w-none max-h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <p className="text-sm text-foreground-faint mt-2">
            Restrict the reflect query to memories carrying these tags. Saved per bank for reuse.
          </p>
        </DialogHeader>

        <div className="relative">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-foreground-subtle pointer-events-none" />
          <input
            type="text"
            placeholder="Filter by name..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-3 py-2 rounded border border-border-strong bg-surface-card text-foreground-default placeholder-foreground-placeholder focus:outline-none focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle transition-colors"
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto space-y-4">
          {draftTags.length > 0 && (
            <div>
              <h3 className="text-sm font-medium text-foreground-muted mb-2">Selected</h3>
              <div className="flex flex-wrap gap-2">
                {draftTags.map((name) => {
                  const opt = options.find((o) => o.name === name);
                  return (
                    <div
                      key={name}
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-xs"
                      style={taxonomyRootPill(opt?.rootName || 'ARCHITXT-SCOPE')}
                      title={name}
                    >
                      <span>{labelOf(opt ?? { name })}</span>
                      <button onClick={() => toggle(name)} className="ml-1 hover:opacity-70 transition-opacity" aria-label={`Remove ${name}`}>
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div>
            <h3 className="text-sm font-medium text-foreground-muted mb-2">Available to add</h3>
            <div className="max-h-48 overflow-y-auto">
              {visible.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {visible
                    .filter((o) => !selectedSet.has(o.name))
                    .map((o) => (
                      <button
                        key={o.name}
                        type="button"
                        onClick={() => toggle(o.name)}
                        style={o.rootName ? taxonomyRootPill(o.rootName) : undefined}
                        className={`inline-flex items-center px-2 py-0.5 rounded-full border text-xs hover:bg-surface-hover ${
                          o.rootName
                            ? 'border-transparent'
                            : 'bg-surface-card border-border-default text-foreground-faint hover:border-border-strong'
                        }`}
                        title={o.name}
                      >
                        {labelOf(o)}
                      </button>
                    ))}
                </div>
              ) : (
                <p className="text-xs text-foreground-subtle italic">No tags available</p>
              )}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-6 border-t border-border-default">
          <Button variant="ghost" onClick={onClose} className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card">
            Cancel
          </Button>
          <Button
            onClick={() => {
              onApply(draftTags, tagsMatch);
              onClose();
            }}
            className="bg-accent-primary-solid hover:bg-accent-primary-solid-hover text-foreground-default"
          >
            Apply
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

'use client';

import { useState } from 'react';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Tag } from 'lucide-react';
import { QueryForm, type EntityLike, type EdgeLike } from '@/app/research-shared/query-form';
import type { ResearchQueryOptions, TagsMatchMode } from '@/app/research-shared/use-research-session';
import { ReflectTagFilterDialog } from '@/components/reflect-tag-filter-dialog';
import { useReflectTagFilter } from '@/lib/use-reflect-tag-filter';
import { Panel, PanelHeader, PanelContent } from './panel-layout';

interface ReflectQueryPanelProps {
  query: string;
  setQuery: (q: string) => void;
  onSubmit: (e?: React.FormEvent) => void;
  aqlEntities: EntityLike[];
  aqlEdges: EdgeLike[];
  loading: boolean;
  queryOptions: ResearchQueryOptions;
  onQueryOptionsChange: (opts: ResearchQueryOptions | ((prev: ResearchQueryOptions) => ResearchQueryOptions)) => void;
  bankId: string | null;
  style?: React.CSSProperties;
  className?: string;
}

export function ReflectQueryPanel({
  query,
  setQuery,
  onSubmit,
  aqlEntities,
  aqlEdges,
  loading,
  queryOptions,
  onQueryOptionsChange,
  bankId,
  style,
  className,
}: ReflectQueryPanelProps) {
  const [showOptions, setShowOptions] = useState(false);
  const [tagDialogOpen, setTagDialogOpen] = useState(false);
  const { filter, setFilter, options: tagOptions } = useReflectTagFilter(bankId);

  const reflectTags = queryOptions.reflect?.tags ?? [];
  const reflectTagsMatch = queryOptions.reflect?.tagsMatch ?? 'any';

  const applyTagFilter = (tags: string[], tagsMatch: TagsMatchMode) => {
    setFilter({ tags, tagsMatch });
    onQueryOptionsChange((prev) => ({
      ...prev,
      reflect: {
        ...prev.reflect,
        tags,
        tagsMatch,
      },
    }));
  };

  // Nothing to restore: the tag filter is session-scoped (not persisted), so
  // navigating away and back starts with a cleared selection. Any tag filter
  // currently in queryOptions was loaded from a step's saved parameters or set
  // this session — leave it alone.

  return (
    <Panel className={className} style={style}>
      <PanelHeader
        title="Reflect"
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTagDialogOpen(true)}
              title={reflectTags.length ? `Tag filter: ${reflectTags.join(', ')} (${reflectTagsMatch})` : 'Filter reflect by taxonomy/scope tags'}
              className={reflectTags.length ? 'border-accent-primary-solid/60' : ''}
            >
              <Tag className="w-3.5 h-3.5 mr-1" />
              {reflectTags.length ? `${reflectTags.length} tag${reflectTags.length === 1 ? '' : 's'}` : 'Tags'}
            </Button>
            <label className="flex items-center gap-2 text-[10px] text-foreground-faint cursor-pointer">
              <Switch
                checked={showOptions}
                onCheckedChange={setShowOptions}
                size="sm"
                aria-label="Show query options"
              />
              <span>Options</span>
            </label>
          </div>
        }
      />
      <PanelContent className="p-0">
        <div className="absolute inset-0 p-2">
          <QueryForm
            query={query}
            setQuery={setQuery}
            loading={loading}
            isRunning={loading}
            availableEntities={aqlEntities}
            availableEdges={aqlEdges}
            onSubmit={onSubmit}
            queryMode="reflect"
            selectedTemplateRoles={[]}
            setSelectedTemplateRoles={() => {}}
            availableTemplateRoles={[]}
            queryOptions={queryOptions}
            setQueryOptions={onQueryOptionsChange}
            availableMentalModels={[]}
            showOptions={showOptions}
          />
        </div>
      </PanelContent>
      <ReflectTagFilterDialog
        isOpen={tagDialogOpen}
        onClose={() => setTagDialogOpen(false)}
        options={tagOptions}
        selectedTags={reflectTags.length ? reflectTags : filter.tags}
        tagsMatch={reflectTags.length ? reflectTagsMatch : filter.tagsMatch}
        onApply={applyTagFilter}
      />
    </Panel>
  );
}

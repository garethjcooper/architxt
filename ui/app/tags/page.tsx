'use client';

import { useState, useEffect, useMemo } from 'react';
import { PageShell } from '@/app/components/page-shell';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Plus, Trash2, Tags, Search, X, RefreshCw, Download, TableIcon } from 'lucide-react';
import { tagsApi } from '@/lib/api/client';
import { CreateTagDialog } from '@/components/create-tag-dialog';
import { ViewTagDialog } from '@/components/view-tag-dialog';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { BatchProgressDialog, type BatchItem, type BatchResult } from '@/components/batch-progress-dialog';
import { ImportDialog, parseTagImport } from '@/components/import-dialog';
import { useMultiSelect } from '@/hooks/useMultiSelect';
import { toast } from 'sonner';
import { createLogger } from '@/lib/logger';
import type { Tag, TaxonomyNode } from '@/lib/types';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { TaxonomyTab, ScopesTab } from './taxonomy-tabs';

const logger = createLogger('TagsPage');

export default function TagsPage() {
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedTag, setSelectedTag] = useState<Tag | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [batchProgressOpen, setBatchProgressOpen] = useState(false);
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [batchTitle, setBatchTitle] = useState('');
  const [batchDescription, setBatchDescription] = useState('');
  const [batchOperation, setBatchOperation] = useState<(item: BatchItem) => Promise<void>>(() => async () => {});
  const [importOpen, setImportOpen] = useState(false);
  const [deletingIds, setDeletingIds] = useState<number[]>([]);

  /* ── Taxonomy / Scopes tabs state ── */
  const [taxonomy, setTaxonomy] = useState<TaxonomyNode[]>([]);
  const [scopes, setScopes] = useState<Tag[]>([]);
  const [metaLoading, setMetaLoading] = useState(true);

  const fetchMeta = async () => {
    setMetaLoading(true);
    try {
      const [tax, sc] = await Promise.all([tagsApi.listTaxonomy(), tagsApi.listScopes()]);
      setTaxonomy(tax);
      setScopes(sc);
    } catch (err) {
      logger.error('Failed to fetch taxonomy/scopes', { error: err });
    } finally {
      setMetaLoading(false);
    }
  };

  useEffect(() => {
    fetchMeta();
  }, []);

  /* ── Freeze panes state ── */
  const [freeze, setFreeze] = useState(false);

  // Multi-select hook — scoped to filtered results
  const filteredTags = useMemo(() => {
    if (!search.trim()) return tags;
    const q = search.toLowerCase();
    return tags.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        (t.generated_by && t.generated_by.toLowerCase().includes(q))
    );
  }, [tags, search]);

  // System tags are read-only: keep them out of the selectable set.
  const selectableTags = useMemo(
    () => filteredTags.filter((t) => t.generated_by !== 'system'),
    [filteredTags]
  );

  const {
    selected,
    toggleSelection,
    toggleAll,
    clearSelection,
    isAllSelected,
  } = useMultiSelect(selectableTags);

  // Always show selected rows even when filtered out by search
  const displayTags = useMemo(() => {
    if (!search.trim()) return filteredTags;
    const visibleIds = new Set(filteredTags.map((t) => t.id));
    const selectedHidden = tags.filter((t) => selected.has(t.id) && !visibleIds.has(t.id));
    return [...filteredTags, ...selectedHidden];
  }, [filteredTags, tags, search, selected]);

  const fetchTags = async () => {
    setLoading(true);
    try {
      const data = await tagsApi.list();
      setTags(data);
    } catch (err) {
      logger.error('Failed to fetch tags', { error: err });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTags();
  }, []);

  const openDeleteConfirm = () => {
    // System tags are read-only and cannot be deleted — exclude them.
    const deletable = Array.from(selected).filter((id) => {
      const tag = tags.find((t) => t.id === id);
      return tag?.generated_by !== 'system';
    });
    if (deletable.length === 0) return;
    setDeletingIds(deletable);
    setConfirmOpen(true);
  };

  const handleDeleteConfirmed = async () => {
    const ids = deletingIds;
    setDeletingIds([]);
    setBatchTitle('Deleting Tags');
    setBatchDescription(`${ids.length} tag${ids.length !== 1 ? 's' : ''}`);
    setBatchItems(ids.map((id) => {
      const tag = tags.find((t) => t.id === id);
      return { id, label: tag?.name || `Tag #${id}` };
    }));
    setBatchOperation(() => async (item: BatchItem) => {
      await tagsApi.delete(item.id as number);
    });
    setConfirmOpen(false);
    setBatchProgressOpen(true);
  };

  // Compute total impacted documents for delete confirmation
  const impactedDocs = useMemo(() => {
    const ids = Array.from(selected) as number[];
    return ids.reduce((sum, id) => {
      const tag = tags.find((t) => t.id === id);
      return sum + (tag?.usage_count || 0);
    }, 0);
  }, [selected, tags]);

  const handleBatchDeleteComplete = (results: BatchResult[]) => {
    const succeeded = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    if (failed === 0) {
      toast.success(`${succeeded} tag${succeeded !== 1 ? 's' : ''} deleted`);
    } else if (succeeded === 0) {
      toast.error(`All ${failed} delete operations failed`);
    } else {
      toast.warning(`${succeeded} deleted, ${failed} failed`);
    }
    clearSelection();
    fetchTags();
  };

  const handleTagClick = (tag: Tag, e: React.MouseEvent) => {
    e.preventDefault();
    // Don't open dialog if clicking on checkbox
    if ((e.target as HTMLElement).closest('[role="checkbox"]')) {
      return;
    }
    setSelectedTag(tag);
    setViewOpen(true);
  };

  return (
    <PageShell
      title="Tags"
      loading={loading}
    >
      <Tabs defaultValue="tags" className="flex flex-col flex-1 min-h-0">
        <div className="flex items-center justify-between gap-3 border-b border-border-default pb-2 shrink-0">
          <TabsList variant="line" className="shrink-0">
            <TabsTrigger value="tags">Tags</TabsTrigger>
            <TabsTrigger value="taxonomy">Taxonomy</TabsTrigger>
            <TabsTrigger value="scopes">Scopes</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="tags" className="flex flex-col flex-1 min-h-0 mt-2">
      <div className="flex items-center gap-2 mb-2">
        {/* Search */}
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, generated by…"
            className="h-8 pl-7 pr-7 text-xs rounded-full bg-surface-card border-2 border-border-default text-foreground-default placeholder:text-foreground-placeholder focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle hover:text-foreground-faint"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <div className="flex-1" />
        <div className="w-px h-5 bg-surface-panel mx-1" />
        <Button onClick={() => setImportOpen(true)} title="Import" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"><Download className="h-3.5 w-3.5" /></Button>
        <Button onClick={fetchTags} title="Refresh" className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"><RefreshCw className="h-3.5 w-3.5" /></Button>
        <Button
          onClick={openDeleteConfirm}
          disabled={selected.size === 0}
          className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-destructive-bd text-destructive-fg hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          title="Delete"
        >
          <Trash2 className="h-4 w-4" />
        </Button>
        <Button
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center justify-center h-8 w-8 rounded text-sm font-medium bg-surface-card border border-border-default text-foreground-default hover:bg-surface-hover transition-colors"
          title="Add"
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>

      <div className="rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0 overflow-hidden">
        {/* Header bar */}
        <div className="flex items-center justify-between px-4 py-2 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
          <div className="flex-1" />
          <div className="flex items-center gap-2">
            <button
              onClick={() => setFreeze(!freeze)}
              title={!freeze ? 'Unfreeze panes' : 'Freeze panes'}
              className={["inline-flex items-center justify-center h-6 w-6 rounded transition-colors", !freeze ? "bg-accent-secondary-bg text-accent-secondary-fg border border-accent-secondary-bd" : "text-foreground-subtle hover:text-foreground-faint border border-transparent"].join(" ")}
            >
              <TableIcon className="h-3.5 w-3.5" />
            </button>
            <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
              {filteredTags.length} ({selected.size})
            </span>
          </div>
        </div>

        <div className={["flex-1 overflow-auto", !freeze ? "min-h-0" : ""].filter(Boolean).join(" ")}>
        <table className="w-full caption-bottom text-sm">
          <thead>
            <tr className="border-b border-border-default">
              <th className={["w-12 py-2 px-4 text-left", !freeze && "sticky top-0 left-0 z-30 bg-surface-card border-r border-border-subtle"].filter(Boolean).join(" ")} onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={isAllSelected}
                  onCheckedChange={toggleAll}
                />
              </th>
              <th className={["w-16 text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>ID</th>
              <th className={["w-48 text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Name</th>
              <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Documents</th>
              <th className={["text-xs uppercase text-foreground-faint font-medium py-2 px-4 text-left", !freeze && "sticky top-0 z-20 bg-surface-card"].filter(Boolean).join(" ")}>Generated By</th>
            </tr>
          </thead>
          <tbody>
            {displayTags.length === 0 && !loading ? (
              <tr>
                <td colSpan={5} className="text-center py-8 text-foreground-faint">
                  <div className="flex flex-col items-center gap-2">
                    <Tags className="h-8 w-8 opacity-50" />
                    <p>No tags found.</p>
                  </div>
                </td>
              </tr>
            ) : (
              displayTags.map((tag) => {
                const isSystem = tag.generated_by === 'system';
                return (
                <tr
                  key={tag.id}
                  className={`border-b border-border-subtle transition-colors cursor-pointer ${
                    isSystem
                      ? 'bg-accent-primary-bg hover:bg-accent-primary-bg-hover'
                      : selected.has(tag.id) ? 'bg-accent-primary-bg' : 'hover:bg-surface-card'
                  }`}
                  onClick={(e) => handleTagClick(tag, e)}
                >
                  <td className={["py-1.5 px-4", freeze && "sticky left-0 z-10 border-r border-border-subtle", isSystem ? "bg-accent-primary-bg/50" : (selected.has(tag.id) ? "bg-accent-primary-bg" : "bg-surface-card")].filter(Boolean).join(" ")} onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={selected.has(tag.id)}
                      disabled={isSystem}
                      onCheckedChange={() => {
                        if (!isSystem) toggleSelection(tag.id);
                      }}
                    />
                  </td>
                  <td className="py-1.5 px-4 text-xs text-foreground-subtle font-mono">{tag.id}</td>
                  <td className="py-1.5 px-4 text-xs">
                    {tag.name ? (
                      <span
                        className={`inline-flex truncate max-w-[200px] px-2 py-0.5 rounded-full text-[10px] border transition-colors ${
                          search.trim() && tag.name.toLowerCase().includes(search.toLowerCase())
                            ? 'bg-badge-caution-bg/80 text-badge-caution-fg border-badge-caution-bd ring-1 ring-badge-caution-fg/50'
                            : 'bg-badge-caution-bg text-badge-caution-fg border-badge-caution-bd'
                        }`}
                      >
                        {tag.name}
                      </span>
                    ) : (
                      <span className="text-foreground-placeholder text-xs">-</span>
                    )}
                  </td>
                  <td className="py-1.5 px-4 text-xs">
                    {tag.usage_count ? (
                      <span className="text-foreground-faint text-[10px]">
                        {tag.usage_count} document{tag.usage_count !== 1 ? 's' : ''}
                      </span>
                    ) : (
                      <span className="text-foreground-placeholder text-xs">-</span>
                    )}
                  </td>
                  <td className="py-1.5 px-4 text-xs text-foreground-faint">{tag.generated_by}</td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
        </div>
      </div>
        </TabsContent>

        <TabsContent value="taxonomy" className="flex flex-col flex-1 min-h-0 mt-2">
          <TaxonomyTab nodes={taxonomy} loading={metaLoading} onRefresh={fetchMeta} />
        </TabsContent>

        <TabsContent value="scopes" className="flex flex-col flex-1 min-h-0 mt-2">
          <ScopesTab scopes={scopes} loading={metaLoading} onRefresh={fetchMeta} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Delete Selected Tags"
        description={
          impactedDocs > 0
            ? `Are you sure you want to delete ${selected.size} tag(s)? This will remove these tags from ${impactedDocs} document${impactedDocs !== 1 ? 's' : ''}. This action cannot be undone.`
            : `Are you sure you want to delete ${selected.size} tag(s)? This action cannot be undone.`
        }
        onConfirm={handleDeleteConfirmed}
        variant="destructive"
      />

      <BatchProgressDialog
        open={batchProgressOpen}
        onClose={() => {
          setBatchProgressOpen(false);
          setBatchItems([]);
        }}
        title={batchTitle}
        description={batchDescription}
        items={batchItems}
        operation={batchOperation}
        onComplete={handleBatchDeleteComplete}
      />

      <ViewTagDialog
        tag={selectedTag}
        open={viewOpen}
        onOpenChange={setViewOpen}
        onTagUpdated={fetchTags}
      />

      <CreateTagDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onTagCreated={fetchTags}
      />

      <ImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        title="Import Tags"
        description="Paste CSV with tag names. Optional header: tag_name. One tag per row."
        placeholder={'tag_name\n"Project-Alpha"\n"Billing-Module"\n"Customer-Domain"'}
        parser={parseTagImport}
        onImport={async (item) => {
          await tagsApi.create({
            name: item.data.tag_name,
            generated_by: 'import',
          });
        }}
        onDone={() => fetchTags()}
        columns={[{ key: 'tag_name', label: 'Tag Name' }]}
      />
    </PageShell>
  );
}
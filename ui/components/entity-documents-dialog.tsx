'use client';

import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Loader2, FileText, Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { entitiesApi, documentsApi } from '@/lib/api/client';
import { EntityDetectionDialog } from './entity-detection-dialog';
import { toast } from 'sonner';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  selectedEntityIds: number[];
  selectedEntityLabels?: string[];
}

interface RelatedDocument {
  id: number;
  ext_id: string | null;
  filename: string | null;
}

export function EntityDocumentsDialog({ isOpen, onClose, selectedEntityIds, selectedEntityLabels }: Props) {
  const [docs, setDocs] = useState<RelatedDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [activeDoc, setActiveDoc] = useState<{ id: number; content: string } | null>(null);
  const [fetchingDocId, setFetchingDocId] = useState<number | null>(null);

  const filteredDocs = (() => {
    const q = search.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) =>
      String(d.id).includes(q) ||
      (d.ext_id ?? '').toLowerCase().includes(q) ||
      (d.filename ?? '').toLowerCase().includes(q)
    );
  })();

  useEffect(() => {
    if (!isOpen || selectedEntityIds.length === 0) {
      setDocs([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    entitiesApi.getDocuments(selectedEntityIds)
      .then((res) => {
        if (!cancelled) setDocs(res);
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : 'Failed to load related documents');
          setDocs([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [isOpen, selectedEntityIds]);

  const handleRowClick = async (doc: RelatedDocument) => {
    if (fetchingDocId === doc.id || activeDoc) return;
    setFetchingDocId(doc.id);
    try {
      const fullDoc = await documentsApi.get(doc.id);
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
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} modal={true}>
      <DialogContent className="sm:max-w-5xl h-[80vh] flex flex-col overflow-hidden p-0 bg-surface-card border-on-dark/[0.08] text-foreground-default">
        <DialogHeader className="shrink-0 px-4 pt-4">
          <DialogTitle className="text-base font-medium text-foreground-default">
            Related documents
          </DialogTitle>
          <p className="text-sm text-foreground-muted mt-1">
            {selectedEntityIds.length} {selectedEntityIds.length === 1 ? 'entity' : 'entities'}
            {selectedEntityLabels && selectedEntityLabels.length > 0 ? `: ${selectedEntityLabels.join(', ')}` : ''}
          </p>
        </DialogHeader>

        <div className="mt-4 px-4 space-y-2 flex flex-col flex-1 min-h-0">
          <div className="relative max-w-xs shrink-0">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-foreground-subtle" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search id, external id, filename…"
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
          <div className="rounded-md bg-surface-card border border-on-dark/[0.08] flex flex-col flex-1 min-h-0 overflow-hidden">
          {loading && docs.length === 0 ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-accent-secondary-fg" />
            </div>
          ) : docs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-foreground-subtle">
              <FileText className="h-8 w-8 mb-3 opacity-30" />
              <span className="text-sm">No related documents found</span>
              <span className="text-xs mt-1">Try selecting different entities</span>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-4 py-2 bg-accent-primary-bg border-b border-accent-primary-bd shrink-0">
                <span className="text-xs font-medium text-accent-primary-fg">Documents</span>
                <span className="text-xs font-mono text-accent-secondary-fg bg-surface-inset border border-accent-secondary-bd px-2 py-0.5 rounded">
                  {filteredDocs.length} doc(s)
                </span>
              </div>
              <div className="overflow-auto min-h-0">
              <Table>
                <TableHeader className="sticky top-0 z-10 bg-surface-card">
                  <TableRow className="border-b border-border-default hover:bg-transparent">
                    <TableHead className="text-xs uppercase text-foreground-faint font-medium h-8 py-1.5 px-4 w-16">ID</TableHead>
                    <TableHead className="text-xs uppercase text-foreground-faint font-medium h-8 py-1.5 px-4 w-1/2">External ID</TableHead>
                    <TableHead className="text-xs uppercase text-foreground-faint font-medium h-8 py-1.5 px-4 w-1/2">Filename</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredDocs.map((doc) => (
                    <TableRow
                      key={doc.id}
                      onClick={() => handleRowClick(doc)}
                      className="border-b border-border-subtle hover:bg-surface-card cursor-pointer"
                    >
                      <TableCell className="py-1.5 px-4 text-xs font-mono text-foreground-faint">
                        {fetchingDocId === doc.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-secondary-fg" />
                        ) : (
                          doc.id
                        )}
                      </TableCell>
                      <TableCell className="py-1.5 px-4 text-xs text-foreground-muted truncate max-w-[340px]" title={doc.ext_id || undefined}>{doc.ext_id || '-'}</TableCell>
                      <TableCell className="py-1.5 px-4 text-xs text-foreground-muted truncate max-w-[340px]" title={doc.filename || undefined}>{doc.filename || '-'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              </div>
            </>
          )}
          </div>
        </div>

        <div className="px-4 py-3 shrink-0 border-t border-border-default bg-surface-card flex justify-end">
          <Button
            variant="ghost"
            onClick={onClose}
            className="text-foreground-faint hover:text-foreground-default hover:bg-surface-card"
          >
            Close
          </Button>
        </div>

        {activeDoc && (
          <EntityDetectionDialog
            documentId={activeDoc.id}
            content={activeDoc.content}
            isOpen={true}
            onClose={() => setActiveDoc(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

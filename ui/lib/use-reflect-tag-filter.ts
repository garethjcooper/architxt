'use client';

import { useCallback, useEffect, useState } from 'react';
import { tagsApi } from '@/lib/api/client';
import type { TagsMatchMode } from '@/app/research-shared/use-research-session';

export interface ReflectTagFilter {
  tags: string[];
  tagsMatch: TagsMatchMode;
}

export interface TaxonomyTagOption {
  name: string;
  displayName?: string | null;
  rootName: string;
}

/**
 * Workspace reflect tag filter — session-scoped only: not persisted, so the
 * selection is cleared when navigating away and back. Also exposes the
 * taxonomy/scope/plain tag names offered in the picker.
 */
export function useReflectTagFilter(bankId: string | null) {
  const [filter, setFilter] = useState<ReflectTagFilter>({ tags: [], tagsMatch: 'any' });
  const [options, setOptions] = useState<TaxonomyTagOption[]>([]);

  // Reset the filter when the bank changes (in-memory only, nothing stored).
  useEffect(() => {
    setFilter({ tags: [], tagsMatch: 'any' });
  }, [bankId]);

  // Load taxonomy children + scopes once (tag names are stable per install).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [tax, scopes, plain] = await Promise.all([tagsApi.listTaxonomy(), tagsApi.listScopes(), tagsApi.list()]);
        if (cancelled) return;
        const opts: TaxonomyTagOption[] = [];
        for (const root of tax) {
          for (const child of root.children) {
            opts.push({ name: child.name, displayName: child.display_name, rootName: root.name });
          }
        }
        for (const s of scopes) {
          opts.push({ name: s.name, displayName: s.display_name, rootName: 'ARCHITXT-SCOPE' });
        }
        // Plain (user/import) tags — kind is null/undefined or anything that is
        // not taxonomy/scope — are also valid filter values.
        for (const t of plain) {
          if (t.kind === 'taxonomy' || t.kind === 'scope') continue;
          opts.push({ name: t.name, displayName: t.display_name, rootName: '' });
        }
        setOptions(opts);
      } catch {
        // non-fatal: picker still works with typed names
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const setInMemory = useCallback((next: ReflectTagFilter) => setFilter(next), []);

  return { filter, setFilter: setInMemory, options };
}

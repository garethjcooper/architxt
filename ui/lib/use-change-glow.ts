import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeChanges } from './use-change-monitor';
import type { MonitoringChange } from './api/monitoring';

/**
 * Generic "something changed since the last non-empty snapshot" glow detector.
 *
 * Pass a list of items with stable ids and, ideally, an updated_at timestamp.
 * The hook diffs successive snapshots and reports which ids were added, updated,
 * or removed. Changed flags clear themselves after `durationMs`; callers can
 * dismiss individual ids (e.g. to suppress glows caused by their own edits).
 *
 * Rules that keep this predictable:
 *  - An EMPTY list is never a snapshot — it only resets the baseline. This means
 *    initial page load and bank switches (views: [] -> [data]) never glow.
 *  - The effect keys off a serialized signature of the items, not the array
 *    identity, so passing a freshly-built array every render is safe.
 *  - setState only fires when the computed flag set actually differs.
 */
export interface ChangeGlowItem {
  id: string;
  updated_at?: string | null;
  /** Human-readable label used in event callbacks (e.g. item name). */
  label?: string;
}

export interface ChangeGlowEvent {
  type: 'added' | 'updated' | 'removed';
  id: string;
  label?: string;
}

export type ChangeGlowKind = 'added' | 'updated' | 'removed';

/**
 * Class-name mapping for a glow — the single place that ties a ChangeGlowKind
 * to its CSS class (styled in globals.css). Pass undefined/null for the
 * kind-less default glow.
 */
export function changeGlowClass(kind?: ChangeGlowKind | null): string {
  return kind ? `change-glow change-glow-${kind}` : 'change-glow';
}

/**
 * Inline background for <option> elements — native select options ignore
 * outline/box-shadow, so dropdown glow uses a background tint instead.
 */
export function changeGlowOptionBg(kind?: ChangeGlowKind | null): string | undefined {
  if (kind === 'added') return 'var(--diff-match-bg)';
  if (kind === 'removed') return 'var(--destructive-bg)';
  if (kind === 'updated') return 'var(--accent-tertiary-bg)';
  return undefined;
}

export interface ChangeGlow {
  /** Ids added since the previous non-empty snapshot. */
  addedIds: ReadonlySet<string>;
  /** Ids updated since the previous non-empty snapshot. */
  updatedIds: ReadonlySet<string>;
  /** Ids present in the previous non-empty snapshot but gone now. */
  removedIds: ReadonlySet<string>;
  /** Ids added or updated since the previous non-empty snapshot. */
  changedIds: ReadonlySet<string>;
  /** Kind of change per id, for colour-coded glow (added/updated/removed). */
  kindOf: (id: string) => ChangeGlowKind | undefined;
  /** True while any changed/removed flags are active. */
  hasChanged: boolean;
  dismiss: (id: string) => void;
  dismissAll: () => void;
  /**
   * Suppress the NEXT diff for `id` when it changes to `expectedUpdatedAt`.
   * Use for own writes (e.g. a local Save): the server bump updates
   * updated_at, but the glow should only signal external (MCP) changes.
   */
  suppressNext: (id: string, expectedUpdatedAt?: string | null) => void;
}

const SEP = '\u0001'; // control char: never appears in ids or ISO timestamps

function snapshotOf(items: ChangeGlowItem[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const i of items) map.set(i.id, i.updated_at ?? null);
  return map;
}

function signatureOf(map: Map<string, string | null>): string {
  // Order-insensitive: the server may re-sort rows between fetches.
  return [...map.entries()].map(([id, ts]) => id + SEP + (ts ?? '')).sort().join('|');
}

function parseSig(s: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const entry of s.split('|')) {
    const idx = entry.indexOf(SEP);
    if (idx > 0) m.set(entry.slice(0, idx), entry.slice(idx + 1));
  }
  return m;
}

export function useChangeGlow<T extends ChangeGlowItem>(
  items: T[],
  opts?: { durationMs?: number; onEvents?: (events: ChangeGlowEvent[]) => void; externalOnly?: boolean; externalActor?: string }
): ChangeGlow {
  const durationMs = opts?.durationMs ?? 5000;
  const externalActor = opts?.externalOnly ? (opts.externalActor ?? 'mcp') : null;
  const onEventsRef = useRef(opts?.onEvents);
  useEffect(() => { onEventsRef.current = opts?.onEvents; }, [opts?.onEvents]);
  const sig = signatureOf(snapshotOf(items));
  const prevSigRef = useRef<string | null>(null);
  const dismissedRef = useRef(false);
  // When externalOnly is on, only change-log rows whose actor matches
  // externalActor may light the glow (own UI saves run as actor 'ui' and
  // are ignored). Row ids arrive as change-log rows; the diff below maps
  // them against item ids.
  const externalRowIdsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!externalActor) return;
    return subscribeChanges((e) => {
      if (e.type !== 'new') return;
      const rows = e.changes.filter((c: MonitoringChange) => c.actor === externalActor);
      if (rows.length === 0) return;
      externalRowIdsRef.current = new Set(rows.map((c) => String(c.rowId)));
    });
  }, [externalActor]);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [kinds, setKinds] = useState<Map<string, ChangeGlowKind>>(new Map());
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Empty list: reset baseline, never glow. Covers initial mount and
    // server/bank switches where state is cleared before the fetch lands.
    if (sig === '') {
      prevSigRef.current = null;
      return;
    }

    const prevSig = prevSigRef.current;
    prevSigRef.current = sig;
    // First real snapshot after (re)load, or identical content: nothing to do.
    if (prevSig === null || prevSig === sig) return;

    const prev = parseSig(prevSig);
    const next = parseSig(sig);
    const external = externalRowIdsRef.current;
    if (external) externalRowIdsRef.current = null;
    const labelOf = (id: string) => items.find((i) => i.id === id)?.label;
    const changedIds: string[] = [];
    const addedIds: string[] = [];
    const removedIds: string[] = [];
    for (const [id, ts] of next) {
      if (!prev.has(id)) {
        // New rows only glow when an external (MCP) change-log row names them.
        if (externalActor && !(external && external.has(id))) continue;
        changedIds.push(id); addedIds.push(id);
      }
      else if (prev.get(id) !== ts) {
        // Own-write suppression: a locally-triggered Save bumps updated_at on
        // the server; skip the glow when the new timestamp matches what we
        // expected from our own write OR when externalOnly is on and no
        // external row claims this id.
        const suppressed = suppressNextRef.current.get(id);
        if (suppressed !== undefined && suppressed === (ts ?? null)) {
          suppressNextRef.current.delete(id);
        } else if (externalActor && !(external && external.has(id))) {
          continue;
        } else {
          changedIds.push(id);
        }
      }
    }
    for (const id of prev.keys()) {
      if (!next.has(id) && (!externalActor || (external && external.has(id)))) removedIds.push(id);
    }
    if (changedIds.length === 0 && removedIds.length === 0) return;

    // Notify listeners (e.g. toasts) once per detected event.
    onEventsRef.current?.([
      ...addedIds.map((id) => ({ type: 'added' as const, id, label: labelOf(id) })),
      ...changedIds.filter((id) => !addedIds.includes(id))
        .map((id) => ({ type: 'updated' as const, id, label: labelOf(id) })),
      ...removedIds.map((id) => ({ type: 'removed' as const, id, label: undefined })),
    ]);

    // Merge into existing flags; only setState when the result actually differs
    // (keeps repeated identical polls from causing render loops).
    queueMicrotask(() => {
      // Re-check inside the microtask: dismissAll() (e.g. when Auto Refresh is
      // switched on between the diff and the state write) must win.
      if (dismissedRef.current) { dismissedRef.current = false; return; }
      setChanged((cur) => {
        let dirty = false;
        const nextSet = new Set(cur);
        for (const id of changedIds) {
          if (!nextSet.has(id)) { nextSet.add(id); dirty = true; }
        }
        return dirty ? nextSet : cur;
      });
      setAdded((cur) => {
        let dirty = false;
        const nextSet = new Set(cur);
        for (const id of addedIds) {
          if (!nextSet.has(id)) { nextSet.add(id); dirty = true; }
        }
        return dirty ? nextSet : cur;
      });
      setKinds((cur) => {
        let dirty = false;
        const nextMap = new Map(cur);
        for (const id of addedIds) if (nextMap.get(id) !== 'added') { nextMap.set(id, 'added'); dirty = true; }
        for (const id of changedIds) {
          if (!addedIds.includes(id) && nextMap.get(id) !== 'updated') { nextMap.set(id, 'updated'); dirty = true; }
        }
        for (const id of removedIds) if (nextMap.get(id) !== 'removed') { nextMap.set(id, 'removed'); dirty = true; }
        return dirty ? nextMap : cur;
      });
      setRemoved((cur) => {
        let dirty = false;
        const nextSet = new Set(cur);
        for (const id of removedIds) {
          if (!nextSet.has(id)) { nextSet.add(id); dirty = true; }
        }
        return dirty ? nextSet : cur;
      });
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setChanged(new Set());
        setAdded(new Set());
        setKinds(new Map());
        setRemoved(new Set());
        timerRef.current = null;
      }, durationMs);
    });
    // items is only read for labels inside the effect; the effect is keyed on
    // the serialized signature, not the array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, durationMs]);

  const dismiss = useCallback((id: string) => {
    setChanged((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setAdded((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setKinds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    setRemoved((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const dismissAll = useCallback(() => {
    dismissedRef.current = true; // veto any pending diff write
    setChanged(new Set());
    setAdded(new Set());
    setKinds(new Map());
    setRemoved(new Set());
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const suppressNextRef = useRef<Map<string, string | null | undefined>>(new Map());
  const suppressNext = useCallback((id: string, expectedUpdatedAt?: string | null) => {
    suppressNextRef.current.set(id, expectedUpdatedAt);
  }, []);

  const kindOf = useCallback((id: string) => kinds.get(id), [kinds]);

  return {
    addedIds: added,
    updatedIds: changed,
    removedIds: removed,
    changedIds: changed,
    kindOf,
    hasChanged: changed.size > 0 || removed.size > 0,
    dismiss,
    dismissAll,
    suppressNext,
  };
}
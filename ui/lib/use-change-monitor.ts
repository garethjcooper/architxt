/**
 * Global change-log monitor — module-level singleton.
 *
 * One poll of GET /api/v1/changes drives every subscriber (toasts, refetch
 * triggers, future per-user attribution). New rows are detected by a ch_id
 * watermark; the log is append-only and capped but ids are monotonic, so
 * this is safe across the cap.
 *
 * This is the single source of truth for "something changed" in the UI:
 * unlike updated_at diffs it carries actor, op, and row identity.
 *
 * Usage:
 *   - subscribeChanges((event) => ...) where event is
 *     { type: 'snapshot', changes } on every poll, or { type: 'new', changes }
 *     with only the rows newer than the last watermark.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { changesApi, type MonitoringChange } from './api/client';

export const CHANGE_MONITOR_REFRESH_MS = 3000;
const FETCH_LIMIT = 100;

type ChangeEvent =
  | { type: 'snapshot'; changes: MonitoringChange[] }
  | { type: 'new'; changes: MonitoringChange[] };

type Listener = (event: ChangeEvent) => void;

let changes: MonitoringChange[] = [];
let watermark = 0; // highest ch_id seen; 0 = nothing seen yet
let baselineSet = false;
let started = false;
let inFlight = false;
const listeners = new Set<Listener>();

const emit = (event: ChangeEvent) => {
  for (const l of listeners) {
    try { l(event); } catch { /* a broken listener must not break the poll */ }
  }
};

async function poll() {
  if (inFlight) return;
  inFlight = true;
  try {
    const result = await changesApi.list({ limit: FETCH_LIMIT });
    const rows = result.changes || [];
    changes = rows;
    if (!baselineSet && rows.length > 0) {
      // First successful poll: treat all existing rows as baseline, not as
      // new events — otherwise subscribers get a burst on page load.
      watermark = Math.max(...rows.map((c) => c.id));
      baselineSet = true;
      emit({ type: 'snapshot', changes: rows });
    } else {
      const fresh = rows.filter((c) => c.id > watermark);
      if (rows.length > 0) watermark = Math.max(watermark, ...rows.map((c) => c.id));
      emit({ type: 'snapshot', changes: rows });
      if (fresh.length > 0) emit({ type: 'new', changes: fresh });
    }
  } catch {
    // Poll failure is non-fatal: the next interval retries. Watermark is
    // only advanced on success, so missed rows are picked up next time.
  } finally {
    inFlight = false;
  }
}

/** Start the singleton poll (idempotent). Call once at app root. */
export function startChangeMonitor(intervalMs = CHANGE_MONITOR_REFRESH_MS) {
  if (started) return;
  started = true;
  void poll();
  setInterval(() => { void poll(); }, intervalMs);
}

/** Subscribe to monitor events. Returns an unsubscribe function. */
export function subscribeChanges(listener: Listener): () => void {
  listeners.add(listener);
  // Replay the current snapshot so late subscribers aren't empty until the next poll.
  if (changes.length > 0) listener({ type: 'snapshot', changes });
  return () => { listeners.delete(listener); };
}

/** React hook backed by useSyncExternalStore — subscribes to snapshots. */
const EMPTY_CHANGES: MonitoringChange[] = [];

export function useChangeMonitor(): { changes: MonitoringChange[] } {
  const snapshot = useSyncExternalStore(
    (cb) => subscribeChanges((e) => { if (e.type === 'snapshot') cb(); }),
    () => changes,
    () => EMPTY_CHANGES,
  );
  useEffect(() => { startChangeMonitor(); }, []);
  return { changes: snapshot };
}

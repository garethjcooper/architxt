/**
 * Global MCP call monitor — module-level singleton.
 *
 * One poll of GET /api/v1/mcp/trace drives every subscriber (top-bar banner,
 * future toasts/glows). New rows are detected by an mtc_id watermark; the
 * trace table is capped and ids are monotonic, so this is safe across the cap.
 *
 * Usage:
 *   - React: const { calls } = useMcpMonitor()  (subscribes to snapshot updates)
 *   - Non-React / event-driven: subscribeMcpCalls((event) => ...) where event
 *     is { type: 'snapshot', calls } on every poll, or { type: 'new', calls }
 *     with only the rows newer than the last watermark.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { mcpTraceApi, type MonitoringMcpCall } from './api/client';

export const MCP_MONITOR_REFRESH_MS = 3000;
const FETCH_LIMIT = 100;
// The top-bar pill counts only calls within this trailing window.
export const MCP_ACTIVITY_WINDOW_MS = 5 * 60 * 1000;

/** Calls from the latest snapshot that fall inside the activity window. */
export function recentCalls(calls: MonitoringMcpCall[]): MonitoringMcpCall[] {
  const cutoff = Date.now() - MCP_ACTIVITY_WINDOW_MS;
  return calls.filter((c) => {
    const t = new Date(c.mtc_ts).getTime();
    return !Number.isNaN(t) && t >= cutoff;
  });
}

type SnapshotEvent =
  | { type: 'snapshot'; calls: MonitoringMcpCall[] }
  | { type: 'new'; calls: MonitoringMcpCall[] };

type Listener = (event: SnapshotEvent) => void;

let calls: MonitoringMcpCall[] = [];
let watermark = 0; // highest mtc_id seen; 0 = nothing seen yet
let baselineSet = false; // true after the first successful poll
let started = false;
let inFlight = false;
const listeners = new Set<Listener>();

const emit = (event: SnapshotEvent) => {
  for (const l of listeners) {
    try { l(event); } catch { /* a broken listener must not break the poll */ }
  }
};

async function poll() {
  if (inFlight) return;
  inFlight = true;
  try {
    const result = await mcpTraceApi.list({ limit: FETCH_LIMIT });
    const rows = result.calls || [];
    calls = rows;
    if (!baselineSet && rows.length > 0) {
      // First successful poll: treat all existing rows as baseline, not as
      // new events — otherwise subscribers get a burst on page load.
      watermark = Math.max(...rows.map((c) => c.mtc_id));
      baselineSet = true;
      emit({ type: 'snapshot', calls: rows });
    } else {
      const fresh = rows.filter((c) => c.mtc_id > watermark);
      if (rows.length > 0) watermark = Math.max(watermark, ...rows.map((c) => c.mtc_id));
      emit({ type: 'snapshot', calls: rows });
      if (fresh.length > 0) emit({ type: 'new', calls: fresh });
    }
  } catch {
    // Poll failure is non-fatal: the next interval retries. Watermark is
    // only advanced on success, so missed rows are picked up next time.
  } finally {
    inFlight = false;
  }
}

/** Start the singleton poll (idempotent). Call once at app root. */
export function startMcpMonitor(intervalMs = MCP_MONITOR_REFRESH_MS) {
  if (started) return;
  started = true;
  void poll();
  setInterval(() => { void poll(); }, intervalMs);
}

/** Subscribe to monitor events. Returns an unsubscribe function. */
export function subscribeMcpCalls(listener: Listener): () => void {
  listeners.add(listener);
  // Replay the current snapshot so late subscribers aren't empty until the next poll.
  if (calls.length > 0) listener({ type: 'snapshot', calls });
  return () => { listeners.delete(listener); };
}

/** React hook backed by useSyncExternalStore — subscribes to snapshots. */
const EMPTY_CALLS: MonitoringMcpCall[] = [];

export function useMcpMonitor(): { calls: MonitoringMcpCall[] } {
  const snapshot = useSyncExternalStore(
    (cb) => subscribeMcpCalls((e) => { if (e.type === 'snapshot') cb(); }),
    () => calls,
    () => EMPTY_CALLS,
  );
  useEffect(() => { startMcpMonitor(); }, []);
  return { calls: snapshot };
}

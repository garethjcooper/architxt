'use client';

import { useState } from 'react';
import { useMcpMonitor, recentCalls } from '@/lib/use-mcp-monitor';
import { Activity, ChevronDown, ChevronUp, XCircle, CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';

/**
 * Global MCP activity indicator for the top bar — the third status pill next
 * to DaemonStatus and HindsightStatus. Renders the shared McpMonitor snapshot;
 * ALL recent calls are listed in the expanded dropdown, with error calls
 * emphasised.
 */
export function McpActivityStatus() {
  const { calls } = useMcpMonitor();
  const [expanded, setExpanded] = useState(false);

  // Pill counts only calls within the trailing 5-minute window; the
  // dropdown lists the full fetched window.
  const recent = recentCalls(calls);
  const errorCount = recent.filter((c) => c.mtc_is_error).length;
  const hasActivity = recent.length > 0;

  let indicatorColor = 'bg-surface-strong';
  if (errorCount > 0) indicatorColor = 'bg-destructive-fg';
  else if (hasActivity) indicatorColor = 'bg-accent-primary-solid';

  return (
    <div className="relative">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-2 rounded-lg bg-on-dark/[0.03] border border-border-default px-3 py-1.5 hover:bg-on-dark/[0.06] transition-colors"
      >
        <span className="relative flex h-2 w-2">
          {hasActivity ? (
            <>
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent-primary-solid opacity-75"></span>
              <span className={`relative inline-flex rounded-full h-2 w-2 ${indicatorColor}`}></span>
            </>
          ) : (
            <span className={`inline-flex rounded-full h-2 w-2 ${indicatorColor}`}></span>
          )}
        </span>

        <div className="flex items-center gap-1.5 text-xs">
          <Activity className="h-3 w-3 text-foreground-subtle" />
          {hasActivity ? (
            <>
              <span className="text-foreground-faint font-medium">
                {recent.length} call{recent.length !== 1 ? 's' : ''} (5m)
              </span>
              {errorCount > 0 && (
                <span className="text-destructive-fg font-medium">
                  · {errorCount} err
                </span>
              )}
            </>
          ) : (
            <span className="text-foreground-subtle">MCP idle</span>
          )}
        </div>

        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 text-foreground-subtle ml-1" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-foreground-subtle ml-1" />
        )}
      </button>

      {expanded && (
        <div className="absolute top-full right-0 mt-2 z-50 w-96 rounded-xl border border-border-default bg-surface-raised shadow-xl p-4 space-y-3">
          {calls.length === 0 ? (
            <div className="text-xs text-foreground-subtle text-center py-2">No MCP calls recorded</div>
          ) : (
            <>
              <div className="space-y-2 max-h-[300px] overflow-y-auto">
                {calls.map((c) => (
                  <div
                    key={c.mtc_id}
                    className="flex items-start gap-2 rounded-lg bg-surface-card p-2.5"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        {c.mtc_is_error ? (
                          <XCircle className="h-3 w-3 text-destructive-fg shrink-0" />
                        ) : (
                          <CheckCircle2 className="h-3 w-3 text-accent-primary-solid shrink-0" />
                        )}
                        <span className="text-foreground-faint font-mono truncate" title={c.mtc_tool}>
                          {c.mtc_tool}
                        </span>
                        {c.mtc_client && (
                          <span className="text-[10px] text-foreground-placeholder truncate" title={c.mtc_client}>
                            · {c.mtc_client}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[10px] text-foreground-placeholder">
                          {formatDistanceToNow(new Date(c.mtc_ts), { addSuffix: true })}
                        </span>
                        {c.mtc_duration_ms != null && (
                          <span className="text-[10px] text-foreground-subtle">
                            {c.mtc_duration_ms}ms
                          </span>
                        )}
                        {c.mtc_status != null && (
                          <span className="text-[10px] text-foreground-subtle">
                            HTTP {c.mtc_status}
                          </span>
                        )}
                      </div>
                      {c.mtc_preview && (
                        <div className="text-[10px] text-foreground-subtle mt-1 truncate" title={c.mtc_preview}>
                          {c.mtc_preview}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="pt-1 border-t border-border-subtle text-center">
                <Link
                  href="/mcp-trace"
                  className="text-[11px] text-accent-secondary-fg hover:underline"
                  onClick={() => setExpanded(false)}
                >
                  Full trace →
                </Link>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

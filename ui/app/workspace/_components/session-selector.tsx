'use client';

import { MessageSquare, Loader2 } from 'lucide-react';
import type { ResearchSession } from '@/lib/api/client';
import type { ChangeGlowKind } from '@/lib/use-change-glow';
import { changeGlowClass } from '@/lib/use-change-glow';
import { cn } from '@/lib/utils';

function formatSessionDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export interface SessionSelectorProps {
  sessions: ResearchSession[];
  activeSessionId?: number | null;
  loading?: boolean;
  disabled?: boolean;
  /** Glow class for the whole selector when the session list changed externally. */
  glowSelectorClassName?: string;
  /** Per-session glow kind, from the change-glow diff over the sessions list. */
  glowOf?: (sessionId: number) => ChangeGlowKind | undefined;
  onSelect: (sessionId: number) => void;
}

export function SessionSelector({
  sessions,
  activeSessionId,
  loading = false,
  disabled = false,
  glowSelectorClassName,
  glowOf,
  onSelect,
}: SessionSelectorProps) {
  return (
    <div className="flex items-center gap-2">
      <MessageSquare className="h-4 w-4 text-foreground-subtle" />
      <select
        value={activeSessionId ?? ''}
        onChange={(e) => {
          const value = e.target.value;
          if (value) onSelect(Number(value));
        }}
        disabled={disabled || loading || sessions.length === 0}
        className={cn(
          'h-8 rounded-md border border-border-default bg-surface-card px-2.5 text-sm text-foreground-muted focus:border-focus-ring focus:ring-2 focus:ring-focus-ring-subtle outline-none disabled:opacity-50 min-w-[10rem]',
          glowSelectorClassName
        )}
      >
        <option value="">{loading ? 'Loading...' : sessions.length === 0 ? 'No sessions' : 'Select session...'}</option>
        {sessions.map((session, idx) => {
          const glow = glowOf?.(session.id);
          return (
          <option
            key={session.id ?? `session-${idx}`}
            value={session.id}
            className={glow ? changeGlowClass(glow) : undefined}
            style={glow ? { fontWeight: 600 } : undefined}
          >
            {formatSessionDate(session.created_at)}{session.title ? ` - ${session.title}` : ` - Session ${session.id}`}
          </option>
          );
        })}
      </select>
    </div>
  );
}

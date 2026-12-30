'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';

/**
 * Default display mode for multi-pill datalist columns.
 *
 * - 'pills': render the pills themselves (legacy behaviour).
 * - 'count': render a single pill showing the item count, e.g. "3 rels".
 *   Rows with zero items still render no pill at all.
 */
export type MultiPillMode = 'pills' | 'count';

export function useMultiPillMode(initial: MultiPillMode = 'pills') {
  const [mode, setMode] = useState<MultiPillMode>(initial);
  const toggle = () => setMode((m) => (m === 'pills' ? 'count' : 'pills'));
  return { mode, setMode, toggle };
}

/**
 * Display mode for single-value pill columns (e.g. Context, System Context).
 *
 * - 'full': render the pill with its text (legacy behaviour).
 * - 'set': render a compact pill with a tick icon when the value is set;
 *   render `empty` when it is not — never a tick for an unset value.
 */
export type SinglePillMode = 'full' | 'set';

export function useSinglePillMode(initial: SinglePillMode = 'full') {
  const [mode, setMode] = useState<SinglePillMode>(initial);
  const toggle = () => setMode((m) => (m === 'full' ? 'set' : 'full'));
  return { mode, setMode, toggle };
}

/**
 * Renders a single-value pill cell.
 *
 * - mode 'full': calls renderPill() (the full text pill).
 * - mode 'set': renders a compact tick pill with `countClassName` styling
 *   when `set` is true, otherwise `empty`.
 */
export function SinglePillCell({
  mode,
  set,
  empty,
  title,
  setClassName,
  renderPill,
}: {
  mode: SinglePillMode;
  /** Whether the value is set. */
  set: boolean;
  /** Rendered when the value is not set (all modes). */
  empty: React.ReactNode;
  /** Tooltip for the tick pill. */
  title?: string;
  /** Class for the tick pill, matching the column's pill colour. */
  setClassName: string;
  renderPill: () => React.ReactNode;
}) {
  if (!set) return <>{empty}</>;
  if (mode === 'set') {
    return (
      <span className={setClassName} title={title}>
        <Check className="h-3 w-3" />
      </span>
    );
  }
  return <>{renderPill()}</>;
}

/**
 * Renders the contents of a multi-pill cell.
 *
 * - mode 'pills': calls renderPill for every item.
 * - mode 'count': renders a single pill showing `count` of the pill type;
 *   when count is 0 renders `empty` (typically a "-" placeholder) — never a
 *   zero pill.
 */
export function MultiPillCell({
  mode,
  count,
  label,
  empty,
  title,
  countClassName,
  countStyle,
  renderPill,
}: {
  mode: MultiPillMode;
  count: number;
  /** Text for the count pill besides the number, e.g. "rels". */
  label: string;
  /** Rendered when there are zero items (all modes). */
  empty: React.ReactNode;
  /** Tooltip for the count pill: full detail lives here. */
  title?: string;
  /** Optional class overrides for the count pill so it keeps the column's pill colour. */
  countClassName?: string;
  /** Optional inline style for the count pill (e.g. taxonomy-root colours). */
  countStyle?: React.CSSProperties;
  renderPill: () => React.ReactNode;
}) {
  if (count === 0) return <>{empty}</>;
  if (mode === 'count') {
    return (
      <span
        className={countClassName ?? "inline-block mr-1 mb-0.5 px-2 py-0.5 rounded-full bg-surface-card border border-border-subtle text-[10px] font-mono"}
        style={countStyle}
        title={title}
      >
        {count} {label}
      </span>
    );
  }
  return <>{renderPill()}</>;
}

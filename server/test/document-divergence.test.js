import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimestamp, computeDocumentDivergence, normalizeMetaValue } from '../src/services/hindsight/document-divergence.js';

test('parseTimestamp treats .000Z and +00:00 as the same instant', () => {
  const a = parseTimestamp('2026-01-15T10:30:00.000Z').getTime();
  const b = parseTimestamp('2026-01-15T10:30:00+00:00').getTime();
  const c = parseTimestamp('2026-01-15T10:30:00Z').getTime();
  assert.equal(a, b);
  assert.equal(a, c);
});

test('computeDocumentDivergence: date_differs=false for same instant, different serialization', () => {
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: ['t'], metadata: {}, context: null, date: '2026-01-15T10:30:00.000Z' },
    { content_hash: 'h', tags: ['t'], document_metadata: {}, retain_params: { event_date: '2026-01-15T10:30:00+00:00' } }
  );
  assert.equal(d.date_differs, false);
  assert.equal(d.content_differs, false);
});

test('computeDocumentDivergence: date_differs=true for genuinely different instants', () => {
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: [], metadata: {}, context: null, date: '2026-01-15T10:30:00.000Z' },
    { content_hash: 'h', tags: [], document_metadata: {}, retain_params: { event_date: '2026-01-15T11:30:00+00:00' } }
  );
  assert.equal(d.date_differs, true);
});

test('computeDocumentDivergence: both dates absent => no date divergence', () => {
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: [], metadata: {}, context: null, date: null },
    { content_hash: 'h', tags: [], document_metadata: {}, retain_params: {} }
  );
  assert.equal(d.date_differs, false);
});

test('normalizeMetaValue: ISO timestamps normalize to instant, regardless of format', () => {
  assert.equal(
    normalizeMetaValue('2026-01-15T10:30:00.000Z'),
    normalizeMetaValue('2026-01-15T10:30:00+00:00')
  );
});

test('computeDocumentDivergence: context null vs empty string is NOT a divergence', () => {
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: [], metadata: {}, context: null, date: null },
    { content_hash: 'h', tags: [], document_metadata: {}, retain_params: { context: '' } }
  );
  assert.equal(d.context_differs, false);
});

test('computeDocumentDivergence: system preamble on the Hindsight side is stripped — no divergence', async () => {
  const { SYSTEM_TRACE_CONTEXT_TEXT } = await import('../src/services/trace/system-context.js');
  // Hindsight stores the combined string push sent: system text + separator + user text.
  const combined = `${SYSTEM_TRACE_CONTEXT_TEXT}\n\n---\n\nmy project context`;
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: [], metadata: {}, context: 'my project context', date: null },
    { content_hash: 'h', tags: [], document_metadata: {}, retain_params: { context: combined } }
  );
  assert.equal(d.context_differs, false);
});

test('computeDocumentDivergence: system-only Hindsight context vs absent arch context — no divergence', async () => {
  const { SYSTEM_REPOSITORY_CONTEXT_TEXT } = await import('../src/services/trace/system-context.js');
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: [], metadata: {}, context: null, date: null },
    { content_hash: 'h', tags: [], document_metadata: {}, retain_params: { context: SYSTEM_REPOSITORY_CONTEXT_TEXT } }
  );
  assert.equal(d.context_differs, false);
});

test('computeDocumentDivergence: genuinely different user contexts still diverge (preamble stripped)', async () => {
  const { SYSTEM_TRACE_CONTEXT_TEXT } = await import('../src/services/trace/system-context.js');
  const combined = `${SYSTEM_TRACE_CONTEXT_TEXT}\n\n---\n\nother context`;
  const d = computeDocumentDivergence(
    { contentHash: 'h', tags: [], metadata: {}, context: 'my project context', date: null },
    { content_hash: 'h', tags: [], document_metadata: {}, retain_params: { context: combined } }
  );
  assert.equal(d.context_differs, true);
});

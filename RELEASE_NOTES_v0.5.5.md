# Release Notes — architxt v0.5.5

**Release date:** 2026-12-04 · **Branch:** `feat/v055`

## Highlights

### Entity Histogram dialog

With one or more documents selected on the Documents page, the toolbar's **Entity Histogram** button opens a two-pane modal for finding candidate entities in raw document text:

- **Histogram pane** — a per-line value histogram across all selected documents, built on the same engine as the trace-profile discovery histogram. Columns: **Value** (with a live search box above the knobs), **Count**, **Docs** (per-value document provenance), **Context** (first matching line with the value bolded), and **Matched** (the entity the value already maps to, by `name` or `alias`, or `—`). Clicking a row selects the value in the helper pane.
- **Knob bar** with trace-profile parity — `minSupport`, `minSupportPct`, `constantRatio`, `maxEntries`, `contextChars`, `minTokenLength` — and a **Re-generate** button on the same row.
- **No tags** switch — re-builds the histogram with every entity-tag span masked out *positionally* (using the shared entity matcher's tag start/end offsets), so fragments that only ever occur inside a tag — e.g. the `(a-com:COM-273)` part of `[[Granite (a-com:COM-270)]]` — are never reported as candidates.
- **Helper pane** — the same entity/alias list as the Entity Detection dialog: Selected row with a Search-mirror switch, per-row `+` alias shortcut (with duplicate enforcement), and **Add Entity** prefilled from the selected value.
- Backed by a new endpoint `POST /api/v1/entities/histogram` (validates `documentIds`, 404s missing docs, per-value `documents`/`matched` enrichment). Entity/alias changes afterwards only recompute the Matched flags in place — the histogram is not rebuilt.

### Hindsight consolidation monitoring

architxt can now tell when a Hindsight bank is busy consolidating, without listing individual jobs:

- New probe `GET /api/v1/hindsight/consolidation-status` asks every registered Hindsight server for `type=consolidation` operations in `pending`/`processing` status on **every bank** (`limit=1` per bank, reading the response `total`). Results are cached server-side for ~10s so the 10s UI refresh doesn't flood the servers; `?fresh=true` bypasses the cache.
- **Top bar**: the Hindsight indicator renders one synthetic row per affected server/bank — server name, **base URL**, bank id, running/queued counts, and a "consolidating" badge — and the header reads e.g. `2 pending · 3 consolidating · 5 total`. The dot pulses while any consolidation is active.
- **Monitoring page**: a fifth **Consolidating** card in the status strip shows the total job count with the affected `server/bank` pairs (`idle` when none).

### MCP Call Trace gets its own page

The live MCP tool-call table (When / Client / Tool / Question / Params / Result / Duration / Status, expandable JSON rows, client filter, collapse-polls switch, Clear trace) moved off the Monitoring page to **Monitoring → MCP Call Trace** (`/mcp-trace`), polling `mcpTraceApi.list` directly. **Settings** also moved under the **Monitoring** sidebar group; Monitoring itself now shows just the status strip, Services, and Daemons.

### Compose & versioning

- Hindsight service image switched from the pinned `ghcr.io/vectorize-io/hindsight:1.3.0` to **`ghcr.io/vectorize-io/hindsight:latest`**.
- Version bumped to **0.5.5** across root/workspace `package.json` files, workspace deps (`@architxt/aql`, `@architxt/entity-matcher` → `^0.5.5`), the `architxt:0.5.5` compose tag, and `ui/public/version.json`.

## Verification

- Server: 864/864 tests pass (144 suites), eslint 0 errors
- UI: `tsc --noEmit` clean, production build succeeds (`/mcp-trace` and `/monitoring` routes prerender)
- Docs: docusaurus production build succeeds
- Live-probed the consolidation endpoint shape against a local Hindsight (`:8888`) and the new `/api/v1/hindsight/consolidation-status` probe degrades unreachable servers to `ok:false` without failing the page

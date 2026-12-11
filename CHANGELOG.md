# Changelog

All notable changes to architxt are documented in this file.

## [0.5.6] - 2026-12-12

### Added

- **Tabbed Views detail panel** (feat/v056): selecting entities or edges opens one pinnable tab per item in the detail panel, with per-envelope sub-tabs (narrative / table / diagram / graph). Mixed node+edge selections open one tab per item; clicking a new item replaces only same-kind unpinned tabs, so pinned tabs stay for side-by-side comparison. Edge selections get one detail tab per visible bundled edge in full/byType merge modes.
- **Patches tab on the Context Graph page** (feat/v056): the model-type selector moved here as a single collapsible list grouped into **Nodes** and **Edges** by derivation scope, with a detail pane per template. Rows show the template name, its description line, and external ID (`ext_id`). The checked set is stored on the bank as `restriction.deploy.allowed_models` (template ext_ids) and drives the sync job's deploy + cleanup stages.
- **Import/Deploy restriction limits** (feat/v056) in the Context Graph bank settings dialog: Top K nodes, min edge weight, include patterns, max models per run, and the allowed-models list. Bank edit (pencil) / destructive (trash) actions moved to the right end of the bank selector row.
- **Derivation Scope on mental models** (feat/v056): templates are scoped Node or Edge (`none` = plain). Scope is immutable after creation (409 `SCOPE_IMMUTABLE` on update). Node-scope templates accept entity attachments as expansion filters via the **Entities** button; edge-scope templates accept exact `(from, to)` edge-entity pairs via a pair manager (`/mentalmodels/:id/edge-entities*`), rendered as `type:id → type:id` pills in the models table.
- **MCP server: 37 query tools** (feat/v056) — new `list_entities` (paged enumeration with `entity_type`/`query` filters), `find_paths` gains `mode=longest` + `direction=any`, new `common_links` and `graph_stats` tools, `list_context_artifacts` gains a `models=` convergence and always runs the bank mental-model search (Hindsight 1.3.2), `search_content` reframed as a keyword/topic Ladder-1 parallel path, and a new `ask_initial` ladder-1 raw-memory probe.
- **`mental_model_edge_entities` junction table** for edge-scope template attachments.

### Changed

- **Legacy template roles removed** (feat/v056): the `template_roles` table, `/template-roles` route, and `mm_template_role` column are gone (idempotent migration). UI labels "Template Role" → "Model"; model refs, MCP, research discovery, and contextual-graph read paths key off template `ext_id` + `derivation_scope`. Legacy `allowed_model_types` entries are translated to system template ext_ids automatically.
- **Context Graph page layout**: Candidates tab hidden; Patches tab is the single source of truth for the bank's deploy scope; the per-ext_id "Models" badge group was removed from the header. Servers page no longer carries a graph-banks column — bank graph settings are managed per-bank from the Context Graph page.
- **Discovery/seed scope removed**: the `sys_discovery_context` seed template and its prompt fragment are no longer seeded and are cleaned up on existing databases.
- **Two-tier Hindsight document push** (feat/v056): tags-only divergence issues a single modify-only `PATCH /documents/{id}` (no re-extraction); any other divergence does a full retain. Metadata diff is now strict key-set comparison with order-insensitive and ISO-instant timestamp comparison; the `architxt-tags` system metadata preset was removed (migration guarded on legacy schemas).
- **Contextual mental-model diff semantics** (feat/v056): diff candidates derive from the template row via the ref's `model_ext_id` + scope (placeholders substituted), never from attachment rows; node/edge-scope templates are always classed contextual regardless of attachments; bank models with no local template row land in **Only in Hindsight**.
- Hindsight 1.3.2 mental-model search wired through REST + MCP.
- Version bumped to 0.5.6 across root/server/ui/docs/package versions, workspace deps (`@architxt/aql`, `@architxt/entity-matcher` → `^0.5.6`), the `architxt:0.5.6` compose tag, and `ui/public/version.json`.

### Removed

- Template roles system (see above), Discovery/seed mental-model scope, Candidates tab on the Context Graph page, Servers-page graph-banks column/dialog.

### Fixed

- Contextual-graph diff no longer misclassifies graph-provisioned or row-less models; edge-pair model ext_ids derive with type-prefixed node ids so the diff matches graph-provisioned ext_ids; well-formed row-less edge envelopes are a successful no-op instead of an error; out-of-pair edge-context rows are reported instead of failing wholesale.
- Hindsight sync: tags no longer double-sent (PATCH before retain vs retain payload fixed), pulled reserved metadata keys link to system preset rows, system context preamble stripped on pull.
- Entity summary prompts capped (6 sentences per paragraph, 12 total, single-focus query); `sys_edge_context` seed uses `Name (id)` form and scoped pair only.
- Views detail-panel eslint errors cleared (19 pre-existing → 0).

### Docs

- architxt-docs updated for all of the above: mental-model scope/attachment rules, Patches tab, bank graph settings on the Context Graph page, MCP tool catalog (37 tools), tabbed detail panel, two-tier push, template-row diff semantics; retired Seed-scope and template-role vocabulary scrubbed tree-wide; README UI pages/API routes synced; `llms-full.txt` regenerated.

## [0.5.5] - 2026-12-04

### Added

- **Entity Histogram dialog** (feat/v055): with documents selected on the Documents page, the toolbar's **Entity Histogram** button opens a two-pane modal — a per-line value histogram across all selected documents (reusing the trace-profile discovery histogram, with the same knob bar: `minSupport`, `minSupportPct`, `constantRatio`, `maxEntries`, `contextChars`, `minTokenLength`, plus Re-generate) and the entity/alias helper pane. Columns: Value (searchable), Count, Docs, Context (matched value bolded), Matched (entity name + `name`/`alias`). The **No tags** switch re-builds the histogram with entity-tag spans masked out positionally, so values found only inside tags (e.g. the id within `[[Granite (a-com:COM-270)]]`) are not reported. New endpoint `POST /api/v1/entities/histogram`.
- **Hindsight consolidation monitoring** (feat/v055): a live probe (`GET /api/v1/hindsight/consolidation-status`, ~10s server-side cache) checks every registered Hindsight server's banks for `type=consolidation` operations in `pending`/`processing` status. Results appear as one row per affected server/bank — showing server name, base URL, and bank id — in the top-bar Hindsight indicator, and as a fifth **Consolidating** card in the Monitoring status strip.
- **MCP Call Trace page** (feat/v055): the live MCP tool-call table (client filter, collapse-polls, clear trace) moved from the Monitoring page to its own `/mcp-trace` page.

### Changed

- Sidebar nav: **Monitoring** is now a group rolling up **MCP Call Trace** and **Settings** (Settings moved out of the top level).
- Hindsight docker image in `docker-compose.yml` switched from the pinned `ghcr.io/vectorize-io/hindsight:1.3.0` to `:latest`.
- Version bumped to 0.5.5 across root/workspace `package.json` files, workspace deps, `docker-compose.yml` architxt tag, and `ui/public/version.json`.

### Fixed

- Entity Histogram "No tags" switch no longer flips itself back off after toggling (stable callback identity via ref).

### Docs

- architxt-docs: Entity Histogram dialog documented on the Documents page; Monitoring page updated for the fifth Consolidating card, the child nav pages, and the consolidation probe.

## [0.5.4] - 2026-11-30

### Added

- **Mental model budget & fact types** (feat/v054): `budget` (`low`/`mid`/`high`, default `mid`) and `fact_types` (`world`/`experience`/`observation`, default `["observation"]`) on mental models end-to-end — DB, CRUD/REST, Hindsight push/pull (sent inside `trigger`, empty fact-type selection stored as `null` = all types), divergence detection and compare modal, and the sync UI badges.
- **Views MCP assist toggle** (feat/v054): when ON, auto-save is suspended and edits are stashed locally (Save button next to pencil, accent when dirty) with a 5s view re-fetch to pick up MCP changes; OFF discards the stash.
- **View groups** (feat/v054): default `Views WIP` group, group selector + add/edit/delete in the Views toolbar, flat group-filtered list, group and view descriptions over MCP and REST.
- MCP tools: `delete_view` (confirm-gated), view-group tools, `update_session`/`delete_session`, `add_curated_section`/`delete_curated_section`.
- Workspace and curated-page descriptions in add/edit modals.

### Changed

- Hindsight image bumped to `ghcr.io/vectorize-io/hindsight:1.3.0` (tag now published on ghcr.io).
- Collapsible nav groups (Documents, Hindsight Sync, Mental Models) with icon-only links when collapsed.
- Compact headers across pages; "Context Patches" renamed to "Context Graph".
- Servers page search filter; Settings section cards use icon-only pencil edit buttons; Monitoring poll toggle uses a Switch.

### Removed

- Workspace chat removed end-to-end (feat/v054).

## [0.5.3] - 2026-11-23

### Fixed

- docker-compose: `gitdiagram` service now active under all profiles (`gitdiagram`, `docling`, `hindsight`), like docling — previously only started with `--profile gitdiagram`.
- docker-compose: pass `GIT_SSL_CAINFO` / `GIT_SSL_NO_VERIFY` through to the `gitdiagram` service so cloning HTTPS repos with internal/self-signed certs (e.g. Forgejo) works; defaults keep verification on.

## [0.5.2] - 2026-11-23

### Added

- **LikeC4 export**: new `likec4` format on the contextual-graph export endpoint and UI (`GET /contextual-graph/export?format=likec4`, `.likec4` DSL download), plus an optional `et_likec4_shape` mapping on entity types (shape select in the entity-type dialogs) that controls node shapes in LikeC4 output.
- **Repository documents**: upload a git repository by URI (remote URL or local path) instead of a file; analyzed by gitdiagram-serve into explanation + Mermaid diagram, with a provenance header (`repo @ full commit SHA · commit date`) in the stored document-md. Repo URI is stored as the document full path (`doc_full_path = repo_uri`); the built-in `system-repository` context is auto-prepended like `system-trace`.
- **System tags**: every new document is auto-stamped with a source-type system tag (`ARCHITXT-DOC` / `ARCHITXT-TRACE` / `ARCHITXT-REPO`, `generated_by=system`). System tags are read-only (update/delete → 403 FORBIDDEN) following the system-metadata pattern; tag association remains allowed. Forward-only — existing documents are not backfilled.
- **Trace sequence graph output**: `sequenceProfile.outputFormat: "graph"` renders mined sequences as per-connected-component Nodes/Edges tables (From | To | Type | Label | Support + token columns) from raw ordered rows. Sequence/graph headings are unnumbered by default; `includeSequenceNumbers` opts back into ordinal prefixes. Removed the `includeTransitions` option.
- **gitdiagram-serve integration**: per-document gds overrides removed — the LLM model is service-level only (`GITDIAGRAM_SERVE_LLM_MODEL`, default `gpt-4o-mini`); gds built-in defaults shown as placeholders in the UI. gds health checks point at `/health` (alias of `/healthz`).
- **Token columns orderable** in trace views, like order columns.
- Compose: gds built from the public GitHub tag (`gitdiagram-serve.git#v0.2.0`) instead of a local checkout; hindsight image bumped to `ghcr.io/vectorize-io/hindsight:1.2.3`.

### Fixed

- Graph export downloads made reliable, with export debug logging; LikeC4 export routed through the raw-text download path.
- Upload dialog: stale-closure guard on `repoUri` fixed; client-side repo URI validation removed (server is the single validation authority); repository upload button labeled "Upload".

### Docs

- architxt-docs cover the v0.5.2 additions: LikeC4 export format + shape mapping, system tags, repository documents, gds configuration. `llms-full.txt` regenerated.

## [0.5.1] - 2026-11-19

### Added

- Trace profile sequence mining: profiles can define a `sequenceProfile` (order/correlation/token/entity/direction fields); extracted trace documents then store the mined Trace Sequence Analysis report (per-sequence step tables with Entity/Direction leading, optional transitions) as the document content.
- Trace profiles UI: six-page docs section, documents list Type/Trace Profile columns, trace-profile pickers in the document viewer and bulk config dialogs (trace docs only), and a nameMap regroup fix ensuring each value belongs to exactly one group.
- Built-in `system-trace` context automatically prepended to any user-selected context on trace documents (Hindsight push, diff/compare, and documents API), describing the sequence report format and highlighting Entity/Direction as the key step-table columns.

### Changed

- `.env.example` now lists the complete set of env vars defined in `server/src/config.js` (trace field-extraction, trace-extract pipeline, relationship-extraction, and OpenAI Responses blocks added; suggest temperature default corrected to 0.0).

### Removed

- Dead `ARCHITXT_TRACE_PROFILE_SUGGEST_MAX_ITERATIONS` config and the unused `POST /trace-profiles/coverage-loop` route (plus its client method and UI types), which had no consumer since the Iterate loop was dropped.

## [0.5.0] - 2026-11-05

### Added

- New `openai_responses` LLM provider with configurable `ARCHITXT_OPENAI_RESPONSES_*` settings and `ARCHITXT_OPENAI_RESPONSES_REASONING_EFFORT` (default `high`).
- Per-document processing stage overrides: disable individual extract pipeline stages per document from the document edit modal and documents list.
- `robots.txt` with sitemap reference for the documentation site.

### Changed

- Denoise-LLM chunking now bounds flat raw-log growth with a hard character cap, blank-line/sentence fallback split, a max 200-line safety valve, and isolation of over-long single lines.
- Processing-options toggles are gated on global env config, and disabled stages are ignored when saved overrides are persisted.
- Document edit UI now sends complete processing options on PUT to avoid losing prior overrides.
- Processing options moved into the "Tags, Context & Metadata" section of the document edit dialog.
- API document shape for processing options aligned with the pipeline runner; daemon api-client mapping cleaned up.

### Fixed

- Denoise-LLM isolates over-long lines instead of merging them into surrounding chunks.
- Reflect step in workspace restores saved options when reused.
- Research runner lifecycle mirrored correctly into `pending_operations`.
- Real call durations recorded in reflect and recall handlers.

### Docs

- Add `openai_responses` provider env vars to the configuration page.
- Add a "Processing Options" section to the Documents core-concept page.
- Correct override-clearing wording in the documents page.

## [0.4.9] - 2026-11-04

### Added

- PowerPoint / Gotenberg preprocessing: `.ppt` and `.pptx` files can be converted to PDF before Docling via `ARCHITXT_CONVERT_PPT_PPTX_TO_PDF` (default `true`).
- Page Up / Page Down keyboard scrolling in document content panes and smart-edit document editor.
- Configurable denoise-LLM chunk size via `ARCHITXT_DENOISE_LLM_CHUNK_SIZE` (default `4000`).
- Mental-model envelope content embedded in JSON graph exports.

### Changed

- Views detail panel extracts protocol, format, authentication, and encryption into dedicated columns and hides the raw properties JSON.
- New views no longer receive an automatic default note node.
- CodeMirror editor uses `EditorView.lineWrapping` for correct selection rendering on wrapped lines.
- Docker Compose Docling timeout reverted to CPU-only default (`1200s`); container default remains `240s`.

### Fixed

- Runtime TDZ error: `denoiseLlmConfig.chunk_size` referenced before declaration.
- Conditional hook call in `ViewDocumentDialog` page scrolling.
- Catastrophic whitespace regexes in denoise replaced with linear line scans.
- Extract daemon keeps `request_release` recovery while reverting the work-polling contract.
- Documents stuck in `request_release` recovered by reconcile path.

## [0.4.8] - 2026-10-29

> ⚠️ **Important:** After upgrading, open **Settings → Server → Banks** and click **Clean local graph** for each bank, then run **Sync local graph** again. This ensures your local context graph is rebuilt cleanly with the new edge types and export metadata introduced in this release.

### Added

- Contextual graph exports in eight formats: JSON, GraphML, GEXF, Cypher, CSV, C4 Structurizr DSL, C4 Mermaid, and ArchiMate Open Exchange Format.
- Export modal on the contextual graph with API filtering and coherent-subgraph trimming.
- Persistent edge types with CRUD UI and seeded standard edge types.
- C4 and ArchiMate mappings stored in the database and consumed by exporters.
- Container view drill-down for synthetic C4 systems.
- Bank graph cleanup, mental-model actions, and per-bank sync/import/deployment controls.
- New documentation: Use cases page with positioning diagram, Servers getting-started guide, bank graph settings, Edge Types core-concept page, and C4/ArchiMate mapping reference.
- Introduction page now links to **Use cases** alongside **Why architxt?**.

### Changed

- Replaced C4 PlantUML export with C4 Structurizr DSL.
- Enriched `sys_edge_context` export metadata for downstream consumers.
- Replaced CPU-heavy ID hashing with fast counter-based IDs in ArchiMate XML export.
- Collapsed parallel C4 relationships for valid Structurizr DSL.
- C4 Mermaid output now emits paired `->` arrows for undirected edges instead of `<->`.

### Fixed

- Structurizr DSL emits valid braced nesting.
- ArchiMate XML export uses stable, fast IDs.

## [0.4.7] - 2026-10-24

> ⚠️ **Important:** After upgrading, open **Settings → Server → Banks** and click **Clean local graph** for each bank, then run **Sync local graph** again. This ensures your local context graph is rebuilt cleanly with the deterministic edge identity, directed-edge handling, and canonical entity/edge resolution introduced in this release.

### Added

- **Add to view** flow is now fully server-side: parsed entities, deterministic edge resolution, and candidate selection for unresolved edges.
- Create view directly from the **Add to View** modal with a canonical view graph.
- Multi-select checkboxes for nodes and edges in `AddToViewModal`; related edges enable/disable automatically.
- Resolves typed and typeless edges by endpoint pair and label, with reversed-orientation fallback.
- Shows closest candidate edges for unresolved matches, sorted by Jaro-Winkler similarity.
- Edge-context mental model uses a structured table-based output, replacing the previous free-text prompt.
- Diagram and graph prompt fragments use canonical entity references and plain `type:id` labels.
- Views entity panel groups edges by directed endpoint pair and preserves real source/target direction.

### Changed

- Edge resolution is deterministic and server-side; endpoint-only fallbacks removed.
- `AddToViewModal` uses standard project Table components and a resizable two-pane layout.
- Workspace section action icons moved from sidebar into rendered heading rows; send-to-view scoped to graph/diagram sections.
- Default Reflect mission wording expanded; existing banks migrated on startup.
- Hindsight image pinned to `1.1.0` in `docker-compose.yml`.

### Fixed

- Edge identity honors model-asserted direction and distinguishes parallel edges by label/detail.
- Skeleton edges replaced cleanly on edge-context apply instead of being mutated.
- Edge-context edges no longer overwrite each other on fresh skeleton imports.
- Profile disposition preserved in bank-settings pull route.
- Views edge detail read from stored contextual-graph properties.

## [0.4.6] - 2026-10-20

> ⚠️ **Important:** After upgrading, open **Settings → Server → Banks** and click **Clean local graph** for each bank, then run **Sync local graph** again. This ensures your local context graph is rebuilt cleanly with the corrected edge-detail hashing and entity ID canonicalisation introduced in this release.

### Added

- Views page **Save to workspace** now supports three export formats: **Flowchart**, **Graph**, and **Table**.
  - All formats share the same **Send to** modal and target page.
  - **Flowchart** remains selected by default; at least one format must be chosen.
  - When multiple formats are selected they are merged into the same target page envelope.
- **Graph** export produces a canonical `type: 'graph'` envelope from the current view.
- **Table** export produces node and edge tables using the same row/column layout as the Graph focus modal's **Add table to page** action.
- Server banks dialog now includes a **Clean local graph** button to remove stale contextual graph data.

### Changed

- Views export events are regenerated from the current picker format selection at apply time, so toggling formats inside the modal always matches the saved output.
- The canonical directed edge ID hash now includes edge `detail`, making graph identity stable when edge detail changes.

### Fixed

- Views graph export to workspace and Mermaid export now use canonical entity IDs consistently.

## [0.4.5] - 2026-10-19

### Added

- Workspace chat AQL threads: dedicated `aql1`, `aql2`, … threads that generate structured AQL queries from plain intent.
- Server-side AQL builder in Workspace chat returns a wrapped, readable **Generated AQL** block with every response.
- **Copy AQL to Reflect input** action on generated AQL output, with a standard confirmation dialog when Reflect input is not empty.
- **Preview prompt** button on Reflect, Recall, and Synthesize query forms showing the fully composed prompt before it is sent.
- Chat option switches: **Parse Entities** and **Contextual List** for normal chat threads.

### Changed

- AQL mode is now a thread type rather than a per-message toggle.
- Generated AQL output is wrapped for readability and the explanation moved into the chat input placeholder.
- Default Reflect mission wording expanded to cover components, data flows, risks & constraints, sizing, and system purpose & capabilities; existing banks are migrated on startup.
- Reflect handler composes the prompt from the raw query, matching the preview behaviour.
- Output directives are generated dynamically from active section-focus directives instead of static placeholders.

### Fixed

- Prompt composition only loads narrative-generation rules when no section directives are present or narrative is explicitly active.
- Views graph export to workspace and Mermaid export now use canonical entity IDs consistently.
- Narrative sections hide the evidence icon when no evidence exists.
- Removed accidentally committed SQLite database and added `.gitignore` protection.

## [0.4.4] - 2026-10-10

### Added

- Documentation site landing page refresh:
  - New hero tagline **"architxt: unlock the doc"** with IT-architecture focused copy.
  - Screenshot carousel on the intro page showing document import, workspace curation, and grounded views.
- Retain dry-run runs can be saved, loaded, deleted, and exported as markdown with a run label.
- UI: compact single-line dry-run toolbar with a running-man icon and persistent suffix input.
- UI: reset button returns retain dry-run to bank defaults without clearing the panel.
- Server: persisted retain dry-run runs with `retain-runs` CRUD routes and swagger docs.

### Changed

- Default environment values in `server/src/config.js` updated for the current Ollama Cloud model set:
  - `ARCHITXT_DENOISE_LLM_MODEL`: `gpt-oss:120b-cloud`
  - `ARCHITXT_DENOISE_LLM_TIMEOUT_MS`: `1200000`
  - `ARCHITXT_DENOISE_LLM_TEMPERATURE`: `0.0`
  - `ARCHITXT_DIAGRAM_BATCH_SIZE`: `1`
  - `ARCHITXT_CONTEXTUAL_GRAPH_SYNC_DAEMON_ENABLED`: `true`
- UI: saved-runs dropdown widened to 360px and switched to native select for stable form behaviour.
- Retain run labels removed from saved-runs dropdown labels and API input for cleaner UX.
- Extraction reset now re-derives bank defaults (mission, mode, labels) instead of clearing them.

### Fixed

- Retain runs route correctly mounted and returns a plain array.
- Single retain run fetched correctly by unwrapping the `dbExec` wrapper.
- Default extraction mode resets to Bank on Reset and after Delete.
- Base UI select edge cases resolved by using `null` for unselected retain-run values.

## [0.4.0] - 2026-09-17

### Added

- Workspace: "+ New page" option when adding a section to a curated page, which creates the page, opens it, and applies the section in one flow.
- Workspace: Escape key dismisses the add-section-to-page target picker.
- Graph evidence is copied into diagram and table sections when added to a curated page.

### Changed

- Graph and diagram focus modals now open with fit-to-page enabled by default.
- Graph-generated Mermaid flowcharts no longer emit the deprecated `%%{init: {'layout': 'elk'}}%%` directive.

### Fixed

- Race condition when applying a copied section to a newly created curated page: the page tab is now opened immediately and the trail refreshed before applying content.

## [0.3.9] - 2026-09-??

### Added

- Hindsight sync: `Directives` as a fourth syncable object type with diff, push, pull, and side-by-side compare modal.
- Directives: architxt directives now require `dir_name` and keep `dir_ext_id` as an optional Hindsight-generated id only.
- Mental models: new `exact` tag match mode (sent as lowercase `exact` to the API).

### Changed

- Mental model `mm_tags_match_mode`, `mm_refresh_mode`, and `mm_ent_refresh_mode` values are now validated at application level instead of by SQLite CHECK constraints.
- Database migration (`ensureSchema`) recreates mental model tables without CHECK constraints and preserves junction rows (`mental_model_tags`, `mental_model_entities`).

### Fixed

- Hindsight directive push no longer sends `ext_id` when creating a new bank directive.
- Diff correctly lists architxt-only directives that have not yet been pushed (synthetic local key when `dir_ext_id` is null).

### Removed

- Stale broken pipeline harness files `server/test-pipeline.js` and `server/test-pipeline.mjs`.

## [0.2.0] - 2026-06-18

### Added

- Mental models: local-first template + derived-instance workflow with full-row-state per-entity config.
- Mental models: Hindsight sync (diff, push, pull, compare modal) for plain and derived rows.
- Hindsight sync: read-only entity label diff and push/pull between architxt entities/types and Hindsight bank config.
- Settings page with server configuration viewer and restart action.
- Configurable max file upload size via `ARCHITXT_MAX_FILE_SIZE` (env-driven, exposed in settings).
- Multi-select data table helpers and bulk-action patterns across documents, tags, and mental models.
- `?summary=true` mode on `/hindsight/diff` for lightweight divergence counts.
- ConfirmDialog component for destructive actions, replacing native `window.confirm()`.

### Changed

- Improved entity list and Hindsight diff performance with FTS5 batched usage counts.
- Settings/config routes now read values fail-fast from the config object without silent fallbacks.
- Document processing pipeline now uses background daemon polling instead of frontend poll loops.
- Stage runner signature alignment across pipeline stages.
- README: added divergent-branch recovery instructions for in-place updates.

### Fixed

- Fresh-install crash: `ensureSchema()` now applies base DDL before running additive FTS migration.
- Removed `|| 5000` fallback on database `timeout_ms`.
- Next.js dev proxy body-size limit raised to 100 MB to match backend upload limit.
- SQLite JSON boolean normalization for per-entity mental-model overrides.
- Various UI polish: table resizing, page header consistency, dialog layouts.

### Removed

- `POST /hindsight/operations/poll` route (daemon now handles polling).
- Frontend `pollOperations` loop and related API client method.

## [0.1.0] - 2026-06-10

### Added

- Root-level orchestration layer for single-command setup and run:
  - `package.json` with `setup`, `build`, `start`, `dev`, `lint` scripts.
  - `scripts/setup.js` — Node version check, dependency install, directory creation, `.env` copy, UI build.
  - `scripts/build.js` — UI production static export trigger.
  - `scripts/start.js` — Production runner (single backend process serves UI).
  - `scripts/dev.js` — Two-process dev mode with graceful cleanup.
- Database auto-creation on first boot:
  - `server/src/db/ensure-schema.js` — detects schema, applies DDL from `sql/architxt_db_schema_ddl.sql`.
  - `server/src/db/ensure-seed.js` — detects system seed data, applies from `sql/seed_data.sql`.
  - `server/src/db/connection.js` calls both on every boot.
- Seed data moved from JavaScript to SQL:
  - `server/sql/seed_data.sql` — idempotent `INSERT OR IGNORE` for 8 system metadata presets.
- UI static export for single-port production:
  - `ui/next.config.ts` — `output: 'export'`, `distDir: 'dist'`, unoptimized images.
  - `server/src/index.js` — Express serves `ui/dist/` with SPA fallback.
- Safe database reset:
  - `server/scripts/init-db.js` — non-destructive by default, `--force` for full wipe.
  - `server/package.json` — `db:init` and `db:reset` scripts.

### Changed

- Aligned Node engine requirement to `>=22.0.0` across root and server `package.json`.
- Removed legacy `server/src/seed/metadata.js` (functionality moved to SQL + `ensure-seed.js`).

### Fixed

- Metadata table CHECK constraint on `meta_generated_by` now includes `'system'` alongside `'user'` and `'import'`.

### Removed

- Legacy `backend/` directory (empty source files, superseded by `server/`).

## [Pre-0.1.0] — Prior Development

- Express backend with document processing pipeline.
- Next.js frontend with shadcn/ui components.
- SQLite database with WAL mode.
- Swagger/OpenAPI documentation.
- Hindsight integration for vector memory.
- Entity tag format v2-single.

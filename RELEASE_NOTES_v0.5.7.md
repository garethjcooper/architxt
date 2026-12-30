# Release Notes — architxt v0.5.7

**Release date:** 2026-12-30 · **Branch:** `feat/v057`

## Highlights

### Taxonomy & scopes: a structured type layer on tags

Tags now carry a meta layer. The `tags` table gains `tag_kind`, `tag_parent_id`, `tag_display_name`, `tag_description`, and `tag_source_type`. Seeded as system (read-only) tags:

| Base type | Children |
|---|---|
| `ARCHITXT-MODEL` (Model) | `ARCHITXT-COMPONENT-DESIGN`, `ARCHITXT-REPO`, `ARCHITXT-TRACE` |
| `ARCHITXT-REFERENCE` (Reference) | `ARCHITXT-DOMAINS`, `ARCHITXT-ADRS`, `ARCHITXT-BUSINESS-CAPABILITIES`, `ARCHITXT-SYSTEM-DOCUMENTATION` |
| `ARCHITXT-CHANGE` (Change) | `ARCHITXT-REQUIREMENTS`, `ARCHITXT-MSD-SAD`, `ARCHITXT-DSD`, `ARCHITXT-HLD` |

- The **Tags page** has three tabs: **Tags**, **Taxonomy** (tree grouped by base type; user-defined children allowed under a base type; freeze/unfreeze panes), **Scopes** (`ARCHITXT-SCOPE-*`, user-defined, CHANGE-only).
- `ARCHITXT-` and `ARCHITXT-SCOPE-` prefixes are reserved — plain-tag create/rename to those names is rejected (`400`). Taxonomy parents are locked at creation (`PUT /tags/:id` rejects `parent_id`); root/child tags are mutually exclusive on any single document or model.
- New endpoints: `GET /tags/taxonomy`, `POST /tags/taxonomy/:parentId/children`, `GET /tags/scopes`, `POST /tags/scopes`.
- The **Documents page** replaces the Type column with **Taxonomy** and **Scope** columns (plain **Tags** column keeps only plain tags). The upload modal selects taxonomy child + scopes + plain tags in separate columns — the type dropdown is gone; the document's source type derives from the taxonomy child (`tag_source_type`). Multi-repository upload is supported from the documents dialog.
- **Server-side guards**: a document may carry only one taxonomy root and children from that root (`400 TAXONOMY_CONFLICT` on all write paths). Mental models carry taxonomy children only — root tags are rejected on all write paths and pruned at boot. Legacy documents are backfilled with root + child at boot.
- **System scopes are gone** (`ARCHITXT-SCOPE-GLOBAL`/`DEFAULT` and per-root system scopes removed): scopes exist only as user-defined tags on CHANGE documents. The Scopes action requires a CHANGE selection and at least one remaining scope.

### Change log, undo & MCP change feedback

- Append-only `change_log` at the CRUD layer with a REST read API, ALS actor context, and undo (`POST /changes/:id/undo` + `undo_change`/`list_changes` MCP tools); the mcp-trace page has a change-log panel with before/after diff and undo.
- Global MCP monitor: top-bar activity pill (5-minute activity window, 3s poll) and **change-glow** (added=green, updated=orange, removed=red, static) on views tabs, entities page + detection modal, documents, contexts, and workspace session/page selectors. `externalOnly` mode glows only external (MCP) changes — own UI saves never glow. Toasts are labelled added/updated/removed via a change_log join.

### MCP manage surface & entity relations

- Manage-surface CRUD for entities, entity types, edge types, and contexts; `set_document_context`, `save_entities` batch, `save_curated_page_from_view`, and the LLM-driven `entity_candidates` discovery tool (type catalog, type relations, concrete parent/root options, alias_of suggestions).
- Instance-level `entity_relations` and type-level `entity_type_relations` tables replace the old scoped `related_*` columns. Parent-scoped entity name uniqueness and resolution (`related_entity_id` resolves by id, name, or alias); relations editor in the entity-type details modal; MCP tools for both relation levels.
- The 2,470-line MCP `server.js` was split into per-domain tool modules, and the 2,724-line UI `api client.ts` into per-domain modules. `list_documents` rows are translated via `toApiDocument` — no `doc_*` fields leak over MCP. Optional bearer auth via `ARCHITXT_API_KEY` with `mtc_session` correlation.

### Entity refactoring

- UI dialog (preview / remove / replace / scan) with a typed impact table — doc/model/relation rows, an Entities column showing which selected entity hit each row, All/Docs/Models/Relations filter chips, per-document apply report — and a result panel with per-entity tag counts. MCP tools `entity_refactor_preview/remove/replace` plus `entity_tag_scan` for validating changes. Replace harvests source names/aliases into target aliases; balanced `[route-param]` brackets inside `[[...]]` tags are now valid.

### Views

- Cmd/Ctrl+S save shortcut, manual Save in the tab row, dirty dot on tabs with discard-confirm on close; edge merge mode persisted in the view layout; mount-time dirty-marks suppressed.
- Four-sided per-node handle fans with closest-handle snap; parallel edges spread across the fan; group nodes with collapse and persisted bounding boxes; parents-before-children invariant enforced in node streams; stale nodes excluded from the entity palette.

### Documents & repository analysis

- User/system context split: the API returns the raw user context row (`system_context` keeps the system half); dedicated System Context column in the documents datalist + view modal; uploads send `source_type=repository` for repo URIs.
- **architxt-repo replaces gitdiagram-serve** (compose build ref pinned to `#v0.2.3`): blocks-first surface rendered per repository document, optional per-document `universeDepth` override, and repo provenance (remoteUri, head, commitDate, authors) forwarded from the analyze response.

### Mental models

- **Default `tags_match_mode` is now `any_strict`** for new mental models and seed templates (was `all_strict`). No data migration — existing rows keep their stored mode.
- **Derived contextual specs inherit template tags**: node/edge instances carry the template's tags when pushed to Hindsight and compared in the diff (previously tagless).
- Models table and details dialog split Taxonomy / Scope / Tags into separate columns/sections; scope-builder cascade now forces the full transitive tree (ancestors on, descendants off); Template column renamed **TYPE** with PLAIN/CONTEXTUAL/DERIVED pills.

### UI polish

- Datalist compaction: header show-all/compact toggles removed (pill modes pinned per column); count-pill mode for multi-pill columns, tick mode for single-pill columns; standard taxonomy root colors for pills everywhere (scope purple + model/change/reference palette, extensible), translucent see-through pills; pinned Tag ID (`w-16`) / Name (`w-48`) across tag tables.

## Compose & versioning

- Version bumped to **0.5.7** across root/server/ui/docs `package.json`, workspace deps (`@architxt/aql`, `@architxt/entity-matcher` → `^0.5.7`), the `architxt:0.5.7` compose tag, and `ui/public/version.json`. Other compose pins: hindsight `:latest`, gotenberg `8`; the repository-analysis sidecar is built from `architxt-repo` at `#v0.2.3` (gitdiagram-serve removed).

## Verification

- UI: `npx tsc --noEmit` clean; `npm run build` green.
- Server: `npx eslint src/` 0 errors (7 pre-existing warnings). Individual suites on a fresh db: entity-refactor 19/19, taxonomy-guard 10/10, change-log 16/16, views-sync-stable 4/4.
- Docs: docusaurus production build succeeds (llms.txt 88 lines / llms-full.txt 6689 lines).
- Branch state at release: clean tree, HEAD pushed to origin/feat/v057 (86560a2a8).

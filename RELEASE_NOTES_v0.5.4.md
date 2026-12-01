# Release Notes — architxt v0.5.4

**Release date:** 2026-11-30 · **Branch:** `feat/v054`

## Highlights

### MCP server (`/mcp` query + `/mcp/manage`)

architxt now ships a first-class **MCP server** (TypeScript SDK v2, 2026-07-28 spec), hard-split into a stateless query endpoint (`/mcp`) and a manage endpoint (`/mcp/manage`):

- **Discovery:** `list_servers`, `list_banks`, `list_documents`, `health`.
- **Local graph tools:** `search_entities` (OR-token matching across id/labels/name/aliases, zero-hit falls back to the entity-type catalog), `get_entity_graph` (with `detail=skeleton`), `find_paths` (canonical edge ids), `list_edge_types`, `list_entity_types`, `search_edges` (keyword search across edge labels/types/endpoints).
- **Synthesis/artifacts:** `list_context_artifacts` (entity-scoped, incl. edge syntheses and Hindsight-only syntheses via provenance), `get_context_artifact` (format/detail modes incl. provenance stripping), `list_synthesis_templates`.
- **Bank query:** `ask` (single tool, two depths — shallow recall / deep reflect; synchronous mode kept on reflect, query async-only), plus `recall` with Hindsight knobs exposed. AQL framed as architxt's query language via an `aql://grammar` resource; an `architxt://envelope` resource describes the unified output shape.
- **Session & artifact management:** `list_sessions`, `create_session`, `update_session`, `delete_session` (confirm-gated), `save_view` (endpoint-addressed edges, `edges:"all"` induced-subgraph mode, auto-attach of canonical skeleton edges, O(E)), `save_curated_page` (transactional), `add_curated_section` / `delete_curated_section`, `update_view`, `arrange_view`, `delete_view` (confirm-gated).
- **Evidence tools:** `get_memory`, `get_chunk`, `resolve_memory_evidence` (batch, capped, bank-less scope allowed for chunks).
- **Async operations:** long calls fire-and-track — `ask`/`reflect` return an `operation_id` immediately; `get_operation`/`list_operations` poll until settled.
- **Server-level instructions + cost-token ladder** steer agents through the exploration ladder (entities → graph → artifacts → ask) with strongest anti-escalation wording; tool descriptions carry when-to-use guidance and the answer contract (cite model ext_id / evidence memory ids per claim).
- **MCP scope defaults:** `svr_mcp_default` / `svr_mcp_default_bank` columns + UI controls on the Servers page.

### Monitoring page

New `/monitoring` UI: service health, daemons, queues, and a **live MCP trace** (every JSON-RPC call logged with method, tool, status, duration, params, capped result preview) — newest-first, expandable rows, scrollable, theme-token styled, with a Clear trace button (`DELETE /api/v1/mcp/trace`).

### Mental models: budget & fact types

- `budget` (`low`/`mid`/`high`, default `mid`) and `fact_types` (`world`/`experience`/`observation`, default `["observation"]`) on mental models end-to-end: DB columns, CRUD/REST, Hindsight push/pull (sent inside `trigger`; empty fact-type selection stored as `null` = all types, since Hindsight rejects `[]`), divergence detection, compare modal diff rows, and sync-UI badges. Existing system templates backfilled; seeded templates default to delta refresh.

### Views: MCP assist toggle & view groups

- **MCP assist toggle** on the Views page: when ON, auto-save is suspended and edits stashed locally (Save button next to pencil, accent when dirty) with a 5s view re-fetch to pick up MCP changes; OFF discards the stash.
- **View groups** with a default `Views WIP` group: group selector + add/edit/delete in the toolbar, flat group-filtered list, created date in the dropdown, descriptions on groups and views (over MCP and REST).

### Workspace & Hindsight sync polish

- Session descriptions on add/edit modals and curated page edit; active-session state synced on description change; **workspace chat removed end-to-end**.
- Directives nav item restored under Hindsight Sync; Discovery model type is opt-in (unchecked by default) when enabling a graph bank.
- Compose/env default host-repo path generalized (`/srv/architxt-host-repos`); seed refresh-mode delta default; research_steps migrations made idempotent (fresh-DB cascade fix).

### UI polish

- Collapsible left-nav groups (Documents rolls up Entities/Tags/Contexts/Metadata/Trace Profiles; Bank Settings and Servers under Hindsight Sync; Template Roles under Mental Models), icon-only links when collapsed, scrollable nav.
- Compact headers across pages; Settings section cards use icon-only pencil edit buttons; Servers page search box; Monitoring poll toggle uses a Switch.
- Renamed "Context Patches" to "Context Graph".

### Compose

- Hindsight image bumped to `ghcr.io/vectorize-io/hindsight:1.3.0` (tag now published on ghcr.io).

## Verification

- Server: 857/857 tests pass (141 suites), eslint 0 errors
- UI: `tsc --noEmit` clean, production build succeeds
- Docs: production build succeeds, llms.txt regenerated
- Compose: `docker compose --profile hindsight config` valid

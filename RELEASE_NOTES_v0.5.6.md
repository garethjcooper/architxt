# Release Notes — architxt v0.5.6

**Release date:** 2026-12-12 · **Branch:** `feat/v056`

## Highlights

### Context Graph: Patches tab replaces Candidates + template roles

The legacy **template roles** system is gone — the `template_roles` table, the `/template-roles` route, and the `mm_template_role` column are removed (idempotently migrated). Everywhere now keys off the template's **External ID** (`ext_id`) and **Derivation Scope**: model refs, MCP tools, research discovery, and the contextual-graph read paths. UI labels changed "Template Role" → "Model".

The Context Graph page lost its **Candidates** tab and gained a **Patches** tab: a single collapsible list grouped into **Nodes** and **Edges** by derivation scope, one row per template (name + description + ext_id + checkbox). The checked set is the bank's deploy scope (`restriction.deploy.allowed_models`) and drives both the deploy stage and the remove-disallowed cleanup. Legacy `allowed_model_types` role slugs are translated to system template ext_ids automatically, so existing bank configs keep working. Bank pencil/trash actions moved to the right end of the selector row, and import/deploy restriction limits (Top K nodes, min edge weight, include patterns, max models per run) live in the per-bank settings dialog.

### Mental models: derivation scope is now first-class

Mental-model templates declare a **Derivation Scope** — **Node** or **Edge** (`none` for plain models) — set at creation and **immutable afterwards** (updating it returns `409 SCOPE_IMMUTABLE`). The Discovery/seed scope and its `sys_discovery_context` template are removed.

- **Node-scope** templates accept entity attachments via the **Entities** button; attachments only narrow expansion, they don't make instances editable.
- **Edge-scope** templates accept exact **(from, to) edge-entity pairs** through a pair manager (`GET/POST /mentalmodels/:id/edge-entities`, `/add`, `/remove`), rendered as `type:id → type:id` pills in the models table. Backed by the new `mental_model_edge_entities` junction table.

The Hindsight mental-model diff now derives contextual candidates from the **template row** (via the graph ref's `model_ext_id` + scope), not from attachment rows — attachment rows only filter expansion. Bank models with no local template row correctly show in **Only in Hindsight**.

### Views: tabbed detail panel

Selecting entities or edges opens one **pinnable tab per item**, with a sub-tab per envelope section (narrative / table / diagram / graph). Mixed node+edge selections open one tab per item; clicking a new item replaces only same-kind unpinned tabs, so you can keep several items open side by side.

### MCP server: 37 query tools

- New **`list_entities`** — paged graph-node enumeration with `entity_type` / `query` filters.
- **`find_paths`** gains `mode=longest` (widest dependency chain, up to `max_depth`, longest-first) and `direction=any` (traverse against the arrow).
- New **`common_links`** (shared neighborhood of two entities, adjacency-set intersection) and **`graph_stats`** (per-entity degree triage).
- `list_context_artifacts` gained a `models=` convergence and now always runs the bank mental-model search (Hindsight 1.3.2 REST + MCP).
- `search_content` is reframed as a keyword/topic Ladder-1 parallel path; new **`ask_initial`** is the ladder-1 raw-memory probe for natural-language questions.

### Hindsight sync: two-tier push, stricter diff

- **Tags-only divergence** now issues a single modify-only `PATCH /documents/{id}` — no retain, no re-extraction. Any other divergence does a full retain.
- Metadata diff is strict key-set comparison, order-insensitive, with ISO timestamps compared by instant; one-sided keys count as divergence. The `architxt-tags` system metadata preset was removed (migration guarded on legacy schemas).
- Contextual edge-model output is validated against its scoped pair — out-of-pair rows are reported, not silently applied.

## Compose & versioning

- Version bumped to **0.5.6** across root/server/ui/docs `package.json`, workspace deps (`@architxt/aql` = `@architxt/entity-matcher` → `^0.5.6`), the `architxt:0.5.6` compose tag, and `ui/public/version.json`. Other compose pins unchanged (hindsight `:latest`, gitdiagram-serve `0.2.0`, gotenberg `8`).

## Verification

- Server: 893/893 tests pass (151 suites), eslint 0 errors / 1 pre-existing warning
- UI: `tsc --noEmit` clean, production build succeeds
- Docs: docusaurus production build succeeds (llms.txt 88 lines / llms-full.txt 6473 lines)
- Branch state at release: clean tree, HEAD == origin/feat/v056

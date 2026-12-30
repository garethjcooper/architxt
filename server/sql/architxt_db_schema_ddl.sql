-- architxt Database Schema 
-- All field names use table-specific prefixes to prevent collisions

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE bank_settings (
  bs_id INTEGER PRIMARY KEY CHECK (bs_id = 1),
  retain_mission TEXT NOT NULL DEFAULT '',
  observations_mission TEXT NOT NULL DEFAULT '',
  reflect_mission TEXT NOT NULL DEFAULT '',
  disposition TEXT NOT NULL DEFAULT '{"empathy":1,"literalism":4,"skepticism":1}',
  retain_extraction_mode TEXT NOT NULL DEFAULT 'verbose',
  retain_chunk_size INTEGER NOT NULL DEFAULT 2000 CHECK (retain_chunk_size > 0),
  entities_allow_free_form INTEGER NOT NULL DEFAULT 0 CHECK (entities_allow_free_form IN (0, 1)),
  default_observation_scopes TEXT NOT NULL DEFAULT 'combined' CHECK (default_observation_scopes IN ('per_tag', 'combined', 'all_combinations', 'shared')),
  bs_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  bs_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

INSERT INTO bank_settings (bs_id, retain_mission, observations_mission, reflect_mission, disposition, retain_extraction_mode, retain_chunk_size, entities_allow_free_form) VALUES (1, '', '', '', '{"empathy":1,"literalism":4,"skepticism":1}', 'verbose', 2000, 0);

-- ============================================================================
-- CORE TABLES
-- ============================================================================

CREATE TABLE documents (
  doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_ext_id TEXT UNIQUE,
  ctxt_id INTEGER,
  doc_system_ctxt_id INTEGER,
  doc_status TEXT,
  doc_source_type TEXT DEFAULT 'document' CHECK(doc_source_type IN ('document', 'trace', 'repository')),
  doc_content TEXT,
  doc_content_hash TEXT,
  doc_content_blocks JSON,
  doc_source_path TEXT,
  doc_filename TEXT,
  doc_full_path TEXT,
  doc_authors JSON,
  doc_processing_history JSON,
  doc_processing_progress JSON,
  doc_generated_by TEXT CHECK(doc_generated_by IN ('user', 'import')),
  doc_processing_options JSON,
  doc_timestamp TEXT,
  doc_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  doc_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (ctxt_id) REFERENCES contexts(ctxt_id) ON DELETE CASCADE,
  FOREIGN KEY (doc_system_ctxt_id) REFERENCES contexts(ctxt_id) ON DELETE SET NULL
);

CREATE TABLE contexts (
  ctxt_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ctxt_desc TEXT ,
  ctxt_generated_by TEXT CHECK(ctxt_generated_by IN ('user', 'import', 'system')),
  ctxt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  ctxt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE tags (
  tag_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag_name TEXT UNIQUE,
  tag_generated_by TEXT CHECK(tag_generated_by IN ('user', 'import', 'system')),
  tag_display_name TEXT,
  tag_description TEXT,
  tag_kind TEXT,
  tag_parent_id INTEGER REFERENCES tags(tag_id) ON DELETE SET NULL,
  tag_source_type TEXT,
  tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE metadata (
  meta_id INTEGER PRIMARY KEY AUTOINCREMENT,
  meta_key TEXT NOT NULL,
  meta_value TEXT,
  meta_generated_by TEXT CHECK(meta_generated_by IN ('user', 'import', 'system')),
  meta_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  meta_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  UNIQUE(meta_key, meta_value)
);

-- ============================================================================
-- JUNCTION TABLES
-- ============================================================================

CREATE TABLE document_tags (
  tag_id INTEGER NOT NULL,
  doc_id INTEGER NOT NULL,
  doc_tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  doc_tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (tag_id, doc_id),
  FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE,
  FOREIGN KEY (doc_id) REFERENCES documents(doc_id) ON DELETE CASCADE
);

CREATE TABLE document_metadata (
  meta_id INTEGER NOT NULL,
  doc_id INTEGER NOT NULL,
  doc_meta_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  doc_meta_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (meta_id, doc_id),
  FOREIGN KEY (meta_id) REFERENCES metadata(meta_id) ON DELETE CASCADE,
  FOREIGN KEY (doc_id) REFERENCES documents(doc_id) ON DELETE CASCADE
);

-- ============================================================================
-- DOCUMENT RETAIN RUNS — persisted dry-run extraction outputs for A/B/C comparison
-- ============================================================================

CREATE TABLE document_retain_runs (
  drr_id INTEGER PRIMARY KEY AUTOINCREMENT,
  drr_doc_id INTEGER NOT NULL,
  drr_run_label TEXT,
  drr_server_id INTEGER,
  drr_bank_id TEXT,
  drr_context TEXT,
  drr_retain_mission TEXT,
  drr_extraction_mode TEXT,
  drr_timestamp TEXT,
  drr_entity_label_source TEXT,
  drr_entities_allow_free_form INTEGER DEFAULT 0,
  drr_content_snapshot TEXT,
  drr_content_hash TEXT,
  drr_facts_json JSON NOT NULL,
  drr_usage_json JSON,
  drr_model TEXT,
  drr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  drr_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (drr_doc_id) REFERENCES documents(doc_id) ON DELETE CASCADE,
  FOREIGN KEY (drr_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
);

CREATE INDEX idx_document_retain_runs_doc_id ON document_retain_runs(drr_doc_id);
CREATE INDEX idx_document_retain_runs_created_at ON document_retain_runs(drr_doc_id, drr_created_at DESC);

-- ============================================================================
-- SERVER/MEMORYBANK TABLES
-- ============================================================================

CREATE TABLE servers (
  svr_id INTEGER PRIMARY KEY AUTOINCREMENT,
  svr_base_url TEXT NOT NULL,
  svr_name TEXT,
  svr_api_key TEXT,
  svr_api_version TEXT,
  svr_contextual_graph_banks JSON,
  svr_mcp_default INTEGER DEFAULT 0 NOT NULL,
  svr_mcp_default_bank TEXT,
  svr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  svr_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- ============================================================================
-- PENDING OPERATIONS TABLE (async Hindsight operation tracking)
-- ============================================================================

CREATE TABLE pending_operations (
  pop_id INTEGER PRIMARY KEY AUTOINCREMENT,
  pop_operation_id TEXT NOT NULL,
  pop_server_id INTEGER NOT NULL,
  pop_bank_id TEXT NOT NULL,
  pop_doc_id INTEGER,
  pop_rs_id INTEGER,
  pop_rstep_id INTEGER,
  pop_ext_id TEXT,
  pop_action TEXT NOT NULL DEFAULT 'push',
  pop_status TEXT NOT NULL DEFAULT 'pending',
  pop_error_message TEXT,
  pop_result JSON,
  pop_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  pop_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (pop_doc_id) REFERENCES documents(doc_id) ON DELETE CASCADE,
  FOREIGN KEY (pop_rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE,
  FOREIGN KEY (pop_rstep_id) REFERENCES research_steps(rstep_id) ON DELETE CASCADE
);

CREATE INDEX idx_pending_ops_server_bank ON pending_operations(pop_server_id, pop_bank_id);
CREATE INDEX idx_pending_ops_status ON pending_operations(pop_status);
CREATE INDEX idx_pending_ops_ext_id ON pending_operations(pop_ext_id);
CREATE INDEX idx_pending_ops_doc_id ON pending_operations(pop_doc_id);
CREATE INDEX idx_pending_ops_research_session ON pending_operations(pop_rs_id);
CREATE INDEX idx_pending_ops_research_step ON pending_operations(pop_rstep_id);

-- ============================================================================
-- CONTEXTUAL GRAPH — property-graph working view for Hindsight skeleton
-- enrichment. SQLite-first: labels and properties stored as JSON text.
-- ============================================================================

CREATE TABLE contextual_graph_nodes (
  cgn_id TEXT NOT NULL,
  cgn_server_id INTEGER NOT NULL,
  cgn_bank_id TEXT NOT NULL,
  cgn_labels TEXT NOT NULL,
  cgn_properties TEXT NOT NULL,
  cgn_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  cgn_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (cgn_server_id, cgn_bank_id, cgn_id),
  FOREIGN KEY (cgn_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
);

CREATE TABLE contextual_graph_edges (
  cge_id TEXT NOT NULL,
  cge_server_id INTEGER NOT NULL,
  cge_bank_id TEXT NOT NULL,
  cge_source_id TEXT NOT NULL,
  cge_target_id TEXT NOT NULL,
  cge_type TEXT,
  cge_properties TEXT NOT NULL,
  cge_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  cge_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (cge_server_id, cge_bank_id, cge_id),
  FOREIGN KEY (cge_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
);

CREATE INDEX idx_cge_server_bank_source_target
  ON contextual_graph_edges(cge_server_id, cge_bank_id, cge_source_id, cge_target_id);
CREATE INDEX idx_cge_source ON contextual_graph_edges(cge_source_id);
CREATE INDEX idx_cge_target ON contextual_graph_edges(cge_target_id);

-- ============================================================================
-- CONTEXTUAL GRAPH SYNC JOBS — tracked, cancellable background graph sync
-- ============================================================================

CREATE TABLE contextual_graph_jobs (
  cgj_id TEXT PRIMARY KEY,
  cgj_server_id INTEGER NOT NULL,
  cgj_bank_id TEXT NOT NULL,
  cgj_status TEXT NOT NULL DEFAULT 'pending' CHECK (cgj_status IN ('pending','running','completed','failed','cancelled')),
  cgj_stages JSON NOT NULL DEFAULT '[]',
  cgj_logs JSON NOT NULL DEFAULT '[]',
  cgj_options JSON,
  cgj_stats JSON,
  cgj_error_message TEXT,
  cgj_error_code TEXT,
  cgj_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  cgj_started_at TIMESTAMP,
  cgj_finished_at TIMESTAMP,
  cgj_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (cgj_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
);

CREATE INDEX idx_contextual_graph_jobs_server_bank ON contextual_graph_jobs(cgj_server_id, cgj_bank_id);
CREATE INDEX idx_contextual_graph_jobs_status ON contextual_graph_jobs(cgj_status);

CREATE TABLE contextual_graph_job_logs (
  cgjl_id INTEGER PRIMARY KEY AUTOINCREMENT,
  cgj_id TEXT NOT NULL,
  cgjl_stage TEXT,
  cgjl_level TEXT NOT NULL CHECK (cgjl_level IN ('info','warn','error')),
  cgjl_message TEXT NOT NULL,
  cgjl_details JSON,
  cgjl_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (cgj_id) REFERENCES contextual_graph_jobs(cgj_id) ON DELETE CASCADE
);

CREATE INDEX idx_contextual_graph_job_logs_job ON contextual_graph_job_logs(cgj_id);

-- ============================================================================
-- ENTITY TYPES — classification groups (e.g. Application Component, Service)
-- ============================================================================

CREATE TABLE entity_types (
  et_id INTEGER PRIMARY KEY AUTOINCREMENT,
  et_type_name TEXT NOT NULL UNIQUE,
  et_description TEXT,
  et_id_label TEXT,
  et_name_label TEXT,
  et_case_match TEXT DEFAULT 'insensitive' CHECK (et_case_match IN ('insensitive', 'sensitive')),
  et_word_boundary_match TEXT DEFAULT 'boundaries' CHECK (et_word_boundary_match IN ('boundaries', 'no-boundaries')),
  et_uses_entity_id_pattern INTEGER DEFAULT 0 CHECK (et_uses_entity_id_pattern IN (0, 1)),
  et_id_format_prefix TEXT,
  et_min_id_digits INTEGER DEFAULT 3 CHECK(et_min_id_digits BETWEEN 1 AND 10),
  et_id_separator TEXT,
  et_c4_element TEXT,
  et_archimate_element TEXT,
  et_likec4_shape TEXT,
  et_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  et_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- ============================================================================
-- ENTITIES — rows grouped by type, each with id + name + aliases[]
-- ============================================================================

CREATE TABLE entities (
  ent_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ent_type_id INTEGER NOT NULL REFERENCES entity_types(et_id) ON DELETE RESTRICT,
  ent_entity_id TEXT NOT NULL UNIQUE,
  ent_name TEXT NOT NULL,
    ent_description TEXT,
  ent_aliases JSON,           -- array of strings
  ent_case_match TEXT DEFAULT 'insensitive' CHECK (ent_case_match IN ('insensitive', 'sensitive')),
  ent_word_boundary_match TEXT DEFAULT 'boundaries' CHECK (ent_word_boundary_match IN ('boundaries', 'no-boundaries')),
  ent_generated_by TEXT CHECK(ent_generated_by IN ('user', 'import')),
  ent_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  ent_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- ============================================================================
-- EDGE TYPES — first-class relationship types for the contextual graph
-- ============================================================================

CREATE TABLE edge_types (
  edt_id INTEGER PRIMARY KEY AUTOINCREMENT,
  edt_type_name TEXT NOT NULL UNIQUE,
  edt_description TEXT NOT NULL,
  edt_c4_description TEXT,
  edt_archimate_relationship TEXT,
  edt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  edt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- ============================================================================
-- ENTITY TYPE RELATIONS — declarative typed relationships between entity
-- types (e.g. a-sys -[exposes]-> a-int). Replaces the old single
-- et_related_type_id / et_related_edge_type_id column pair. Free-text
-- cardinality, no CHECK constraints, so the vocabulary can evolve.
-- ============================================================================

CREATE TABLE entity_type_relations (
  etr_id INTEGER PRIMARY KEY AUTOINCREMENT,
  etr_from_type_id INTEGER NOT NULL REFERENCES entity_types(et_id) ON DELETE CASCADE,
  etr_to_type_id INTEGER NOT NULL REFERENCES entity_types(et_id) ON DELETE CASCADE,
  etr_edge_type_id INTEGER NOT NULL REFERENCES edge_types(edt_id) ON DELETE CASCADE,
  etr_cardinality TEXT NOT NULL DEFAULT 'many',
  etr_required INTEGER NOT NULL DEFAULT 0,
  etr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  UNIQUE (etr_from_type_id, etr_to_type_id, etr_edge_type_id)
);

-- ============================================================================
-- ENTITY RELATIONS — instance-level links between two entities (e.g.
-- SYS-001 -[exposes]-> INT-003). Each row must be backed by a matching
-- entity_type_relations declaration (enforced in CRUD, not by FK). Separate
-- from contextual_graph_edges, which are owned by the Hindsight-built graph.
-- ============================================================================

CREATE TABLE entity_relations (
  erel_id INTEGER PRIMARY KEY AUTOINCREMENT,
  erel_from_ent_id INTEGER NOT NULL REFERENCES entities(ent_id) ON DELETE CASCADE,
  erel_to_ent_id INTEGER NOT NULL REFERENCES entities(ent_id) ON DELETE CASCADE,
  erel_edge_type_id INTEGER NOT NULL REFERENCES edge_types(edt_id) ON DELETE CASCADE,
  erel_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  UNIQUE (erel_from_ent_id, erel_to_ent_id, erel_edge_type_id)
);

-- ============================================================================
-- TRACE PROFILES — parser configuration for trace-document import
-- ============================================================================

CREATE TABLE trace_profiles (
  tfp_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tfp_name TEXT NOT NULL UNIQUE,
  tfp_description TEXT,
  tfp_config JSON NOT NULL,
  tfp_versions JSON,
  tfp_used_version_id INTEGER,
  tfp_config_updated_at TIMESTAMP,
  tfp_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  tfp_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- ============================================================================
-- INDEXES
-- ============================================================================

CREATE INDEX idx_entities_type ON entities(ent_type_id);

-- ============================================================================
-- FULL-TEXT SEARCH (FTS5)
-- ============================================================================

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
  doc_content,
  content='documents',
  content_rowid='doc_id',
  tokenize="unicode61 tokenchars '-_:'"
);

-- ============================================================================
-- MENTAL MODELS — mental model local storage/configuration
-- ============================================================================

CREATE TABLE mental_models (
  mm_id INTEGER PRIMARY KEY AUTOINCREMENT,
  mm_ext_id TEXT NOT NULL UNIQUE,
  mm_name TEXT,
  mm_source_query TEXT,
  mm_refresh_after_consolidation TEXT DEFAULT 'false',
  mm_refresh_mode TEXT DEFAULT 'full',
  mm_exclude_all_mental_models TEXT DEFAULT 'false',
  mm_exclude_mental_model_list TEXT,
  mm_tags_match_mode TEXT DEFAULT 'any_strict',
  mm_is_template TEXT DEFAULT 'false',
  mm_derivation_scope TEXT DEFAULT 'none' CHECK (mm_derivation_scope IN ('node', 'edge', 'none')),
  mm_max_tokens INTEGER DEFAULT 2048,
  mm_budget TEXT DEFAULT 'mid' CHECK (mm_budget IN ('low', 'mid', 'high')),
  mm_fact_types TEXT,
  mm_viewp_description TEXT,
  mm_viewp_meta JSON,
  mm_dimension TEXT,
  mm_returns TEXT DEFAULT 'narrative',
  mm_concatenation TEXT DEFAULT 'compile' CHECK (mm_concatenation IN ('merge', 'compile')),
  mm_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  mm_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE mental_model_tags (
  tag_id INTEGER NOT NULL,
  mm_id INTEGER NOT NULL,
  mm_tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  mm_tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (tag_id, mm_id),
  FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE,
  FOREIGN KEY (mm_id) REFERENCES mental_models(mm_id) ON DELETE CASCADE
);

CREATE TABLE mental_model_entities (
  ent_id INTEGER NOT NULL,
  mm_id INTEGER NOT NULL,
  mm_ent_refresh_mode TEXT,
  mm_ent_refresh_after_consolidation TEXT,
  mm_ent_exclude_all_mental_models TEXT,
  mm_ent_max_tokens INTEGER DEFAULT 2048,
  mm_ent_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  mm_ent_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (ent_id, mm_id),
  FOREIGN KEY (ent_id) REFERENCES entities(ent_id) ON DELETE CASCADE,
  FOREIGN KEY (mm_id) REFERENCES mental_models(mm_id) ON DELETE CASCADE
);

-- Exact (from, to) entity pairs that filter edge-scope template expansion.
-- No rows = the template expands to all graph edges; rows = only these pairs.
CREATE TABLE mental_model_edge_entities (
  mm_id INTEGER NOT NULL,
  from_ent_id INTEGER NOT NULL,
  to_ent_id INTEGER NOT NULL,
  mm_ee_refresh_mode TEXT,
  mm_ee_refresh_after_consolidation TEXT,
  mm_ee_exclude_all_mental_models TEXT,
  mm_ee_max_tokens INTEGER DEFAULT 2048,
  mm_ee_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  mm_ee_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (mm_id, from_ent_id, to_ent_id),
  FOREIGN KEY (from_ent_id) REFERENCES entities(ent_id) ON DELETE CASCADE,
  FOREIGN KEY (to_ent_id) REFERENCES entities(ent_id) ON DELETE CASCADE,
  FOREIGN KEY (mm_id) REFERENCES mental_models(mm_id) ON DELETE CASCADE
);


-- ============================================================================
-- ARCHITXT MASTER BANK SETTINGS (seed default for single-row bank_settings)
-- ============================================================================

INSERT OR IGNORE INTO bank_settings (bs_id, retain_mission, observations_mission, reflect_mission, disposition, retain_extraction_mode, retain_chunk_size) VALUES (1, '', '', '', '{"empathy":1,"literalism":4,"skepticism":1}', 'verbose', 2000);

-- ============================================================================
-- PROMPT TEMPLATES — reusable prompt compositions for graph/narrative output
-- ============================================================================

CREATE TABLE prompt_templates (
  pt_name TEXT PRIMARY KEY,
  pt_mode TEXT NOT NULL,
  pt_description TEXT,
  pt_body TEXT NOT NULL,
  pt_fragments JSON NOT NULL,
  pt_variables JSON NOT NULL,
  pt_examples_heuristic TEXT,
  pt_is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (pt_is_builtin IN (0, 1)),
  pt_version TEXT,
  pt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  pt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE directives (
  dir_id INTEGER PRIMARY KEY AUTOINCREMENT,
  dir_ext_id TEXT UNIQUE,
  dir_name TEXT,
  dir_statement TEXT,
  dir_is_active TEXT CHECK (dir_is_active IN ('true', 'false')),
  dir_priority INTEGER DEFAULT 0,
  dir_generated_by TEXT CHECK(dir_generated_by IN ('user', 'import')),
  dir_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  dir_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE directive_tags (
  tag_id INTEGER NOT NULL,
  dir_id INTEGER NOT NULL,
  dir_tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  dir_tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (tag_id, dir_id),
  FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE,
  FOREIGN KEY (dir_id) REFERENCES directives(dir_id) ON DELETE CASCADE
);

-- ============================================================================
-- RESEARCH DISCOVERY — query/refine sessions, steps, and artifact snapshots
-- ============================================================================

CREATE TABLE research_sessions (
  rs_id INTEGER PRIMARY KEY AUTOINCREMENT,
  rs_title TEXT NOT NULL,
  rs_description TEXT,
  rs_server_id INTEGER,
  rs_bank_id TEXT NOT NULL,
  rs_viewpoint_ids JSON NOT NULL,
  rs_scope_entity_ids JSON,
  rs_status TEXT NOT NULL DEFAULT 'active',
  rs_current_step_id INTEGER,
  rs_agent_context JSON,
  rs_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  rs_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (rs_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE,
  FOREIGN KEY (rs_current_step_id) REFERENCES research_steps(rstep_id) ON DELETE CASCADE
);

CREATE TABLE research_session_tags (
  tag_id INTEGER NOT NULL,
  rs_id INTEGER NOT NULL,
  rs_tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  rs_tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (tag_id, rs_id),
  FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE,
  FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE
);

CREATE TABLE agent_chat_threads (
  act_id INTEGER PRIMARY KEY AUTOINCREMENT,
  rs_id INTEGER NOT NULL,
  act_title TEXT NOT NULL,
  act_is_aql INTEGER NOT NULL DEFAULT 0 CHECK (act_is_aql IN (0, 1)),
  act_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  act_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE
);

CREATE INDEX idx_agent_chat_threads_session ON agent_chat_threads(rs_id, act_updated_at DESC);

CREATE TABLE agent_chat_messages (
  acm_id INTEGER PRIMARY KEY AUTOINCREMENT,
  act_id INTEGER NOT NULL,
  rs_id INTEGER NOT NULL,
  acm_role TEXT NOT NULL CHECK (acm_role IN ('user', 'agent', 'system')),
  acm_content TEXT NOT NULL,
  acm_model TEXT,
  acm_context_snapshot JSON,
  acm_tool_log JSON,
  acm_envelope JSON,
  acm_contextual_items JSON,
  acm_build_aql JSON,
  acm_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (act_id) REFERENCES agent_chat_threads(act_id) ON DELETE CASCADE,
  FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE
);

CREATE INDEX idx_agent_chat_messages_thread ON agent_chat_messages(act_id, acm_created_at);
CREATE INDEX idx_agent_chat_messages_session ON agent_chat_messages(rs_id, acm_created_at);

CREATE TABLE research_steps (
  rstep_id INTEGER PRIMARY KEY AUTOINCREMENT,
  rs_id INTEGER NOT NULL,
  rstep_parent_step_id INTEGER,
  rstep_intent_text TEXT NOT NULL,
  rstep_raw_query TEXT,
  rstep_selections JSON,
  rstep_action_type TEXT NOT NULL,
  rstep_origin TEXT NOT NULL DEFAULT 'user',
  rstep_parameters JSON,
  rstep_viewpoint_ids JSON,
  rstep_envelope JSON,
  rstep_tool_calls_used INTEGER DEFAULT 0,
  rstep_status TEXT,
  rstep_error_message TEXT,
  rstep_calls JSON,
  rstep_title TEXT,
  rstep_description TEXT,
  rstep_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  rstep_visible_to_user INTEGER DEFAULT 1,
  FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE,
  FOREIGN KEY (rstep_parent_step_id) REFERENCES research_steps(rstep_id) ON DELETE CASCADE
);

CREATE INDEX idx_research_steps_session_origin ON research_steps(rs_id, rstep_origin);
CREATE INDEX idx_research_steps_session_visible ON research_steps(rs_id, rstep_visible_to_user);

CREATE TABLE research_tasks (
  rt_id TEXT PRIMARY KEY,
  rs_id INTEGER NOT NULL,
  rstep_id INTEGER NOT NULL,
  rt_type TEXT NOT NULL,
  rt_status TEXT NOT NULL DEFAULT 'pending',
  rt_payload JSON,
  rt_result JSON,
  rt_error TEXT,
  rt_code TEXT,
  rt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  rt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE,
  FOREIGN KEY (rstep_id) REFERENCES research_steps(rstep_id) ON DELETE CASCADE
);

CREATE INDEX idx_research_tasks_step ON research_tasks(rstep_id);
CREATE INDEX idx_research_tasks_status ON research_tasks(rt_status);

-- ============================================================================
-- VIEWS — persisted user-editable canvases over the contextual graph
-- ============================================================================

CREATE TABLE view_groups (
  vgrp_id TEXT PRIMARY KEY,
  vgrp_server_id INTEGER NOT NULL,
  vgrp_bank_id TEXT NOT NULL,
  vgrp_name TEXT NOT NULL,
  vgrp_description TEXT,
  vgrp_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  vgrp_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (vgrp_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
);

CREATE INDEX idx_view_groups_server_bank ON view_groups(vgrp_server_id, vgrp_bank_id);

CREATE TABLE views (
  view_id TEXT PRIMARY KEY,
  view_server_id INTEGER NOT NULL,
  view_bank_id TEXT NOT NULL,
  view_name TEXT NOT NULL,
  view_description TEXT,
  view_diagram_type TEXT NOT NULL DEFAULT 'flowchart',
  view_group_id TEXT,
  view_graph JSON NOT NULL,
  view_layout JSON NOT NULL,
  view_style_defaults JSON,
  view_timeline JSON NOT NULL DEFAULT '[]',
  view_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  view_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (view_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE,
  FOREIGN KEY (view_group_id) REFERENCES view_groups(vgrp_id) ON DELETE CASCADE
);

CREATE INDEX idx_views_server_bank ON views(view_server_id, view_bank_id);
CREATE INDEX idx_views_group ON views(view_group_id);

CREATE TABLE view_snapshots (
  vsnap_id TEXT PRIMARY KEY,
  vsnap_view_id TEXT NOT NULL,
  vsnap_name TEXT NOT NULL,
  vsnap_graph JSON NOT NULL,
  vsnap_layout JSON NOT NULL,
  vsnap_mermaid TEXT,
  vsnap_svg TEXT,
  vsnap_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (vsnap_view_id) REFERENCES views(view_id) ON DELETE CASCADE
);

CREATE INDEX idx_view_snapshots_view ON view_snapshots(vsnap_view_id);

CREATE TABLE mcp_tool_calls (
  mtc_id INTEGER PRIMARY KEY AUTOINCREMENT,
  mtc_ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
  mtc_method TEXT NOT NULL,
  mtc_tool TEXT NOT NULL,
  mtc_arg_keys TEXT,
  mtc_preview TEXT,
  mtc_params TEXT,
  mtc_budget TEXT,
  mtc_mode TEXT,
  mtc_max_tokens INTEGER,
  mtc_duration_ms INTEGER,
  mtc_status INTEGER,
  mtc_is_error INTEGER DEFAULT 0 NOT NULL,
  mtc_result_bytes INTEGER,
  mtc_result_preview TEXT,
  mtc_operation_id TEXT,
  mtc_client TEXT,
  mtc_session TEXT
);

CREATE INDEX idx_mcp_tool_calls_tool ON mcp_tool_calls(mtc_tool);
CREATE INDEX idx_mcp_tool_calls_operation ON mcp_tool_calls(mtc_operation_id);
CREATE INDEX idx_mcp_tool_calls_client ON mcp_tool_calls(mtc_client);

-- Append-only history of row-level changes made by any actor (ui, mcp,
-- sync, system). Written by db/crud/change-log.js at the CRUD layer so REST
-- routes and MCP tools record identical history. Undo restores ch_before via
-- the same CRUD path and appends a new row (ops stay append-only).
CREATE TABLE change_log (
  ch_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ch_ts TEXT NOT NULL,
  ch_table TEXT NOT NULL,
  ch_row_id TEXT NOT NULL,
  ch_op TEXT NOT NULL CHECK (ch_op IN ('insert','update','delete','undo')),
  ch_before TEXT,
  ch_after TEXT,
  ch_actor TEXT NOT NULL DEFAULT 'system',
  ch_actor_ref TEXT,
  ch_batch TEXT,
  ch_undone_by INTEGER REFERENCES change_log(ch_id)
);

CREATE INDEX idx_change_log_row ON change_log(ch_table, ch_row_id, ch_id);
CREATE INDEX idx_change_log_batch ON change_log(ch_batch);

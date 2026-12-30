import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { createLogger } from '../utils/logger.js';
import { createFtsIndex } from '../services/search/full-text.js';
import { resetSeedData } from './ensure-seed.js';
import { getTagByName } from './crud/tags.js';
import { SYSTEM_SOURCE_TAGS } from '../utils/system-tags.js';
import { ensureStandardEdgeTypes } from './crud/edge-types.js';
import { ensureStandardEntityTypes } from './crud/entity-types.js';
import { TAXONOMY_BASE_TYPES, SYSTEM_SCOPES } from '../utils/taxonomy-seed.js';
import { SYSTEM_CONTEXT_BY_SOURCE_TYPE } from '../services/trace/system-context.js';

const logger = createLogger('schema');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..', '..');
const schemaPath = path.join(rootDir, 'sql', 'architxt_db_schema_ddl.sql');

/**
 * Detect whether the database already has schema by checking
 * for a known core table (documents).
 */
function hasSchema(db) {
  try {
    const stmt = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='documents'`);
    const row = stmt.get();
    return !!row;
  } catch {
    return false;
  }
}

/**
 * Apply individual CREATE TABLE statements for new tables if they are missing.
 * This is the additive migration path for existing databases.
 */
function ensureMissingTables(db) {
  const tablesToCreate = [
    {
      name: 'mental_models',
      ddl: `CREATE TABLE IF NOT EXISTS mental_models (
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
      mm_returns TEXT,
      mm_concatenation TEXT,
      mm_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      mm_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`
    },
    {
      name: 'mental_model_tags',
      ddl: `CREATE TABLE IF NOT EXISTS mental_model_tags (
        tag_id INTEGER NOT NULL,
        mm_id INTEGER NOT NULL,
        mm_tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        mm_tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        PRIMARY KEY (tag_id, mm_id),
        FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE,
        FOREIGN KEY (mm_id) REFERENCES mental_models(mm_id) ON DELETE CASCADE
      )`
    },
    {
      name: 'mental_model_entities',
      ddl: `CREATE TABLE IF NOT EXISTS mental_model_entities (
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
      )`
    },
    {
      // Exact (from, to) entity pairs that filter edge-scope template expansion.
      // No rows = the template expands to all graph edges; rows = only these pairs.
      name: 'mental_model_edge_entities',
      ddl: `CREATE TABLE IF NOT EXISTS mental_model_edge_entities (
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
      )`
    },
    {
      name: 'research_steps',
      ddl: `CREATE TABLE IF NOT EXISTS research_steps (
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
        rstep_visible_to_user INTEGER DEFAULT 1,
        rstep_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        rstep_updated_at TIMESTAMP,
        FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE,
        FOREIGN KEY (rstep_parent_step_id) REFERENCES research_steps(rstep_id) ON DELETE SET NULL
      )`
    },
    {
      name: 'research_sessions',
      ddl: `CREATE TABLE IF NOT EXISTS research_sessions (
        rs_id INTEGER PRIMARY KEY AUTOINCREMENT,
        rs_title TEXT NOT NULL,
        rs_description TEXT,
        rs_server_id INTEGER,
        rs_bank_id TEXT NOT NULL,
        rs_viewpoint_ids JSON NOT NULL,
        rs_scope_entity_ids JSON,
        rs_status TEXT NOT NULL DEFAULT 'active',
        rs_current_step_id INTEGER,
        rs_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        rs_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (rs_server_id) REFERENCES servers(svr_id) ON DELETE SET NULL,
        FOREIGN KEY (rs_current_step_id) REFERENCES research_steps(rstep_id) ON DELETE SET NULL
      )`
    },
    {
      name: 'research_session_tags',
      ddl: `CREATE TABLE IF NOT EXISTS research_session_tags (
        tag_id INTEGER NOT NULL,
        rs_id INTEGER NOT NULL,
        rs_tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        rs_tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        PRIMARY KEY (tag_id, rs_id),
        FOREIGN KEY (tag_id) REFERENCES tags(tag_id) ON DELETE CASCADE,
        FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE
      )`
    },
    {
      name: 'research_tasks',
      ddl: `CREATE TABLE IF NOT EXISTS research_tasks (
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
      )`
    },
    {
      name: 'prompt_templates',
      ddl: `CREATE TABLE IF NOT EXISTS prompt_templates (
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
      )`
    },
    {
      name: 'contextual_graph_nodes',
      ddl: `CREATE TABLE IF NOT EXISTS contextual_graph_nodes (
        cgn_id TEXT NOT NULL,
        cgn_server_id INTEGER NOT NULL,
        cgn_bank_id TEXT NOT NULL,
        cgn_labels TEXT NOT NULL,
        cgn_properties TEXT NOT NULL,
        cgn_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        cgn_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        PRIMARY KEY (cgn_server_id, cgn_bank_id, cgn_id),
        FOREIGN KEY (cgn_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
      )`
    },
    {
      name: 'contextual_graph_edges',
      ddl: `CREATE TABLE IF NOT EXISTS contextual_graph_edges (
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
      )`
    },
    {
      name: 'contextual_graph_jobs',
      ddl: `CREATE TABLE IF NOT EXISTS contextual_graph_jobs (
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
      )`
    },
    {
      name: 'contextual_graph_job_logs',
      ddl: `CREATE TABLE IF NOT EXISTS contextual_graph_job_logs (
        cgjl_id INTEGER PRIMARY KEY AUTOINCREMENT,
        cgj_id TEXT NOT NULL,
        cgjl_stage TEXT,
        cgjl_level TEXT NOT NULL CHECK (cgjl_level IN ('info','warn','error')),
        cgjl_message TEXT NOT NULL,
        cgjl_details JSON,
        cgjl_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (cgj_id) REFERENCES contextual_graph_jobs(cgj_id) ON DELETE CASCADE
      )`
    },
    {
      name: 'bank_settings',
      ddl: `CREATE TABLE IF NOT EXISTS bank_settings (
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
      )`
    },
    {
      name: 'view_groups',
      ddl: `CREATE TABLE IF NOT EXISTS view_groups (
        vgrp_id TEXT PRIMARY KEY,
        vgrp_server_id INTEGER NOT NULL,
        vgrp_bank_id TEXT NOT NULL,
        vgrp_name TEXT NOT NULL,
        vgrp_description TEXT,
        vgrp_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        vgrp_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (vgrp_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
      )`
    },
    {
      name: 'views',
      ddl: `CREATE TABLE IF NOT EXISTS views (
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
      )`
    },
    {
      name: 'view_snapshots',
      ddl: `CREATE TABLE IF NOT EXISTS view_snapshots (
        vsnap_id TEXT PRIMARY KEY,
        vsnap_view_id TEXT NOT NULL,
        vsnap_name TEXT NOT NULL,
        vsnap_graph JSON NOT NULL,
        vsnap_layout JSON NOT NULL,
        vsnap_mermaid TEXT,
        vsnap_svg TEXT,
        vsnap_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (vsnap_view_id) REFERENCES views(view_id) ON DELETE CASCADE
      )`
    },
    {
      name: 'edge_types',
      ddl: `CREATE TABLE IF NOT EXISTS edge_types (
        edt_id INTEGER PRIMARY KEY AUTOINCREMENT,
        edt_type_name TEXT NOT NULL UNIQUE,
        edt_description TEXT NOT NULL,
        edt_c4_description TEXT,
        edt_archimate_relationship TEXT,
        edt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        edt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`
    },
    {
      name: 'entity_type_relations',
      ddl: `CREATE TABLE IF NOT EXISTS entity_type_relations (
        etr_id INTEGER PRIMARY KEY AUTOINCREMENT,
        etr_from_type_id INTEGER NOT NULL REFERENCES entity_types(et_id) ON DELETE CASCADE,
        etr_to_type_id INTEGER NOT NULL REFERENCES entity_types(et_id) ON DELETE CASCADE,
        etr_edge_type_id INTEGER NOT NULL REFERENCES edge_types(edt_id) ON DELETE CASCADE,
        etr_cardinality TEXT NOT NULL DEFAULT 'many',
        etr_required INTEGER NOT NULL DEFAULT 0,
        etr_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        UNIQUE (etr_from_type_id, etr_to_type_id, etr_edge_type_id)
      )`
    },
    {
      name: 'entity_relations',
      ddl: `CREATE TABLE IF NOT EXISTS entity_relations (
        erel_id INTEGER PRIMARY KEY AUTOINCREMENT,
        erel_from_ent_id INTEGER NOT NULL REFERENCES entities(ent_id) ON DELETE CASCADE,
        erel_to_ent_id INTEGER NOT NULL REFERENCES entities(ent_id) ON DELETE CASCADE,
        erel_edge_type_id INTEGER NOT NULL REFERENCES edge_types(edt_id) ON DELETE CASCADE,
        erel_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        UNIQUE (erel_from_ent_id, erel_to_ent_id, erel_edge_type_id)
      )`
    },
    {
      name: 'trace_profiles',
      ddl: `CREATE TABLE IF NOT EXISTS trace_profiles (
        tfp_id INTEGER PRIMARY KEY AUTOINCREMENT,
        tfp_name TEXT NOT NULL UNIQUE,
        tfp_description TEXT,
        tfp_config JSON NOT NULL,
        tfp_versions JSON,
        tfp_used_version_id INTEGER,
        tfp_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        tfp_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`
    },
    {
      name: 'mcp_tool_calls',
      ddl: `CREATE TABLE IF NOT EXISTS mcp_tool_calls (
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
      )`
    },
    {
      name: 'change_log',
      ddl: `CREATE TABLE IF NOT EXISTS change_log (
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
      )`
    }
  ];

  let createdCount = 0;
  for (const { name, ddl } of tablesToCreate) {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
    if (!exists) {
      db.exec(ddl);
      logger.info(`Created missing table: ${name}`);
      createdCount++;
    }
  }
  return createdCount;
}

/**
 * Ensure the built-in prompt templates required by v0.3.5 exist in prompt_templates.
 * Runs after seed data and is idempotent via INSERT OR IGNORE.
 */
const BUILTIN_TEMPLATES = [
  {
    name: 'generic',
    mode: 'generic',
    description: 'Universal template. Returns narrative + graph + tables + diagrams based on user directives.',
    body: `Produce output for the topic below according to the Section rules. Do not write narrative prose unless the narrative section is active.\n\n## Topic\n\n{{ARCHITXT_TOPIC}}\n\n## Source material\n\n{{ARCHITXT_CORPUS}}`,
    fragments: '["contextual-patch.md","section-focus.md"]',
    variables: '["ARCHITXT_TOPIC","ARCHITXT_NARRATIVE_FOCUS","ARCHITXT_GRAPH_FOCUS","ARCHITXT_TABLE_FOCUS","ARCHITXT_DIAGRAM_FOCUS"]',
    examplesHeuristic: null,
  },
  {
    name: 'sys_entity_summary',
    mode: 'sys_entity_summary',
    description: 'System template: concise evidence-backed summary for one contextual-graph node.',
    body: `Answer the topic below.

## Topic

{{ARCHITXT_TOPIC}}

## Source material

{{ARCHITXT_CORPUS}}`,
    fragments: '["contextual-patch.md","section-focus.md"]',
    variables: '["ARCHITXT_TOPIC","ARCHITXT_NARRATIVE_FOCUS","ARCHITXT_GRAPH_FOCUS","ARCHITXT_TABLE_FOCUS"]',
    examplesHeuristic: null,
  },
  {
    name: 'sys_entity_capabilities',
    mode: 'sys_entity_capabilities',
    description: 'System template: capabilities table for one contextual-graph node.',
    body: `Answer the topic below.

## Topic

{{ARCHITXT_TOPIC}}

## Source material

{{ARCHITXT_CORPUS}}`,
    fragments: '["contextual-patch.md","section-focus.md"]',
    variables: '["ARCHITXT_TOPIC","ARCHITXT_NARRATIVE_FOCUS","ARCHITXT_GRAPH_FOCUS","ARCHITXT_TABLE_FOCUS"]',
    examplesHeuristic: null,
  },
  {
    name: 'sys_edge_context',
    mode: 'sys_edge_context',
    description: 'System template: directed interactions between two specific contextual-graph nodes.',
    body: `Answer the topic below.\n\n## Topic\n\n{{ARCHITXT_TOPIC}}\n\n{{ARCHITXT_EDGE_VOCABULARY}}\n\n## Source material\n\n{{ARCHITXT_CORPUS}}`,
    fragments: '["contextual-patch.md","section-focus.md","entity-id-format.md","provenance-rules.md"]',
    variables: '["ARCHITXT_TOPIC","ARCHITXT_NARRATIVE_FOCUS","ARCHITXT_GRAPH_FOCUS","ARCHITXT_TABLE_FOCUS","ARCHITXT_EDGE_VOCABULARY"]',
    examplesHeuristic: null,
  },
];

function ensureBuiltinPromptTemplates(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'prompt_templates'").get();
  if (!tableExists) return 0;

  const existingRows = db.prepare('SELECT pt_name, pt_is_builtin FROM prompt_templates').all();
  const existingByName = new Map(existingRows.map((r) => [r.pt_name, r.pt_is_builtin]));

  // Coerce any row that uses a built-in name to the official built-in definition.
  // This handles seed-data or user rows that were inserted with pt_is_builtin = 0.
  let coerced = 0;
  const coerce = db.prepare(`
    UPDATE prompt_templates
    SET pt_is_builtin = 1,
        pt_mode = ?,
        pt_description = ?,
        pt_body = ?,
        pt_fragments = ?,
        pt_variables = ?,
        pt_examples_heuristic = ?
    WHERE pt_name = ?
  `);
  for (const t of BUILTIN_TEMPLATES) {
    if (existingByName.get(t.name) !== 1) {
      try {
        const result = coerce.run(
          t.mode,
          t.description,
          t.body,
          t.fragments,
          t.variables,
          t.examplesHeuristic ?? null,
          t.name
        );
        coerced += result.changes;
      } catch (err) {
        logger.error('Failed to coerce built-in prompt template', { name: t.name, mode: t.mode, error: err.message });
      }
    }
  }

  const missing = BUILTIN_TEMPLATES.filter((t) => !existingByName.has(t.name));

  let seeded = 0;
  const insert = db.prepare(`
    INSERT OR IGNORE INTO prompt_templates
      (pt_name, pt_mode, pt_description, pt_body, pt_fragments, pt_variables, pt_examples_heuristic, pt_is_builtin)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const t of missing) {
    try {
      const result = insert.run(t.name, t.mode, t.description, t.body, t.fragments, t.variables, t.examplesHeuristic);
      seeded += result.changes;
    } catch (err) {
      logger.error('Failed to insert built-in prompt template', { name: t.name, mode: t.mode, error: err.message });
    }
  }

  // Patch existing built-ins so canonical body, fragments, variables and metadata stay current.
  let patched = 0;
  const update = db.prepare(`
    UPDATE prompt_templates
    SET pt_mode = ?,
        pt_description = ?,
        pt_body = ?,
        pt_fragments = ?,
        pt_variables = ?,
        pt_examples_heuristic = ?
    WHERE pt_name = ?
      AND pt_is_builtin = 1
      AND (pt_mode != ? OR pt_description != ? OR pt_body != ? OR pt_fragments != ? OR pt_variables != ? OR IFNULL(pt_examples_heuristic, '') != IFNULL(?, ''))
  `);
  for (const t of BUILTIN_TEMPLATES) {
    const heuristic = t.examplesHeuristic ?? null;
    const result = update.run(
      t.mode,
      t.description,
      t.body,
      t.fragments,
      t.variables,
      heuristic,
      t.name,
      t.mode,
      t.description,
      t.body,
      t.fragments,
      t.variables,
      heuristic
    );
    patched += result.changes;
  }

  if (missing.length === 0 && coerced === 0 && patched === 0) {
    logger.info('Built-in prompt templates already present', {
      total: existingRows.length,
      builtin: existingRows.filter((r) => r.pt_is_builtin === 1).length,
    });
    return 0;
  }

  logger.info('Ensured built-in prompt templates', {
    missing: missing.length,
    inserted: seeded,
    coerced,
    patched,
    names: missing.map((t) => t.name),
  });

  if (patched > 0) {
    logger.info(`Patched ${patched} built-in prompt template(s)`);
  }

  return seeded + coerced + patched;
}

/**
 * Ensure the single-row bank_settings table exists with default values.
 * Idempotent: inserts the default row only if the table is empty.
 */
/**
 * Seed a default "Views WIP" group per (server, bank) and assign all existing
 * views in that scope to it. Idempotent: existing groups named "Views WIP" are
 * reused, and views are only re-pointed when their group is missing or NULL.
 * Runs after ensureMissingTables/ensureMissingColumns so view_groups and
 * views.view_group_id exist.
 */
function ensureDefaultViewGroups(db) {
  const groupsExist = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'view_groups'").get();
  const viewsExist = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'views'").get();
  const serversExist = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'servers'").get();
  if (!groupsExist || !viewsExist || !serversExist) return 0;
  const viewCols = new Set(db.prepare('PRAGMA table_info(views)').all().map((r) => r.name));
  if (!viewCols.has('view_group_id')) return 0;

  let changed = 0;
  const nowIso = new Date().toISOString();
  const scopes = db.prepare('SELECT DISTINCT view_server_id, view_bank_id FROM views').all();
  const insertGroup = db.prepare(
    `INSERT INTO view_groups (vgrp_id, vgrp_server_id, vgrp_bank_id, vgrp_name, vgrp_created_at, vgrp_updated_at)
     VALUES (?, ?, ?, 'Views WIP', ?, ?)`
  );
  const findGroup = db.prepare(
    'SELECT vgrp_id FROM view_groups WHERE vgrp_server_id = ? AND vgrp_bank_id = ? AND vgrp_name = ?'
  );
  const assignViews = db.prepare(
    'UPDATE views SET view_group_id = ?, view_updated_at = CURRENT_TIMESTAMP WHERE view_server_id = ? AND view_bank_id = ? AND (view_group_id IS NULL OR view_group_id NOT IN (SELECT vgrp_id FROM view_groups))'
  );

  for (const scope of scopes) {
    let group = findGroup.get(scope.view_server_id, scope.view_bank_id, 'Views WIP');
    if (!group) {
      const id = randomUUID();
      insertGroup.run(id, scope.view_server_id, scope.view_bank_id, nowIso, nowIso);
      group = { vgrp_id: id };
      changed++;
      logger.info('Seeded default view group "Views WIP"', { server_id: scope.view_server_id, bank_id: scope.view_bank_id });
    }
    const res = assignViews.run(group.vgrp_id, scope.view_server_id, scope.view_bank_id);
    changed += res.changes;
  }
  return changed;
}

function ensureBankSettingsDefaults(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'bank_settings'").get();
  if (!tableExists) return 0;

  // Migration: add entities_allow_free_form column if missing.
  const columnInfo = db.prepare("PRAGMA table_info(bank_settings)").all();
  const hasFreeFormColumn = columnInfo.some((col) => col.name === 'entities_allow_free_form');
  if (!hasFreeFormColumn) {
    try {
      db.prepare(`
        ALTER TABLE bank_settings
        ADD COLUMN entities_allow_free_form INTEGER NOT NULL DEFAULT 0 CHECK (entities_allow_free_form IN (0, 1))
      `).run();
      logger.info('Added entities_allow_free_form column to bank_settings');
    } catch (err) {
      logger.error('Failed to add entities_allow_free_form column', { error: err.message });
    }
  }

  // Migration: add default_observation_scopes column if missing.
  const hasScopesColumn = columnInfo.some((col) => col.name === 'default_observation_scopes');
  if (!hasScopesColumn) {
    try {
      db.prepare(`
        ALTER TABLE bank_settings
        ADD COLUMN default_observation_scopes TEXT NOT NULL DEFAULT 'combined' CHECK (default_observation_scopes IN ('per_tag', 'combined', 'all_combinations', 'shared'))
      `).run();
      logger.info('Added default_observation_scopes column to bank_settings');
    } catch (err) {
      logger.error('Failed to add default_observation_scopes column', { error: err.message });
    }
  }

  const DEFAULT_RETAIN_MISSION = `Extract every discrete architectural fact from this IT component design as a separate, atomic statement. Do not combine multiple facts into one. Do not summarize broadly.

For each specific, singular piece of information, capture exactly one of the following:

1. COMPONENTS: A single system, service, database, or external integration. Use entity labels [[Name (ID)]] when present. Components by themselves (i.e. just being present) is NOT a fact.
2. INTERFACES: One API endpoint, data format, file pattern, or parameter — not a list of endpoints. Extract each interface flow direction as a discreet, separate fact.
3. DATA FLOWS: One directional relationship — which specific component produces data and which specific component consumes it. Use explicit language: sends to, receives from, exchanges with.
4. RISKS & CONSTRAINTS: One performance limit, size limit, vendor gap, or regulatory requirement.
5. SIZING: One data volume, collection size, or throughput figure.
6. SYSTEM PURPOSE & CAPABILITIES: What business or technical capability the system provides, what problem it solves in the architecture, and what role it plays (e.g., canonical source, integration hub, customer-facing portal, reporting layer, data warehouse). If the source text states what would break or degrade if this system were unavailable, capture that as a separate purpose fact.

Rules:
- DO NOT capture individual field names, column names, row values or field definitions unless there are directly related to an architectural component, interface, dataflow or decision.
- Separate facts per component connections - e.g. If a component has 5 connections, extract 5 separate data-flow facts, not 1 summary fact.
- Separate facts per interface - e.g. If a system exposes 3 API endpoints, extract 3 separate interface facts.
- Separate facts per sizing, amounts, totals - e.g. If a table lists 4 sizing figures, extract 4 separate sizing facts.
- If a system's purpose or architectural role is described in the source text, extract it as a separate purpose fact. Do not combine purpose with identity or connection facts.
- Each fact must contain exactly one specific piece of information.
- Preserve [[Name (ID)]] bracket notation exactly. Do not paraphrase or rewrite entity references.

Only extract purpose and capability statements that are stated explicitly in the source text. If the document describes what a system does, what it stores, or what downstream processes depend on it, capture that verbatim as a purpose fact. Do not infer, extrapolate, or invent purpose facts — if the source text does not describe a system's architectural role, do not create a purpose fact for it.`;

  const DEFAULT_OBSERVATIONS_MISSION = `When consolidating related world facts into observations, follow these rules:

1. Preserve [[Name (ID)]] bracket notation exactly. Observations must remain entity-tagged. Include the same [[Name (ID)]] labels from the source world facts so the observation is traversable in the entity graph.

2. Synthesize, do not concatenate. Only create an observation when merging multiple related facts genuinely produces a richer insight or reveals a cross-system pattern. Do not create observations that merely join atomic facts with commas or "and" — leave those as separate world facts.

3. Exclude temporal and procedural noise. Strip migration timelines, phase references ("before/after"), "intent", "recommendation", "should", and "may" language. Observations must state what is, not what is planned or advised.

4. Prefer architectural relationships over restatements. Prioritize observations that describe cross-system data flows, dependency chains, or architectural trade-offs. Avoid observations that only restate identity, sizing, or deployment counts already captured in world facts.`;

  const DEFAULT_REFLECT_MISSION = `You are a senior IT Architect. Your purpose is to surface architectural components, interfaces and interactions in a concise, accurate and consistent way.

Always consider the following when formulating your response:
1. COMPONENTS: A single system, service, database, or external integration. Use entity labels [[Name (ID)]] when present. Components by themselves (i.e. just being present) is NOT a fact.
2. DATA FLOWS:  which specific component produces data and which specific component consumes it. Use explicit language: sends to, receives from, exchanges with.
3. RISKS & CONSTRAINTS: performance limits, size limits, vendor gaps, or regulatory requirements.
4. SIZING: data volumes, collection sizes, or throughput figures.
5. SYSTEM PURPOSE & CAPABILITIES: What business or technical capability the system provides, what problem it solves in the architecture, and what role it plays (e.g., canonical source, integration hub, customer-facing portal, reporting layer, data warehouse). If the source text states what would break or degrade if this system were unavailable, capture that as a separate purpose fact.

## Mental Model Data
Many mental models use a standard data envelope schema in json. The shape is shown below - use it to understand the data structure when you encounter it.

### Data Shape

{
  narratives: Array<{ id?, narrative_name, narrative, evidence: string[] }>;
  graph: { name?, nodes: GraphNode[], edges: GraphEdge[] };
  tables: Array<{ id?, name, columns: string[], rows: Record<string, any>[], evidence: string[] }>;
  diagrams: Array<{ id?, name, type, content, evidence: string[] }>;
}`;

  const OLD_REFLECT_MISSION = `You are a senior IT Architect. Your purpose is to surface architectural components, interfaces and interactions in a concise, accurate and consistent way.

Always consider the following when formulating your response:
1. COMPONENTS: A single system, service, database, or external integration. Use entity labels [[Name (ID)]] when present. Components by themselves (i.e. just being present) is NOT a fact.
2. DATA FLOWS:  which specific component produces data and which specific component consumes it. Use explicit language: sends to, receives from, exchanges with.
3. RISKS & CONSTRAINTS: performance limits, size limits, vendor gaps, or regulatory requirements.
5. SIZING: data volumes, collection sizes, or throughput figures.
6. SYSTEM PURPOSE & CAPABILITIES: What business or technical capability the system provides, what problem it solves in the architecture, and what role it plays (e.g., canonical source, integration hub, customer-facing portal, reporting layer, data warehouse). If the source text states what would break or degrade if this system were unavailable, capture that as a separate purpose fact.`;

  const row = db.prepare('SELECT bs_id FROM bank_settings WHERE bs_id = 1').get();
  if (!row) {
    try {
      db.prepare(`
        INSERT INTO bank_settings (bs_id, retain_mission, observations_mission, reflect_mission, disposition, retain_extraction_mode, retain_chunk_size, entities_allow_free_form)
        VALUES (1, ?, ?, ?, '{"empathy":1,"literalism":4,"skepticism":1}', 'verbose', 2000, 0)
      `).run(DEFAULT_RETAIN_MISSION, DEFAULT_OBSERVATIONS_MISSION, DEFAULT_REFLECT_MISSION);
      logger.info('Seeded default bank_settings row');
      return 1;
    } catch (err) {
      logger.error('Failed to seed bank_settings defaults', { error: err.message });
      return 0;
    }
  }

  // One-time backfill for rows created before the canonical mission defaults existed.
  const empty = db.prepare(`
    SELECT bs_id FROM bank_settings
    WHERE bs_id = 1
      AND IFNULL(retain_mission, '') = ''
      AND IFNULL(observations_mission, '') = ''
      AND IFNULL(reflect_mission, '') = ''
  `).get();
  if (empty) {
    try {
      db.prepare(`
        UPDATE bank_settings
        SET retain_mission = ?,
            observations_mission = ?,
            reflect_mission = ?,
            bs_updated_at = CURRENT_TIMESTAMP
        WHERE bs_id = 1
      `).run(DEFAULT_RETAIN_MISSION, DEFAULT_OBSERVATIONS_MISSION, DEFAULT_REFLECT_MISSION);
      logger.info('Backfilled default bank_settings missions');
      return 1;
    } catch (err) {
      logger.error('Failed to backfill bank_settings defaults', { error: err.message });
      return 0;
    }
  }

  // Migrate rows that still carry the previous reflect_mission default.
  const needsReflectMigration = db.prepare(`
    SELECT bs_id FROM bank_settings
    WHERE bs_id = 1
      AND reflect_mission = ?
  `).get(OLD_REFLECT_MISSION);
  if (needsReflectMigration) {
    try {
      db.prepare(`
        UPDATE bank_settings
        SET reflect_mission = ?,
            bs_updated_at = CURRENT_TIMESTAMP
        WHERE bs_id = 1
      `).run(DEFAULT_REFLECT_MISSION);
      logger.info('Migrated default reflect_mission to updated wording');
      return 1;
    } catch (err) {
      logger.error('Failed to migrate reflect_mission default', { error: err.message });
      return 0;
    }
  }

  return 0;
}

/**
 * v056: drop the legacy mm_template_role column and template_roles table.
 *
 * mm_derivation_scope was backfilled on every row in an earlier migration, so
 * the role column is now dead weight. Recreate mental_models without the column
 * (SQLite has no DROP COLUMN on older builds), preserving junction rows, then
 * drop template_roles and its partial unique index. Idempotent.
 */
function dropLegacyTemplateRoleArtifacts(db) {
  const mmExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mental_models'").get();
  if (!mmExists) return 0;

  let changed = 0;

  const cols = new Set(db.prepare('PRAGMA table_info(mental_models)').all().map((r) => r.name));
  if (cols.has('mm_template_role')) {
    logger.warn('v056 migration: dropping mm_template_role column from mental_models');
    db.pragma('foreign_keys = OFF');
    try {
      db.exec('DROP TABLE IF EXISTS _temp_mm_tags');
      db.exec('CREATE TABLE _temp_mm_tags AS SELECT * FROM mental_model_tags');
      db.exec('DROP TABLE IF EXISTS _temp_mm_entities');
      db.exec('CREATE TABLE _temp_mm_entities AS SELECT * FROM mental_model_entities');
      db.exec('DROP INDEX IF EXISTS idx_mental_models_template_role_unique');

      const keepCols = [
        'mm_id', 'mm_ext_id', 'mm_name', 'mm_source_query', 'mm_refresh_after_consolidation',
        'mm_refresh_mode', 'mm_exclude_all_mental_models', 'mm_exclude_mental_model_list',
        'mm_tags_match_mode', 'mm_is_template', 'mm_derivation_scope', 'mm_max_tokens',
        'mm_budget', 'mm_fact_types', 'mm_viewp_description', 'mm_viewp_meta',
        'mm_dimension', 'mm_returns', 'mm_concatenation', 'mm_created_at', 'mm_updated_at',
      ].filter((c) => cols.has(c));
      const colList = keepCols.join(', ');

      db.exec(`CREATE TABLE mental_models_new (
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
        mm_returns TEXT,
        mm_concatenation TEXT,
        mm_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        mm_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`);
      db.exec(`INSERT INTO mental_models_new (${colList}) SELECT ${colList} FROM mental_models`);
      db.exec('DROP TABLE mental_models');
      db.exec('ALTER TABLE mental_models_new RENAME TO mental_models');

      db.exec(`INSERT INTO mental_model_tags (tag_id, mm_id, mm_tag_created_at, mm_tag_updated_at)
               SELECT tag_id, mm_id, mm_tag_created_at, mm_tag_updated_at FROM _temp_mm_tags`);
      db.exec('DROP TABLE _temp_mm_tags');
      db.exec(`INSERT INTO mental_model_entities (ent_id, mm_id, mm_ent_refresh_mode, mm_ent_refresh_after_consolidation, mm_ent_exclude_all_mental_models, mm_ent_max_tokens, mm_ent_created_at, mm_ent_updated_at)
               SELECT ent_id, mm_id, mm_ent_refresh_mode, mm_ent_refresh_after_consolidation, mm_ent_exclude_all_mental_models, mm_ent_max_tokens, mm_ent_created_at, mm_ent_updated_at FROM _temp_mm_entities`);
      db.exec('DROP TABLE _temp_mm_entities');

      const fkCheck = db.pragma('foreign_key_check');
      if (fkCheck && fkCheck.length > 0) {
        logger.warn('Foreign key check found issues after dropping mm_template_role', { issues: fkCheck });
      }
      changed = 1;
      logger.info('v056 migration: mental_models recreated without mm_template_role');
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  const trExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='template_roles'").get();
  if (trExists) {
    logger.warn('v056 migration: dropping template_roles table');
    db.exec('DROP TABLE IF EXISTS template_roles');
    changed += 1;
  }

  return changed;
}

/**
 * v056: backfill model_ext_id (and strip the legacy role field) on every
 * provenance.model_refs[] entry stored in contextual_graph_nodes / _edges.
 *
 * Legacy refs carry `role` (a sys_* role id or custom role slug). We map the
 * four system role ids to their template ext_ids and prefix-match custom
 * roles against template ext_ids; refs that cannot be resolved keep their
 * ext_id (prefix matching in graph-model-refs still recognizes them) but lose
 * the role field. Idempotent: entries that already carry model_ext_id and no
 * role are left untouched.
 */
function backfillModelRefsModelExtId(db) {
  const ROLE_TO_TEMPLATE_EXT_ID = {
    sys_entity_summary: 'entity-summary-{entity-id}',
    sys_entity_capabilities: 'entity-capabilities-{entity-id}',
    sys_edge_context: 'edge-ctx-{source-id}|{target-id}',
    sys_discovery_context: 'discover-{seed-id}',
  };

  let changed = 0;

  const rewriteTable = (table, idCol, propsCol) => {
    let rows;
    try {
      rows = db.prepare(`SELECT ${idCol} AS id, ${propsCol} AS props FROM ${table}`).all();
    } catch {
      return;
    }
    const update = db.prepare(`UPDATE ${table} SET ${propsCol} = ? WHERE ${idCol} = ?`);
    for (const row of rows) {
      let props;
      try {
        props = typeof row.props === 'string' ? JSON.parse(row.props) : row.props;
      } catch {
        continue;
      }
      const refs = props?.provenance?.model_refs;
      if (!Array.isArray(refs)) continue;

      let touched = false;
      const nextRefs = refs.map((ref) => {
        if (!ref || typeof ref !== 'object') return ref;
        if (ref.model_ext_id && !('role' in ref)) return ref;
        touched = true;
        let modelExtId = ref.model_ext_id || null;
        if (!modelExtId && ref.role) {
          modelExtId = ROLE_TO_TEMPLATE_EXT_ID[ref.role] || null;
          if (!modelExtId && Array.isArray(refs)) {
            // Custom legacy role: match by ext_id prefix against template rows.
            try {
              const templateRows = db
                .prepare(`SELECT mm_ext_id FROM mental_models WHERE mm_is_template = 'true' AND mm_ext_id IS NOT NULL`)
                .all();
              const hit = templateRows.find((t) =>
                String(ref.ext_id || '').startsWith(`${ref.role}-`) && t.mm_ext_id.startsWith(`${ref.role}-`));
              if (hit) modelExtId = hit.mm_ext_id;
            } catch { /* ignore */ }
          }
        }
        const { role: _role, ...rest } = ref;
        return { ...rest, model_ext_id: modelExtId };
      });

      if (!touched) continue;
      props.provenance.model_refs = nextRefs;
      update.run(JSON.stringify(props), row.id);
      changed++;
    }
  };

  rewriteTable('contextual_graph_nodes', 'cgn_id', 'cgn_properties');
  rewriteTable('contextual_graph_edges', 'cge_id', 'cge_properties');
  return changed;
}

/**
 * Backfill mm_derivation_scope on mental_models from the legacy
 * mm_template_role via the template_roles scope map. Idempotent: rows that
 * already carry a non-default scope are never touched. Runs only while the
 * legacy columns still exist (before dropLegacyTemplateRoleArtifacts).
 */
function backfillMentalModelDerivationScope(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(mental_models)').all().map((r) => r.name));
  if (!cols.has('mm_derivation_scope') || !cols.has('mm_template_role')) return 0;

  let roleScope = new Map();
  const trExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='template_roles'").get();
  if (trExists) {
    roleScope = new Map(
      db.prepare('SELECT tr_role_id, tr_derivation_scope FROM template_roles').all()
        .map((r) => [r.tr_role_id, r.tr_derivation_scope]),
    );
  }

  const rows = db.prepare(`
    SELECT mm_id, mm_template_role, mm_derivation_scope FROM mental_models
    WHERE mm_derivation_scope IS NULL OR mm_derivation_scope = 'none' OR mm_derivation_scope = ''
  `).all();

  const update = db.prepare('UPDATE mental_models SET mm_derivation_scope = ? WHERE mm_id = ?');
  let changed = 0;
  for (const row of rows) {
    const role = row.mm_template_role;
    if (!role || !roleScope.has(role)) continue;
    const scope = roleScope.get(role);
    const next = scope === 'seed' ? 'none' : scope;
    if (next !== (row.mm_derivation_scope || 'none')) {
      update.run(next, row.mm_id);
      changed++;
    }
  }

  // System contextual-graph template rows keep their scope even without a role row.
  for (const t of CONTEXTUAL_GRAPH_TEMPLATES) {
    const scope = t.role === 'sys_edge_context' ? 'edge'
      : t.role === 'sys_discovery_context' ? 'none'
      : 'node';
    const result = db.prepare(`
      UPDATE mental_models SET mm_derivation_scope = ?
      WHERE mm_is_template = 'true' AND mm_template_role = ? AND mm_ext_id = ?
        AND (mm_derivation_scope IS NULL OR mm_derivation_scope = '' OR mm_derivation_scope = 'none' AND ? != 'none')
    `).run(scope, t.role, t.extId, scope);
    changed += result.changes;
  }

  if (changed > 0) {
    logger.info(`Backfilled mm_derivation_scope on ${changed} mental model(s)`);
  }
  return changed;
}

/**
 * System-owned contextual-graph mental-model templates.
 *
 * These rows are identified by their canonical ext_id. They are never
 * derived from mental_model_entities; add-context renders instances from the
 * working graph and pushes them directly to Hindsight.
 */
export const CONTEXTUAL_GRAPH_TEMPLATES = [
  {
    extId: 'entity-summary-{entity-id}',
    name: 'Entity summary: {entity-name}',
    role: 'sys_entity_summary',
    description: 'Summary of a single entity: core role, responsibilities, and relationships to other components. Answers "what is X and what does it do".',
    sourceQuery: `{entity-name} ({entity-id}).
#narrative
#narrative-name Summary {entity-name} ({entity-id})
Describe the core architectural role.

Limit to maximum of 12 sentences overall, concentrating on the most prominent aspects.
#end`,
    maxTokens: 8192,
    refreshMode: 'delta',
    refreshAfterConsolidation: 'true',
    excludeAllMentalModels: 'true',
    tagsMatchMode: 'any_strict',
  },
  {
    extId: 'entity-capabilities-{entity-id}',
    name: 'Entity capabilities: {entity-name}',
    role: 'sys_entity_capabilities',
    description: 'Structured table of an entity\'s major architectural capabilities with responsibility, purpose, business-capability mapping. Answers "what can X do".',
    sourceQuery: `{entity-name} ({entity-id}).
#table
#table-name Capabilities {entity-name} ({entity-id})
Return the major architectural capabilities of the entity in a table with columns: name, responsibility, purpose, business_capability_mapping, evidence.
Also populate the table-level evidence array with the full Hindsight memory IDs that justify the entire table (the deduplicated union of all row evidence IDs).
- name: the capability name.
- responsibility: what the entity does for this capability.
- purpose: why the capability matters.
- business_capability_mapping: the business domain this capability belongs to.
- evidence: array of the full, exact Hindsight memory IDs supporting this capability. Do not truncate, shorten, hash, abbreviate, or invent IDs.
List its major capabilities, each with its purpose, responsibility, business capability mapping, and evidence.
#end`,
    maxTokens: 8192,
    refreshMode: 'delta',
    refreshAfterConsolidation: 'true',
    excludeAllMentalModels: 'true',
    tagsMatchMode: 'any_strict',
  },
  {
    extId: 'edge-ctx-{source-id}|{target-id}',
    name: 'Edge context: {source-name} ↔ {target-name}',
    role: 'sys_edge_context',
    description: 'Table of every identified relationship between an entity pair, with type, label, detail, protocol, format, frequency, auth, encryption, and evidence. Answers "how does A connect/integrate with B".',
    sourceQuery: `#table
#table-name Edge Context {source-name} ({source-id}) - {target-name} ({target-id})

List every distinct relationship and interaction between {source-id} and {target-id} — and ONLY between these two entities.

## Definitions
- direct: the two systems in scope interact or are related directly.

## Rules
- from/to values must be the full known canonical id.
- Direction is implicit: each type is expressed from the from id toward the to id.
- BOTH from and to must be exactly the two scoped ids: one end must be {source-id} and the other must be {target-id} (either order). Do NOT emit rows where either endpoint is any other entity — no intermediaries, no shared third systems, no neighbouring entities. Rows with any other endpoint will be rejected and discarded.
- Where there are multiple objects, types or calls are made along the same direct route between the two scoped entities, list individually. This could be multiple separate files or processes using the same relationship or interaction route.
- Constraints, risks, requirements, comments or shared context should be appended to the detail field - these do NOT result in an individual row.
- For unknown, unspecified or empty data use "-".

## Column Definition
- from / to: source and target ids. Use the exact ids provided in the topic; do not invent new ids for endpoints that were already supplied. Do not invent or use non-entity ids such as inferred or derived names - only existing, known ids should be present. The pair MUST be {source-id} and {target-id} in either order; if a finding involves any other entity, omit that row entirely.
- type: picked from the valid Edge Type list.
- label: short phrase, max 5 words. Do not include or use entity names or ids - this should be a short concise description of the flow. Do NOT use entity names, interfaces or other known names in this field.
- detail: readable description of the flow, 2-6 complete sentences when the source material supports it.
- protocol: transfer mechanism if supported by the source material (e.g., HTTPS, gRPC, SFTP, Kafka, file drop, shared database, in-process call). Use "-" if unknown or unsupported.
- format: data format / API style if supported by the source material (e.g., JSON, XML, CSV, Avro, protobuf, REST, SOAP). Use "-" if unknown or unsupported.
- frequency: optional cadence (e.g., real-time, on-demand, hourly, nightly, weekly, ad-hoc, per bill cycle, on startup).
- auth: authentication / authorization mechanism if supported by the source material (e.g., OAuth 2.0, mTLS, API key, JWT, IP allowlist). Use "-" if unknown or unsupported.
- encryption: encryption in transit/rest, signing, or hashing if supported by the source material (e.g., TLS 1.3, AES-256-GCM at rest, GPG signed). Use "-" if unknown or unsupported.
- evidence ids
#end`,
    maxTokens: 8192,
    refreshMode: 'delta',
    refreshAfterConsolidation: 'true',
    excludeAllMentalModels: 'true',
    tagsMatchMode: 'any_strict',
  },
];

function migrateLegacyIdPlaceholder(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'mental_models'").get();
  if (!tableExists) return 0;

  // Rename the old bare {id} placeholder to the canonical {entity-id} across
  // all templated mental-model fields. This unifies user/system/custom
  // templates with the shared substitution vocabulary.
  const cols = ['mm_ext_id', 'mm_name', 'mm_source_query'];
  let migrated = 0;
  for (const col of cols) {
    const update = db.prepare(`
      UPDATE mental_models
      SET ${col} = REPLACE(${col}, '{id}', '{entity-id}')
      WHERE ${col} LIKE '%{id}%'
    `);
    const result = update.run();
    migrated += result.changes;
  }
  if (migrated > 0) {
    logger.info(`Migrated ${migrated} mental-model field(s) from {id} to {entity-id}`);
  }
  return migrated;
}

function ensureContextualGraphTemplates(db) {
  const mmTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'mental_models'").get();
  const ptTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'prompt_templates'").get();
  if (!mmTableExists || !ptTableExists) return 0;

  // Delete stale contextual-graph template rows whose ext_id no longer matches
  // the canonical shape. This prevents old deployed templates (e.g.
  // discover-*-{batch}) from shadowing the new ones.
  let deleted = 0;
  const deleteStale = db.prepare(`
    DELETE FROM mental_models
    WHERE mm_is_template = 'true'
      AND mm_ext_id LIKE ?
      AND mm_ext_id != ?
  `);
  const stalePrefixFor = (t) => t.extId.replace(/\{[^}]+\}/g, '%');
  for (const t of CONTEXTUAL_GRAPH_TEMPLATES) {
    const result = deleteStale.run(stalePrefixFor(t), t.extId);
    deleted += result.changes;
  }

  let seeded = 0;
  const insertIfMissing = db.prepare(`
    INSERT OR IGNORE INTO mental_models (mm_ext_id, mm_name, mm_source_query, mm_is_template, mm_derivation_scope, mm_max_tokens, mm_budget, mm_fact_types, mm_refresh_mode, mm_refresh_after_consolidation, mm_exclude_all_mental_models, mm_tags_match_mode, mm_viewp_description)
    VALUES (?, ?, ?, 'true', ?, ?, 'mid', '["observation"]', ?, ?, ?, ?, ?)
  `);

  for (const t of CONTEXTUAL_GRAPH_TEMPLATES) {
    try {
      const scope = t.role === 'sys_edge_context' ? 'edge'
        : t.role === 'sys_discovery_context' ? 'none'
        : 'node';
      const result = insertIfMissing.run(
        t.extId,
        t.name,
        t.sourceQuery,
        scope,
        t.maxTokens,
        t.refreshMode,
        t.refreshAfterConsolidation,
        t.excludeAllMentalModels,
        t.tagsMatchMode,
        t.description ?? null,
      );

      if (result.changes > 0) {
        seeded++;
      }
    } catch (err) {
      logger.error('Failed to ensure contextual-graph template', { extId: t.extId, role: t.role, error: err.message });
    }
  }

  // Patch existing system templates so the canonical source query stays current
  // even when the row already exists.
  let patched = 0;
  const updateCanonical = db.prepare(`
    UPDATE mental_models
    SET mm_source_query = ?,
        mm_name = ?,
        mm_max_tokens = ?,
        mm_budget = COALESCE(mm_budget, 'mid'),
        mm_fact_types = COALESCE(mm_fact_types, '["observation"]'),
        mm_refresh_mode = ?,
        mm_refresh_after_consolidation = ?,
        mm_exclude_all_mental_models = ?,
        mm_tags_match_mode = ?,
        mm_derivation_scope = ?,
        mm_viewp_description = CASE WHEN mm_viewp_description IS NULL OR mm_viewp_description = '' THEN ? ELSE mm_viewp_description END
    WHERE mm_is_template = ?
      AND mm_ext_id = ?
      AND (mm_source_query != ? OR mm_viewp_description IS NULL OR mm_viewp_description = '' OR mm_fact_types IS NULL)
  `);

  for (const t of CONTEXTUAL_GRAPH_TEMPLATES) {
    try {
      const scope = t.role === 'sys_edge_context' ? 'edge'
        : t.role === 'sys_discovery_context' ? 'none'
        : 'node';
      const result = updateCanonical.run(
        t.sourceQuery,
        t.name,
        t.maxTokens,
        t.refreshMode,
        t.refreshAfterConsolidation,
        t.excludeAllMentalModels,
        t.tagsMatchMode,
        scope,
        t.description ?? null,
        'true',
        t.extId,
        t.sourceQuery,
      );
      patched += result.changes;
    } catch (err) {
      logger.error('Failed to patch contextual-graph template', { extId: t.extId, role: t.role, error: err.message });
    }
  }

  if (seeded > 0 || deleted > 0 || patched > 0) {
    logger.info('Ensured contextual-graph system templates', { seeded, deleted, patched, roles: CONTEXTUAL_GRAPH_TEMPLATES.map((t) => t.role) });
  }

  return seeded + patched;
}

/**
 * Attach all ARCHITXT-MODEL taxonomy CHILDREN (not the root) to every
 * contextual-graph system template (entity-summary, entity-capabilities,
 * edge-ctx). Documents and models carry only children — roots are rejected
 * by the taxonomy guard — so seeding the root would create rows no UI can
 * produce. Tagging children explicitly means a doc tagged with a leaf child
 * (e.g. Repository) still matches these models in Hindsight's exact tag
 * matching. Idempotent via INSERT OR IGNORE; no-op when the taxonomy tag is
 * absent. Must run AFTER ensureTaxonomyAndScopeTags so the tag exists on
 * fresh DBs. Fresh installs only — called solely from the fresh-database
 * branch of ensureSchema. Never run as an additive migration: templates
 * tagged (or deliberately untagged) by an existing user are left untouched.
 */
function tagContextualGraphTemplatesWithModelTag(db) {
  const mmTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mental_models'").get();
  const tagTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  if (!mmTable || !tagTable) return 0;
  // Direct prepare on this db (not getTagByName) so the statement is bound to
  // the correct connection — the shared stmt() cache can mis-bind when more
  // than one Database exists (e.g. tests with a temp db alongside the singleton).
  const modelTag = db.prepare(`SELECT tag_id FROM tags WHERE tag_name = 'ARCHITXT-MODEL'`).get();
  if (!modelTag) return 0;
  const childTags = db.prepare(`SELECT tag_id FROM tags WHERE tag_parent_id = ?`).all(modelTag.tag_id);
  const tagIds = childTags.map((c) => c.tag_id);
  const linkStmt = db.prepare(`INSERT OR IGNORE INTO mental_model_tags (mm_id, tag_id) VALUES (?, ?)`);
  const templateIds = db.prepare(`SELECT mm_id FROM mental_models WHERE mm_is_template = 'true'`).all();
  let tagged = 0;
  for (const row of templateIds) {
    for (const tagId of tagIds) {
      const res = linkStmt.run(row.mm_id, tagId);
      if (res.changes > 0) tagged++;
    }
  }
  if (tagged > 0) logger.info('Tagged contextual-graph system templates with ARCHITXT-MODEL children', { tagged, children: childTags.length });
  return tagged;
}

/**
 * One-off data repair: remove taxonomy ROOT tags from mental models. Roots
 * (ARCHITXT-MODEL/REFERENCE/CHANGE) are no longer allowed on models — only
 * their children are (same rule as documents). Idempotent (pure DELETE).
 * Runs on both fresh and existing databases.
 */
function pruneModelTaxonomyRootTags(db) {
  const tagsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  const mmtTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mental_model_tags'").get();
  if (!tagsTable || !mmtTable) return 0;
  const res = db.prepare(`
    DELETE FROM mental_model_tags
    WHERE tag_id IN (
      SELECT tag_id FROM tags
      WHERE tag_kind = 'taxonomy' AND tag_parent_id IS NULL
    )
  `).run();
  if (res.changes > 0) logger.info('Pruned taxonomy root tags from mental models (children retained)', { removed: res.changes });
  return res.changes;
}

function dropEntitiesNameUnique(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'entities'").get();
  if (!tableExists) return 0;
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = 'entities'").get()?.sql || '';
  if (!/ent_name\s+TEXT\s+NOT NULL\s+UNIQUE/i.test(sql)) return 0;

  logger.warn('Recreating entities without UNIQUE on ent_name (parent-scoped name uniqueness is enforced in CRUD)');

  const existing = new Set(db.pragma('table_info(entities)').map((c) => c.name));
  const columns = [
    'ent_id', 'ent_type_id', 'ent_entity_id', 'ent_name', 'ent_description', 'ent_aliases',
    'ent_case_match', 'ent_word_boundary_match', 'ent_generated_by', 'ent_created_at', 'ent_updated_at',
  ].filter((c) => existing.has(c));
  const colList = columns.join(', ');

  try {
    db.pragma('foreign_keys = OFF');
    db.exec('DROP TABLE IF EXISTS _entities_new');
    db.exec(`CREATE TABLE _entities_new (
      ent_id INTEGER PRIMARY KEY AUTOINCREMENT,
      ent_type_id INTEGER NOT NULL REFERENCES entity_types(et_id) ON DELETE RESTRICT,
      ent_entity_id TEXT NOT NULL UNIQUE,
      ent_name TEXT NOT NULL,
      ent_description TEXT,
      ent_aliases JSON,
      ent_case_match TEXT DEFAULT 'insensitive' CHECK (ent_case_match IN ('insensitive', 'sensitive')),
      ent_word_boundary_match TEXT DEFAULT 'boundaries' CHECK (ent_word_boundary_match IN ('boundaries', 'no-boundaries')),
      ent_generated_by TEXT CHECK(ent_generated_by IN ('user', 'import')),
      ent_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      ent_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`);
    db.exec(`INSERT INTO _entities_new (${colList}) SELECT ${colList} FROM entities`);
    db.exec('DROP TABLE entities');
    db.exec('ALTER TABLE _entities_new RENAME TO entities');
    const fkCheck = db.pragma('foreign_key_check');
    if (fkCheck && fkCheck.length > 0) {
      logger.warn('Foreign key check found issues after entities recreate', { issues: fkCheck });
    }
    logger.info('Recreated entities without UNIQUE(ent_name)');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function relaxResearchStepsParentCascade(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'research_steps'").get();
  if (!tableExists) {
    return 0;
  }

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='research_steps'").pluck().get();
  if (typeof sql !== 'string') return 0;

  const parentFkPattern = /FOREIGN\s+KEY\s*\(\s*rstep_parent_step_id\s*\)\s*REFERENCES\s+research_steps\s*\(\s*rstep_id\s*\)\s*ON\s+DELETE\s+(CASCADE|SET\s+NULL)/i;
  const match = sql.match(parentFkPattern);
  if (!match) {
    return 0;
  }

  const action = match[1].toUpperCase();
  if (action === 'SET NULL') {
    return 0;
  }

  logger.warn('Recreating research_steps with ON DELETE SET NULL for rstep_parent_step_id');

  // SQLite only supports a limited subset of ALTER TABLE, so recreate the
  // table when adding a column. Existing columns are preserved.
  // The recreated table intentionally drops legacy columns, so copy only the
  // columns present in BOTH the source table and the new table definition.
  const newTableColumns = [
    'rstep_id', 'rs_id', 'rstep_parent_step_id', 'rstep_intent_text', 'rstep_raw_query', 'rstep_selections',
    'rstep_action_type', 'rstep_origin', 'rstep_parameters', 'rstep_viewpoint_ids', 'rstep_envelope',
    'rstep_status', 'rstep_error_message', 'rstep_tool_calls_used', 'rstep_calls',
    'rstep_visible_to_user', 'rstep_created_at'
  ];
  const existing = new Set(db.pragma('table_info(research_steps)').map((c) => c.name));
  const columns = newTableColumns.filter((c) => existing.has(c));
  const colList = columns.join(', ');

  try {
    db.pragma('foreign_keys = OFF');

    db.exec('DROP TABLE IF EXISTS _research_steps_new');
    db.exec(`CREATE TABLE _research_steps_new (
      rstep_id INTEGER PRIMARY KEY AUTOINCREMENT,
      rs_id INTEGER NOT NULL,
      rstep_parent_step_id INTEGER,
      rstep_intent_text TEXT NOT NULL,
      rstep_raw_query TEXT,
      rstep_selections JSON,
      rstep_action_type TEXT NOT NULL,
      rstep_origin TEXT,
      rstep_parameters JSON,
      rstep_viewpoint_ids JSON,
      rstep_envelope JSON,
      rstep_status TEXT,
      rstep_error_message TEXT,
      rstep_tool_calls_used INTEGER DEFAULT 0,
      rstep_calls JSON,
      rstep_visible_to_user INTEGER,
      rstep_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE,
      FOREIGN KEY (rstep_parent_step_id) REFERENCES research_steps(rstep_id) ON DELETE SET NULL
    )`);

    db.exec(`INSERT INTO _research_steps_new (${colList}) SELECT ${colList} FROM research_steps`);
    db.exec('DROP TABLE research_steps');
    db.exec('ALTER TABLE _research_steps_new RENAME TO research_steps');
    db.exec('CREATE INDEX IF NOT EXISTS idx_research_steps_session ON research_steps(rs_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_research_steps_parent ON research_steps(rstep_parent_step_id)');

    const fkCheck = db.pragma('foreign_key_check');
    if (fkCheck && fkCheck.length > 0) {
      logger.warn('Foreign key check found issues after research_steps migration', { issues: fkCheck });
    }

    logger.info('Recreated research_steps with ON DELETE SET NULL');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Remove restrictive CHECK constraints from mental model tables.
 * SQLite doesn't support ALTER TABLE DROP CONSTRAINT, so we recreate
 * the table(s) without the CHECKs and copy the data across.
 *
 * IMPORTANT: dropping mental_models CASCADE-deletes mental_model_tags,
 * and dropping mental_model_entities loses its rows. We save/restore
 * junction rows into temp tables before recreating the parents.
 */
function removeMentalModelCheckConstraints(db) {
  // Existing installs may still have the old CHECK ('json','narrative') on mm_returns.
  // We recreate the table with a foreign-key reference to prompt_templates instead.
  const mentalModelsInfo = {
    name: 'mental_models',
    newDdl: `CREATE TABLE mental_models_new (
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
      mm_returns TEXT,
      mm_concatenation TEXT,
      mm_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      mm_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`,
    columns: ['mm_id', 'mm_ext_id', 'mm_name', 'mm_source_query', 'mm_refresh_after_consolidation', 'mm_refresh_mode', 'mm_exclude_all_mental_models', 'mm_exclude_mental_model_list', 'mm_tags_match_mode', 'mm_is_template', 'mm_max_tokens', 'mm_budget', 'mm_fact_types', 'mm_viewp_description', 'mm_viewp_meta', 'mm_dimension', 'mm_returns', 'mm_concatenation', 'mm_created_at', 'mm_updated_at']
  };

  const mentalModelEntitiesInfo = {
    name: 'mental_model_entities',
    newDdl: `CREATE TABLE mental_model_entities_new (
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
    )`,
    columns: ['ent_id', 'mm_id', 'mm_ent_refresh_mode', 'mm_ent_refresh_after_consolidation', 'mm_ent_exclude_all_mental_models', 'mm_ent_max_tokens', 'mm_ent_created_at', 'mm_ent_updated_at']
  };

  function tableHasConstraint(name) {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
    if (!exists) return false;

    const tableInfo = db.prepare(`PRAGMA table_info(${name})`).all();
    if (!tableInfo.length) return false;

    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").pluck().get(name);
    if (typeof sql !== 'string') return false;

    return ['mm_refresh_mode', 'mm_tags_match_mode', 'mm_ent_refresh_mode', 'mm_returns'].some((colName) => {
      const checkPattern = new RegExp(`CHECK\\s*\\(\\s*${colName}\\s+IN`, 'i');
      const fkPattern = colName === 'mm_returns'
        ? new RegExp(`${colName}\\s+[^,]*REFERENCES`, 'i')
        : null;
      return checkPattern.test(sql) || (fkPattern && fkPattern.test(sql));
    });
  }

  const needsModels = tableHasConstraint(mentalModelsInfo.name);
  const needsEntities = tableHasConstraint(mentalModelEntitiesInfo.name);

  if (!needsModels && !needsEntities) {
    logger.info('No CHECK constraints to remove from mental model tables');
    return 0;
  }

  // Clean up any stale tables left behind by a previous interrupted migration.
  db.exec(`DROP TABLE IF EXISTS mental_models_new`);
  db.exec(`DROP TABLE IF EXISTS mental_model_entities_new`);
  db.exec(`DROP TABLE IF EXISTS _temp_mm_tags`);
  db.exec(`DROP TABLE IF EXISTS _temp_mm_entities`);

  // Save junction rows BEFORE dropping the parent table so CASCADE doesn't delete them.
  const needsJunctionBackup = needsModels || needsEntities;
  if (needsJunctionBackup) {
    logger.warn('Saving mental_model_tags and mental_model_entities before recreating mental model tables');
    db.exec(`DROP TABLE IF EXISTS _temp_mm_tags`);
    db.exec(`CREATE TABLE _temp_mm_tags AS SELECT * FROM mental_model_tags`);
    db.exec(`DROP TABLE IF EXISTS _temp_mm_entities`);
    db.exec(`CREATE TABLE _temp_mm_entities AS SELECT * FROM mental_model_entities`);
  }

  let migrated = 0;

  for (const { name, newDdl, columns } of [mentalModelsInfo, mentalModelEntitiesInfo]) {
    if (!tableHasConstraint(name)) {
      logger.info(`No CHECK constraints to remove from ${name}`);
      continue;
    }

    logger.warn(`Recreating ${name} without CHECK constraints`);
    db.exec(newDdl);
    const colList = columns.join(', ');
    if (name === 'mental_models') {
      const mappedColList = columns.map((c) =>
        c === 'mm_returns' ? "CASE mm_returns WHEN 'json' THEN 'generic' WHEN 'narrative' THEN 'generic' WHEN 'graph-known' THEN 'generic' WHEN 'graph-discovery' THEN 'generic' WHEN 'graph-discovered-only' THEN 'generic' WHEN 'narrative-graph-known' THEN 'generic' WHEN 'narrative-graph-discovery' THEN 'generic' WHEN 'narrative-graph-discovered-only' THEN 'generic' ELSE mm_returns END AS mm_returns" : c
      ).join(', ');
      db.exec(`INSERT INTO ${name}_new (${colList}) SELECT ${mappedColList} FROM ${name}`);
    } else {
      db.exec(`INSERT INTO ${name}_new (${colList}) SELECT ${colList} FROM ${name}`);
    }
    db.exec(`DROP TABLE ${name}`);
    db.exec(`ALTER TABLE ${name}_new RENAME TO ${name}`);
    migrated++;
    logger.info(`Recreated ${name} without CHECK constraints`);
  }

  // Restore saved junction rows now that both parent tables exist.
  if (needsJunctionBackup) {
    logger.warn('Restoring mental_model_tags and mental_model_entities');
    db.exec(`INSERT INTO mental_model_tags (tag_id, mm_id, mm_tag_created_at, mm_tag_updated_at)
             SELECT tag_id, mm_id, mm_tag_created_at, mm_tag_updated_at FROM _temp_mm_tags`);
    db.exec(`DROP TABLE _temp_mm_tags`);

    db.exec(`INSERT INTO mental_model_entities (ent_id, mm_id, mm_ent_refresh_mode, mm_ent_refresh_after_consolidation, mm_ent_exclude_all_mental_models, mm_ent_max_tokens, mm_ent_created_at, mm_ent_updated_at)
             SELECT ent_id, mm_id, mm_ent_refresh_mode, mm_ent_refresh_after_consolidation, mm_ent_exclude_all_mental_models, mm_ent_max_tokens, mm_ent_created_at, mm_ent_updated_at FROM _temp_mm_entities`);
    db.exec(`DROP TABLE _temp_mm_entities`);
  }

  return migrated;
}

/**
 * Remove the column-level UNIQUE constraint on mental_models.mm_template_role.
 *
 * The unlimited 'user_entity_derived' role is meant to be assigned to many
 * mental models (one per User derived entity type), so a blanket UNIQUE
 * constraint is incorrect. We recreate the table without it, then rely on a
 * partial unique index (created by ensureTemplateRoleUniqueIndex) to keep
 * system/user role-based template roles unique at the database level.
 *
 * Superseded by dropLegacyTemplateRoleArtifacts, which removes the column
 * entirely. Kept as a no-op guard so very old databases migrate cleanly.
 */
function removeMentalModelTemplateRoleUnique(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mental_models'").get();
  if (!tableExists) return 0;

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='mental_models'").pluck().get();
  if (typeof sql !== 'string') return 0;

  const hasUnique = /mm_template_role\s+TEXT\s+UNIQUE/i.test(sql);
  if (!hasUnique) return 0;

  logger.warn('Recreating mental_models to remove mm_template_role UNIQUE constraint');

  db.pragma('foreign_keys = OFF');
  try {
    // Save junction rows before dropping the parent table.
    db.exec(`DROP TABLE IF EXISTS _temp_mm_tags`);
    db.exec(`CREATE TABLE _temp_mm_tags AS SELECT * FROM mental_model_tags`);
    db.exec(`DROP TABLE IF EXISTS _temp_mm_entities`);
    db.exec(`CREATE TABLE _temp_mm_entities AS SELECT * FROM mental_model_entities`);

    const cols = new Set(db.prepare('PRAGMA table_info(mental_models)').all().map((r) => r.name));
    const keepCols = [
      'mm_id', 'mm_ext_id', 'mm_name', 'mm_source_query', 'mm_refresh_after_consolidation',
      'mm_refresh_mode', 'mm_exclude_all_mental_models', 'mm_exclude_mental_model_list',
      'mm_tags_match_mode', 'mm_is_template', 'mm_template_role', 'mm_derivation_scope', 'mm_max_tokens',
      'mm_budget', 'mm_fact_types', 'mm_viewp_description', 'mm_viewp_meta',
      'mm_dimension', 'mm_returns', 'mm_concatenation', 'mm_created_at', 'mm_updated_at',
    ].filter((c) => cols.has(c));
    const colList = keepCols.join(', ');

    db.exec(`CREATE TABLE mental_models_new (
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
      mm_template_role TEXT,
      mm_derivation_scope TEXT DEFAULT 'none',
      mm_max_tokens INTEGER DEFAULT 2048,
      mm_budget TEXT DEFAULT 'mid',
      mm_fact_types TEXT,
      mm_viewp_description TEXT,
      mm_viewp_meta JSON,
      mm_dimension TEXT,
      mm_returns TEXT,
      mm_concatenation TEXT,
      mm_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      mm_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`);
    db.exec(`INSERT INTO mental_models_new (${colList}) SELECT ${colList} FROM mental_models`);

    db.exec(`DROP TABLE mental_models`);
    db.exec(`ALTER TABLE mental_models_new RENAME TO mental_models`);

    // Restore junction rows.
    db.exec(`INSERT INTO mental_model_tags (tag_id, mm_id, mm_tag_created_at, mm_tag_updated_at)
             SELECT tag_id, mm_id, mm_tag_created_at, mm_tag_updated_at FROM _temp_mm_tags`);
    db.exec(`DROP TABLE _temp_mm_tags`);
    db.exec(`INSERT INTO mental_model_entities (ent_id, mm_id, mm_ent_refresh_mode, mm_ent_refresh_after_consolidation, mm_ent_exclude_all_mental_models, mm_ent_max_tokens, mm_ent_created_at, mm_ent_updated_at)
             SELECT ent_id, mm_id, mm_ent_refresh_mode, mm_ent_refresh_after_consolidation, mm_ent_exclude_all_mental_models, mm_ent_max_tokens, mm_ent_created_at, mm_ent_updated_at FROM _temp_mm_entities`);
    db.exec(`DROP TABLE _temp_mm_entities`);

    const fkCheck = db.pragma('foreign_key_check');
    if (fkCheck && fkCheck.length > 0) {
      logger.warn('Foreign key check found issues after removing mm_template_role UNIQUE constraint', { issues: fkCheck });
    }

    logger.info('Recreated mental_models without mm_template_role UNIQUE constraint');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Remove the restrictive pt_mode CHECK constraint from prompt_templates.
 * The application validates template modes in code; the database CHECK
 * prevents adding new modes without a full schema migration, which is why
 * it is being dropped.
 */
function removePromptTemplateModeCheck(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='prompt_templates'").get();
  if (!tableExists) return 0;

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='prompt_templates'").pluck().get();
  if (typeof sql !== 'string') return 0;

  const hasModeCheck = /CHECK\s*\(\s*pt_mode\s+IN/i.test(sql);
  const hasDiscoveryColumn = /pt_discovery_allowed/i.test(sql);
  if (!hasModeCheck && !hasDiscoveryColumn) {
    return 0;
  }

  if (hasDiscoveryColumn) {
    logger.warn('Recreating prompt_templates without pt_discovery_allowed column');
  }
  if (hasModeCheck) {
    logger.warn('Recreating prompt_templates without pt_mode CHECK constraint');
  }

  try {
    db.pragma('foreign_keys = OFF');

    db.exec(`CREATE TABLE prompt_templates_new (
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
    )`);

    db.exec(`INSERT INTO prompt_templates_new
      (pt_name, pt_mode, pt_description, pt_body, pt_fragments, pt_variables, pt_examples_heuristic, pt_is_builtin, pt_version, pt_created_at, pt_updated_at)
      SELECT pt_name, pt_mode, pt_description, pt_body, pt_fragments, pt_variables, pt_examples_heuristic, pt_is_builtin, pt_version, pt_created_at, pt_updated_at
      FROM prompt_templates`);

    db.exec('DROP TABLE prompt_templates');
    db.exec('ALTER TABLE prompt_templates_new RENAME TO prompt_templates');

    const fkCheck = db.pragma('foreign_key_check');
    if (fkCheck && fkCheck.length > 0) {
      logger.warn('Foreign key check found issues after prompt_templates migration', { issues: fkCheck });
    }

    logger.info('Recreated prompt_templates without pt_mode CHECK constraint or pt_discovery_allowed column');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Migrate legacy mm_returns values ('json', 'narrative', 'graph-known', etc.)
 * to 'generic' since the old per-mode templates have been replaced by a single
 * universal template with directive-driven output.
 */
function migrateMentalModelReturnsToGeneric(db) {
  const mmTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mental_models'").get();
  if (!mmTableExists) return 0;

  const legacyValues = ['json', 'narrative', 'graph-known', 'graph-discovery', 'graph-discovered-only', 'narrative-graph-known', 'narrative-graph-discovery', 'narrative-graph-discovered-only'];
  const placeholders = legacyValues.map(() => '?').join(',');
  const existingLegacy = db.prepare(`SELECT mm_returns, COUNT(*) as c FROM mental_models WHERE mm_returns IN (${placeholders}) GROUP BY mm_returns`).all(...legacyValues);
  if (!existingLegacy || existingLegacy.length === 0) return 0;

  const update = db.prepare(`UPDATE mental_models SET mm_returns = 'generic' WHERE mm_returns IN (${placeholders})`);
  const result = update.run(...legacyValues);
  logger.info(`Migrated ${result.changes} mental model(s) from legacy mm_returns to 'generic'`, { legacyValues, counts: existingLegacy });
  return result.changes;
}

/**
 * Ensure the FTS index for documents exists and is backfilled.
 * Delegates to the search adapter so the migration engine stays free of
 * SQLite FTS5 specifics.
 */
function ensureDocumentsFts(db) {
  const result = createFtsIndex(db);
  return result.success ? result.data : false;
}

/**
 * Drop dormant research_artifacts and research_artifact_outputs tables.
 * They were never wired to any CRUD, route or service, so it is safe to
 * remove them from existing databases.
 */
function dropDormantResearchArtifactTables(db) {
  let dropped = 0;
  const tables = ['research_artifact_outputs', 'research_artifacts'];
  for (const name of tables) {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
    if (exists) {
      db.exec(`DROP TABLE IF EXISTS ${name}`);
      logger.info(`Dropped dormant table: ${name}`, { service: 'schema' });
      dropped++;
    }
  }
  return dropped;
}

/**
 * Widen the tags.tag_generated_by CHECK constraint to allow 'system'.
 * SQLite cannot alter a CHECK, so the table is recreated with the widened
 * constraint and all rows copied across. document_tags references tags(tag_id)
 * with ON DELETE CASCADE, so its rows are preserved via a temp-table backup.
 */
function extendTagsGeneratedByCheck(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  if (!tableExists) return 0;

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tags'").pluck().get();
  if (typeof sql !== 'string') return 0;
  // Already migrated (fresh DDL or previous run) — nothing to do.
  if (sql.includes("'system'")) return 0;
  if (!sql.includes('tag_generated_by')) return 0;

  logger.warn('Recreating tags to widen tag_generated_by CHECK with system');

  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`DROP TABLE IF EXISTS tags_new`);
    db.exec(`CREATE TABLE tags_new (
      tag_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tag_name TEXT UNIQUE,
      tag_generated_by TEXT CHECK(tag_generated_by IN ('user', 'import', 'system')),
      tag_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      tag_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`);
    // Dedupe by tag_name (old tables allowed duplicate names) keeping the
    // lowest tag_id so junction references stay valid; then the UNIQUE
    // constraint on tags_new.tag_name cannot fire.
    db.exec(`INSERT INTO tags_new (tag_id, tag_name, tag_generated_by, tag_created_at, tag_updated_at)
             SELECT MIN(tag_id), tag_name, tag_generated_by, MIN(tag_created_at), MAX(tag_updated_at)
             FROM tags GROUP BY tag_name`);
    // Preserve junction rows across the parent drop (CASCADE would delete them).
    const dtExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='document_tags'").get();
    if (dtExists) {
      db.exec(`DROP TABLE IF EXISTS _temp_document_tags`);
      db.exec(`CREATE TABLE _temp_document_tags AS SELECT * FROM document_tags`);
    }
    db.exec(`DROP TABLE tags`);
    db.exec(`ALTER TABLE tags_new RENAME TO tags`);
    if (dtExists) {
      db.exec(`INSERT OR IGNORE INTO document_tags (tag_id, doc_id, doc_tag_created_at, doc_tag_updated_at)
               SELECT tag_id, doc_id, doc_tag_created_at, doc_tag_updated_at FROM _temp_document_tags`);
      db.exec(`DROP TABLE IF EXISTS _temp_document_tags`);
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
  logger.info('tags recreated with tag_generated_by CHECK including system');
  return 1;
}

/**
 * Migrate the legacy generic system document tag (ARCHITXT-DOC) onto the
 * ARCHITXT-COMPONENT-DESIGN taxonomy child. Idempotent: rows are moved, then
 * the old tag is deleted (document_tags rows are removed beforehand so the
 * system-tag delete guard does not reject on linked rows).
 */
function migrateLegacyDocSourceTag(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  if (!tableExists) return 0;
  const legacy = getTagByName(db, 'ARCHITXT-DOC').data;
  const modern = getTagByName(db, 'ARCHITXT-COMPONENT-DESIGN').data;
  if (!legacy || !modern) return 0;
  db.prepare(`UPDATE OR IGNORE document_tags SET tag_id = ? WHERE tag_id = ?`).run(modern.tag_id, legacy.tag_id);
  db.prepare(`DELETE FROM document_tags WHERE tag_id = ?`).run(legacy.tag_id);
  db.prepare(`DELETE FROM tags WHERE tag_id = ?`).run(legacy.tag_id);
  return 1;
}

/**
 * Remove all system ARCHITXT-SCOPE-* tags (feat/v057, unreleased). MODEL/
 * REFERENCE/CHANGE are 1:1 with their scope, so system scope tags carry no
 * extra information — scopes are now user-defined only. document_tags rows
 * pointing at them are deleted first so the system-tag delete guard passes.
 * User-defined scopes (tag_generated_by != 'system') are kept. Idempotent.
 */
const LEGACY_SCOPE_NAMES = [
  'ARCHITXT-SCOPE-GLOBAL',
  'ARCHITXT-SCOPE-DEFAULT',
  'ARCHITXT-SCOPE-MODEL',
  'ARCHITXT-SCOPE-REFERENCE',
  'ARCHITXT-SCOPE-CHANGE',
];
function migrateLegacyScopeTags(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  if (!tableExists) return 0;
  let touched = 0;
  for (const name of LEGACY_SCOPE_NAMES) {
    const row = getTagByName(db, name).data;
    if (!row) continue;
    db.prepare(`DELETE FROM document_tags WHERE tag_id = ?`).run(row.tag_id);
    db.prepare(`DELETE FROM tags WHERE tag_id = ?`).run(row.tag_id);
    touched++;
  }
  return touched;
}

/**
 * One-off data repair (feat/v057): align document taxonomy tags with the new
 * root/child mutual-exclusion rule. Legacy installs carry root+child pairs
 * (e.g. ARCHITXT-MODEL + ARCHITXT-COMPONENT-DESIGN). Under the new rule the
 * child is the fine-grained scope (matching fresh seeds, which stamp only the
 * child), so the redundant root link is removed and the child is kept.
 * Idempotent (pure DELETE). Runs on both fresh and existing databases.
 */
function pruneRedundantTaxonomyChildren(db) {
  const tagsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  const dtTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='document_tags'").get();
  if (!tagsTable || !dtTable) return 0;
  const res = db.prepare(`
    DELETE FROM document_tags
    WHERE tag_id IN (
      SELECT r.tag_id
      FROM document_tags dtr
      JOIN tags r ON r.tag_id = dtr.tag_id
      JOIN document_tags dtc ON dtc.doc_id = dtr.doc_id
      JOIN tags c ON c.tag_id = dtc.tag_id
      WHERE r.tag_kind = 'taxonomy'
        AND c.tag_kind = 'taxonomy'
        AND r.tag_parent_id IS NULL
        AND c.tag_parent_id = r.tag_id
    )
  `).run();
  if (res.changes > 0) logger.info('Pruned redundant taxonomy root tags from documents (child retained)', { removed: res.changes });
  return res.changes;
}

/**
 * Backfill taxonomy tags for documents created before the taxonomy meta
 * layer: every document gets its child tag matching its legacy
 * doc_source_type (e.g. document -> ARCHITXT-COMPONENT-DESIGN). The root is
 * deliberately NOT attached — root and child are mutually exclusive, and the
 * child alone preserves the precise scope grain. No scope tags — scopes are
 * user-defined only. Idempotent via INSERT OR IGNORE.
 */
function backfillDocTaxonomyScopeTags(db) {
  const tagsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  const docsTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='documents'").get();
  const dtTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='document_tags'").get();
  if (!tagsTable || !docsTable || !dtTable) return 0;
  const childBySource = Object.fromEntries(
    Object.entries(SYSTEM_SOURCE_TAGS).map(([k, name]) => [k, getTagByName(db, name)?.data ?? null])
  );
  const addTag = db.prepare(`INSERT OR IGNORE INTO document_tags (tag_id, doc_id) VALUES (?, ?)`);
  let linked = 0;
  // Only backfill documents that have NO taxonomy tags at all — never touch
  // docs whose taxonomy was set (or corrected) through the UI/API, otherwise
  // a restart would re-add e.g. MODEL/Component Design onto a CHANGE doc.
  const docsWithoutTax = db.prepare(`
    SELECT d.doc_id, d.doc_source_type FROM documents d
    WHERE NOT EXISTS (
      SELECT 1 FROM document_tags dt
      JOIN tags t ON t.tag_id = dt.tag_id
      WHERE dt.doc_id = d.doc_id AND t.tag_kind = 'taxonomy'
    )
  `).all();
  for (const row of docsWithoutTax) {
    const child = childBySource[row.doc_source_type] ?? childBySource.document;
    if (child?.tag_id) addTag.run(child.tag_id, row.doc_id);
    linked++;
  }
  return linked > 0 ? 1 : 0;
}

/**
 * Widen the contexts.ctxt_generated_by CHECK to allow 'system' (system context
 * rows). SQLite cannot alter a CHECK, so the table is recreated and all rows
 * copied across, mirroring extendTagsGeneratedByCheck. Idempotent.
 */
function extendContextsGeneratedByCheck(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contexts'").get();
  if (!tableExists) return 0;

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='contexts'").pluck().get();
  if (typeof sql !== 'string') return 0;
  // Already migrated (fresh DDL or previous run) — nothing to do.
  if (sql.includes("'system'")) return 0;
  if (!sql.includes('ctxt_generated_by')) return 0;

  logger.warn('Recreating contexts to widen ctxt_generated_by CHECK with system');

  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`DROP TABLE IF EXISTS contexts_new`);
    db.exec(`CREATE TABLE contexts_new (
      ctxt_id INTEGER PRIMARY KEY AUTOINCREMENT,
      ctxt_desc TEXT,
      ctxt_generated_by TEXT CHECK(ctxt_generated_by IN ('user', 'import', 'system')),
      ctxt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      ctxt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`);
    db.exec(`INSERT INTO contexts_new (ctxt_id, ctxt_desc, ctxt_generated_by, ctxt_created_at, ctxt_updated_at)
             SELECT ctxt_id, ctxt_desc, ctxt_generated_by, ctxt_created_at, ctxt_updated_at FROM contexts`);
    db.exec(`DROP TABLE contexts`);
    db.exec(`ALTER TABLE contexts_new RENAME TO contexts`);
    // documents.ctxt_id / doc_system_ctxt_id FK references are re-attached by the
    // documents recreate in extendDocumentsSourceTypeCheck (or already match).
  } finally {
    db.pragma('foreign_keys = ON');
  }
  logger.info('contexts recreated with ctxt_generated_by CHECK including system');
  return 1;
}

/**
 * Seed the system context rows (system-trace, system-repository) from the code
 * constants and assign each existing document its immutable system context via
 * doc_system_ctxt_id, derived from its effective source type. Idempotent upsert
 * on every boot — never touches user rows. Runs in BOTH the fresh-install and
 * additive-migration branches.
 */
function ensureSystemContextRows(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contexts'").get();
  if (!tableExists) return 0;
  const colExists = db.prepare("PRAGMA table_info(documents)").all().some((c) => c.name === 'doc_system_ctxt_id');
  const nameToId = new Map();
  let touched = 0;
  for (const sys of Object.values(SYSTEM_CONTEXT_BY_SOURCE_TYPE)) {
    // The seed-owned system rows are looked up by name marker, not by exact
    // text, so a changed code constant still finds (and heals) the existing row.
    const existing = db.prepare(
      `SELECT ctxt_id, ctxt_desc FROM contexts WHERE ctxt_generated_by = 'system' AND ctxt_desc LIKE ? ORDER BY ctxt_id LIMIT 1`
    ).get(`%(${sys.name}):%`);
    if (existing) {
      // Backfill generated_by if an old row lacks 'system' (shouldn't happen, be safe).
      const row = db.prepare(`SELECT ctxt_generated_by FROM contexts WHERE ctxt_id = ?`).get(existing.ctxt_id);
      if (row && row.ctxt_generated_by !== 'system') {
        db.prepare(`UPDATE contexts SET ctxt_generated_by = 'system' WHERE ctxt_id = ?`).run(existing.ctxt_id);
        touched++;
      }
      nameToId.set(sys.name, existing.ctxt_id);
      // Keep the seeded system text in sync with the code constant — these rows
      // are seed-owned (PUT on them is 403), never user-edited, so the upsert
      // also heals rows seeded by an older version with different text.
      db.prepare(`UPDATE contexts SET ctxt_desc = ?, ctxt_updated_at = CURRENT_TIMESTAMP WHERE ctxt_id = ? AND ctxt_desc <> ?`)
        .run(sys.text, existing.ctxt_id, sys.text);
    } else {
      const id = db.prepare(
        `INSERT INTO contexts (ctxt_desc, ctxt_generated_by) VALUES (?, 'system')`
      ).run(sys.text).lastInsertRowid;
      nameToId.set(sys.name, id);
      touched++;
    }
  }
  if (colExists) {
    // Backfill doc_system_ctxt_id from the effective source type (taxonomy child
    // tag wins over the legacy column, same rule as effectiveDocSourceType).
    const rows = db.prepare(`
      SELECT d.doc_id, COALESCE(
        (SELECT t.tag_source_type FROM document_tags dt
         JOIN tags t ON dt.tag_id = t.tag_id
         WHERE dt.doc_id = d.doc_id AND t.tag_kind = 'taxonomy' AND t.tag_parent_id IS NOT NULL
           AND t.tag_source_type IN ('document','trace','repository')
         ORDER BY t.tag_source_type = 'trace' DESC, t.tag_source_type = 'repository' DESC LIMIT 1),
        d.doc_source_type, 'document') AS eff
      FROM documents d WHERE d.doc_system_ctxt_id IS NULL
    `).all();
    const upd = db.prepare(`UPDATE documents SET doc_system_ctxt_id = ? WHERE doc_id = ?`);
    for (const r of rows) {
      const sys = SYSTEM_CONTEXT_BY_SOURCE_TYPE[r.eff];
      if (sys && nameToId.has(sys.name)) {
        upd.run(nameToId.get(sys.name), r.doc_id);
        touched++;
      }
    }
  }
  return touched;
}

/**
 * Seed the taxonomy base types, their built-in children, and the standard
 * scopes as system tags. Idempotent: existing rows are backfilled with
 * kind/parent/display metadata when missing.
 */
function ensureTaxonomyAndScopeTags(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tags'").get();
  if (!tableExists) return 0;
  let touched = 0;
  const upsert = (name, kind, parentId, displayName, description, sourceType = null) => {
    const existing = getTagByName(db, name);
    if (existing?.data) {
      const row = existing.data;
      const needs =
        row.tag_kind !== kind ||
        (row.tag_parent_id ?? null) !== (parentId ?? null) ||
        !row.tag_display_name ||
        !row.tag_description ||
        (row.tag_source_type ?? null) !== sourceType;
      if (needs) {
        db.prepare(
          `UPDATE tags SET tag_kind = ?, tag_parent_id = ?, tag_display_name = COALESCE(tag_display_name, ?),
             tag_description = COALESCE(tag_description, ?), tag_source_type = ?,
             tag_updated_at = CURRENT_TIMESTAMP WHERE tag_id = ?`
        ).run(kind, parentId ?? null, displayName, description, sourceType, row.tag_id);
        touched++;
      }
      return row.tag_id;
    }
    const id = db.prepare(
      `INSERT INTO tags (tag_name, tag_generated_by, tag_display_name, tag_description, tag_kind, tag_parent_id, tag_source_type)
       VALUES (?, 'system', ?, ?, ?, ?, ?)`
    ).run(name, displayName, description, kind, parentId ?? null, sourceType).lastInsertRowid;
    touched++;
    return id;
  };
  for (const base of TAXONOMY_BASE_TYPES) {
    const baseId = upsert(base.name, 'taxonomy', null, base.display_name, base.description);
    for (const child of base.children) {
      upsert(child.name, 'taxonomy', baseId, child.display_name, child.description, child.source_type ?? null);
    }
  }
  for (const scope of SYSTEM_SCOPES) {
    upsert(scope.name, 'scope', null, scope.display_name, scope.description);
  }
  return touched;
}

/**
 * Extend the documents.doc_source_type CHECK constraint to allow 'repository'.
 * SQLite cannot alter a CHECK, so the table is recreated with the widened
 * constraint and all rows copied across. The documents_fts external-content
 * table keys on doc_id rowid, so it is rebuilt afterwards by ensureDocumentsFts.
 */
function extendDocumentsSourceTypeCheck(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='documents'").get();
  if (!tableExists) return 0;

  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='documents'").pluck().get();
  if (typeof sql !== 'string') return 0;
  // Already migrated (fresh DDL or previous run) — nothing to do.
  if (sql.includes("'repository'")) return 0;
  if (!sql.includes('doc_source_type')) return 0;

  logger.warn('Recreating documents to widen doc_source_type CHECK with repository');

  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`DROP TABLE IF EXISTS documents_new`);
    db.exec(`CREATE TABLE documents_new (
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
      FOREIGN KEY (ctxt_id) REFERENCES contexts(ctxt_id) ON DELETE SET NULL,
      FOREIGN KEY (doc_system_ctxt_id) REFERENCES contexts(ctxt_id) ON DELETE SET NULL
    )`);

    const columns = db.prepare("PRAGMA table_info(documents)").all().map((r) => r.name);
    // The new table is the canonical DDL; the live table may have legacy columns
    // (e.g. doc_title) that no longer exist — copy only the shared columns.
    const newColumns = db.prepare("PRAGMA table_info(documents_new)").all().map((r) => r.name);
    const colList = columns.filter((c) => newColumns.includes(c)).join(', ');
    db.exec(`INSERT INTO documents_new (${colList}) SELECT ${colList} FROM documents`);
    db.exec('DROP TABLE documents');
    db.exec('ALTER TABLE documents_new RENAME TO documents');

    // External-content FTS now points at a dropped table — rebuild it.
    db.exec('DROP TABLE IF EXISTS documents_fts');

    logger.info('documents recreated with doc_source_type CHECK including repository');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function ensureMissingColumns(db) {
  const migrations = [
    {
      table: 'documents',
      columns: [
        {
          name: 'doc_processing_options',
          ddl: 'ALTER TABLE documents ADD COLUMN doc_processing_options JSON'
        },
        {
          name: 'doc_source_type',
          ddl: "ALTER TABLE documents ADD COLUMN doc_source_type TEXT DEFAULT 'document' CHECK(doc_source_type IN ('document', 'trace'))"
        },
        {
          name: 'doc_system_ctxt_id',
          ddl: 'ALTER TABLE documents ADD COLUMN doc_system_ctxt_id INTEGER REFERENCES contexts(ctxt_id) ON DELETE SET NULL'
        }
      ]
    },
    {
      table: 'mcp_tool_calls',
      columns: [
        {
          name: 'mtc_session',
          ddl: 'ALTER TABLE mcp_tool_calls ADD COLUMN mtc_session TEXT'
        }
      ]
    },
    {
      table: 'trace_profiles',
      columns: [
        {
          name: 'tfp_versions',
          ddl: 'ALTER TABLE trace_profiles ADD COLUMN tfp_versions JSON'
        },
        {
          name: 'tfp_used_version_id',
          ddl: 'ALTER TABLE trace_profiles ADD COLUMN tfp_used_version_id INTEGER'
        },
        {
          name: 'tfp_config_updated_at',
          ddl: 'ALTER TABLE trace_profiles ADD COLUMN tfp_config_updated_at TIMESTAMP'
        }
      ]
    },
    {
      table: 'servers',
      columns: [
        {
          name: 'svr_contextual_graph_banks',
          ddl: 'ALTER TABLE servers ADD COLUMN svr_contextual_graph_banks JSON'
        },
        {
          name: 'svr_mcp_default',
          ddl: 'ALTER TABLE servers ADD COLUMN svr_mcp_default INTEGER DEFAULT 0 NOT NULL'
        },
        {
          name: 'svr_mcp_default_bank',
          ddl: 'ALTER TABLE servers ADD COLUMN svr_mcp_default_bank TEXT'
        }
      ]
    },
    {
      table: 'pending_operations',
      columns: [
        {
          name: 'pop_rs_id',
          ddl: 'ALTER TABLE pending_operations ADD COLUMN pop_rs_id INTEGER'
        },
        {
          name: 'pop_rstep_id',
          ddl: 'ALTER TABLE pending_operations ADD COLUMN pop_rstep_id INTEGER'
        },
        {
          name: 'pop_result',
          ddl: 'ALTER TABLE pending_operations ADD COLUMN pop_result JSON'
        }
      ]
    },
    {
      table: 'research_sessions',
      columns: [
        {
          name: 'rs_server_id',
          ddl: 'ALTER TABLE research_sessions ADD COLUMN rs_server_id INTEGER REFERENCES servers(svr_id) ON DELETE SET NULL'
        },
        {
          name: 'rs_scope_entity_ids',
          ddl: 'ALTER TABLE research_sessions ADD COLUMN rs_scope_entity_ids JSON'
        },
        {
          name: 'rs_agent_context',
          ddl: 'ALTER TABLE research_sessions ADD COLUMN rs_agent_context JSON'
        }
      ]
    },
    {
      table: 'views',
      columns: [
        {
          name: 'view_description',
          ddl: 'ALTER TABLE views ADD COLUMN view_description TEXT'
        },
        {
          name: 'view_group_id',
          ddl: 'ALTER TABLE views ADD COLUMN view_group_id TEXT REFERENCES view_groups(vgrp_id) ON DELETE CASCADE'
        }
      ]
    },
    {
      table: 'view_groups',
      columns: [
        {
          name: 'vgrp_description',
          ddl: 'ALTER TABLE view_groups ADD COLUMN vgrp_description TEXT'
        }
      ]
    },
    {
      table: 'research_steps',
      columns: [
        {
          name: 'rstep_description',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_description TEXT'
        },
        {
          name: 'rstep_updated_at',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_updated_at TIMESTAMP'
        }
      ]
    },
    {
      table: 'research_steps',
      columns: [
        {
          name: 'rstep_status',
          ddl: "ALTER TABLE research_steps ADD COLUMN rstep_status TEXT DEFAULT 'running'"
        },
        {
          name: 'rstep_error_message',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_error_message TEXT'
        },
        {
          name: 'rstep_calls',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_calls JSON'
        },
        {
          name: 'rstep_raw_query',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_raw_query TEXT'
        },
        {
          name: 'rstep_envelope',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_envelope JSON'
        },
        {
          name: 'rstep_title',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_title TEXT'
        },
        {
          name: 'rstep_origin',
          ddl: "ALTER TABLE research_steps ADD COLUMN rstep_origin TEXT NOT NULL DEFAULT 'user'"
        },
        {
          name: 'rstep_visible_to_user',
          ddl: 'ALTER TABLE research_steps ADD COLUMN rstep_visible_to_user INTEGER DEFAULT 1'
        }
      ]
    },
    {
      table: 'mental_models',
      columns: [
        {
          name: 'mm_tags_match_mode',
          ddl: "ALTER TABLE mental_models ADD COLUMN mm_tags_match_mode TEXT DEFAULT 'any_strict'"
        },
        {
          name: 'mm_max_tokens',
          ddl: 'ALTER TABLE mental_models ADD COLUMN mm_max_tokens INTEGER DEFAULT 2048'
        },
        {
          name: 'mm_viewp_description',
          ddl: 'ALTER TABLE mental_models ADD COLUMN mm_viewp_description TEXT'
        },
        {
          name: 'mm_viewp_meta',
          ddl: 'ALTER TABLE mental_models ADD COLUMN mm_viewp_meta JSON'
        },
        {
          name: 'mm_dimension',
          ddl: 'ALTER TABLE mental_models ADD COLUMN mm_dimension TEXT'
        },
        {
          name: 'mm_returns',
          ddl: "ALTER TABLE mental_models ADD COLUMN mm_returns TEXT DEFAULT 'narrative'"
        },
        {
          name: 'mm_concatenation',
          ddl: "ALTER TABLE mental_models ADD COLUMN mm_concatenation TEXT DEFAULT 'compile' CHECK (mm_concatenation IN ('merge', 'compile'))"
        },
        {
          name: 'mm_derivation_scope',
          ddl: "ALTER TABLE mental_models ADD COLUMN mm_derivation_scope TEXT DEFAULT 'none' CHECK (mm_derivation_scope IN ('node', 'edge', 'none'))"
        },
        {
          name: 'mm_budget',
          ddl: "ALTER TABLE mental_models ADD COLUMN mm_budget TEXT DEFAULT 'mid' CHECK (mm_budget IN ('low', 'mid', 'high'))"
        },
        {
          name: 'mm_fact_types',
          ddl: 'ALTER TABLE mental_models ADD COLUMN mm_fact_types TEXT'
        }
      ]
    },
    {
      table: 'mental_model_entities',
      columns: [
        {
          name: 'mm_ent_max_tokens',
          ddl: 'ALTER TABLE mental_model_entities ADD COLUMN mm_ent_max_tokens INTEGER DEFAULT 2048'
        }
      ]
    },
    {
      table: 'entity_types',
      columns: [
        {
          name: 'et_word_boundary_match',
          ddl: "ALTER TABLE entity_types ADD COLUMN et_word_boundary_match TEXT DEFAULT 'boundaries' CHECK (et_word_boundary_match IN ('boundaries', 'no-boundaries'))"
        },
        {
          name: 'et_uses_entity_id_pattern',
          ddl: 'ALTER TABLE entity_types ADD COLUMN et_uses_entity_id_pattern INTEGER DEFAULT 0 CHECK (et_uses_entity_id_pattern IN (0, 1))'
        },
        {
          name: 'et_id_format_prefix',
          ddl: 'ALTER TABLE entity_types ADD COLUMN et_id_format_prefix TEXT'
        },
        {
          name: 'et_min_id_digits',
          ddl: 'ALTER TABLE entity_types ADD COLUMN et_min_id_digits INTEGER DEFAULT 3 CHECK (et_min_id_digits BETWEEN 1 AND 10)'
        },
        {
          name: 'et_id_separator',
          ddl: "ALTER TABLE entity_types ADD COLUMN et_id_separator TEXT"
        },
        {
          name: 'et_c4_element',
          ddl: 'ALTER TABLE entity_types ADD COLUMN et_c4_element TEXT'
        },
        {
          name: 'et_archimate_element',
          ddl: 'ALTER TABLE entity_types ADD COLUMN et_archimate_element TEXT'
        },
        {
          name: 'et_likec4_shape',
          ddl: 'ALTER TABLE entity_types ADD COLUMN et_likec4_shape TEXT'
        }
      ]
    },
    {
      table: 'entities',
      columns: [
        {
          name: 'ent_word_boundary_match',
          ddl: "ALTER TABLE entities ADD COLUMN ent_word_boundary_match TEXT DEFAULT 'boundaries' CHECK (ent_word_boundary_match IN ('boundaries', 'no-boundaries'))"
        }
      ]
    },
    {
      table: 'contextual_graph_jobs',
      columns: [
        {
          name: 'cgj_logs',
          ddl: "ALTER TABLE contextual_graph_jobs ADD COLUMN cgj_logs JSON NOT NULL DEFAULT '[]'"
        },
        {
          name: 'cgj_updated_at',
          ddl: 'ALTER TABLE contextual_graph_jobs ADD COLUMN cgj_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL'
        }
      ]
    },
    {
      table: 'edge_types',
      columns: [
        {
          name: 'edt_id',
          ddl: 'ALTER TABLE edge_types ADD COLUMN edt_id INTEGER PRIMARY KEY AUTOINCREMENT'
        },
        {
          name: 'edt_type_name',
          ddl: 'ALTER TABLE edge_types ADD COLUMN edt_type_name TEXT NOT NULL UNIQUE'
        },
        {
          name: 'edt_description',
          ddl: 'ALTER TABLE edge_types ADD COLUMN edt_description TEXT'
        },
        {
          name: 'edt_c4_description',
          ddl: 'ALTER TABLE edge_types ADD COLUMN edt_c4_description TEXT'
        },
        {
          name: 'edt_archimate_relationship',
          ddl: 'ALTER TABLE edge_types ADD COLUMN edt_archimate_relationship TEXT'
        },
        {
          name: 'edt_created_at',
          ddl: "ALTER TABLE edge_types ADD COLUMN edt_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL"
        },
        {
          name: 'edt_updated_at',
          ddl: "ALTER TABLE edge_types ADD COLUMN edt_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL"
        }
      ]
    },
    {
      table: 'mcp_tool_calls',
      columns: [
        {
          name: 'mtc_result_preview',
          ddl: 'ALTER TABLE mcp_tool_calls ADD COLUMN mtc_result_preview TEXT'
        },
        {
          name: 'mtc_mode',
          ddl: 'ALTER TABLE mcp_tool_calls ADD COLUMN mtc_mode TEXT'
        },
        {
          name: 'mtc_params',
          ddl: 'ALTER TABLE mcp_tool_calls ADD COLUMN mtc_params TEXT'
        },
        {
          name: 'mtc_client',
          ddl: 'ALTER TABLE mcp_tool_calls ADD COLUMN mtc_client TEXT'
        }
      ]
    },
    {
      table: 'tags',
      columns: [
        {
          name: 'tag_display_name',
          ddl: 'ALTER TABLE tags ADD COLUMN tag_display_name TEXT'
        },
        {
          name: 'tag_description',
          ddl: 'ALTER TABLE tags ADD COLUMN tag_description TEXT'
        },
        {
          name: 'tag_kind',
          ddl: 'ALTER TABLE tags ADD COLUMN tag_kind TEXT'
        },
        {
          name: 'tag_parent_id',
          ddl: 'ALTER TABLE tags ADD COLUMN tag_parent_id INTEGER REFERENCES tags(tag_id) ON DELETE SET NULL'
        },
        {
          name: 'tag_source_type',
          ddl: 'ALTER TABLE tags ADD COLUMN tag_source_type TEXT'
        }
      ]
    }
  ];

  const existingColumns = (table) => {
    return new Set(
      db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)
    );
  };

  let addedCount = 0;
  for (const { table, columns } of migrations) {
    const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table);
    if (!tableExists) continue;

    const cols = existingColumns(table);
    for (const { name, ddl } of columns) {
      if (!cols.has(name)) {
        // Older SQLite versions do not support IF NOT EXISTS on ADD COLUMN, so
        // ignore duplicate-column errors instead of crashing. This also makes
        // concurrent initialization safe across parallel test workers/processes.
        try {
          db.exec(ddl);
        } catch (err) {
          const isDuplicateColumn = err?.message?.toLowerCase().includes("duplicate column name");
          if (!isDuplicateColumn) throw err;
        }
        logger.info(`Added missing column: ${table}.${name}`);
        addedCount++;
      }
    }
  }
  return addedCount;
}

/**
 * Normalize entity case/boundary match data after schema upgrades.
 *
 * - Backfills entity_types with NULL case/boundary defaults to the schema defaults.
 * - Clears entity-level overrides that are identical to the type default so
 *   the entity inherits from the type instead of redundantly overriding it.
 *
 * Idempotent: running twice produces no changes the second time.
 */
function normalizeEntityMatchInheritance(db) {
  const cols = new Set(db.prepare("PRAGMA table_info(entity_types)").all().map((r) => r.name));
  if (!cols.has('et_case_match') || !cols.has('et_word_boundary_match')) {
    return 0;
  }

  let changes = 0;

  // Ensure every entity type has explicit defaults rather than relying on
  // implicit schema defaults.
  const typeFill = db.prepare(`
    UPDATE entity_types
    SET et_case_match = COALESCE(et_case_match, 'insensitive'),
        et_word_boundary_match = COALESCE(et_word_boundary_match, 'boundaries')
    WHERE et_case_match IS NULL
       OR et_word_boundary_match IS NULL
  `);
  const typeFillChanges = typeFill.run().changes;
  if (typeFillChanges > 0) {
    logger.info(`Backfilled ${typeFillChanges} entity type default(s) for case/boundary`);
    changes += typeFillChanges;
  }

  // Backfill entity-level NULL case/boundary values from the type defaults.
  // This denormalizes the effective values into the entities table for upgraded
  // installations, so queries can read them directly without coalescing.
  const entityCols = new Set(db.prepare("PRAGMA table_info(entities)").all().map((r) => r.name));
  if (entityCols.has('ent_case_match') && entityCols.has('ent_word_boundary_match')) {
    const entityFill = db.prepare(`
      UPDATE entities
      SET ent_case_match = COALESCE(ent_case_match, (
        SELECT t.et_case_match FROM entity_types t WHERE t.et_id = entities.ent_type_id
      )),
          ent_word_boundary_match = COALESCE(ent_word_boundary_match, (
        SELECT t.et_word_boundary_match FROM entity_types t WHERE t.et_id = entities.ent_type_id
      ))
      WHERE ent_case_match IS NULL
         OR ent_word_boundary_match IS NULL
    `);
    const entityFillChanges = entityFill.run().changes;
    if (entityFillChanges > 0) {
      logger.info(`Backfilled ${entityFillChanges} entity match value(s) from type defaults`);
      changes += entityFillChanges;
    }
  }

  return changes;
}

/**
 * Repair a broken rs_server_id foreign key created by the original v0.3.6
 * migration that referenced servers(server_id) instead of servers(svr_id).
 * SQLite only reports the mismatch on insert, so we recreate the table with
 * the correct FK, preserving all existing rows and related child tables.
 */
function ensureResearchSessionsServerFk(db) {
  const fkList = db.prepare("PRAGMA foreign_key_list(research_sessions)").all();
  const serverFk = fkList.find((fk) => fk.from === 'rs_server_id');
  if (!serverFk) return 0;
  if (serverFk.table === 'servers' && serverFk.to === 'svr_id') return 0;

  logger.warn('Recreating research_sessions to fix rs_server_id foreign key target');
  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      CREATE TABLE _research_sessions_new (
        rs_id INTEGER PRIMARY KEY AUTOINCREMENT,
        rs_title TEXT NOT NULL,
        rs_description TEXT,
        rs_server_id INTEGER,
        rs_bank_id TEXT NOT NULL,
        rs_viewpoint_ids JSON NOT NULL,
        rs_scope_entity_ids JSON,
        rs_status TEXT NOT NULL DEFAULT 'active',
        rs_current_step_id INTEGER,
        rs_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        rs_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        FOREIGN KEY (rs_server_id) REFERENCES servers(svr_id) ON DELETE SET NULL,
        FOREIGN KEY (rs_current_step_id) REFERENCES research_steps(rstep_id) ON DELETE SET NULL
      )
    `);

    const columns = [
      'rs_id', 'rs_title', 'rs_description', 'rs_server_id', 'rs_bank_id',
      'rs_viewpoint_ids', 'rs_scope_entity_ids', 'rs_status', 'rs_current_step_id', 'rs_created_at', 'rs_updated_at'
    ];
    const colList = columns.join(', ');
    db.exec(`INSERT INTO _research_sessions_new (${colList}) SELECT ${colList} FROM research_sessions`);
    db.exec('DROP TABLE research_sessions');
    db.exec('ALTER TABLE _research_sessions_new RENAME TO research_sessions');

    db.exec('CREATE INDEX IF NOT EXISTS idx_research_sessions_bank_id ON research_sessions(rs_bank_id)');

    logger.info('research_sessions recreated with rs_server_id -> servers(svr_id)');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

function migrateLegacyStepsToEnvelopeAndDropLegacyColumns(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='research_steps'").get();
  if (!tableExists) return 0;

  const cols = new Set(db.prepare("PRAGMA table_info(research_steps)").all().map((r) => r.name));
  const hasCanvas = cols.has('rstep_canvas_state');
  const hasSynthesis = cols.has('rstep_synthesis');
  const hasEnvelope = cols.has('rstep_envelope');

  if (!hasCanvas && !hasSynthesis) return 0;

  if (hasEnvelope) {
    // Backfill rows that have legacy split fields but no unified envelope.
    const pending = db.prepare(`
      SELECT rstep_id, rstep_synthesis, rstep_canvas_state
      FROM research_steps
      WHERE rstep_envelope IS NULL AND (rstep_synthesis IS NOT NULL OR rstep_canvas_state IS NOT NULL)
    `).all();

    const update = db.prepare(`
      UPDATE research_steps
      SET rstep_envelope = ?
      WHERE rstep_id = ?
    `);

    for (const row of pending) {
      const synthesis = row.rstep_synthesis ? JSON.parse(row.rstep_synthesis) : { narrative: '' };
      const canvas = row.rstep_canvas_state ? JSON.parse(row.rstep_canvas_state) : { graph: { nodes: [], edges: [] }, tables: [], diagrams: [] };
      const firstNarrative = typeof synthesis.narrative === 'string' ? synthesis.narrative : '';
      const envelope = {
        narratives: firstNarrative ? [{ narrative_name: synthesis.narrative_name || '', narrative: firstNarrative, evidence: [] }] : [],
        graph: canvas.graph ?? { nodes: [], edges: [] },
        tables: canvas.tables ?? [],
        diagrams: canvas.diagrams ?? [],
      };
      update.run(JSON.stringify(envelope), row.rstep_id);
    }

    if (pending.length > 0) {
      logger.info(`Backfilled ${pending.length} legacy step(s) into rstep_envelope`);
    }
  }

  // Recreate research_steps without the legacy split columns.
  logger.warn('Recreating research_steps to remove rstep_canvas_state and rstep_synthesis');
  db.pragma('foreign_keys = OFF');
  try {
    db.exec('DROP TABLE IF EXISTS _research_steps_new');
    db.exec(`CREATE TABLE _research_steps_new (
      rstep_id INTEGER PRIMARY KEY AUTOINCREMENT,
      rs_id INTEGER NOT NULL,
      rstep_parent_step_id INTEGER,
      rstep_intent_text TEXT NOT NULL,
      rstep_raw_query TEXT,
      rstep_selections JSON,
      rstep_action_type TEXT NOT NULL,
      rstep_origin TEXT,
      rstep_parameters JSON,
      rstep_viewpoint_ids JSON,
      rstep_envelope JSON,
      rstep_tool_calls_used INTEGER DEFAULT 0,
      rstep_status TEXT,
      rstep_error_message TEXT,
      rstep_calls JSON,
      rstep_visible_to_user INTEGER,
      rstep_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      FOREIGN KEY (rs_id) REFERENCES research_sessions(rs_id) ON DELETE CASCADE,
      FOREIGN KEY (rstep_parent_step_id) REFERENCES research_steps(rstep_id) ON DELETE SET NULL
    )`);

    const columns = [
      'rstep_id', 'rs_id', 'rstep_parent_step_id', 'rstep_intent_text', 'rstep_raw_query', 'rstep_selections',
      'rstep_action_type', 'rstep_origin', 'rstep_parameters', 'rstep_viewpoint_ids', 'rstep_envelope',
      'rstep_tool_calls_used', 'rstep_status', 'rstep_error_message', 'rstep_calls', 'rstep_visible_to_user', 'rstep_created_at'
    ];
    const colList = columns.join(', ');
    db.exec(`INSERT INTO _research_steps_new (${colList}) SELECT ${colList} FROM research_steps`);
    db.exec('DROP TABLE research_steps');
    db.exec('ALTER TABLE _research_steps_new RENAME TO research_steps');
    db.exec('CREATE INDEX IF NOT EXISTS idx_research_steps_session ON research_steps(rs_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_research_steps_parent ON research_steps(rstep_parent_step_id)');

    const fkCheck = db.pragma('foreign_key_check');
    if (fkCheck && fkCheck.length > 0) {
      logger.warn('Foreign key check found issues after research_steps migration', { issues: fkCheck });
    }

    logger.info('Recreated research_steps without legacy canvas/synthesis columns');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Ensure pending_operations.pop_doc_id is nullable. Older schemas created it
 * as NOT NULL, but document-less async operations (e.g. mental-model refresh)
 * need to leave it null. Recreate the table preserving existing rows only when
 * the current schema still enforces the constraint.
 */
function ensurePendingOpsNullableDocId(db) {
  const tableInfo = db.prepare("PRAGMA table_info(pending_operations)").all();
  const docCol = tableInfo.find((c) => c.name === 'pop_doc_id');
  if (!docCol) return 0;
  if (docCol.notnull === 0) return 0;

  logger.warn('Recreating pending_operations to make pop_doc_id nullable');
  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      CREATE TABLE _pending_operations_new (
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
        pop_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
        pop_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )
    `);

    const columns = [
      'pop_id', 'pop_operation_id', 'pop_server_id', 'pop_bank_id', 'pop_doc_id',
      'pop_rs_id', 'pop_rstep_id', 'pop_ext_id', 'pop_action', 'pop_status',
      'pop_error_message', 'pop_created_at', 'pop_updated_at'
    ];
    const colList = columns.join(', ');
    db.exec(`INSERT INTO _pending_operations_new (${colList}) SELECT ${colList} FROM pending_operations`);
    db.exec('DROP TABLE pending_operations');
    db.exec('ALTER TABLE _pending_operations_new RENAME TO pending_operations');

    db.exec('CREATE INDEX IF NOT EXISTS idx_pending_ops_server_bank ON pending_operations(pop_server_id, pop_bank_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pending_ops_status ON pending_operations(pop_status)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pending_ops_ext_id ON pending_operations(pop_ext_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pending_ops_doc_id ON pending_operations(pop_doc_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pending_ops_research_session ON pending_operations(pop_rs_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pending_ops_research_step ON pending_operations(pop_rstep_id)');

    db.exec('CREATE INDEX IF NOT EXISTS idx_cge_server_bank_source_target ON contextual_graph_edges(cge_server_id, cge_bank_id, cge_source_id, cge_target_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_cge_source ON contextual_graph_edges(cge_source_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_cge_target ON contextual_graph_edges(cge_target_id)');

    logger.info('pending_operations recreated with nullable pop_doc_id');
    return 1;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Recreate contextual graph tables if they still use the old cg_* schema.
 * This is a one-time destructive migration for the experimental pre-v36 tables.
 */
function ensureContextualGraphSchema(db) {
  const nodesInfo = db.prepare("PRAGMA table_info(contextual_graph_nodes)").all();
  const hasOldNodes = nodesInfo.some((c) => c.name === 'cg_id');
  const edgesInfo = db.prepare("PRAGMA table_info(contextual_graph_edges)").all();
  const hasOldEdges = edgesInfo.some((c) => c.name === 'cg_id');

  if (!hasOldNodes && !hasOldEdges) return 0;

  logger.warn('Recreating contextual graph tables to align with v36 schema');
  db.pragma('foreign_keys = OFF');
  try {
    if (hasOldNodes) db.exec('DROP TABLE IF EXISTS contextual_graph_nodes');
    if (hasOldEdges) db.exec('DROP TABLE IF EXISTS contextual_graph_edges');

    db.exec(`CREATE TABLE contextual_graph_nodes (
      cgn_id TEXT NOT NULL,
      cgn_server_id INTEGER NOT NULL,
      cgn_bank_id TEXT NOT NULL,
      cgn_labels TEXT NOT NULL,
      cgn_properties TEXT NOT NULL,
      cgn_created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      cgn_updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
      PRIMARY KEY (cgn_server_id, cgn_bank_id, cgn_id),
      FOREIGN KEY (cgn_server_id) REFERENCES servers(svr_id) ON DELETE CASCADE
    )`);

    db.exec(`CREATE TABLE contextual_graph_edges (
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
    )`);

    return 2;
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Create the change_log indexes on existing databases (fresh DBs get them
 * from the DDL file). Indexes live outside tablesToCreate because the DDL
 * source-of-truth test expects only tables there.
 */
function ensureChangeLogIndexes(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'change_log'").get();
  if (!tableExists) return 0;
  db.exec('CREATE INDEX IF NOT EXISTS idx_change_log_row ON change_log(ch_table, ch_row_id, ch_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_change_log_batch ON change_log(ch_batch)');
  return 2;
}

/**
 * Ensure contextual graph edge indexes exist. Runs during additive migration
 * in case the table was created before the indexes were added.
 */
function ensureContextualGraphIndexes(db) {
  const tableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'contextual_graph_edges'").get();
  if (!tableExists) return 0;

  const columns = new Set(
    db.prepare("PRAGMA table_info(contextual_graph_edges)").all().map((r) => r.name)
  );
  const needsServerBank = columns.has('cge_server_id') && columns.has('cge_bank_id') && columns.has('cge_source_id') && columns.has('cge_target_id');
  const needsSource = columns.has('cge_source_id');
  const needsTarget = columns.has('cge_target_id');

  const existing = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = 'contextual_graph_edges'").all().map((r) => r.name)
  );
  const indexes = [
    { name: 'idx_cge_server_bank_source_target', ddl: 'CREATE INDEX IF NOT EXISTS idx_cge_server_bank_source_target ON contextual_graph_edges(cge_server_id, cge_bank_id, cge_source_id, cge_target_id)', needed: needsServerBank },
    { name: 'idx_cge_source', ddl: 'CREATE INDEX IF NOT EXISTS idx_cge_source ON contextual_graph_edges(cge_source_id)', needed: needsSource },
    { name: 'idx_cge_target', ddl: 'CREATE INDEX IF NOT EXISTS idx_cge_target ON contextual_graph_edges(cge_target_id)', needed: needsTarget },
  ];

  let created = 0;
  for (const { name, ddl, needed } of indexes) {
    if (needed && !existing.has(name)) {
      db.exec(ddl);
      created++;
    }
  }
  return created;
}

/**
 * Legacy partial unique index on mental_models.mm_template_role. The column is
 * dropped by dropLegacyTemplateRoleArtifacts; this only removes the index if
 * it somehow still exists.
 */
function ensureTemplateRoleUniqueIndex(db) {
  const existing = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name = 'idx_mental_models_template_role_unique'").get();
  if (!existing) return false;
  db.exec('DROP INDEX IF EXISTS idx_mental_models_template_role_unique');
  logger.info('Dropped legacy idx_mental_models_template_role_unique index');
  return true;
}

/**
 * v056: remove the 'architxt-tags' system metadata preset.
 *
 * The tag list is fully derived from document_tags (synced via its own
 * diff flag and PATCH path), so carrying it as document metadata made a
 * pure tag change surface as metadata divergence — forcing a full retain
 * instead of the lightweight tags-only PATCH. Remove all document links
 * first, then the metadata row itself when no links remain.
 * Idempotent: safe to run on fresh and existing databases.
 *
 * @returns {number} number of document links removed
 */
function removeArchitxtTagsPreset(db) {
  const table = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'metadata'`).get();
  if (!table) return 0; // legacy fixtures / pre-metadata schemas
  const row = db.prepare(`SELECT meta_id FROM metadata WHERE meta_key = 'architxt-tags' AND meta_generated_by = 'system' LIMIT 1`).get();
  if (!row) return 0;
  const metaId = row.meta_id;
  const links = db.prepare('DELETE FROM document_metadata WHERE meta_id = ?').run(metaId);
  const remaining = db.prepare('SELECT COUNT(*) AS c FROM document_metadata WHERE meta_id = ?').get(metaId).c;
  if (remaining === 0) {
    db.prepare('DELETE FROM metadata WHERE meta_id = ?').run(metaId);
    logger.info(`v056 migration: removed architxt-tags system preset (meta_id ${metaId}) and ${links.changes} document link(s)`);
  } else {
    logger.warn(`v056 migration: removed ${links.changes} architxt-tags link(s) but kept metadata row ${metaId} (${remaining} links remain)`);
  }
  return links.changes;
}

/**
 * Remove the Discovery/seed seed artifacts from existing databases.
 *
 * The seed-driven discovery template (`discover-{seed-id}`) and its built-in
 * prompt template (`sys_discovery_context`) are no longer seeded; this drops
 * any rows left over from older versions so they stop surfacing as system
 * templates. Provenance refs pointing at the removed template stop resolving
 * automatically (template lookups key off the mental_models table).
 */
function removeDiscoverySeedArtifacts(db) {
  let removed = 0;
  const mmTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'mental_models'").get();
  if (mmTableExists) {
    const del = db.prepare(`DELETE FROM mental_models WHERE mm_ext_id = 'discover-{seed-id}' OR mm_ext_id LIKE 'discover-%'`);
    removed += del.run().changes;
  }
  const ptTableExists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'prompt_templates'").get();
  if (ptTableExists) {
    const delPt = db.prepare(`DELETE FROM prompt_templates WHERE pt_name = 'sys_discovery_context'`);
    removed += delPt.run().changes;
  }
  if (removed > 0) {
    logger.info(`Removed ${removed} discovery/seed seed artifact(s)`);
  }
  return removed;
}

export function ensureSchema(db) {
  const hadSchema = hasSchema(db);

  // Prune taxonomy root tags from mental models first, in both branches —
  // roots are no longer allowed on models, and later steps in the additive
  // branch may throw (known pre-existing tag-seeding issue in some harnesses)
  // before reaching the later call site.
  pruneModelTaxonomyRootTags(db);

  if (hadSchema) {
    const cgSchemaFixed = ensureContextualGraphSchema(db);
    const created = ensureMissingTables(db);
    const templatesSeeded = ensureBuiltinPromptTemplates(db);
    // extendTagsGeneratedByCheck recreates the tags table — it must run BEFORE
    // ensureMissingColumns so the new tag_* columns are added after the recreate.
    extendTagsGeneratedByCheck(db);
    extendContextsGeneratedByCheck(db);
    const added = ensureMissingColumns(db);
    const defaultViewGroupsSeeded = ensureDefaultViewGroups(db);
    const removed = removeMentalModelCheckConstraints(db);
    const templateRoleUniqueRemoved = removeMentalModelTemplateRoleUnique(db);
    const promptTemplateFixed = removePromptTemplateModeCheck(db);
    const mmReturnsMigrated = migrateMentalModelReturnsToGeneric(db);
    const curatedPagesMigrated = migrateLegacyStepsToEnvelopeAndDropLegacyColumns(db);
    const relaxed = relaxResearchStepsParentCascade(db);
    const nullableDocId = ensurePendingOpsNullableDocId(db);
    const researchFkFixed = ensureResearchSessionsServerFk(db);
    const sourceTypeExtended = extendDocumentsSourceTypeCheck(db);
    migrateLegacyDocSourceTag(db);
    ensureTaxonomyAndScopeTags(db);
    ensureSystemContextRows(db);
    migrateLegacyScopeTags(db);
    backfillDocTaxonomyScopeTags(db);
    pruneRedundantTaxonomyChildren(db);
    const ftsCreated = ensureDocumentsFts(db);
    const normalized = normalizeEntityMatchInheritance(db);
    const nameUniqueDropped = dropEntitiesNameUnique(db);
    const cgIndexes = ensureContextualGraphIndexes(db);
    const chIndexes = ensureChangeLogIndexes(db);
    const cgTemplates = ensureContextualGraphTemplates(db);
    const scopeBackfilled = backfillMentalModelDerivationScope(db);
    void scopeBackfilled; // counted implicitly via the migration log line below
    const modelRefsBackfilled = backfillModelRefsModelExtId(db);
    const templateRoleUniqueIndex = ensureTemplateRoleUniqueIndex(db);
    const legacyRoleDropped = dropLegacyTemplateRoleArtifacts(db);
    const bankSettingsSeeded = ensureBankSettingsDefaults(db);
    const standardEdgeTypesSeeded = ensureStandardEdgeTypes(db);
    const standardEntityTypesSeeded = ensureStandardEntityTypes(db);
    const idPlaceholderMigrated = migrateLegacyIdPlaceholder(db);
    const droppedResearchArtifacts = dropDormantResearchArtifactTables(db);
    const architxtTagsPresetRemoved = removeArchitxtTagsPreset(db);
    const discoverySeedRemoved = removeDiscoverySeedArtifacts(db);
    if (created > 0 || added > 0 || removed > 0 || templateRoleUniqueRemoved > 0 || promptTemplateFixed > 0 || relaxed > 0 || nullableDocId > 0 || researchFkFixed > 0 || sourceTypeExtended > 0 || ftsCreated || normalized > 0 || templatesSeeded > 0 || cgIndexes > 0 || cgSchemaFixed > 0 || cgTemplates > 0 || mmReturnsMigrated > 0 || curatedPagesMigrated > 0 || legacyRoleDropped > 0 || modelRefsBackfilled > 0 || templateRoleUniqueIndex || bankSettingsSeeded > 0 || standardEdgeTypesSeeded > 0 || standardEntityTypesSeeded > 0 || idPlaceholderMigrated > 0 || droppedResearchArtifacts > 0 || defaultViewGroupsSeeded > 0 || architxtTagsPresetRemoved > 0 || discoverySeedRemoved > 0) {
      logger.info(`Additive migration complete — ${created} new table(s), ${templatesSeeded} prompt template(s) seeded, ${cgTemplates} contextual-graph template(s), ${added} new column(s), ${removed} CHECK constraint(s) removed, ${templateRoleUniqueRemoved} mm_template_role UNIQUE constraint(s) removed, ${promptTemplateFixed} prompt template CHECK(s) removed, ${relaxed} FK action(s) relaxed, ${nullableDocId} pending_ops nullable fix, ${researchFkFixed} research_sessions FK fix, ${sourceTypeExtended} doc_source_type CHECK extension(s), FTS table created: ${ftsCreated}, entity inheritance normalizations: ${normalized}, contextual-graph tables recreated: ${cgSchemaFixed}, contextual-graph indexes created: ${cgIndexes}, mental model returns migrated: ${mmReturnsMigrated}, curated-page envelope migrations: ${curatedPagesMigrated}, legacy template-role artifacts dropped: ${legacyRoleDropped}, model_refs backfilled: ${modelRefsBackfilled}, template role unique index: ${templateRoleUniqueIndex}, bank settings seeded: ${bankSettingsSeeded}, standard edge types seeded: ${standardEdgeTypesSeeded}, standard entity types seeded: ${standardEntityTypesSeeded}, id placeholder migrated: ${idPlaceholderMigrated}, dormant research artifact tables dropped: ${droppedResearchArtifacts}, architxt-tags preset links removed: ${architxtTagsPresetRemoved}, discovery seed artifacts removed: ${discoverySeedRemoved}`);
    } else {
      logger.info('Database schema already present — no missing tables or columns');
    }
    return created > 0 || added > 0 || removed > 0 || templateRoleUniqueRemoved > 0 || promptTemplateFixed > 0 || relaxed > 0 || nullableDocId > 0 || researchFkFixed > 0 || sourceTypeExtended > 0 || ftsCreated || normalized > 0 || templatesSeeded > 0 || cgIndexes > 0 || cgSchemaFixed > 0 || cgTemplates > 0 || mmReturnsMigrated > 0 || curatedPagesMigrated > 0 || legacyRoleDropped > 0 || modelRefsBackfilled > 0 || templateRoleUniqueIndex || bankSettingsSeeded > 0 || standardEdgeTypesSeeded > 0 || standardEntityTypesSeeded > 0 || idPlaceholderMigrated > 0 || droppedResearchArtifacts > 0 || defaultViewGroupsSeeded > 0 || architxtTagsPresetRemoved > 0 || discoverySeedRemoved > 0;
  }

  if (!fs.existsSync(schemaPath)) {
    logger.error(`Schema file not found: ${schemaPath}`);
    throw new Error(`Missing schema file: ${schemaPath}`);
  }

  logger.info('Fresh database detected — applying schema ...');

  const schema = fs.readFileSync(schemaPath, 'utf8');

  // Remove PRAGMA lines that are already set by connection.js
  // (WAL mode and foreign_keys are handled there)
  const cleaned = schema
    .replace(/PRAGMA\s+foreign_keys\s*=\s*ON;?\s*/gi, '')
    .replace(/PRAGMA\s+journal_mode\s*=\s*WAL;?\s*/gi, '');

  db.exec(cleaned);
  logger.info('Schema applied successfully');
  ensureBuiltinPromptTemplates(db);
  ensureStandardEdgeTypes(db);
  ensureStandardEntityTypes(db);
  extendTagsGeneratedByCheck(db);
  extendContextsGeneratedByCheck(db);
  migrateLegacyDocSourceTag(db);
  ensureTaxonomyAndScopeTags(db);
  ensureSystemContextRows(db);
  migrateLegacyScopeTags(db);
  backfillDocTaxonomyScopeTags(db);
  pruneRedundantTaxonomyChildren(db);
  ensureContextualGraphTemplates(db);
  tagContextualGraphTemplatesWithModelTag(db);
  return true;
}

/**
 * Destructive reset: drop and recreate schema.
 * Used by `npm run db:reset` or explicit init-db --force.
 */
export function resetSchema(db) {
  logger.warn('Resetting database schema — ALL DATA WILL BE LOST');

  // Get all user tables
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  ).all();

  // Drop tables in reverse dependency order (SQLite doesn't support DROP CASCADE)
  for (const { name } of tables.reverse()) {
    db.exec(`DROP TABLE IF EXISTS ${name}`);
    logger.debug(`Dropped table: ${name}`);
  }

  // Re-apply schema
  ensureSchema(db);

  // Re-apply seed data after reset
  resetSeedData(db);

  logger.info('Database reset complete');
  return true;
}

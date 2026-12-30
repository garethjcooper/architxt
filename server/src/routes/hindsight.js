import { Router } from 'express';
import {
  listDocuments as hindsightListDocuments,
  getDocument as hindsightGetDocument,
  listDocumentChunks as hindsightListDocumentChunks,
  deleteDocument as hindsightDeleteDocument,
  listAllDocuments as listAllHindsightDocuments,
} from '../services/hindsight/documents.js';
import { pullDocument } from '../services/hindsight/pull.js';
import { pushDocument } from '../services/hindsight/push.js';
import {
  listBankTags,
} from '../services/hindsight/index.js';
import { pushEntities, pushEntityTypes, pullEntities, pullEntityTypes } from '../services/hindsight/entities.js';
import {
  listAllMentalModels as hindsightListAllMentalModels,
  deleteMentalModel,
  refreshMentalModel,
  searchMentalModels,
} from '../services/hindsight/mental-models.js';
import { listDirectives as hindsightListDirectives } from '../services/hindsight/directives.js';
import { pushDirective as pushHindsightDirective } from '../services/hindsight/push-directive.js';
import { pullDirective as pullHindsightDirective } from '../services/hindsight/pull-directive.js';
import { pushMentalModel, createMentalModel } from '../services/hindsight/push-mental-model.js';
import { applySystemTraceContext, stripSystemContextPreamble } from '../services/trace/system-context.js';
import { pullMentalModels } from '../services/hindsight/pull-mental-model.js';
import {
  getBankConfig,
  getBankProfile,
  patchBankConfig,
  normalizeText,
  extractHindsightDisposition,
} from '../services/hindsight/bank-config.js';
import { getBankSettings, updateBankSettings, DEFAULT_BANK_SETTINGS } from '../services/bank-settings.js';
import { buildMentalModelDivergence } from '../services/mental-model-divergence.js';
import { UNIFIED_RESPONSE_SCHEMA } from '../services/contextual-graph/unified-response-schema.js';
import { db } from '../db/connection.js';
import { createLogger } from '../utils/logger.js';
import { getExpandedDocumentMetadata } from '../db/crud/document-metadata.js';
import { listPendingByServerBank, dismissPendingOperation, listAllPending } from '../db/crud/pending-operations.js';
import { probeConsolidationStatus } from '../services/hindsight/consolidation.js';
import { getSyncedFields } from '../entity-tag-format.js';
import { getAllEntitiesWithTypes } from '../db/crud/entities.js';
import { sendResponse } from '../utils/route-helpers.js';
import {
  recall,
  reflectWithBudgetFallback,
  getEntityGraph,
  dryRunExtract,
} from '../services/hindsight/index.js';
import { resolveMemoryEvidence } from '../services/hindsight/evidence.js';
import { getDocumentsForDiff, getDocument, getAllDocumentContexts, getDocumentByExtId, effectiveDocSourceType } from '../db/crud/documents.js';
import { getAllDocumentTags, getDocumentTagsByDocId } from '../db/crud/document-tags.js';
import { getContextDescriptionById } from '../db/crud/contexts.js';
import {
  listMentalModelsForDiff,
  getMentalModelWithRelations,
  getMentalModelRowByExtId,
  getMentalModelTags,
  deriveMentalModels,
  composeDerivedMentalModels,
  hasEntityPlaceholders,
  isContextualScopeTemplate,
  DEFAULT_MAX_TOKENS,
  DEFAULT_REFRESH_MODE,
  DEFAULT_TAGS_MATCH_MODE,
  DEFAULT_BUDGET,
  parseFactTypes,
} from '../db/crud/mental-models.js';
import { composeMentalModelPromptBatch } from '../prompts/template-service.js';
import { listDirectivesForDiff } from '../db/crud/directives.js';
import { extractModelRefsFromDb } from '../services/contextual-graph/refresh-patches.js';
import { deriveSpecsForRefs } from '../services/contextual-graph/specs.js';
import { getManagedBanks } from '../services/contextual-graph/server-bank-config.js';
import { getServer } from '../db/crud/servers.js';

const logger = createLogger('hindsight-route');
const router = Router();

// Divergence helpers shared with the push path (services/hindsight/document-divergence.js)
import { isAbsent, metadataEquals, computeDocumentDivergence, parseTimestamp } from '../services/hindsight/document-divergence.js';

const OBSERVATION_SCOPES = ['per_tag', 'combined', 'all_combinations', 'shared'];

function normalizeObservationScopes(value, fallback) {
  return OBSERVATION_SCOPES.includes(value) ? value : fallback;
}

function arraySetEqual(a, b) {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((x) => setB.has(x));
}

const normaliseBool = (value) => {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    return value.trim().toLowerCase() === 'true';
  }
  return false;
};

const toApiMentalModelForDiff = (dbRow) => ({
  id: dbRow.mm_id,
  ext_id: dbRow.mm_ext_id,
  name: dbRow.mm_name,
  source_query: dbRow.mm_source_query,
  refresh_after_consolidation: normaliseBool(dbRow.mm_refresh_after_consolidation),
  refresh_mode: dbRow.mm_refresh_mode,
  exclude_all_mental_models: normaliseBool(dbRow.mm_exclude_all_mental_models),
  exclude_mental_model_list: dbRow.mm_exclude_mental_model_list,
  max_tokens: dbRow.mm_max_tokens ?? DEFAULT_MAX_TOKENS,
  budget: dbRow.mm_budget ?? DEFAULT_BUDGET,
  fact_types: parseFactTypes(dbRow.mm_fact_types) ?? ['observation'],
  tags_match_mode: dbRow.mm_tags_match_mode ?? DEFAULT_TAGS_MATCH_MODE,
  is_template: dbRow.mm_is_template === 'true',
  derivation_scope: dbRow.mm_derivation_scope || 'none',
  tags: dbRow.mm_tag_names || [],
  entities: (dbRow.mm_entities || []).map((e) => ({
    ...e,
    overrides: e.overrides
      ? {
          refresh_mode: e.overrides.refresh_mode,
          refresh_after_consolidation:
            e.overrides.refresh_after_consolidation === null
              ? null
              : normaliseBool(e.overrides.refresh_after_consolidation),
          exclude_all_mental_models:
            e.overrides.exclude_all_mental_models === null
              ? null
              : normaliseBool(e.overrides.exclude_all_mental_models),
          max_tokens: e.overrides.max_tokens ?? null,
        }
      : undefined,
  })),
});

/**
 * Compose a single plain mental model prompt using the generic template.
 * Used by the Hindsight diff path so plain rows are composed the same way as
 * derived rows (via the generic prompt template).
 */
async function composePlainMentalModels(db, rows) {
  const composed = await composeDerivedMentalModels(
    db,
    rows.map((r) => ({
      id: r.mm_id,
      ext_id: r.mm_ext_id,
      name: r.mm_name,
      source_query: r.mm_source_query,
      refresh_after_consolidation: normaliseBool(r.mm_refresh_after_consolidation),
      refresh_mode: r.mm_refresh_mode,
      exclude_all_mental_models: normaliseBool(r.mm_exclude_all_mental_models),
      exclude_mental_model_list: r.mm_exclude_mental_model_list,
      max_tokens: r.mm_max_tokens ?? DEFAULT_MAX_TOKENS,
      budget: r.mm_budget ?? DEFAULT_BUDGET,
      fact_types: parseFactTypes(r.mm_fact_types) ?? ['observation'],
      tags_match_mode: r.mm_tags_match_mode ?? DEFAULT_TAGS_MATCH_MODE,
      tags: r.mm_tag_names || [],
      is_derived: false,
      derivation_scope: r.mm_derivation_scope || 'none',
      response_schema: UNIFIED_RESPONSE_SCHEMA,
    }))
  );
  for (let i = 0; i < rows.length; i += 1) {
    rows[i].composed_query = composed[i].composed_query;
    if (composed[i].compose_error) {
      rows[i].compose_error = composed[i].compose_error;
    }
  }
  return rows;
}

/**
 * @openapi
 * /hindsight/diff:
 *   get:
 *     summary: Compare architxt documents with Hindsight server bank
 *     description: |
 *       Fetches documents from both architxt DB and a remote Hindsight server/bank,
 *       then categorises them by presence and content_hash match.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema: { type: integer }
 *         description: Server ID from servers table
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema: { type: string }
 *         description: Hindsight bank identifier
 *     responses:
 *       200:
 *         description: Diff result with four categories
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight server error
 */
router.get('/diff', async (req, res) => {

  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const object = req.query.object || 'documents';
  const summaryMode = req.query.summary === 'true';

  if (!serverId || !bankId) {
    return res.status(400).json({
      error: 'server_id and bank_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  // ── Bank Settings branch ──
  if (object === 'bank-settings') {
    try {
      const [configResult, archResult] = await Promise.all([
        getBankConfig(serverId, bankId),
        getBankSettings(),
      ]);

      if (!configResult.success) {
        return res.status(502).json({ error: configResult.error, code: 'REMOTE_ERROR' });
      }
      if (!archResult.success) {
        throw new Error(`Failed to fetch architxt bank settings: ${archResult.error}`);
      }

      const hindConfig = configResult.config?.config || {};
      const arch = archResult.settings;

      const hindDisposition = extractHindsightDisposition(hindConfig);

      const hind = {
        retain_mission: normalizeText(hindConfig.retain_mission ?? ''),
        observations_mission: normalizeText(hindConfig.observations_mission ?? ''),
        reflect_mission: normalizeText(hindConfig.reflect_mission ?? ''),
        retain_extraction_mode: hindConfig.retain_extraction_mode || 'verbose',
        retain_chunk_size: Number.isInteger(hindConfig.retain_chunk_size) && hindConfig.retain_chunk_size > 0
          ? hindConfig.retain_chunk_size
          : 2000,
        entities_allow_free_form: typeof hindConfig.entities_allow_free_form === 'boolean' ? hindConfig.entities_allow_free_form : arch.entities_allow_free_form,
        default_observation_scopes: normalizeObservationScopes(hindConfig.default_observation_scopes, 'combined'),
        disposition: hindDisposition ?? arch.disposition,
      };

      const normalizedArch = {
        ...arch,
        retain_mission: normalizeText(arch.retain_mission),
        observations_mission: normalizeText(arch.observations_mission),
        reflect_mission: normalizeText(arch.reflect_mission),
      };

      const dispositionDiffers =
        normalizedArch.disposition.empathy !== hind.disposition.empathy ||
        normalizedArch.disposition.literalism !== hind.disposition.literalism ||
        normalizedArch.disposition.skepticism !== hind.disposition.skepticism;

      const divergence = {
        retain_mission_differs: normalizedArch.retain_mission !== hind.retain_mission,
        observations_mission_differs: normalizedArch.observations_mission !== hind.observations_mission,
        reflect_mission_differs: normalizedArch.reflect_mission !== hind.reflect_mission,
        retain_extraction_mode_differs: normalizedArch.retain_extraction_mode !== hind.retain_extraction_mode,
        retain_chunk_size_differs: normalizedArch.retain_chunk_size !== hind.retain_chunk_size,
        entities_allow_free_form_differs: normalizedArch.entities_allow_free_form !== hind.entities_allow_free_form,
        default_observation_scopes_differs: (normalizedArch.default_observation_scopes ?? 'combined') !== hind.default_observation_scopes,
        disposition_differs: dispositionDiffers,
      };

      const anyDiffers = Object.values(divergence).some(Boolean);
      const row = {
        ext_id: 'bank-settings',
        arch: normalizedArch,
        hindsight: hind,
        divergence,
      };

      return res.json({
        data: {
          same: anyDiffers ? [] : [row],
          different: anyDiffers ? [row] : [],
          only_architxt: [],
          only_hindsight: [],
        },
        counts: {
          same: anyDiffers ? 0 : 1,
          different: anyDiffers ? 1 : 0,
          only_architxt: 0,
          only_hindsight: 0,
          total: 1,
        },
      });
    } catch (err) {
      logger.error('Hindsight bank settings diff failed', { serverId, bankId, error: err.message, stack: err.stack });
      return res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
    }
  }

  // ── Entities branch ──
  if (object === 'entities') {
    try {
      // 1. Fetch Hindsight bank config → entity labels (type === 'map' only)
      const configResult = await getBankConfig(serverId, bankId);
      if (!configResult.success) {
        return res.status(502).json({ error: configResult.error, code: 'REMOTE_ERROR' });
      }

      const rawLabels = configResult.config?.config?.entity_labels || [];
      const mapLabels = Array.isArray(rawLabels)
        ? rawLabels.filter((l) => l.type === 'multi-values')
        : [];

      // Build hindsight entity map: key -> { key, values, description }
      const hindMap = new Map();
      for (const label of mapLabels) {
        const values = (label.values || []).map((v) => ({
          entity_id: v.value != null ? String(v.value) : '',
          name: v.description || '',
        }));
        hindMap.set(label.key, {
          key: label.key,
          values,
          description: label.description || '',
        });
      }

      // 2. Fetch architxt entities with their type_name
      const entityResult = await getAllEntitiesWithTypes(db);
      if (!entityResult.success) {
        throw new Error(`Failed to fetch entities: ${entityResult.error}`);
      }
      const archRows = entityResult.data;

      // Build architxt entity map keyed by type_name
      const archByType = new Map();
      const archTypeDescriptions = new Map();
      for (const row of archRows) {
        const typeName = row.et_type_name;
        if (!archByType.has(typeName)) {
          archByType.set(typeName, []);
          archTypeDescriptions.set(typeName, row.et_description || '');
        }
        archByType.get(typeName).push({
          id: row.ent_id,
          entity_id: row.ent_entity_id,
          name: row.ent_name,
          description: row.ent_description || '',
          aliases: row.ent_aliases ? JSON.parse(row.ent_aliases) : [],
          type_name: typeName,
        });
      }

      // 3. Categorise by TYPE (one row per entity type)
      const same = [];
      const different = [];
      const onlyArchitxt = [];
      const onlyHindsight = [];

      const allTypeNames = new Set([...archByType.keys(), ...hindMap.keys()]);

      for (const typeName of allTypeNames) {
        const archEntities = archByType.get(typeName) || [];
        const hind = hindMap.get(typeName);

        // Build arch id -> entity map for fast lookup
        const archById = new Map();
        for (const ent of archEntities) {
          archById.set(String(ent.entity_id), ent);
        }

        const archValues = summaryMode
          ? null
          : archEntities.map((e) => ({
              entity_id: String(e.entity_id),
              name: e.name,
              description: e.description || '',
            }));

        if (!hind) {
          // Type only on architxt
          onlyArchitxt.push({
            ext_id: typeName,
            arch: {
              type_name: typeName,
              count: archEntities.length,
              values: archValues,
            },
          });
          continue;
        }

        const hindValues = summaryMode ? null : hind.values;
        const hindNameById = new Map();
        for (const v of hindValues) {
          hindNameById.set(v.entity_id, v.name);
        }

        if (archEntities.length === 0) {
          // Type only on Hindsight
          onlyHindsight.push({
            ext_id: typeName,
            hindsight: {
              key: typeName,
              count: hindValues.length,
              values: hindValues,
            },
          });
          continue;
        }

        // Compare value sets
        const archIdSet = new Set(archEntities.map((e) => String(e.entity_id)));
        const hindIdSet = new Set(hindValues.map((v) => v.entity_id));

        let nameDiffers = false;
        const nameMismatches = [];
        const missingInArch = [];
        const missingInHind = [];

        for (const hv of hindValues) {
          if (!archIdSet.has(hv.entity_id)) {
            missingInArch.push(hv.entity_id);
          } else {
            const archEnt = archById.get(hv.entity_id);
            if (archEnt.name !== hv.name) {
              nameDiffers = true;
              nameMismatches.push({
                entity_id: hv.entity_id,
                arch: archEnt.name,
                hind: hv.name,
              });
            }
          }
        }

        for (const av of archValues) {
          if (!hindIdSet.has(av.entity_id)) {
            missingInHind.push(av.entity_id);
          }
        }

        const idDiffers = missingInArch.length > 0 || missingInHind.length > 0;
        const archTypeDesc = archTypeDescriptions.get(typeName) || '';
        const descriptionDiffers = archTypeDesc !== (hind.description || '');
        const syncedFields = getSyncedFields();

        const divergence = {
          id_differs: idDiffers,
          name_differs: nameDiffers,
          description_differs: descriptionDiffers,
          synced_fields: syncedFields,
          arch_count: archEntities.length,
          hind_count: hindValues.length,
          missing_in_arch: missingInArch,
          missing_in_hind: missingInHind,
          name_mismatches: nameMismatches,
          orphan_names: [],
        };

        const row = {
          ext_id: typeName,
          arch: summaryMode
            ? { type_name: typeName, count: archEntities.length }
            : {
                type_name: typeName,
                description: archTypeDescriptions.get(typeName) || '',
                count: archEntities.length,
                values: archValues,
              },
          hindsight: summaryMode
            ? { key: typeName, count: hindValues?.length ?? 0 }
            : {
                key: typeName,
                description: hind.description || '',
                count: hindValues.length,
                values: hindValues,
              },
          divergence,
        };

        if (!idDiffers && !nameDiffers && !descriptionDiffers) {
          same.push(row);
        } else {
          different.push(row);
        }
      }

      return res.json({
        data: { same, different, only_architxt: onlyArchitxt, only_hindsight: onlyHindsight },
        counts: {
          same: same.length,
          different: different.length,
          only_architxt: onlyArchitxt.length,
          only_hindsight: onlyHindsight.length,
          total: same.length + different.length + onlyArchitxt.length + onlyHindsight.length,
        },
      });
    } catch (err) {
      logger.error('Hindsight entities diff failed', { serverId, bankId, error: err.message, stack: err.stack });
      return res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
    }
  }

  // ── Mental Models branch ──
  if (object === 'mental-models') {
    try {
      // 1. Fetch Hindsight mental models with detail=full so trigger (incl.
      //    budget/fact_types) and reflect_response are present (paginated; Hindsight caps limit at 1000)
      const hindResult = await hindsightListAllMentalModels(serverId, bankId, { detail: 'full' });
      if (!hindResult.success) {
        return res.status(502).json({ error: hindResult.error, code: 'REMOTE_ERROR' });
      }

      const hindMap = new Map();
      for (const mm of hindResult.mentalModels || []) {
        const extId = mm.id;
        if (!extId) continue;
        hindMap.set(extId, {
          ext_id: extId,
          name: mm.name || null,
          source_query: mm.source_query || null,
          refresh_mode: mm.trigger?.mode || DEFAULT_REFRESH_MODE,
          refresh_after_consolidation: !!mm.trigger?.refresh_after_consolidation,
          exclude_all_mental_models: !!mm.trigger?.exclude_mental_models,
          exclude_mental_model_ids: Array.isArray(mm.trigger?.exclude_mental_model_ids) ? mm.trigger.exclude_mental_model_ids : [],
          max_tokens: mm.max_tokens,
          budget: mm.budget ?? mm.trigger?.budget ?? DEFAULT_BUDGET,
          fact_types: Array.isArray(mm.fact_types) && mm.fact_types.length > 0
            ? mm.fact_types
            : (Array.isArray(mm.trigger?.fact_types) && mm.trigger.fact_types.length > 0
                ? mm.trigger.fact_types
                : null),
          tags_match_mode: mm.trigger?.tags_match || DEFAULT_TAGS_MATCH_MODE,
          tags: Array.isArray(mm.tags) ? mm.tags : [],
          response_schema: mm.trigger?.response_schema || null,
        });
      }

      // 2. Fetch architxt mental models (non-templates), then expand templates into derived rows
      const archResult = await listMentalModelsForDiff(db, { limit: 1000 });
      if (!archResult.success) {
        throw new Error(`Failed to fetch mental models: ${archResult.error}`);
      }
      const archRows = archResult.data || [];

      // Separate templates and plain models
      const templates = archRows.filter((r) => r.mm_is_template === 'true');
      const plainRows = archRows.filter((r) => r.mm_is_template !== 'true');

      // Use the same derivation and composition as the models-page preview.
      // The shared helpers support all placeholders and compose with the
      // generic prompt template, so the Hindsight diff sees the same fully
      // composed prompts as the preview dialog.
      const derivedRows = [];
      for (const dbRow of templates) {
        const template = toApiMentalModelForDiff(dbRow);
        const templateDerived = deriveMentalModels(template, { db });
        derivedRows.push(...templateDerived);
      }
      const composedDerived = await composeDerivedMentalModels(db, derivedRows);
      for (let i = 0; i < derivedRows.length; i += 1) {
        derivedRows[i].composed_query = composedDerived[i].composed_query;
        if (composedDerived[i].compose_error) {
          derivedRows[i].compose_error = composedDerived[i].compose_error;
        }
        // The diff/push surface expects these fields on derived rows.
        derivedRows[i].response_schema = UNIFIED_RESPONSE_SCHEMA;
        derivedRows[i].is_derived = true;
        // Derived rows only exist from attachment rows. Node/edge scope means
        // the contextual-graph sync owns this model, so it is contextual even
        // though it has concrete attachments; scope-none derivations are
        // standard (non-contextual) instances.
        derivedRows[i].is_contextual = isContextualScopeTemplate(derivedRows[i]);
      }

      const composedPlain = await composePlainMentalModels(db, plainRows);

      const plainCandidates = composedPlain.map((r) => ({
        id: r.mm_id,
        ext_id: r.mm_ext_id,
        name: r.mm_name,
        source_query: r.mm_source_query,
        refresh_after_consolidation: r.mm_refresh_after_consolidation === 'true',
        refresh_mode: r.mm_refresh_mode || DEFAULT_REFRESH_MODE,
        exclude_all_mental_models: r.mm_exclude_all_mental_models === 'true',
        exclude_mental_model_list: r.mm_exclude_mental_model_list,
        max_tokens: r.mm_max_tokens ?? DEFAULT_MAX_TOKENS,
        budget: r.mm_budget ?? DEFAULT_BUDGET,
        fact_types: parseFactTypes(r.mm_fact_types) ?? ['observation'],
        tags_match_mode: r.mm_tags_match_mode || DEFAULT_TAGS_MATCH_MODE,
        tags: r.mm_tag_names || [],
        is_derived: false,
        derivation_scope: r.mm_derivation_scope || 'none',
        // Plain rows are graph-managed (contextual) exactly when their scope
        // is node/edge — the contextual-graph sync owns those models.
        is_contextual: isContextualScopeTemplate({ derivation_scope: r.mm_derivation_scope || 'none' }),
        composed_query: r.composed_query,
        response_schema: UNIFIED_RESPONSE_SCHEMA,
        ...(r.compose_error ? { compose_error: r.compose_error } : {}),
      }));

      // 3. Categorise. Keep plain and derived candidates in separate buckets so a
      // plain model and a derived instance with the same ext_id do not shadow
      // each other in a single Map.
      const same = [];
      const different = [];
      const onlyArchitxt = [];
      const onlyHindsight = [];

      const plainByExtId = new Map();
      const derivedByExtId = new Map();
      for (const arch of plainCandidates) {
        if (plainByExtId.has(arch.ext_id)) {
          logger.warn('Duplicate plain mental model ext_id', { extId: arch.ext_id });
        }
        plainByExtId.set(arch.ext_id, arch);
      }
      for (const arch of derivedRows) {
        if (derivedByExtId.has(arch.ext_id)) {
          logger.warn('Duplicate derived mental model ext_id', { extId: arch.ext_id, derived: arch.derived_entity });
        }
        derivedByExtId.set(arch.ext_id, arch);
      }

      const allArchExtIds = new Set([...plainByExtId.keys(), ...derivedByExtId.keys()]);

      // 4. Build virtual candidates for any contextual mental models that the
      // contextual-graph service has provisioned for this server+bank. They are
      // not stored as plain/template rows, so without this step they appear in
      // "Only on Hindsight". Mark them so the UI can badge them as contextual.
      // Each candidate is built from the ref's backing TEMPLATE row (via
      // model_ext_id), substituting placeholders from the ref scope — never
      // from attachment/join-table rows, since contextual instances are
      // graph-owned and not individually editable.
      let contextualByExtId = new Map();
      try {
        const serverResult = getServer(db, serverId);
        const managedBanks = serverResult?.success ? getManagedBanks(serverResult.data) : [];
        const isManagedBank = managedBanks.some((b) => b.bank_id === bankId);
        if (isManagedBank) {
          const refsByExtId = extractModelRefsFromDb(db, serverId, bankId);
          const specs = await deriveSpecsForRefs(db, serverId, bankId, refsByExtId);
          const specsByExtId = new Map(specs.map(({ extId, spec }) => [extId, spec]));
          const composeInputs = specs.map(({ spec }) => ({ model_ext_id: spec.model_ext_id, source_query: spec.source_query }));
          const composedResults = await composeMentalModelPromptBatch(db, composeInputs);
          let composeIdx = 0;
          for (const extId of refsByExtId.keys()) {
            let spec = specsByExtId.get(extId);
            let composed = spec ? composedResults[composeIdx] : null;
            if (spec) composeIdx += 1;

            // Fallback: derive a spec straight from the ref's template row and
            // scope when deriveSpecForRef could not (e.g. backing graph node
            // missing). The template row is the source of truth for all
            // settings — attachment rows only narrow coverage.
            if (!spec) {
              const ref = refsByExtId.get(extId)?.ref || {};
              const templateRow = ref.model_ext_id ? getMentalModelRowByExtId(db, ref.model_ext_id) : null;
              if (templateRow) {
                const scope = ref.scope || {};
                const values = scope.source_id
                  ? {
                      '{source-id}': scope.source_id,
                      '{target-id}': scope.target_id,
                      '{source-name}': scope.source_id,
                      '{target-name}': scope.target_id,
                    }
                  : {
                      '{entity-id}': scope.node_id || scope.seed_id,
                      '{node-id}': scope.node_id || scope.seed_id,
                      '{seed-id}': scope.seed_id || scope.node_id,
                      '{entity-name}': scope.node_id || scope.seed_id,
                      '{node-name}': scope.node_id || scope.seed_id,
                      '{seed-name}': scope.seed_id || scope.node_id,
                    };
                const sub = (tpl) => (tpl || '')
                  .replaceAll('{source-id}', values['{source-id}'] || '')
                  .replaceAll('{source-name}', values['{source-name}'] || '')
                  .replaceAll('{target-id}', values['{target-id}'] || '')
                  .replaceAll('{target-name}', values['{target-name}'] || '')
                  .replaceAll('{entity-id}', values['{entity-id}'] || '')
                  .replaceAll('{entity-name}', values['{entity-name}'] || '')
                  .replaceAll('{node-id}', values['{node-id}'] || '')
                  .replaceAll('{node-name}', values['{node-name}'] || '')
                  .replaceAll('{seed-id}', values['{seed-id}'] || '')
                  .replaceAll('{seed-name}', values['{seed-name}'] || '');
                spec = {
                  model_ext_id: templateRow.mm_ext_id,
                  ext_id: extId,
                  name: sub(templateRow.mm_name) || extId,
                  source_query: sub(templateRow.mm_source_query),
                  scope,
                  scopeType: scope.source_id ? 'edge' : (scope.node_id ? 'node' : (scope.seed_id ? 'seed' : null)),
                  max_tokens: templateRow.mm_max_tokens ?? DEFAULT_MAX_TOKENS,
                  budget: templateRow.mm_budget ?? DEFAULT_BUDGET,
                  fact_types: parseFactTypes(templateRow.mm_fact_types) ?? ['observation'],
                  refresh_mode: templateRow.mm_refresh_mode || DEFAULT_REFRESH_MODE,
                  refresh_after_consolidation: normaliseBool(templateRow.mm_refresh_after_consolidation),
                  exclude_all_mental_models: normaliseBool(templateRow.mm_exclude_all_mental_models),
                  exclude_mental_model_list: templateRow.mm_exclude_mental_model_list,
                  tags_match_mode: templateRow.mm_tags_match_mode || DEFAULT_TAGS_MATCH_MODE,
                  tags: (getMentalModelTags(db, templateRow.mm_id)?.data || []).map((t) => t.tag_name),
                };
                const [composedFallback] = await composeMentalModelPromptBatch(db, [
                  { model_ext_id: spec.model_ext_id, source_query: spec.source_query },
                ]);
                composed = composedFallback;
              }
            }
            if (!extId || !spec) continue;
            if (!composed?.composed_query) {
              logger.warn('Failed to compose contextual mental model prompt for diff', {
                extId,
                model_ext_id: spec.model_ext_id,
                error: composed?.compose_error,
              });
              continue;
            }
            contextualByExtId.set(extId, {
              ...spec,
              ext_id: extId,
              is_derived: false,
              is_contextual: true,
              composed_query: composed.composed_query,
              response_schema: UNIFIED_RESPONSE_SCHEMA,
            });
          }
        }
      } catch (contextualErr) {
        logger.warn('Failed to build contextual mental model candidates for diff', {
          serverId,
          bankId,
          error: contextualErr.message,
        });
        contextualByExtId = new Map();
      }

      for (const extId of contextualByExtId.keys()) {
        if (!allArchExtIds.has(extId)) {
          allArchExtIds.add(extId);
        }
      }

      for (const extId of allArchExtIds) {
        const hind = hindMap.get(extId);
        if (hind) {
          // Normalise Hindsight-side knobs so the divergence check sees defaults/arrays.
          hind.budget = hind.budget || DEFAULT_BUDGET;
          // Hindsight stores fact_types: null for "all types"; the divergence
          // helper already expands null to the full set, so keep it as null here.
          if (!Array.isArray(hind.fact_types)) hind.fact_types = null;
        }
        const plainArch = plainByExtId.get(extId);
        const derivedArch = derivedByExtId.get(extId);
        const contextualArch = contextualByExtId.get(extId);
        const arch = plainArch || derivedArch || contextualArch;

        if (!hind) {
          if (!arch.is_contextual) {
            onlyArchitxt.push({
              ext_id: extId,
              arch: summaryMode ? { ext_id: extId, is_derived: arch?.is_derived ?? false, is_contextual: !!arch?.is_contextual }
                : arch,
            });
          }
          continue;
        }

        if (plainArch) {
          const divergence = buildMentalModelDivergence(plainArch, hind);
          const anyDiffers = Object.values(divergence).some(Boolean);
          const row = {
            ext_id: extId,
            arch: summaryMode ? { ext_id: extId, is_derived: false, is_contextual: !!plainArch?.is_contextual } : plainArch,
            hindsight: summaryMode ? { ext_id: extId } : hind,
            divergence,
          };
          if (anyDiffers) different.push(row);
          else same.push(row);
        }

        if (derivedArch) {
          const divergence = buildMentalModelDivergence(derivedArch, hind);
          const anyDiffers = Object.values(divergence).some(Boolean);
          const row = {
            ext_id: extId,
            arch: summaryMode ? { ext_id: extId, is_derived: true, is_contextual: !!derivedArch?.is_contextual } : derivedArch,
            hindsight: summaryMode ? { ext_id: extId } : hind,
            divergence,
          };
          if (anyDiffers) {
            different.push(row);
          } else {
            same.push(row);
          }
        }

        if (contextualArch && !plainArch && !derivedArch) {
          const divergence = buildMentalModelDivergence(contextualArch, hind);
          const anyDiffers = Object.values(divergence).some(Boolean);
          const row = {
            ext_id: extId,
            arch: summaryMode ? { ext_id: extId, is_derived: false, is_contextual: true } : contextualArch,
            hindsight: summaryMode ? { ext_id: extId } : hind,
            divergence,
          };
          if (anyDiffers) {
            different.push(row);
          } else {
            same.push(row);
          }
        }

        hindMap.delete(extId);
      }

      for (const [extId, hind] of hindMap) {
        onlyHindsight.push({
          ext_id: extId,
          hindsight: summaryMode ? { ext_id: extId } : hind,
        });
      }

      return res.json({
        data: { same, different, only_architxt: onlyArchitxt, only_hindsight: onlyHindsight },
        counts: {
          same: same.length,
          different: different.length,
          only_architxt: onlyArchitxt.length,
          only_hindsight: onlyHindsight.length,
          total: same.length + different.length + onlyArchitxt.length + onlyHindsight.length,
        },
      });
    } catch (err) {
      logger.error('Hindsight mental models diff failed', { serverId, bankId, error: err.message, stack: err.stack });
      return res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
    }
  }

  // ── Directives branch ──
  if (object === 'directives') {
    try {
      const hindResult = await hindsightListDirectives(serverId, bankId, { limit: 1000 });
      if (!hindResult.success) {
        return res.status(502).json({ error: hindResult.error, code: 'REMOTE_ERROR' });
      }

      const hindMap = new Map();
      for (const d of hindResult.directives || []) {
        const extId = d.id;
        if (!extId) continue;
        hindMap.set(extId, {
          ext_id: extId,
          name: d.name || null,
          statement: d.content || null,
          priority: d.priority ?? 0,
          is_active: d.is_active === true,
          tags: Array.isArray(d.tags) ? d.tags : [],
        });
      }

      const archResult = await listDirectivesForDiff(db, { limit: 1000 });
      if (!archResult.success) {
        throw new Error(`Failed to fetch directives: ${archResult.error}`);
      }
      const archRows = archResult.data || [];

      const same = [];
      const different = [];
      const onlyArchitxt = [];
      const onlyHindsight = [];

      const archMap = new Map();
      for (const row of archRows) {
        const extId = row.dir_ext_id || `local:${row.dir_id}`;
        if (!extId) continue;
        const arch = {
          id: row.dir_id,
          ext_id: row.dir_ext_id || null,
          local_key: !row.dir_ext_id ? `local:${row.dir_id}` : null,
          name: row.dir_name || null,
          statement: row.dir_statement || null,
          priority: row.dir_priority ?? 0,
          is_active: row.dir_is_active === 'true',
          tags: row.dir_tag_names || [],
        };
        archMap.set(extId, arch);
      }

      for (const [extId, arch] of archMap) {
        const hind = hindMap.get(extId);
        if (!hind) {
          onlyArchitxt.push({ ext_id: extId, arch: summaryMode ? { ext_id: extId } : arch });
          continue;
        }

        const nameDiffers = (arch.name || '') !== (hind.name || '');
        const statementDiffers = (arch.statement || '') !== (hind.statement || '');
        const priorityDiffers = Number(arch.priority) !== Number(hind.priority);
        const isActiveDiffers = !!arch.is_active !== !!hind.is_active;
        const tagsDiffers = !arraySetEqual(
          (arch.tags || []).slice().sort(),
          (hind.tags || []).slice().sort()
        );

        const divergence = {
          name_differs: nameDiffers,
          statement_differs: statementDiffers,
          priority_differs: priorityDiffers,
          is_active_differs: isActiveDiffers,
          tags_differs: tagsDiffers,
        };
        const anyDiffers = Object.values(divergence).some(Boolean);
        const row = {
          ext_id: extId,
          arch: summaryMode ? { ext_id: extId } : arch,
          hindsight: summaryMode ? { ext_id: extId } : hind,
          divergence,
        };

        if (anyDiffers) different.push(row);
        else same.push(row);

        hindMap.delete(extId);
      }

      for (const [extId, hind] of hindMap) {
        onlyHindsight.push({ ext_id: extId, hindsight: summaryMode ? { ext_id: extId } : hind });
      }

      return res.json({
        data: { same, different, only_architxt: onlyArchitxt, only_hindsight: onlyHindsight },
        counts: {
          same: same.length,
          different: different.length,
          only_architxt: onlyArchitxt.length,
          only_hindsight: onlyHindsight.length,
          total: same.length + different.length + onlyArchitxt.length + onlyHindsight.length,
        },
      });
    } catch (err) {
      logger.error('Hindsight directives diff failed', { serverId, bankId, error: err.message, stack: err.stack });
      return res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
    }
  }

  try {
    // 1. Fetch architxt documents (need all fields used by system expanders)
    const docResult = await getDocumentsForDiff(db);
    if (!docResult.success) {
      return res.status(500).json({ error: docResult.error, code: docResult.code });
    }
    const archRows = docResult.data;

    const archMap = new Map();
    for (const row of archRows) {
      archMap.set(row.doc_ext_id, {
        id: row.doc_id,
        ext_id: row.doc_ext_id,
        content_hash: row.doc_content_hash,
        filename: row.doc_filename,
        status: row.doc_status,
        timestamp: row.doc_timestamp,
        ctxt_id: row.ctxt_id,
        full_path: row.doc_full_path,
        authors: row.doc_authors,
        content: row.doc_content,
        has_entities: row.doc_has_entities === 1,
      });
    }

    // 2. Fetch Hindsight documents
    const hindsightResult = await hindsightListDocuments(serverId, bankId, { limit: 10000 });
    if (!hindsightResult.success) {
      return res.status(502).json({
        error: hindsightResult.error,
        code: 'REMOTE_ERROR'
      });
    }

    const hindsightDocs = hindsightResult.documents || [];

    const hindMap = new Map();
    for (const doc of hindsightDocs) {
      // Contract: Hindsight items use 'id' as the external document identifier
      const extId = doc.id;
      if (!extId) {
        continue;
      }

      hindMap.set(extId, {
        id: doc.id,
        ext_id: extId,
        content_hash: doc.content_hash || null,
        title: doc.title || doc.name || doc.filename || null,
        tags: doc.tags || [],
        document_metadata: doc.document_metadata || null,
        retain_params: doc.retain_params || null,
        timestamp: doc.timestamp || null,
      });
    }

    // 2b. Fetch all architxt tags for fast comparison
    await getDocumentsForDiff(db);
    const tagResult = await getAllDocumentTags(db);
    if (!tagResult.success) {
      return res.status(500).json({ error: tagResult.error, code: tagResult.code });
    }
    const tagRows = tagResult.data;
    const docTagsMap = new Map();
    for (const row of tagRows) {
      if (!docTagsMap.has(row.doc_id)) docTagsMap.set(row.doc_id, new Set());
      docTagsMap.get(row.doc_id).add(row.tag_name);
    }

    // 2c. Fetch all architxt contexts
    const ctxResult = await getAllDocumentContexts(db);
    if (!ctxResult.success) {
      return res.status(500).json({ error: ctxResult.error, code: ctxResult.code });
    }
    const ctxRows = ctxResult.data;
    const docContextMap = new Map();
    for (const row of ctxRows) {
      docContextMap.set(row.doc_id, applySystemTraceContext(row.ctxt_desc, effectiveDocSourceType(db, row.doc_id, row.doc_source_type)));
    }

    // 3. Categorise + divergence detection
    const same = [];
    const different = [];
    const onlyArchitxt = [];
    const onlyHindsight = [];

    function buildDivergence(arch, hind) {
      // Use EXPANDED metadata (computed live values from document fields),
      // not raw seed placeholders, so divergence matches the compare endpoint.
      const docLike = {
        doc_id: arch.id,
        doc_full_path: arch.full_path,
        doc_filename: arch.filename,
        doc_timestamp: arch.timestamp,
        doc_authors: arch.authors,
        doc_content: arch.content,
      };
      const expandedMetaResult = getExpandedDocumentMetadata(db, arch.id, docLike);
      const archMeta = {};
      if (expandedMetaResult && expandedMetaResult.success && expandedMetaResult.data) {
        for (const row of expandedMetaResult.data) {
          if (row.meta_value !== null && row.meta_value !== undefined) {
            archMeta[row.meta_key] = row.meta_value;
          }
        }
      }

      // Shared divergence definition (also used by the push path)
      return computeDocumentDivergence({
        contentHash: arch.content_hash || null,
        tags: [...(docTagsMap.get(arch.id) || new Set())],
        metadata: archMeta,
        context: docContextMap.get(arch.id) || null,
        date: arch.timestamp || null,
      }, hind);
    }

    for (const [extId, arch] of archMap) {
      const hind = hindMap.get(extId);
      if (!hind) {
        onlyArchitxt.push({ ext_id: extId, arch: summaryMode ? { ext_id: extId } : arch });
      } else {
        const divergence = buildDivergence(arch, hind);
        const anyDiffers = divergence.content_differs || divergence.tags_differs || divergence.metadata_differs || divergence.context_differs || divergence.date_differs;
        if (!anyDiffers) {
          same.push({
            ext_id: extId,
            arch: summaryMode ? { ext_id: extId, content_hash: arch.content_hash } : arch,
            hindsight: summaryMode ? { ext_id: extId, content_hash: hind.content_hash } : hind,
            divergence,
          });
        } else {
          different.push({
            ext_id: extId,
            arch: summaryMode ? { ext_id: extId, content_hash: arch.content_hash } : arch,
            hindsight: summaryMode ? { ext_id: extId, content_hash: hind.content_hash } : hind,
            divergence,
          });
        }
        hindMap.delete(extId);
      }
    }

    for (const [extId, hind] of hindMap) {
      onlyHindsight.push({ ext_id: extId, hindsight: summaryMode ? { ext_id: extId } : hind });
    }

    res.json({
      data: { same, different, only_architxt: onlyArchitxt, only_hindsight: onlyHindsight },
      counts: {
        same: same.length,
        different: different.length,
        only_architxt: onlyArchitxt.length,
        only_hindsight: onlyHindsight.length,
        total: same.length + different.length + onlyArchitxt.length + onlyHindsight.length,
      }
    });

  } catch (err) {
    logger.error('Hindsight diff failed', { error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/pull:
 *   post:
 *     summary: Pull a document from Hindsight into architxt
 *     description: |
 *       Fetches a single document from a Hindsight server/bank and syncs it
 *       into architxt. If the ext_id already exists, updates the existing row.
 *       If it does not exist, creates a new document row.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, document_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               document_id: { type: string }
 *     responses:
 *       200:
 *         description: Document pulled successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 created: { type: boolean }
 *                 document: { type: object }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/pull', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const documentId = req.body.document_id;

  if (!serverId || !bankId || !documentId) {
    return res.status(400).json({
      error: 'server_id, bank_id, and document_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    const result = await pullDocument(serverId, bankId, documentId);
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PULL_FAILED' });
    }
    res.json({
      success: true,
      created: result.created,
      document: result.document,
    });
  } catch (err) {
    logger.error('Pull failed', { serverId, bankId, documentId, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/push:
 *   post:
 *     summary: Push an architxt document to Hindsight
 *     description: |
 *       Sends a document from architxt to Hindsight via retainMemories
 *       with update_mode: 'replace'. Returns an operation_id for polling.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, doc_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               doc_id: { type: integer }
 *     responses:
 *       200:
 *         description: Push initiated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 operation_id: { type: string }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/push', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const docId = parseInt(req.body.doc_id, 10);

  if (!serverId || !bankId || !docId) {
    return res.status(400).json({
      error: 'server_id, bank_id, and doc_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    const result = await pushDocument(serverId, bankId, docId);
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PUSH_FAILED' });
    }
    res.json({
      success: true,
      mode: result.mode, // 'tags_patch' (no retain) or 'retain'
      operation_id: result.operationId,
      pop_id: result.popId,
    });
  } catch (err) {
    logger.error('Push failed', { serverId, bankId, docId, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/push-mental-model:
 *   post:
 *     summary: Push an architxt mental model to Hindsight
 *     description: |
 *       Patches a single mental model into the selected Hindsight bank using
 *       the architxt mental model values. Works for plain models and derived
 *       template instances.
 *
 *       If `refresh_after` is true, the model is refreshed on Hindsight after
 *       the push succeeds so the new config/query takes effect immediately.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, model]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               model: { type: object }
 *               create: { type: boolean }
 *               refresh_after: { type: boolean }
 *     responses:
 *       200:
 *         description: Push completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 created: { type: boolean }
 *                 operation_id: { type: string, nullable: true }
 *                 status: { type: string, nullable: true }
 *                 pop_id: { type: integer, nullable: true }
 *                 refresh_operation_id: { type: string, nullable: true }
 *                 refresh_status: { type: string, nullable: true }
 *                 refresh_pop_id: { type: integer, nullable: true }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/push-mental-model', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const model = req.body.model;
  const create = req.body.create === true;
  const refreshAfter = req.body.refresh_after === true;

  if (!serverId || !bankId || !model || !model.ext_id) {
    return res.status(400).json({
      error: 'server_id, bank_id, and model.ext_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    const result = create
      ? await createMentalModel(serverId, bankId, model, db)
      : await pushMentalModel(serverId, bankId, model, db);
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PUSH_FAILED' });
    }

    const response = {
      success: true,
      created: create,
      operation_id: result.operationId || null,
      status: result.status || null,
      pop_id: result.popId || null,
      refresh_operation_id: null,
      refresh_status: null,
      refresh_pop_id: null,
    };

    if (refreshAfter) {
      const refreshResult = await refreshMentalModel(serverId, bankId, model.ext_id);
      if (!refreshResult.success) {
        logger.warn('Push succeeded but refresh failed', { serverId, bankId, extId: model.ext_id, error: refreshResult.error });
        response.refresh_failed = true;
        response.refresh_error = refreshResult.error || 'Refresh failed';
      } else {
        response.refresh_operation_id = refreshResult.operationId || null;
        response.refresh_status = refreshResult.status || null;
        response.refresh_pop_id = refreshResult.popId || null;
      }
    }

    res.json(response);
  } catch (err) {
    logger.error('Push mental model failed', { serverId, bankId, extId: model?.ext_id, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/push/directive:
 *   post:
 *     summary: Push a directive to Hindsight
 *     description: |
 *       Pushes an architxt directive to Hindsight. If the directive already
 *       has an ext_id it is PATCHed; otherwise it is POSTed and the returned
 *       Hindsight id is stored locally.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, dir_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               dir_id: { type: integer }
 *               create: { type: boolean, description: 'Force POST create even if a local ext_id exists' }
 *     responses:
 *       200:
 *         description: Push completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 ext_id: { type: string }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/push/directive', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const dirId = parseInt(req.body.dir_id, 10);

  if (!serverId || !bankId || !dirId) {
    return res.status(400).json({
      error: 'server_id, bank_id, and dir_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    const result = await pushHindsightDirective(serverId, bankId, dirId, { forceCreate: req.body.create === true });
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PUSH_FAILED' });
    }
    res.json({ success: true, ext_id: result.ext_id });
  } catch (err) {
    logger.error('Push directive failed', { serverId, bankId, dirId, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/pull/directive:
 *   post:
 *     summary: Pull a directive from Hindsight into architxt
 *     description: |
 *       Pulls a single directive from the selected Hindsight bank into
 *       architxt. If a directive with the same ext_id exists locally it is
 *       updated; otherwise a new directive is created.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, directive_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               directive_id: { type: string }
 *     responses:
 *       200:
 *         description: Pull completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 created: { type: boolean }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/pull/directive', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const directiveId = req.body.directive_id;

  if (!serverId || !bankId || !directiveId) {
    return res.status(400).json({
      error: 'server_id, bank_id, and directive_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    const result = await pullHindsightDirective(serverId, bankId, directiveId);
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PULL_FAILED' });
    }
    res.json({ success: true, created: result.created });
  } catch (err) {
    logger.error('Pull directive failed', { serverId, bankId, directiveId, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/pull-mental-models:
 *   post:
 *     summary: Pull mental models from Hindsight into architxt
 *     description: |
 *       Pulls one or more mental models from the selected Hindsight bank
 *       into architxt. Missing local models are created; existing ones are
 *       updated. Derived rows only update their per-entity override fields.
 *       Tags are synced by name.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               ext_ids: { type: array, items: { type: string } }
 *               arch_info: { type: array, items: { type: object } }
 *     responses:
 *       200:
 *         description: Pull completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 created: { type: integer }
 *                 updated: { type: integer }
 *                 errors: { type: array, items: { type: string } }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/pull-mental-models', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const targets = req.body.targets;

  if (!serverId || !bankId) {
    return res.status(400).json({
      error: 'server_id and bank_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    if (targets !== undefined && !Array.isArray(targets)) {
      return res.status(400).json({ error: 'targets must be an array', code: 'VALIDATION_ERROR' });
    }

    const result = await pullMentalModels(serverId, bankId, targets);
    if (!result.success) {
      return res.status(502).json({ error: result.errors?.join('; '), code: 'PULL_FAILED' });
    }
    res.json({
      success: true,
      created: result.created,
      updated: result.updated,
      inSync: result.inSync,
      errors: result.errors || [],
    });
  } catch (err) {
    logger.error('Pull mental models failed', { serverId, bankId, targets, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/compare:
 *   get:
 *     summary: Deep-compare a single document between architxt and Hindsight
 *     description: |
 *       Fetches the full document from Hindsight and the full architxt document
 *       with tags, metadata, and context, then returns a side-by-side field
 *       comparison with same/different flags for each aspect.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema: { type: integer }
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: document_id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Detailed field comparison
 */
router.get('/compare', async (req, res) => {
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const documentId = req.query.document_id;

  if (!serverId || !bankId || !documentId) {
    return res.status(400).json({
      error: 'server_id, bank_id, and document_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    // 1. Fetch full Hindsight document
    const hindResult = await hindsightGetDocument(serverId, bankId, documentId);
    if (!hindResult.success) {
      return res.status(502).json({ error: hindResult.error, code: 'REMOTE_ERROR' });
    }
    const h = hindResult.document;

    // 2. Fetch architxt document by ext_id
    const archResult = await getDocumentByExtId(db, documentId);
    const archRow = archResult.success ? archResult.data : null;

    if (!archRow) {
      return res.status(404).json({
        error: 'Document not found in architxt',
        code: 'NOT_FOUND'
      });
    }

    // 3. Fetch architxt tags
    const tagResult = await getDocumentTagsByDocId(db, archRow.doc_id);
    const tagRows = tagResult.success ? tagResult.data : [];
    const archTags = tagRows.map(r => r.tag_name);

    // 4. Fetch architxt metadata (expanded — direct + system presets)
    const metaResult = getExpandedDocumentMetadata(db, archRow.doc_id);
    const archMetadata = {};
    if (metaResult && metaResult.success && metaResult.data) {
      for (const row of metaResult.data) {
        // Skip null values (no data available for this preset)
        if (row.meta_value !== null && row.meta_value !== undefined) {
          archMetadata[row.meta_key] = row.meta_value;
        }
      }
    }

    // 5. Fetch architxt context (user context only — the system document-type
    // context is derived and prepended at push time; divergence compares the
    // user part on both sides, system preamble stripped).
    let archContext = null;
    if (archRow.ctxt_id) {
      const ctxResult = await getContextDescriptionById(db, archRow.ctxt_id);
      archContext = ctxResult.success ? ctxResult.data : null;
    }

    // 6. Build field comparison
    const hindTags = h.tags || [];
    const hindMetadata = h.document_metadata || {};
    const hindContext = h.retain_params?.context || null;
    const hindDate = h.retain_params?.event_date || h.timestamp || null;

    const fields = [
      {
        name: 'content_hash',
        architxt: archRow.doc_content_hash || null,
        hindsight: h.content_hash || null,
        same: (archRow.doc_content_hash && h.content_hash && archRow.doc_content_hash === h.content_hash) || false,
      },
      {
        name: 'tags',
        architxt: archTags,
        hindsight: hindTags,
        same: archTags.length === hindTags.length && archTags.every(t => hindTags.includes(t)),
      },
      {
        name: 'metadata',
        architxt: archMetadata,
        hindsight: hindMetadata,
        same: metadataEquals(archMetadata, hindMetadata),
      },
      {
        name: 'context',
        architxt: archContext,
        hindsight: hindContext,
        // Compare the USER context on both sides: strip the system preamble
        // (system-trace / system-repository) that push prepends on the
        // Hindsight side. The system part is derived identically and must
        // not flag a divergence.
        same: (() => {
          const a = stripSystemContextPreamble(archContext).user;
          const b = stripSystemContextPreamble(hindContext).user;
          return (isAbsent(a) && isAbsent(b)) || a === b;
        })(),
      },
      {
        name: 'event_date',
        architxt: archRow.doc_timestamp || null,
        hindsight: hindDate,
        // Compare by instant, not string — architxt may store `.000Z` while
        // Hindsight returns `+00:00` for the same timestamp.
        same: (isAbsent(archRow.doc_timestamp) && isAbsent(hindDate)) ||
          (parseTimestamp(archRow.doc_timestamp).getTime() === parseTimestamp(hindDate).getTime()),
      },
    ];

    res.json({
      ext_id: documentId,
      architxt_id: archRow.doc_id,
      fields,
    });
  } catch (err) {
    logger.error('Compare failed', { serverId, bankId, documentId, error: err.message, stack: err.stack });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/operations:
 *   get:
 *     summary: List pending operations for a server+bank
 *     description: Returns all pending_operations rows for the given server_id and bank_id.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema: { type: integer }
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: List of operations
 *       400:
 *         description: Missing parameters
 */
router.get('/operations', async (req, res) => {
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const includeTerminal = req.query.include_terminal === 'true';

  if (!serverId || !bankId) {
    return res.status(400).json({
      error: 'server_id and bank_id are required',
      code: 'VALIDATION_ERROR'
    });
  }

  try {
    const result = listPendingByServerBank(db, serverId, bankId, includeTerminal);
    if (!result.success) {
      return res.status(500).json({ error: result.error, code: result.code });
    }
    res.json({
      success: true,
      operations: result.data || [],
      server_id: serverId,
      bank_id: bankId,
    });
  } catch (err) {
    logger.error('List operations failed', { serverId, bankId, error: err.message });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/operations/all:
 *   get:
 *     summary: List all pending operations across all servers and banks
 *     description: Returns all pending_operations rows (excluding acknowledged) globally. Used by the top bar status indicator.
 *     tags: [Hindsight]
 *     responses:
 *       200:
 *         description: List of all operations
 *       500:
 *         description: Internal error
 */
router.get('/operations/all', async (req, res) => {
  try {
    const result = listAllPending(db);
    if (!result.success) {
      return res.status(500).json({ error: result.error, code: result.code });
    }
    res.json({
      success: true,
      operations: result.data || [],
    });
  } catch (err) {
    logger.error('List all operations failed', { error: err.message });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/consolidation-status:
 *   get:
 *     summary: Running consolidation jobs per Hindsight server/bank
 *     description: |
 *       Probes every configured Hindsight server's banks via
 *       GET {server}/v1/default/banks/{bank_id}/operations?type=consolidation
 *       (status=pending|processing) and reports counts per bank. Results are
 *       cached server-side for ~10s. Used by the top-bar indicator and the
 *       monitoring page. Pass ?fresh=true to bypass the cache.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: fresh
 *         schema: { type: boolean, default: false }
 *     responses:
 *       200:
 *         description: Consolidation status per server/bank
 */
router.get('/consolidation-status', async (req, res) => {
  try {
    const result = await probeConsolidationStatus({ fresh: req.query.fresh === 'true' });
    res.json({ success: true, ...result });
  } catch (err) {
    logger.error('Consolidation status probe failed', { error: err.message });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/operations/{id}:
 *   delete:
 *     summary: Dismiss (acknowledge) a pending operation
 *     description: Sets status to 'acknowledged'. Removes overlay from frontend grid.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *         description: Local pop_id (NOT Hindsight operation_id)
 *     responses:
 *       200:
 *         description: Dismissed
 *       404:
 *         description: Not found
 */
router.delete('/operations/:id', async (req, res) => {
  const popId = parseInt(req.params.id, 10);
  if (!popId) {
    return res.status(400).json({ error: 'id is required', code: 'VALIDATION_ERROR' });
  }

  try {
    const result = dismissPendingOperation(db, popId);
    if (!result.success) {
      return res.status(500).json({ error: result.error, code: result.code });
    }
    if (!result.data) {
      return res.status(404).json({ error: 'Operation not found', code: 'NOT_FOUND' });
    }
    res.json({ success: true, dismissed: popId });
  } catch (err) {
    logger.error('Dismiss operation failed', { popId, error: err.message });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/entities/push:
 *   post:
 *     summary: Push architxt entities to Hindsight as map labels
 *     description: |
 *       Builds map-type entity labels from architxt DB, merges with existing
 *       non-map labels on Hindsight, then PATCHES bank config.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               type_names: { type: array, items: { type: string }, description: 'Optional: push only these type names' }
 *     responses:
 *       200:
 *         description: Push complete
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/entities/push', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const typeNames = req.body.type_names;

  if (!serverId || !bankId) {
    return res.status(400).json({ error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR' });
  }

  try {
    const result = Array.isArray(typeNames) && typeNames.length > 0
      ? await pushEntityTypes(serverId, bankId, typeNames)
      : await pushEntities(serverId, bankId);
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PUSH_FAILED' });
    }
    res.json({ success: true, mapLabelsPushed: result.mapLabelsPushed });
  } catch (err) {
    logger.error('Entity push failed', { serverId, bankId, error: err.message });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/entities/pull:
 *   post:
 *     summary: Pull map-type entity labels from Hindsight into architxt
 *     description: |
 *       Fetches Hindsight bank config, creates missing entity types and
 *       entities in architxt, updates existing ones by name.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               type_names: { type: array, items: { type: string }, description: 'Optional: pull only these type names' }
 *     responses:
 *       200:
 *         description: Pull complete
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/entities/pull', async (req, res) => {
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const typeNames = req.body.type_names;

  if (!serverId || !bankId) {
    return res.status(400).json({ error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR' });
  }

  try {
    const result = Array.isArray(typeNames) && typeNames.length > 0
      ? await pullEntityTypes(serverId, bankId, typeNames)
      : await pullEntities(serverId, bankId);
    if (!result.success) {
      return res.status(502).json({ error: result.error, code: 'PULL_FAILED' });
    }
    res.json({ success: true, createdTypes: result.createdTypes, createdEntities: result.createdEntities, updatedEntities: result.updatedEntities, deletedEntities: result.deletedEntities || 0 });
  } catch (err) {
    logger.error('Entity pull failed', { serverId, bankId, error: err.message });
    res.status(500).json({ error: err.message, code: 'INTERNAL_ERROR' });
  }
});

/**
 * @openapi
 * /hindsight/bank-settings/push:
 *   post:
 *     summary: Push Architxt master bank settings to a Hindsight bank
 *     description: |
 *       Writes Architxt's master bank_settings values into the selected
 *       Hindsight bank's config and profile blocks.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *     responses:
 *       200:
 *         description: Bank settings pushed
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight error
 */
router.post('/bank-settings/push', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/bank-settings/push', duration: Date.now() - start });
    return;
  }

  try {
    const archResult = getBankSettings();
    if (!archResult.success) {
      sendResponse({ res, status: 500, error: archResult.error, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/bank-settings/push', duration: Date.now() - start });
      return;
    }
    const arch = archResult.settings;

    const configUpdate = {
      retain_mission: normalizeText(arch.retain_mission),
      observations_mission: normalizeText(arch.observations_mission),
      reflect_mission: normalizeText(arch.reflect_mission),
      retain_extraction_mode: arch.retain_extraction_mode,
      retain_chunk_size: arch.retain_chunk_size,
      entities_allow_free_form: arch.entities_allow_free_form,
      default_observation_scopes: arch.default_observation_scopes ?? 'combined',
      disposition_empathy: arch.disposition.empathy,
      disposition_literalism: arch.disposition.literalism,
      disposition_skepticism: arch.disposition.skepticism,
    };

    const configResult = await patchBankConfig(serverId, bankId, configUpdate);

    if (!configResult.success) {
      sendResponse({ res, status: 502, error: configResult.error, code: 'PUSH_FAILED', logger, method: 'POST', path: '/hindsight/bank-settings/push', duration: Date.now() - start });
      return;
    }

    sendResponse({
      res, status: 200,
      data: { success: true },
      logger, method: 'POST', path: '/hindsight/bank-settings/push', duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Bank settings push failed', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/bank-settings/push', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/bank-settings/pull:
 *   post:
 *     summary: Pull bank settings from a Hindsight bank into Architxt
 *     description: |
 *       Reads the selected Hindsight bank's config/profile and overwrites
 *       Architxt's master bank_settings row with those values.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *     responses:
 *       200:
 *         description: Bank settings pulled
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight error
 */
router.post('/bank-settings/pull', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/bank-settings/pull', duration: Date.now() - start });
    return;
  }

  try {
    const configResult = await getBankConfig(serverId, bankId);
    const profileResult = await getBankProfile(serverId, bankId);

    if (!configResult.success) {
      sendResponse({ res, status: 502, error: configResult.error, code: 'PULL_FAILED', logger, method: 'POST', path: '/hindsight/bank-settings/pull', duration: Date.now() - start });
      return;
    }

    const hindConfig = configResult.config?.config || {};
    const defaultsResult = getBankSettings();
    const defaults = defaultsResult.success ? defaultsResult.settings : { ...DEFAULT_BANK_SETTINGS };

    const hindDisposition = extractHindsightDisposition(hindConfig);
    const profileDisposition = profileResult.success && profileResult.profile?.traits
      ? extractHindsightDisposition(profileResult.profile)
      : null;

    const disposition = profileDisposition ?? hindDisposition ?? defaults.disposition;

    const payload = {
      retain_mission: normalizeText(typeof hindConfig.retain_mission === 'string' ? hindConfig.retain_mission : defaults.retain_mission),
      observations_mission: normalizeText(typeof hindConfig.observations_mission === 'string' ? hindConfig.observations_mission : defaults.observations_mission),
      reflect_mission: normalizeText(typeof hindConfig.reflect_mission === 'string' ? hindConfig.reflect_mission : defaults.reflect_mission),
      retain_extraction_mode: ['concise', 'verbose', 'custom', 'verbatim', 'chunks'].includes(hindConfig.retain_extraction_mode)
        ? hindConfig.retain_extraction_mode
        : defaults.retain_extraction_mode,
      retain_chunk_size: Number.isInteger(hindConfig.retain_chunk_size) && hindConfig.retain_chunk_size > 0
        ? hindConfig.retain_chunk_size
        : defaults.retain_chunk_size,
      entities_allow_free_form: typeof hindConfig.entities_allow_free_form === 'boolean' ? hindConfig.entities_allow_free_form : defaults.entities_allow_free_form,
      default_observation_scopes: normalizeObservationScopes(hindConfig.default_observation_scopes, defaults.default_observation_scopes ?? 'combined'),
      disposition,
    };

    const updateResult = updateBankSettings(payload);
    if (!updateResult.success) {
      sendResponse({ res, status: 500, error: updateResult.error, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/bank-settings/pull', duration: Date.now() - start });
      return;
    }

    sendResponse({
      res, status: 200,
      data: { success: true, settings: updateResult.settings, profile_skipped: !profileResult.success },
      logger, method: 'POST', path: '/hindsight/bank-settings/pull', duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Bank settings pull failed', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/bank-settings/pull', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/recall:
 *   post:
 *     summary: Recall memories from a Hindsight bank
 *     description: |
 *       Proxies a recall request to Hindsight. The bank is scoped by
 *       both server_id and bank_id because bank_id is not globally unique.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, query]
 *             properties:
 *               server_id:
 *                 type: integer
 *               bank_id:
 *                 type: string
 *               query:
 *                 type: string
 *               limit:
 *                 type: integer
 *               trace:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Recall results
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight error
 */
router.post('/recall', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/recall', duration: Date.now() - start });
    return;
  }

  try {
    const result = await recall(serverId, bankId, req.body);
    if (!result.success) {
      sendResponse({ res, status: 502, error: result.error, code: result.code || 'RECALL_FAILED', logger, method: 'POST', path: '/hindsight/recall', duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: result.data, logger, method: 'POST', path: '/hindsight/recall', duration: Date.now() - start });
  } catch (err) {
    logger.error('Recall route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/recall', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/reflect:
 *   post:
 *     summary: Reflect on a Hindsight bank
 *     description: |
 *       Proxies a reflect request to Hindsight. The bank is scoped by
 *       both server_id and bank_id because bank_id is not globally unique.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, query]
 *             properties:
 *               server_id:
 *                 type: integer
 *               bank_id:
 *                 type: string
 *               query:
 *                 type: string
 *               budget:
 *                 type: string
 *     responses:
 *       200:
 *         description: Reflect results
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight error
 */
router.post('/reflect', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/reflect', duration: Date.now() - start });
    return;
  }

  try {
    const result = await reflectWithBudgetFallback(serverId, bankId, req.body);
    if (!result.success) {
      sendResponse({ res, status: 502, error: result.error, code: result.code || 'REFLECT_FAILED', logger, method: 'POST', path: '/hindsight/reflect', duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: result.data, logger, method: 'POST', path: '/hindsight/reflect', duration: Date.now() - start });
  } catch (err) {
    logger.error('Reflect route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/reflect', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/bank-tags:
 *   get:
 *     summary: List tags for a Hindsight bank
 *     description: |
 *       Returns tags from a Hindsight bank. The bank is scoped by
 *       both server_id and bank_id because bank_id is not globally unique.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema:
 *           type: integer
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Tag list
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight error
 */
router.get('/bank-tags', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'GET', path: '/hindsight/bank-tags', duration: Date.now() - start });
    return;
  }

  try {
    const result = await listBankTags(serverId, bankId);
    if (!result.success) {
      sendResponse({ res, status: 502, error: result.error, code: 'BANK_TAGS_FAILED', logger, method: 'GET', path: '/hindsight/bank-tags', duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: { items: result.items || [], total: result.total ?? 0 }, logger, method: 'GET', path: '/hindsight/bank-tags', duration: Date.now() - start });
  } catch (err) {
    logger.error('Bank tags route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path: '/hindsight/bank-tags', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/entity-graph:
 *   get:
 *     summary: Get entity graph for a Hindsight bank
 *     description: |
 *       Returns the Hindsight entity graph for a bank. The bank is scoped by
 *       both server_id and bank_id because bank_id is not globally unique.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema:
 *           type: integer
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *       - in: query
 *         name: min_count
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Graph data
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight error
 */
router.get('/entity-graph', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'GET', path: '/hindsight/entity-graph', duration: Date.now() - start });
    return;
  }

  try {
    const result = await getEntityGraph(serverId, bankId, { limit: req.query.limit, min_count: req.query.min_count });
    if (!result.success) {
      sendResponse({ res, status: 502, error: result.error, code: result.code || 'ENTITY_GRAPH_FAILED', logger, method: 'GET', path: '/hindsight/entity-graph', duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: result.data, logger, method: 'GET', path: '/hindsight/entity-graph', duration: Date.now() - start });
  } catch (err) {
    logger.error('Entity graph route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path: '/hindsight/entity-graph', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/dry-run-extract:
 *   post:
 *     summary: Dry-run fact extraction on a Hindsight bank
 *     description: |
 *       Preview what the Hindsight retain step would extract from the supplied
 *       text without persisting anything to the bank. Passes prompt-affecting
 *       overrides (retain_mission, retain_extraction_mode, etc.) through to
 *       Hindsight as-is.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, content]
 *             properties:
 *               server_id:
 *                 type: integer
 *                 description: Server ID from the servers table
 *               bank_id:
 *                 type: string
 *                 description: Hindsight bank identifier
 *               content:
 *                 type: string
 *                 description: Text to extract facts from
 *               context:
 *                 type: string
 *                 nullable: true
 *                 description: Optional context about the content
 *               timestamp:
 *                 type: string
 *                 format: date-time
 *                 nullable: true
 *                 description: Reference timestamp for relative times
 *               agent_name:
 *                 type: string
 *                 nullable: true
 *                 description: Narrator/owner override
 *               retain_mission:
 *                 type: string
 *                 nullable: true
 *                 description: Override bank retain mission
 *               retain_extraction_mode:
 *                 type: string
 *                 nullable: true
 *                 description: Override extraction mode
 *               retain_custom_instructions:
 *                 type: string
 *                 nullable: true
 *                 description: Override custom instructions
 *               retain_extract_causal_links:
 *                 type: boolean
 *                 nullable: true
 *                 description: Override causal-link extraction
 *               retain_chunk_size:
 *                 type: integer
 *                 nullable: true
 *                 description: Override chunk size
 *               entity_labels:
 *                 type: array
 *                 nullable: true
 *                 description: Override entity labels
 *               entities_allow_free_form:
 *                 type: boolean
 *                 nullable: true
 *                 description: Allow free-form entities
 *               llm_output_language:
 *                 type: string
 *                 nullable: true
 *                 description: Output language override
 *     responses:
 *       200:
 *         description: Dry-run result with candidate facts and token usage
 *       400:
 *         description: Missing server_id, bank_id, or content
 *       502:
 *         description: Hindsight server error
 */
router.post('/dry-run-extract', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id || req.query.server_id, 10);
  const bankId = req.body.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/dry-run-extract', duration: Date.now() - start });
    return;
  }

  if (isAbsent(req.body.content)) {
    sendResponse({ res, status: 400, error: 'content is required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/dry-run-extract', duration: Date.now() - start });
    return;
  }

  // Strip routing fields so they don't leak upstream; pass Hindsight overrides through.
  const { server_id: _server_id, bank_id: _bank_id, ...hindsightBody } = req.body;

  try {
    const result = await dryRunExtract(serverId, bankId, hindsightBody);
    if (!result.success) {
      sendResponse({ res, status: 502, error: result.error, code: result.code || 'DRY_RUN_EXTRACT_FAILED', logger, method: 'POST', path: '/hindsight/dry-run-extract', duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: result.data, logger, method: 'POST', path: '/hindsight/dry-run-extract', duration: Date.now() - start });
  } catch (err) {
    logger.error('Dry-run extract route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/dry-run-extract', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/bank-config:
 *   get:
 *     summary: Get Hindsight bank configuration
 *     description: Returns the raw bank configuration from the selected Hindsight server, including entity_labels.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema:
 *           type: integer
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Bank configuration object
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight server error
 */
router.get('/bank-config', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'GET', path: '/hindsight/bank-config', duration: Date.now() - start });
    return;
  }

  try {
    const result = await getBankConfig(serverId, bankId);
    if (!result.success) {
      sendResponse({ res, status: 502, error: result.error, code: 'REMOTE_ERROR', logger, method: 'GET', path: '/hindsight/bank-config', duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: result.config, logger, method: 'GET', path: '/hindsight/bank-config', duration: Date.now() - start });
  } catch (err) {
    logger.error('Bank config route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path: '/hindsight/bank-config', duration: Date.now() - start });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Clear all mental models from a Hindsight bank
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @openapi
 * /hindsight/mental-models/bulk:
 *   delete:
 *     summary: Delete all mental models from a Hindsight bank
 *     description: |
 *       Lists every mental model in the remote Hindsight bank and deletes each
 *       one. This is a destructive operation intended for cleanup/reset. Hindsight
 *       404 responses are treated as success (already deleted).
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *             required: [server_id, bank_id]
 *     responses:
 *       200:
 *         description: Deletion summary
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 total: { type: integer }
 *                 deleted_count: { type: integer }
 *                 failed_count: { type: integer }
 *                 deleted: { type: array, items: { type: string } }
 *                 failed: { type: array, items: { type: object } }
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight server error
 *       500:
 *         description: Internal error
 */
router.delete('/mental-models/bulk', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'DELETE', path: '/hindsight/mental-models/bulk', duration: Date.now() - start });
    return;
  }

  try {
    const listResult = await hindsightListAllMentalModels(serverId, bankId, { detail: 'metadata' });
    if (!listResult.success) {
      sendResponse({ res, status: 502, error: listResult.error, code: 'REMOTE_ERROR', logger, method: 'DELETE', path: '/hindsight/mental-models/bulk', duration: Date.now() - start });
      return;
    }

    const mentalModels = listResult.mentalModels || [];
    const deleted = [];
    const failed = [];

    for (const mm of mentalModels) {
      const extId = mm.ext_id || mm.id;
      if (!extId) {
        failed.push({ ext_id: null, error: 'Mental model has no ext_id or id' });
        continue;
      }
      const deleteResult = await deleteMentalModel(serverId, bankId, extId);
      if (deleteResult.success) {
        deleted.push(extId);
      } else {
        failed.push({ ext_id: extId, error: deleteResult.error || 'Delete failed' });
      }
    }

    logger.info('Cleared all mental models from Hindsight bank', {
      serverId,
      bankId,
      total: mentalModels.length,
      deleted: deleted.length,
      failed: failed.length,
    });

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        total: mentalModels.length,
        deleted_count: deleted.length,
        failed_count: failed.length,
        deleted,
        failed,
      },
      logger,
      method: 'DELETE',
      path: '/hindsight/mental-models/bulk',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Clear all mental models route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'DELETE', path: '/hindsight/mental-models/bulk', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/mental-models/delete:
 *   post:
 *     summary: Delete selected mental models from a Hindsight bank
 *     description: |
 *       Deletes one or more mental models from the remote Hindsight bank by
 *       their external IDs. Hindsight 404 responses are treated as success
 *       (already deleted).
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               ext_ids: { type: array, items: { type: string } }
 *             required: [server_id, bank_id, ext_ids]
 *     responses:
 *       200:
 *         description: Deletion summary
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 total: { type: integer }
 *                 deleted_count: { type: integer }
 *                 failed_count: { type: integer }
 *                 deleted: { type: array, items: { type: string } }
 *                 failed: { type: array, items: { type: object } }
 *       400:
 *         description: Missing server_id, bank_id, or ext_ids
 *       500:
 *         description: Internal error
 */
router.post('/mental-models/delete', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const extIds = req.body.ext_ids;

  if (!serverId || !bankId || !Array.isArray(extIds) || extIds.length === 0) {
    sendResponse({ res, status: 400, error: 'server_id, bank_id, and a non-empty ext_ids array are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/mental-models/delete', duration: Date.now() - start });
    return;
  }

  try {
    const deleted = [];
    const failed = [];

    for (const extId of extIds) {
      if (!extId) {
        failed.push({ ext_id: null, error: 'Missing ext_id' });
        continue;
      }
      const deleteResult = await deleteMentalModel(serverId, bankId, extId);
      if (deleteResult.success) {
        deleted.push(extId);
      } else {
        failed.push({ ext_id: extId, error: deleteResult.error || 'Delete failed' });
      }
    }

    logger.info('Deleted selected mental models from Hindsight bank', {
      serverId,
      bankId,
      total: extIds.length,
      deleted: deleted.length,
      failed: failed.length,
    });

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        total: extIds.length,
        deleted_count: deleted.length,
        failed_count: failed.length,
        deleted,
        failed,
      },
      logger,
      method: 'POST',
      path: '/hindsight/mental-models/delete',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Delete selected mental models route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/mental-models/delete', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/mental-models/preview-delete:
 *   post:
 *     summary: Preview which selected Architxt mental models exist on a Hindsight bank
 *     description: |
 *       Accepts a list of Architxt mental-model IDs, resolves each model's
 *       plain or derived external IDs, and returns which of those external IDs
 *       are present on the selected Hindsight bank. Models with no external ID
 *       or no derived rows are reported as missing.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               mm_ids: { type: array, items: { type: integer } }
 *             required: [server_id, bank_id, mm_ids]
 *     responses:
 *       200:
 *         description: Preview resolved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 models:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       mm_id: { type: integer }
 *                       ext_id: { type: string, nullable: true }
 *                       name: { type: string, nullable: true }
 *                       is_template: { type: boolean }
 *                       derivation_scope: { type: string, nullable: true }
 *                       derived:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             ext_id: { type: string }
 *                             name: { type: string, nullable: true }
 *                             entity_id: { type: string }
 *                             entity_name: { type: string }
 *                             present: { type: boolean }
 *                       present: { type: boolean }
 *                       missing_reason: { type: string, nullable: true }
 *                 present_count: { type: integer }
 *                 missing_count: { type: integer }
 *       400:
 *         description: Missing server_id, bank_id, or mm_ids
 *       500:
 *         description: Internal error
 */
router.post('/mental-models/preview-delete', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const mmIds = req.body.mm_ids;

  if (!serverId || !bankId || !Array.isArray(mmIds) || mmIds.length === 0) {
    sendResponse({ res, status: 400, error: 'server_id, bank_id, and a non-empty mm_ids array are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/mental-models/preview-delete', duration: Date.now() - start });
    return;
  }

  try {
    const listResult = await hindsightListAllMentalModels(serverId, bankId, { detail: 'metadata' });
    if (!listResult.success) {
      sendResponse({ res, status: 502, error: listResult.error, code: 'REMOTE_ERROR', logger, method: 'POST', path: '/hindsight/mental-models/preview-delete', duration: Date.now() - start });
      return;
    }
    const remoteExtIds = new Set((listResult.mentalModels || []).map((mm) => mm.id || mm.ext_id).filter(Boolean));

    const models = [];
    let presentCount = 0;
    let missingCount = 0;

    for (const mmId of mmIds) {
      const mmResult = await getMentalModelWithRelations(db, mmId);
      if (!mmResult?.success || !mmResult.data) {
        models.push({
          mm_id: mmId,
          ext_id: null,
          name: null,
          is_template: false,
          derivation_scope: 'none',
          derived: [],
          present: false,
          missing_reason: 'Mental model not found in Architxt',
        });
        missingCount += 1;
        continue;
      }

      const template = toApiMentalModelForDiff(mmResult.data);
      const name = template.name || template.ext_id || null;

      if (template.is_template) {
        const derivedRows = deriveMentalModels(template, { db, serverId, bankId });
        const derived = derivedRows.map((d) => {
          const present = remoteExtIds.has(d.ext_id);
          if (present) presentCount += 1;
          else missingCount += 1;
          return {
            ext_id: d.ext_id,
            name: d.name || d.ext_id,
            entity_id: d.derived_entity?.entity_id || '',
            entity_name: d.derived_entity?.name || '',
            present,
          };
        });
        const anyPresent = derived.some((d) => d.present);
        const representative = derived[0];
        models.push({
          mm_id: mmId,
          ext_id: template.ext_id,
          name: name && !hasEntityPlaceholders(name, '', '') ? name : (representative?.name || template.ext_id),
          is_template: true,
          derivation_scope: template.derivation_scope || 'none',
          derived,
          present: anyPresent,
          missing_reason: derived.length === 0 ? 'Template has no derived instances' : anyPresent ? null : 'No derived instances present on Hindsight',
        });
      } else {
        const present = remoteExtIds.has(template.ext_id);
        if (present) presentCount += 1;
        else missingCount += 1;
        models.push({
          mm_id: mmId,
          ext_id: template.ext_id,
          name,
          is_template: false,
          derivation_scope: template.derivation_scope || 'none',
          derived: [],
          present,
          missing_reason: present ? null : 'Model not present on Hindsight',
        });
      }
    }

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        models,
        present_count: presentCount,
        missing_count: missingCount,
      },
      logger,
      method: 'POST',
      path: '/hindsight/mental-models/preview-delete',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Preview delete mental models route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/mental-models/preview-delete', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/mental-models/search:
 *   get:
 *     summary: Hybrid search over a Hindsight bank's mental models
 *     description: |
 *       Proxies Hindsight 1.3.2+ `GET /v1/default/banks/{bank_id}/mental-models/search`
 *       (BM25 + vector, RRF-fused). Returns ranked hits
 *       `{ results: [{ id, name, source_query, snippet, score, updated_at }], total }`.
 *       The bank is scoped by both server_id and bank_id because bank_id is not globally unique.
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema: { type: integer }
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: q
 *         required: true
 *         schema: { type: string, minLength: 1 }
 *         description: Search query (keywords + meaning)
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1 }
 *         description: Max results (default 10; clamped to 50 max)
 *       - in: query
 *         name: tags
 *         schema: { type: array, items: { type: string } }
 *         description: Only return mental models carrying these tags (repeatable)
 *       - in: query
 *         name: tags_match
 *         schema: { type: string, enum: [any, all, any_strict, all_strict, exact] }
 *         description: How tags match (default 'any')
 *       - in: query
 *         name: tag_groups
 *         schema: { type: string }
 *         description: JSON-encoded compound tag filter (same shape as recall's tag_groups)
 *     responses:
 *       200:
 *         description: Ranked mental-model search results
 *       400:
 *         description: Missing server_id, bank_id, or q
 *       502:
 *         description: Hindsight server error
 */
router.get('/mental-models/search', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const path = '/hindsight/mental-models/search';

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'GET', path, duration: Date.now() - start });
    return;
  }

  const tags = req.query.tags === undefined
    ? undefined
    : (Array.isArray(req.query.tags) ? req.query.tags : [req.query.tags]);

  try {
    const result = await searchMentalModels(serverId, bankId, {
      q: req.query.q,
      limit: req.query.limit !== undefined ? parseInt(req.query.limit, 10) : undefined,
      tags,
      tags_match: req.query.tags_match,
      tag_groups: req.query.tag_groups,
    });
    if (!result.success) {
      const status = /q is required|tags|tags_match|tag_groups/.test(result.error || '') ? 400 : 502;
      sendResponse({ res, status, error: result.error, code: status === 400 ? 'VALIDATION_ERROR' : 'REMOTE_ERROR', logger, method: 'GET', path, duration: Date.now() - start });
      return;
    }
    sendResponse({ res, status: 200, data: { results: result.results, total: result.total }, logger, method: 'GET', path, duration: Date.now() - start });
  } catch (err) {
    logger.error('Mental-model search route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path, duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/documents:
 *   get:
 *     summary: List documents on a Hindsight bank
 *     description: |
 *       Returns the documents present on the selected Hindsight server/bank.
 *       Mirrors the Hindsight list endpoint shape ({ items: Document[] }).
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         required: true
 *         schema: { type: integer }
 *         description: Server ID from servers table
 *       - in: query
 *         name: bank_id
 *         required: true
 *         schema: { type: string }
 *         description: Hindsight bank identifier
 *       - in: query
 *         name: limit
 *         schema: { type: integer }
 *         description: Max results
 *       - in: query
 *         name: offset
 *         schema: { type: integer }
 *         description: Skip N results
 *     responses:
 *       200:
 *         description: Document list
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 items: { type: array }
 *                 total: { type: integer }
 *       400:
 *         description: Missing server_id or bank_id
 *       502:
 *         description: Hindsight server error
 */
router.get('/documents', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const limit = req.query.limit ? parseInt(req.query.limit, 10) : undefined;
  const offset = req.query.offset ? parseInt(req.query.offset, 10) : undefined;

  if (!serverId || !bankId) {
    sendResponse({ res, status: 400, error: 'server_id and bank_id are required', code: 'VALIDATION_ERROR', logger, method: 'GET', path: '/hindsight/documents', duration: Date.now() - start });
    return;
  }

  try {
    const listResult = await listAllHindsightDocuments(serverId, bankId, { detail: 'metadata', limit, offset });
    if (!listResult.success) {
      sendResponse({ res, status: 502, error: listResult.error, code: 'REMOTE_ERROR', logger, method: 'GET', path: '/hindsight/documents', duration: Date.now() - start });
      return;
    }

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        items: listResult.documents || [],
        total: listResult.total ?? (listResult.documents || []).length,
      },
      logger,
      method: 'GET',
      path: '/hindsight/documents',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('List Hindsight documents route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path: '/hindsight/documents', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/documents/preview-delete:
 *   post:
 *     summary: Preview which selected Architxt documents exist on a Hindsight bank
 *     description: |
 *       Accepts a list of Architxt document IDs, resolves each document's ext_id,
 *       and returns which are present on the selected Hindsight bank.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               doc_ids: { type: array, items: { type: integer } }
 *             required: [server_id, bank_id, doc_ids]
 *     responses:
 *       200:
 *         description: Preview resolved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 documents:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       doc_id: { type: integer }
 *                       ext_id: { type: string, nullable: true }
 *                       name: { type: string, nullable: true }
 *                       present: { type: boolean }
 *                       missing_reason: { type: string, nullable: true }
 *                 present_count: { type: integer }
 *                 missing_count: { type: integer }
 *       400:
 *         description: Missing server_id, bank_id, or doc_ids
 *       500:
 *         description: Internal error
 */
router.post('/documents/preview-delete', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const docIds = req.body.doc_ids;

  if (!serverId || !bankId || !Array.isArray(docIds) || docIds.length === 0) {
    sendResponse({ res, status: 400, error: 'server_id, bank_id, and a non-empty doc_ids array are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/documents/preview-delete', duration: Date.now() - start });
    return;
  }

  try {
    const listResult = await listAllHindsightDocuments(serverId, bankId, { detail: 'metadata' });
    if (!listResult.success) {
      sendResponse({ res, status: 502, error: listResult.error, code: 'REMOTE_ERROR', logger, method: 'POST', path: '/hindsight/documents/preview-delete', duration: Date.now() - start });
      return;
    }
    const remoteExtIds = new Set((listResult.documents || []).map((d) => d.id || d.ext_id).filter(Boolean));

    const documents = [];
    let presentCount = 0;
    let missingCount = 0;

    for (const docId of docIds) {
      const docResult = await getDocument(db, docId);
      if (!docResult?.success || !docResult.data) {
        documents.push({
          doc_id: docId,
          ext_id: null,
          name: null,
          present: false,
          missing_reason: 'Document not found in Architxt',
        });
        missingCount += 1;
        continue;
      }

      const doc = docResult.data;
      const extId = doc.doc_ext_id || doc.ext_id || null;
      const name = doc.doc_filename || doc.filename || extId || null;
      const present = extId ? remoteExtIds.has(extId) : false;
      if (present) presentCount += 1;
      else if (extId) missingCount += 1;
      else {
        missingCount += 1;
      }
      documents.push({
        doc_id: docId,
        ext_id: extId,
        name,
        present,
        missing_reason: present ? null : (extId ? 'Document not present on Hindsight' : 'Document has no external ID'),
      });
    }

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        documents,
        present_count: presentCount,
        missing_count: missingCount,
      },
      logger,
      method: 'POST',
      path: '/hindsight/documents/preview-delete',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Preview delete documents route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/documents/preview-delete', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/documents/delete:
 *   post:
 *     summary: Delete selected documents from a Hindsight bank
 *     description: |
 *       Deletes one or more documents from the remote Hindsight bank by
 *       their external IDs. Hindsight 404 responses are treated as success
 *       (already deleted).
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               ext_ids: { type: array, items: { type: string } }
 *             required: [server_id, bank_id, ext_ids]
 *     responses:
 *       200:
 *         description: Deletion summary
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 total: { type: integer }
 *                 deleted_count: { type: integer }
 *                 failed_count: { type: integer }
 *                 deleted: { type: array, items: { type: string } }
 *                 failed: { type: array, items: { type: object } }
 *       400:
 *         description: Missing server_id, bank_id, or ext_ids
 *       500:
 *         description: Internal error
 */
router.post('/documents/delete', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const extIds = req.body.ext_ids;

  if (!serverId || !bankId || !Array.isArray(extIds) || extIds.length === 0) {
    sendResponse({ res, status: 400, error: 'server_id, bank_id, and a non-empty ext_ids array are required', code: 'VALIDATION_ERROR', logger, method: 'POST', path: '/hindsight/documents/delete', duration: Date.now() - start });
    return;
  }

  try {
    const deleted = [];
    const failed = [];

    for (const extId of extIds) {
      if (!extId) {
        failed.push({ ext_id: null, error: 'Missing ext_id' });
        continue;
      }
      const deleteResult = await hindsightDeleteDocument(serverId, bankId, extId);
      if (deleteResult.success) {
        deleted.push(extId);
      } else {
        failed.push({ ext_id: extId, error: deleteResult.error || 'Delete failed' });
      }
    }

    logger.info('Deleted selected documents from Hindsight bank', {
      serverId,
      bankId,
      total: extIds.length,
      deleted: deleted.length,
      failed: failed.length,
    });

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        total: extIds.length,
        deleted_count: deleted.length,
        failed_count: failed.length,
        deleted,
        failed,
      },
      logger,
      method: 'POST',
      path: '/hindsight/documents/delete',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Delete selected documents route error', { serverId, bankId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/documents/delete', duration: Date.now() - start });
  }
});

/**
 * @openapi
 * /hindsight/memory-evidence:
 *   post:
 *     summary: Resolve evidence memory ids into source documents and chunks
 *     description: |
 *       Takes a list of memory ids (world/observation UUIDs or mental-model
 *       names) and resolves each to the source world memories that back it,
 *       then aggregates the referenced Hindsight documents/chunks so the UI
 *       can display the evidence trail.
 *     tags: [Hindsight]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [server_id, bank_id, memory_ids]
 *             properties:
 *               server_id: { type: integer }
 *               bank_id: { type: string }
 *               memory_ids: { type: array, items: { type: string } }
 *     responses:
 *       200:
 *         description: Evidence resolved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 document_count: { type: integer }
 *                 document_list: { type: array, items: { type: string } }
 *                 documents:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       document_id: { type: string }
 *                       queried_memory_count: { type: integer }
 *                       supporting_memory_count: { type: integer }
 *                       queried_memory_ids: { type: array, items: { type: string } }
 *                       chunks:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             chunk_id: { type: string }
 *                             chunk_index: { type: integer }
 *                             chunk_text: { type: string }
 *                             memory_ids: { type: array, items: { type: string } }
 *                             memory_types:
 *                               type: object
 *                               additionalProperties:
 *                                 type: string
 *                                 description: Hindsight memory type for the corresponding memory_id (e.g. world, observation)
 *                             queried_memory_ids: { type: array, items: { type: string } }
 *                 evidence:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       memory_id: { type: string }
 *                       memory_type: { type: string, nullable: true, description: Hindsight type of the queried memory id (e.g. world, observation, experience, mental_model) }
 *                       document_count: { type: integer }
 *                       document_list: { type: array, items: { type: string } }
 *                       documents:
 *                         type: array
 *                         items:
 *                           type: object
 *                           properties:
 *                             document_id: { type: string }
 *                             document_referenced_count: { type: integer }
 *                             chunks:
 *                               type: array
 *                               items:
 *                                 type: object
 *                                 properties:
 *                                   chunk_id: { type: string }
 *                                   chunk_index: { type: integer, nullable: true }
 *                                   memory_ids: { type: array, items: { type: string } }
 *                                   memory_types:
 *                                     type: object
 *                                     additionalProperties:
 *                                       type: string
 *                                       description: Hindsight memory type for the corresponding memory_id
 *                       observations_skipped: { type: array, items: { type: string } }
 *                       unresolved_error: { type: string }
 *                 errors: { type: array, items: { type: string } }
 *       400:
 *         description: Validation error
 *       502:
 *         description: Hindsight server error
 */
router.post('/memory-evidence', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.body.server_id, 10);
  const bankId = req.body.bank_id;
  const memoryIds = req.body.memory_ids;

  if (!serverId || !bankId || !Array.isArray(memoryIds) || memoryIds.length === 0) {
    sendResponse({
      res,
      status: 400,
      error: 'server_id, bank_id, and a non-empty memory_ids array are required',
      code: 'VALIDATION_ERROR',
      logger,
      method: 'POST',
      path: '/hindsight/memory-evidence',
      duration: Date.now() - start,
    });
    return;
  }

  try {
    const result = await resolveMemoryEvidence(serverId, bankId, memoryIds);
    if (!result.success) {
      sendResponse({
        res,
        status: 502,
        error: result.error,
        code: 'EVIDENCE_RESOLUTION_FAILED',
        logger,
        method: 'POST',
        path: '/hindsight/memory-evidence',
        duration: Date.now() - start,
      });
      return;
    }

    sendResponse({
      res,
      status: 200,
      data: {
        success: true,
        document_count: result.rollup.document_count,
        document_list: result.rollup.document_list,
        documents: result.rollup.documents,
        evidence: result.evidence,
        errors: result.errors || [],
      },
      logger,
      method: 'POST',
      path: '/hindsight/memory-evidence',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Memory evidence route error', { serverId, bankId, memoryIds, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'POST', path: '/hindsight/memory-evidence', duration: Date.now() - start });
  }
});

/**
 * @swagger
 * /hindsight/documents/{documentId}:
 *   get:
 *     summary: Get a Hindsight document by ID
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         schema:
 *           type: integer
 *         required: true
 *         description: Architxt Hindsight server ID
 *       - in: query
 *         name: bank_id
 *         schema:
 *           type: string
 *         required: true
 *         description: Hindsight bank identifier
 *       - in: path
 *         name: documentId
 *         schema:
 *           type: string
 *         required: true
 *         description: Hindsight document identifier
 *       - in: query
 *         name: exclude_content
 *         schema:
 *           type: boolean
 *           default: false
 *         description: If true, omit the original document content/text from the response
 *     responses:
 *       200:
 *         description: Hindsight document (with or without content depending on exclude_content)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       400:
 *         description: Missing required parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: Document not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: Server or remote error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/documents/:documentId', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const documentId = req.params.documentId;
  const excludeContent = req.query.exclude_content === 'true';

  if (!serverId || !bankId || !documentId) {
    sendResponse({
      res,
      status: 400,
      error: 'server_id, bank_id, and document_id are required',
      code: 'VALIDATION_ERROR',
      logger,
      method: 'GET',
      path: '/hindsight/documents/:documentId',
      duration: Date.now() - start,
    });
    return;
  }

  try {
    const result = await hindsightGetDocument(serverId, bankId, documentId);
    if (!result.success) {
      sendResponse({
        res,
        status: result.error === 'Document not found' ? 404 : 502,
        error: result.error,
        code: result.error === 'Document not found' ? 'NOT_FOUND' : 'REMOTE_ERROR',
        logger,
        method: 'GET',
        path: '/hindsight/documents/:documentId',
        duration: Date.now() - start,
      });
      return;
    }

    const document = result.document;
    if (excludeContent && document && typeof document === 'object') {
      const { content: _content, ...rest } = document;
      sendResponse({
        res,
        status: 200,
        data: rest,
        logger,
        method: 'GET',
        path: '/hindsight/documents/:documentId',
        duration: Date.now() - start,
      });
      return;
    }

    sendResponse({
      res,
      status: 200,
      data: document,
      logger,
      method: 'GET',
      path: '/hindsight/documents/:documentId',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Hindsight get document route error', { serverId, bankId, documentId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path: '/hindsight/documents/:documentId', duration: Date.now() - start });
  }
});

/**
 * @swagger
 * /hindsight/documents/{documentId}/chunks:
 *   get:
 *     summary: List chunks for a Hindsight document
 *     tags: [Hindsight]
 *     parameters:
 *       - in: query
 *         name: server_id
 *         schema:
 *           type: integer
 *         required: true
 *         description: Architxt Hindsight server ID
 *       - in: query
 *         name: bank_id
 *         schema:
 *           type: string
 *         required: true
 *         description: Hindsight bank identifier
 *       - in: path
 *         name: documentId
 *         schema:
 *           type: string
 *         required: true
 *         description: Hindsight document identifier
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *         description: Maximum number of chunks to return
 *       - in: query
 *         name: offset
 *         schema:
 *           type: integer
 *         description: Number of chunks to skip
 *     responses:
 *       200:
 *         description: Paginated list of Hindsight chunks
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *                 total:
 *                   type: integer
 *                 limit:
 *                   type: integer
 *                 offset:
 *                   type: integer
 *       400:
 *         description: Missing required parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       500:
 *         description: Server or remote error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/documents/:documentId/chunks', async (req, res) => {
  const start = Date.now();
  const serverId = parseInt(req.query.server_id, 10);
  const bankId = req.query.bank_id;
  const documentId = req.params.documentId;
  const limit = req.query.limit ? parseInt(req.query.limit, 10) : undefined;
  const offset = req.query.offset ? parseInt(req.query.offset, 10) : undefined;

  if (!serverId || !bankId || !documentId) {
    sendResponse({
      res,
      status: 400,
      error: 'server_id, bank_id, and document_id are required',
      code: 'VALIDATION_ERROR',
      logger,
      method: 'GET',
      path: '/hindsight/documents/:documentId/chunks',
      duration: Date.now() - start,
    });
    return;
  }

  try {
    const result = await hindsightListDocumentChunks(serverId, bankId, documentId, { limit, offset });
    if (!result.success) {
      sendResponse({
        res,
        status: 502,
        error: result.error,
        code: 'REMOTE_ERROR',
        logger,
        method: 'GET',
        path: '/hindsight/documents/:documentId/chunks',
        duration: Date.now() - start,
      });
      return;
    }

    sendResponse({
      res,
      status: 200,
      data: {
        items: result.items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
      },
      logger,
      method: 'GET',
      path: '/hindsight/documents/:documentId/chunks',
      duration: Date.now() - start,
    });
  } catch (err) {
    logger.error('Hindsight list chunks route error', { serverId, bankId, documentId, error: err.message });
    sendResponse({ res, status: 500, error: err.message, code: 'INTERNAL_ERROR', logger, method: 'GET', path: '/hindsight/documents/:documentId/chunks', duration: Date.now() - start });
  }
});

export default router;

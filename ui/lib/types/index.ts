/**
 * Type definitions for architxt API
 * 
 * NOTE: These types reflect the HTTP API response format.
 * The backend routes handle the translation from database column names to API field names.
 */

export interface Document {
  id: number;
  ext_id: string | null;
  content: string | null;
  content_hash: string | null;
  filename: string | null;
  source_path: string | null;
  full_path: string | null;
  authors: string[] | null;
  source_type: 'document' | 'trace' | 'repository' | string;
  status:
    | 'uploaded'
    | 'ready_to_extract'
    | 'processing_extract'
    | 'processed_extract_success'
    | 'processed_extract_failed'
    | 'processing_review'
    | 'reviewed'
    | string;
  generated_by: string;
  context_id: number | null;
  context: { id: number; description: string } | null;
  system_context_id: number | null;
  system_context: { id: number; description: string; generated_by?: string } | null;
  processing_history: Array<{
    from: string;
    to: string;
    at: string;
    success?: boolean;
    error?: string;
    metrics?: Record<string, unknown>;
    reason?: string;
  }> | null;
  processing_progress: Record<string, unknown> | null;
  processing_options: DocumentProcessingOptions | null;
  tags: Array<{
    id: number;
    name: string;
    kind?: string | null;
    display_name?: string | null;
    parent_id?: number | null;
    parent_name?: string | null;
    source_type?: string | null;
  }>;
  metadata: Array<{ id: number; key: string; value: string | null }>;
  content_length_k: number | null;
  has_entities?: boolean;
  timestamp: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentProcessingOptions {
  stages?: {
    extract?: boolean;
    denoise?: boolean;
    'denoise-llm'?: boolean;
    vision?: boolean;
  };
  /** Trace documents: name of the trace profile used for extraction. */
  trace_profile?: string | null;
  /** Repository documents: repo URI/path sent to architxt-repo. */
  repo_uri?: string | null;
  /** Repository documents: per-document overrides for architxt-repo.
   *  Blank/absent fields fall back to the service env defaults. */
  architxt_repo?: {
    maxFiles?: number | null;
    explain?: boolean | null;
  } | null;
}

export interface Context {
  id: number;
  description: string;
  generated_by: 'user' | 'import' | 'system';
  usage_count?: number;
  created_at: string;
  updated_at: string;
}

export interface Directive {
  id: number;
  ext_id: string | null;
  name: string;
  statement: string;
  is_active: boolean;
  priority: number;
  generated_by: 'user' | 'import';
  tags?: Tag[];
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: number;
  name: string;
  generated_by: 'user' | 'import' | 'system';
  display_name?: string | null;
  description?: string | null;
  kind?: string | null;
  parent_id?: number | null;
  parent_name?: string | null;
  source_type?: string | null;
  usage_count?: number;
  created_at: string;
  updated_at: string;
}

export interface TaxonomyNode extends Tag {
  children: Tag[];
}

export interface ContextualGraphBankConfig {
  bank_id: string;
  mode: 'manual' | 'auto';
  refresh_interval?: string;
  restriction?: {
    import?: {
      top_k_nodes?: number;
      min_weight?: number;
      include_patterns?: string[];
      exclude_patterns?: string[];
    };
    deploy?: {
      max_models_per_run?: number;
      allowed_models?: string[];
      /** Legacy field name still present in stored configs; read-only. */
      allowed_model_types?: string[];
      include_node_ids?: string[];
      exclude_node_ids?: string[];
    };
  };
}

export interface BankSettings {
  bank_id?: string;
  name?: string;
  retain_mission: string;
  observations_mission: string;
  reflect_mission: string;
  retain_extraction_mode: 'concise' | 'verbose' | 'custom' | 'verbatim' | 'chunks';
  retain_chunk_size: number;
  entities_allow_free_form: boolean;
  default_observation_scopes: 'per_tag' | 'combined' | 'all_combinations' | 'shared';
  disposition: {
    empathy: number;
    literalism: number;
    skepticism: number;
  };
}

export interface Server {
  id: number;
  base_url: string;
  name: string;
  api_key: string | null;
  api_version: string | null;
  contextual_graph_banks: ContextualGraphBankConfig[];
  mcp_default: number;
  mcp_default_bank: string | null;
  created_at: string;
  updated_at: string;
}

export interface Metadata {
  id: number;
  key: string;
  value: string | null;
  generated_by: 'user' | 'import' | 'system';
  expanded?: boolean;
  usage_count?: number;
  created_at: string;
  updated_at: string;
}

export interface EntityType {
  id: number;
  type_name: string;
  description: string | null;
  id_label: string | null;
  name_label: string | null;
  case_match: 'insensitive' | 'sensitive';
  word_boundary_match: 'boundaries' | 'no-boundaries';
  uses_entity_id_pattern: boolean;
  id_format_prefix: string | null;
  min_id_digits: number;
  id_separator: 'none' | '-';
  c4_element: C4Element | null;
  archimate_element: ArchiMateElement | null;
  likec4_shape: LikeC4Shape | null;
  created_at: string;
  updated_at: string;
}

export interface EntityTypeRelation {
  id: number;
  from_type_id: number;
  to_type_id: number;
  edge_type_id: number;
  from_type_name: string | null;
  to_type_name: string | null;
  edge_type_name: string | null;
  cardinality: string;
  required: boolean;
  created_at: string;
}

export interface EntityRelation {
  id: number;
  from_ent_id: number;
  to_ent_id: number;
  edge_type_id: number;
  from_entity_id: string | null;
  from_entity_name: string | null;
  from_type_name: string | null;
  to_entity_id: string | null;
  to_entity_name: string | null;
  to_type_name: string | null;
  edge_type_name: string | null;
  created_at: string;
}

export const C4_ELEMENTS = ['Person', 'SoftwareSystem', 'Container', 'Component'] as const;
export type C4Element = typeof C4_ELEMENTS[number];

export const ARCHIMATE_ELEMENTS = [
  'BusinessActor',
  'BusinessCapability',
  'BusinessFunction',
  'ApplicationComponent',
  'ApplicationService',
  'ApplicationInterface',
  'DataObject',
] as const;
export type ArchiMateElement = typeof ARCHIMATE_ELEMENTS[number];

export const LIKEC4_SHAPES = [
  'rectangle',
  'component',
  'storage',
  'cylinder',
  'browser',
  'mobile',
  'person',
  'queue',
  'bucket',
  'document',
  'agent',
] as const;
export type LikeC4Shape = typeof LIKEC4_SHAPES[number];

export interface EdgeType {
  id: number;
  type_name: string;
  description: string;
  c4_description: string | null;
  archimate_relationship: ArchiMateRelationship | null;
  created_at: string;
  updated_at: string;
}

export const ARCHIMATE_RELATIONSHIPS = [
  'association',
  'serving',
  'used-by',
  'composition',
  'aggregation',
  'assignment',
  'realization',
  'specialization',
  'influence',
  'triggering',
  'flow',
  'access',
] as const;

export type ArchiMateRelationship = typeof ARCHIMATE_RELATIONSHIPS[number];

export interface Entity {
  id: number;
  type_id: number;
  type_name: string;
  entity_id: string;
  name: string;
  description: string | null;
  aliases: string[];
  case_match: 'insensitive' | 'sensitive';
  type_case_match: 'insensitive' | 'sensitive';
  word_boundary_match: 'boundaries' | 'no-boundaries';
  type_word_boundary_match: 'boundaries' | 'no-boundaries';
  type_uses_entity_id_pattern: boolean;
  type_id_format_prefix: string | null;
  type_min_id_digits: number;
  type_id_separator: 'none' | '-';
  generated_by: 'user' | 'import';
  parent_entity_id?: string | null;
  parent_name?: string | null;
  usage_count?: number;
  overrides?: MentalModelEntityOverrides;
  created_at: string;
  updated_at: string;
}

export interface EntityHistogramEntry {
  value: string;
  count: number;
  rowCount: number;
  shape: string;
  contexts: string[];
  documents: number[];
  matched: { entityId: string; entityName: string; via: 'name' | 'alias' } | null;
}

export interface EntityHistogramResult {
  entries: EntityHistogramEntry[];
  totalRows: number;
  totalCandidates: number;
  truncated: boolean;
  documents: Array<{ id: number; name: string | null }>;
}

export type MentalModelReturns = 'generic';

export const MENTAL_MODEL_RETURNS_OPTIONS: { value: MentalModelReturns; label: string }[] = [
  { value: 'generic', label: 'Generic (directive-driven)' },
];

export function toMentalModelReturns(value: string): MentalModelReturns {
  if (value === 'generic') return 'generic';
  throw new Error(`Invalid mental model returns value: ${value}`);
}

export interface MentalModel {
  id: number;
  ext_id: string;
  name: string | null;
  source_query: string | null;
  viewp_description: string | null;
  viewp_meta: Record<string, any> | null;
  refresh_after_consolidation: boolean;
  refresh_mode: 'full' | 'delta';
  exclude_all_mental_models: boolean;
  exclude_mental_model_list: string | null;
  max_tokens: number;
  budget: 'low' | 'mid' | 'high';
  fact_types: string[] | null;
  tags_match_mode: 'all_strict' | 'any_strict' | 'all' | 'any' | 'exact';
  is_template: boolean;
  derivation_scope?: 'node' | 'edge' | 'none' | null;
  is_system_template: boolean;
  is_contextual_graph_role?: boolean;
  tags: Tag[];
  entities: Entity[];
  /** Exact (from, to) pairs attached to an edge-scope template. */
  edge_pairs?: MentalModelEdgeEntityPair[];
  created_at: string;
  updated_at: string;
}

export type TemplateRole = {
  value: string;
  label: string;
};

export interface DerivedMentalModel extends MentalModel {
  is_derived: true;
  derived_entity: Entity;
  overrides?: MentalModelEntityOverrides;
  composed_query?: string | null;
  compose_error?: string | null;
}

export interface MentalModelEntityOverrides {
  refresh_mode?: 'full' | 'delta';
  refresh_after_consolidation?: boolean;
  exclude_all_mental_models?: boolean;
  max_tokens?: number;
}

/** Exact (from, to) entity pair attached to an edge-scope template. */
export interface MentalModelEdgeEntityPair {
  from_ent_id: number;
  to_ent_id: number;
  mm_ee_refresh_mode?: string | null;
  mm_ee_refresh_after_consolidation?: number | null;
  mm_ee_exclude_all_mental_models?: number | null;
  mm_ee_max_tokens?: number | null;
  from_entity_id?: string;
  from_name?: string;
  from_type_name?: string;
  to_entity_id?: string;
  to_name?: string;
  to_type_name?: string;
}

export interface ViewNode {
  id: string;
  type: 'entity' | 'edge' | 'group';
  label?: string;
  name?: string;
  text?: string;
  entity_type?: string;
  style?: Record<string, any>;
  [key: string]: any;
}

export interface ViewEdge {
  id: string;
  type?: string;
  source: string;
  target: string;
  label?: string;
  edge_type?: string;
  ref_id?: string;
  source_ref_id?: string;
  target_ref_id?: string;
  properties?: Record<string, any>;
  style?: Record<string, any>;
  [key: string]: any;
}

export interface ViewGraph {
  nodes: ViewNode[];
  edges: ViewEdge[];
}

export interface ViewControlsState {
  layoutOptions: {
    algorithm: 'layered' | 'stress' | 'mrtree' | 'radial' | 'force';
    direction: 'DOWN' | 'UP' | 'LEFT' | 'RIGHT';
    edgeRouting: 'ORTHOGONAL' | 'POLYLINE' | 'SPLINES';
    crossingMinimization: 'LAYER_SWEEP' | 'MEDIAN_LAYER_SWEEP' | 'INTERACTIVE' | 'NONE';
    greedySwitch: 'TWO_SIDED' | 'ONE_SIDED' | 'OFF';
    edgeMergeMode: 'full' | 'byType' | 'all';
  };
  routingTunables: {
    elkNodeNodeSpacing: number;
    elkNodeNodeBetweenLayers: number;
    elkEdgeEdgeBetweenLayers: number;
    elkEdgeNodeBetweenLayers: number;
  };
  nodeTunables: {
    entityNodeMinWidth: number;
    entityNodeMinHeight: number;
    entityNodeTextAlignH: 'left' | 'center' | 'right';
    entityNodeTextAlignV: 'top' | 'center' | 'bottom';
  };
  showEdgeLabels?: boolean;
  showNodeIds?: boolean;
  showHandles?: boolean;
  showNodeColorBar?: boolean;
  backgroundVariant?: 'off' | 'dots' | 'lines' | 'cross';
  topK?: number;
}

export interface ViewLayout {
  positions: Record<string, { x: number; y: number; parent?: string | null }>;
  viewport: { x: number; y: number; zoom: number };
  controls?: ViewControlsState;
}

export interface ViewTimelineSlice {
  id: string;
  at: string;
  type: string;
  summary: string;
  details: {
    added_nodes?: number;
    updated_nodes?: number;
    removed_nodes?: number;
    added_edges?: number;
    updated_edges?: number;
    removed_edges?: number;
    [key: string]: any;
  };
  snapshot_id?: string;
}

export interface View {
  id: string;
  server_id: number;
  bank_id: string;
  name: string;
  description: string | null;
  diagram_type: 'flowchart' | 'sequenceDiagram' | 'erDiagram' | 'classDiagram' | 'stateDiagram' | 'timeline';
  group_id: string | null;
  graph: ViewGraph;
  layout: ViewLayout;
  style_defaults: Record<string, any> | null;
  timeline: ViewTimelineSlice[];
  created_at: string;
  updated_at: string;
}

export interface ViewGroup {
  id: string;
  server_id: number;
  bank_id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateViewGroupRequest {
  name: string;
  description?: string | null;
}

export interface UpdateViewGroupRequest {
  name?: string;
  description?: string | null;
}

export interface CreateViewRequest {
  name: string;
  description?: string | null;
  diagram_type?: View['diagram_type'];
  group_id?: string | null;
  graph?: ViewGraph;
  layout?: ViewLayout;
  style_defaults?: Record<string, any> | null;
  timeline?: ViewTimelineSlice[];
}

export interface UpdateViewRequest {
  name?: string;
  description?: string | null;
  diagram_type?: View['diagram_type'];
  group_id?: string | null;
  graph?: ViewGraph;
  layout?: ViewLayout;
  style_defaults?: Record<string, any> | null;
  timeline?: ViewTimelineSlice[];
}

export interface ApiError {
  error: string;
  code: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface TraceProfile {
  id: number;
  name: string;
  description: string | null;
  config: Record<string, any>;
  versions: TraceProfileVersion[];
  usedVersionId: number | null;
  config_updated_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TraceProfileVersion {
  id: number;
  label: string;
  config: Record<string, any>;
  generatedBy: 'manual' | 'engine-default' | 'generated' | 'iterated';
  suggestionResult?: TraceProfileSuggestionResult;
  parentVersionId?: number | null;
  prompt?: string;
}

export interface TraceEngineManifest {
  module: string;
  name: string;
  description: string;
  contentTypes: string[];
  defaultConfig?: Record<string, unknown>;
}

export interface TraceProfileValidationResult {
  valid: boolean;
  error?: string;
  totalRecords: number;
  matched: number;
  unmatched: number;
  coverage: number;
  unparsedSamples: string[];
  availableFields?: string[];
  warnings?: string[];
  multiLineColumns?: string[];
  fieldStats?: TraceProfileFieldStat[];
  records: Array<Record<string, any>>;
}

export interface TraceProfileFieldStat {
  field: string;
  index: number;
  present: number;
  sparseness: number;
  sample: string | null;
  /** Preview-only: a few unique matched values for the field. */
  samples?: string[];
  uniqueValues: number;
  uniquePercent: number;
}

export interface TraceProfileSuggestionResult {
  valid: boolean;
  engine?: string;
  reasoning?: string;
  config?: Record<string, any>;
  raw?: string;
  error?: string;
  code?: string;
  provenance?: {
    mode: 'generation' | 'iteration';
    engine?: string | null;
    prompt?: string;
    promptLength: number;
    sampleLength: number;
    truncatedSampleLength: number;
    sampleWasTruncated: boolean;
    sampleBudget: number;
    coverageSummary: {
      totalRecords: number;
      totalMatched: number;
      overallCoverage: number;
      valid: boolean;
      error?: string;
      chunkCount: number;
    } | null;
    timestamp: string;
  };
}

export interface TraceProfileFieldExtractionRule {
  field: string;
  regex: string;
  samples?: string[];
}

/** Unified field entry: regex is applied within `source` (null = whole record). */
export interface TraceProfileField {
  name: string;
  ordinal: number;
  source: string | null;
  regex: string | null;
  samples?: string[];
}

export interface TraceProfilePayloadField {
  path: string;
  samples?: string[];
}

export interface TraceProfileNameMapGroup {
  name: string;
  values: string[];
  /** Resolved classification: "enum" (listed values recur) or "high" (near-unique per row). Auto-detected upstream; user-overridable in config. */
  variance?: 'enum' | 'high';
}

export interface TraceProfileFieldExtractionResult {
  fieldExtraction: {
    fields: TraceProfileField[];
    payload: {
      format: string | null;
      fields: TraceProfilePayloadField[];
    };
    nameMap?: TraceProfileNameMapGroup[];
  };
  matched?: {
    fields?: Record<string, string[]>;
    payload: Record<string, string[]>;
  };
  persisted?: boolean;
}

export interface TraceProfileDiscoveryHistogramEntry {
  value: string;
  count: number;
  rowCount: number;
  shape: string;
  contexts: string[];
}

export interface TraceProfileDiscoveryHistogramResult {
  valid?: boolean;
  error?: string;
  totalRecords?: number;
  parsedRows?: number;
  inputLines?: number;
  unparsedRecords?: number;
  knobs?: { minSupport: number; minSupportPct: number; constantRatio: number; maxEntries: number; contextChars: number; minTokenLength: number; includeShapes: string[] | null; stopwords: string | string[] };
  entries: TraceProfileDiscoveryHistogramEntry[];
  totalRowsScanned: number;
  totalCandidates: number;
  truncated: boolean;
}

export interface TraceProfileSequenceConfig {
  orderColumns: string[];
  correlationColumns: string[];
  tokenColumns: string[];
  separator?: string;
  includeTokenComponents?: boolean;
  maxExampleKeys?: number;
  sortOrder?: 'frequency-desc' | 'signature-asc' | 'none';
  /** Exclude rows where the entity or direction value is missing. Default true. */
  excludeMissingTokens?: boolean;
  /** Required single field treated as the entity (who/what acts). Always the first column of the sequence output table. */
  entityColumn?: string | null;
  /** Required single field treated as the direction (e.g. request/response). Always the second column of the sequence output table. */
  directionColumn?: string | null;
  /** Output mode: "steps" (per-sequence step tables, default) or "graph" (per connected component: Nodes + Edges tables From/To/Type/Label/Support/Traces, built from raw ordered rows). */
  outputFormat?: 'steps' | 'graph';
  /** Prefix section headings with "Sequence N —" / "Graph N —". Default false — the ordinal is report position, not signal strength. */
  includeSequenceNumbers?: boolean;
  /** Drop sequences with fewer steps than this. Default 2; 1 keeps all. */
  minSteps?: number;
  /** Placeholder rendered for missing token/entity/direction/correlation values. Default "-". */
  missingValue?: string;
}

export interface TraceProfileSequencePreviewResult {
  valid: boolean;
  error?: string;
  markdown: string;
  stats: {
    inputRows: number;
    eligibleRows: number;
    ineligibleRows: number;
    sequenceCount: number;
    correlationKeyCount: number;
  } | null;
}

export type DocumentStatus = Document['status'];

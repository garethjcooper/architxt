import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');

/**
 * Config helpers for fail-fast validation
 */
const getEnv = (name, defaultValue) => {
  const value = process.env[name];
  if (value !== undefined && value !== '') return value;
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing required environment variable: ${name}`);
};

const getInt = (name, defaultValue) => {
  const value = process.env[name];
  if (value !== undefined && value !== '') {
    const parsed = parseInt(value, 10);
    if (!isNaN(parsed)) return parsed;
  }
  if (defaultValue !== undefined) return defaultValue;
  throw new Error(`Missing or invalid integer environment variable: ${name}`);
};

/**
 * Provider registry - centralizes LLM endpoint configuration
 * Stages reference providers by name, not by URL
 */
export const providers = {
  ollama_local: {
    base_url: getEnv('ARCHITXT_OLLAMA_LOCAL_URL', 'http://localhost:11434'),
    api_key: getEnv('ARCHITXT_OLLAMA_LOCAL_API_KEY', 'ollamaapikey'),
    default_model: getEnv('ARCHITXT_OLLAMA_LOCAL_DEFAULT_MODEL', 'qwen3.5:4b'),
    timeout_ms: getInt('ARCHITXT_OLLAMA_LOCAL_TIMEOUT_MS', 300000),
    chat_style: getEnv('ARCHITXT_OLLAMA_LOCAL_CHAT_STYLE', 'ollama_local')
  },
  ollama_cloud: {
    base_url: getEnv('ARCHITXT_OLLAMA_CLOUD_URL', 'https://ollama.com/v1'),
    api_key: getEnv('ARCHITXT_OLLAMA_CLOUD_API_KEY', ''),
    default_model: getEnv('ARCHITXT_OLLAMA_CLOUD_DEFAULT_MODEL', 'gpt-oss:120b-cloud'),
    timeout_ms: getInt('ARCHITXT_OLLAMA_CLOUD_TIMEOUT_MS', 300000),
    chat_style: getEnv('ARCHITXT_OLLAMA_CLOUD_CHAT_STYLE', 'openai')
  },
  openai: {
    base_url: getEnv('ARCHITXT_OPENAI_URL', 'https://api.openai.com/v1'),
    api_key: getEnv('ARCHITXT_OPENAI_API_KEY', ''),
    default_model: getEnv('ARCHITXT_OPENAI_DEFAULT_MODEL', 'gpt-4o'),
    timeout_ms: getInt('ARCHITXT_OPENAI_TIMEOUT_MS', 60000),
    chat_style: getEnv('ARCHITXT_OPENAI_CHAT_STYLE', 'openai')
  },
  openai_responses: {
    base_url: getEnv('ARCHITXT_OPENAI_RESPONSES_URL', 'https://api.openai.com/v1/responses'),
    api_key: getEnv('ARCHITXT_OPENAI_RESPONSES_API_KEY', ''),
    default_model: getEnv('ARCHITXT_OPENAI_RESPONSES_DEFAULT_MODEL', 'gpt-6-luna'),
    timeout_ms: getInt('ARCHITXT_OPENAI_RESPONSES_TIMEOUT_MS', 60000),
    chat_style: getEnv('ARCHITXT_OPENAI_CHAT_RESPONSES_STYLE', 'openai'),
    reasoning_effort: getEnv('ARCHITXT_OPENAI_RESPONSES_REASONING_EFFORT', 'high')
  },
  anthropic: {
    base_url: getEnv('ARCHITXT_ANTHROPIC_URL', 'https://api.anthropic.com/v1'),
    api_key: getEnv('ARCHITXT_ANTHROPIC_API_KEY', ''),
    default_model: getEnv('ARCHITXT_ANTHROPIC_DEFAULT_MODEL', 'claude-3-sonnet-20240229'),
    timeout_ms: getInt('ARCHITXT_ANTHROPIC_TIMEOUT_MS', 180000),
    chat_style: getEnv('ARCHITXT_ANTHROPIC_CHAT_STYLE', 'openai')
  }
};

export const PROMPTS = {
  trace_relationship_extraction: {
    system: `You are a telemetry and trace analyst. You read structured log samples and extract the systems that appear and the directional interactions between them.

Return ONLY the two markdown tables described below. Do not include introductions, explanations, summaries, or code fences. Be concise but specific.`,
    task: `TASK: Extract a Systems Inventory and Connection Mappings from the structured log sample below.

INPUT: a delimited/CSV log sample. The first line is the header. Each row is one captured span or event.

WHAT TO EXTRACT:

1. Systems Inventory — every distinct system, service, module, database, queue, API, or external actor that appears in the log.
   - Use the exact names from the log when possible. Normalize only whitespace/punctuation for readability.
   - Mark the Type as one of: service, database, queue, external, api, process, module, system.
   - Include a short Description of what it does based on the operations and context.

2. Connection Mappings — every meaningful interaction or flow between two systems.
   - A connection should be a service-to-service call, a read/write to a database, a publish/consume to a queue, or an external request/response.
   - Direction uses the operation semantics in the log:
       ->  one-way flow / request / send (A initiates to B)
       <-  one-way inbound / receive (B receives from A)
       <-> request/response or bidirectional
       -   association with no clear initiator
   - Flow Text should quote the operation name or a short verb phrase (e.g. "GET /users", "publishOrder", "INSERT", "acknowledge").

OUTPUT FORMAT: exactly these two tables in markdown, with no extra prose.

**Systems Inventory:**

| System Name | Type | Description |
|-------------|------|-------------|
| {name} | {type} | {short description} |

**Connection Mappings:**

| System From | System To | Flow Text | Direction | Description |
|-------------|-----------|-----------|-----------|-------------|
| {from} | {to} | {operation} | -> / <- / <-> / - | {what happens} |

LOG SAMPLE:

[sample]
{sample}
[/sample]`,
  },
  diagram_description: {
    task: `Image Handling

    If the confidence score for image data extraction is below 0.8 (High) then do not extract - respond with "Low confidence score".
    If the image lacks identifiable systems, components, connections or structured data - respond with "Not an image".

    If the image does not look like a typical diagram (uml, architecture, flow diagram etc) then return a a structured extraction of the data or information:
    → Include one line at the top of the description informing of the elements extracted
    → Do not return any other outro text just the information from the image.
    

    If the image looks like a diagram (uml, architecture, flow diagram etc), for each:
    → Do not return any introduction or clarifying text, just the information from the image.
    → If there is other structured information on the diagram extract that.
    → Extract as Systems Inventory + Connection Mappings tables

[image]

**Systems Inventory:**

| System Name | Type | Description |
|-------------|------|-------------|
| {name} | system/database/service/external/process | {what it does} |

**Connection Mappings:**

| From | To | Type | Label | Detail | Protocol | Format | Frequency | Auth | Encryption |
|------|----|------|-------|--------|----------|--------|-----------|------|------------|
| {system} | {system} | {edge type} | {short phrase, max 5 words} | {2-6 sentence description of the flow} | {e.g. HTTPS, gRPC, SFTP, Kafka} | {e.g. JSON, XML, CSV, protobuf, REST} | {e.g. real-time, on-demand, nightly} | {e.g. OAuth 2.0, mTLS, API key, JWT} | {e.g. TLS 1.3, AES-256-GCM at rest} |

Column rules (match the edge-ctx table format):
- Direction is implicit in From → To. Do NOT use direction symbols (->, <-, <->, -).
- Type: pick from the valid Edge Type list.
- Label: short phrase, max 5 words. Do not include system names or ids.
- Detail: readable description of the flow, 2-6 complete sentences.
- Use "-" for unknown or unsupported fields.

[/image]`,

    system: `You are an image analysis assistant. Analyze diagrams and extract system information with confidence scores. Return structured output as markdown list items.`
  },
  document_denoise_llm: {
    task: `TASK: Fix intra-word spacing artifacts in paragraph text. Treat all other content as literal data to copy unchanged.

INSTRUCTIONS:

1. IDENTIFY and FIX paragraph and heading text: Lines and headings that contain actual sentences (words separated by spaces, with punctuation).

2. Patterns to fix:
   - split letters: e.g. "A u d i e n c e" → "Audience" 
   - mid-word break: e.g. integ ration" → "integration" 
   - only at sentence start, followed by lowercase: e.g. "T h e" → "The" 
   - broken hyphenation: e.g. "under-\nstanding" → "understanding" 

3. COPY VERBATIM — do not "understand" or "process", just echo exactly:
   - ALL lines containing | (tables)
   - ALL [image] or {{image}} type tags and content inside them

DO NOT:
- Try to parse table structure

4. OUTPUT FORMAT: Return the complete text with ONLY the fixes applied.`,
    system: `You are a text cleanup assistant.`
  }

};

export const config = {
  providers,
  docling: {
    serviceUrl: process.env.DOCLING_SERVICE_URL || 'http://localhost:5001',
    forceOcr: getEnv('ARCHITXT_DOCLING_FORCE_OCR', 'false') === 'true',
  },
  architxtRepo: {
    serviceUrl: process.env.ARCHITXT_REPO_SERVICE_URL || 'http://localhost:5002',
    timeoutMs: parseInt(process.env.ARCHITXT_REPO_TIMEOUT_MS || '600000', 10),
  },
  gotenberg: {
    url: getEnv('ARCHITXT_GOTENBERG_URL', 'http://localhost:3031'),
    convertDocDocxToPdf: getEnv('ARCHITXT_CONVERT_DOC_DOCX_TO_PDF', 'true') === 'true',
    convertHtmlToPdf: getEnv('ARCHITXT_CONVERT_HTML_TO_PDF', 'true') === 'true',
    convertPptPptxToPdf: getEnv('ARCHITXT_CONVERT_PPT_PPTX_TO_PDF', 'true') === 'true',
  },
  server: {
    port: parseInt(process.env.ARCHITXT_PORT || '3000', 10),
    host: process.env.ARCHITXT_HOST || '0.0.0.0',
    env: process.env.ARCHITXT_NODE_ENV || 'development',
    // Optional bearer token gating /api/v1/* and /mcp*. Empty = auth off (local dev).
    apiKey: getEnv('ARCHITXT_API_KEY', '')
  },
  ui: {
    port: parseInt(process.env.ARCHITXT_UI_PORT || '3001', 10),
    host: process.env.ARCHITXT_UI_HOST || process.env.ARCHITXT_HOST || '0.0.0.0',
    apiBaseUrl: process.env.ARCHITXT_UI_API_BASE_URL || 'http://localhost:3000'
  },
  database: {
    path: process.env.ARCHITXT_DB_PATH || path.join(rootDir, 'database', 'architxt.db'),
    timeout_ms: parseInt(process.env.ARCHITXT_DB_TIMEOUT_MS || '10000', 10),
    wal_mode: true
  },
  daemon: {
    spawnExtract: process.env.SPAWN_EXTRACT_DAEMON !== 'false',
    spawnHindsightPoll: process.env.SPAWN_HINDSIGHT_POLL_DAEMON !== 'false',
  },
  logging: {
    level: process.env.ARCHITXT_LOG_LEVEL || 'debug',
    dir: process.env.ARCHITXT_LOG_DIR || path.join(rootDir, 'logs'),
    max_size: 10485760,
    max_files: 10
  },
  storage: {
    path: process.env.ARCHITXT_STORAGE_PATH || path.join(rootDir, 'documents'),
    temp_dir: process.env.ARCHITXT_TEMP_DIR || path.join(rootDir, 'tmp'),
    max_file_size: parseInt(process.env.ARCHITXT_MAX_FILE_SIZE || '104857600', 10)
  },
  extractdaemon: {
    poll_interval_ms: parseInt(process.env.ARCHITXT_EXTRACT_DAEMON_POLL_INTERVAL_MS || '5000', 10),
    orphan_threshold_minutes: parseInt(process.env.ARCHITXT_EXTRACT_DAEMON_ORPHAN_THRESHOLD_MINUTES || '600', 10)
  },
  hindsightPollDaemon: {
    poll_interval_ms: parseInt(process.env.ARCHITXT_HINDSIGHT_POLL_INTERVAL_MS || '5000', 10),
    stale_threshold_ms: parseInt(process.env.ARCHITXT_HINDSIGHT_STALE_THRESHOLD_MS || '300000', 10),
  },
  trace_relationship_extraction: {
    enabled: getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_ENABLED', 'true') === 'true',
    provider: getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_PROVIDER', 'ollama_cloud'),
    model: getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_MODEL', providers.ollama_cloud.default_model),
    task_prompt: getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_PROMPT', PROMPTS.trace_relationship_extraction.task),
    system_prompt: getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_SYSTEM_PROMPT', PROMPTS.trace_relationship_extraction.system),
    timeout_ms: getInt('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_TIMEOUT_MS', 300000),
    temperature: parseFloat(getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_TEMPERATURE', '0.2')),
    max_tokens: getEnv('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_MAX_TOKENS', '') !== ''
      ? getInt('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_MAX_TOKENS', 0)
      : 16384,
    max_chunks: getInt('ARCHITXT_TRACE_RELATIONSHIP_EXTRACTION_MAX_CHUNKS', 4),
  },
  diagram_description: {
    enabled: getEnv('ARCHITXT_VISION_ENABLED', 'true') === 'true',
    provider: getEnv('ARCHITXT_VISION_PROVIDER', 'ollama_cloud'),
    model: getEnv('ARCHITXT_VISION_MODEL', 'gemma4:31b-cloud'),
    task_prompt: getEnv('ARCHITXT_VISION_PROMPT', PROMPTS.diagram_description.task),
    system_prompt: getEnv('ARCHITXT_VISION_SYSTEM_PROMPT', PROMPTS.diagram_description.system),
    timeout_ms: getInt('ARCHITXT_VISION_TIMEOUT_MS', 300000),
    batch_size: getInt('ARCHITXT_DIAGRAM_BATCH_SIZE', 1),
    max_batches: getInt('ARCHITXT_DIAGRAM_MAX_BATCHES', -1),
    concurrency: getInt('ARCHITXT_DIAGRAM_CONCURRENCY', 3),
    temperature: parseFloat(getEnv('ARCHITXT_DIAGRAM_TEMPERATURE', '0.0'))
  },
  document_denoise_llm: {
    enabled: getEnv('ARCHITXT_DENOISE_LLM_ENABLED', 'true') === 'true',
    provider: getEnv('ARCHITXT_DENOISE_LLM_PROVIDER', 'ollama_cloud'),
    model: getEnv('ARCHITXT_DENOISE_LLM_MODEL', 'gpt-oss:120b-cloud'),
    timeout_ms: getInt('ARCHITXT_DENOISE_LLM_TIMEOUT_MS', 1200000),
    chunk_size: getInt('ARCHITXT_DENOISE_LLM_CHUNK_SIZE', 4000),
    task_prompt: getEnv('ARCHITXT_DENOISE_LLM_PROMPT', PROMPTS.document_denoise_llm.task),
    system_prompt: getEnv('ARCHITXT_DENOISE_LLM_SYSTEM_PROMPT', PROMPTS.document_denoise_llm.system),
    temperature: parseFloat(getEnv('ARCHITXT_DENOISE_LLM_TEMPERATURE', '0.0'))
  },
  document_denoise: {
    enabled: getEnv('ARCHITXT_DENOISE_ENABLED', 'true') === 'true',
    remove_page_numbers: getEnv('ARCHITXT_DENOISE_REMOVE_PAGE_NUMBERS', 'true') === 'true',
    remove_confidential_headers: getEnv('ARCHITXT_DENOISE_REMOVE_CONFIDENTIAL', 'true') === 'true',
    remove_document_ids: getEnv('ARCHITXT_DENOISE_REMOVE_DOC_IDS', 'true') === 'true',
    unescape_html_entities: getEnv('ARCHITXT_DENOISE_UNESCAPE_HTML', 'true') === 'true',
    unescape_markdown_punctuation: getEnv('ARCHITXT_DENOISE_UNESCAPE_MARKDOWN_PUNCT', 'true') === 'true',
    normalize_whitespace: getEnv('ARCHITXT_DENOISE_NORMALIZE_WS', 'true') === 'true',
    remove_non_ascii: getEnv('ARCHITXT_DENOISE_REMOVE_NON_ASCII', 'true') === 'true',
    max_consecutive_newlines: getInt('ARCHITXT_DENOISE_MAX_NEWLINES', 3)
  },
  // Contextual graph feature flags (legacy; retained for API compatibility but no longer used).
  // patchRoles: removed; use allowed_models (mental-model ext_ids) on the bank restriction instead.
  contextualGraph: {
    // Sync daemon auto-starts contextual-graph sync jobs for managed banks.
    // Background refresh poll removed: the sync daemon is now the only scheduled contextual-graph refresh path.
    sync_daemon: {
      enabled: getEnv('ARCHITXT_CONTEXTUAL_GRAPH_SYNC_DAEMON_ENABLED', 'true') === 'true',
      poll_interval_ms: getInt('ARCHITXT_CONTEXTUAL_GRAPH_SYNC_DAEMON_POLL_INTERVAL_MS', 60000),
    },
  },
  mentalModel: {
    // When true, a missing/invalid structured_output from a mental model's reflect_response
    // will fall back to parsing reflect_response.content/text as the standard envelope.
    // Only valid standard envelopes are accepted; anything else fails as before.
    noStructuredOutputFallbackContent: getEnv('ARCHITXT_NO_STRUCTURED_OUTPUT_FALLBACK_CONTENT', 'false') === 'true',
  },
  entityCandidates: {
    provider: getEnv('ARCHITXT_ENTITY_CANDIDATES_PROVIDER', 'ollama_cloud'),
    model: getEnv('ARCHITXT_ENTITY_CANDIDATES_MODEL', providers.ollama_cloud.default_model),
    temperature: parseFloat(getEnv('ARCHITXT_ENTITY_CANDIDATES_TEMPERATURE', '0.0')),
    max_tokens: getEnv('ARCHITXT_ENTITY_CANDIDATES_MAX_TOKENS', '') !== ''
      ? getInt('ARCHITXT_ENTITY_CANDIDATES_MAX_TOKENS', 0)
      : 8192,
    timeout_ms: getInt('ARCHITXT_ENTITY_CANDIDATES_TIMEOUT_MS', 300000),
    system_prompt: getEnv(
      'ARCHITXT_ENTITY_CANDIDATES_SYSTEM_PROMPT',
      [
        'You are an expert software-architecture entity extractor for a system called Architxt.',
        'Given a histogram of recurring terms from one or more documents (with counts and a context',
        'line each), decide which terms are real architectural entities worth tracking.',
        '',
        'Rules:',
        '- Do NOT split phrases: a route like /:id/entities/:entity_id/overrides is ONE entity, never fragments.',
        '- Ignore markdown table punctuation, filenames, and generic words (candidate, route, component...).',
        '- Prefer the LONGEST meaningful form of a repeated phrase.',
        '- Assign each kept term a type_name from the provided catalog, or null if unsure.',
        '  External/third-party products (OpenAI, Anthropic, payment providers, SaaS vendors) belong to the',
        '  system-level type in the catalog with Parent null — the outermost "distinct system" type.',
        '  The service-level type is only for services internal to a system you own.',
        '- Suggest alias_of when the term clearly matches an existing entity name/alias (normalized).',
        '- Suggest parent_entity (entity_id) ONLY when a declared relation exists from the chosen type to the parent\'s type',
        '  (the Type relations list shows which type may attach under which; e.g. a container type attaching under a system type).',
        '  If no relation exists for the chosen type, Parent MUST be null — never invent parent/child pairs.',
        '  Pick the parent from the provided root options for that from-type only.',
        '',
        'Return ONLY a markdown table with columns: Value | Count | Type | Alias Of | Parent | Rationale.',
        'No prose, no code fences.',
      ].join('\n'),
    ),
    task_prompt: getEnv(
      'ARCHITXT_ENTITY_CANDIDATES_TASK_PROMPT',
      [
        'Documents: {{DOCUMENTS}}',
        'Entity type catalog (type_name, description, id pattern):',
        '{{TYPE_CATALOG}}',
        'Type relations (from -[edge]-> to, required):',
        '{{TYPE_RELATIONS}}',
        'Existing root options per from-type:',
        '{{ROOT_OPTIONS}}',
        'Already matched entities:',
        '{{MATCHED}}',
        'Histogram entries (value | count | sample context):',
        '{{HISTOGRAM}}',
      ].join('\n'),
    ),
  },
  traceProfileSuggest: {
    provider: getEnv('ARCHITXT_TRACE_PROFILE_SUGGEST_PROVIDER', 'ollama_cloud'),
    model: getEnv('ARCHITXT_TRACE_PROFILE_SUGGEST_MODEL', providers.ollama_cloud.default_model),
    temperature: parseFloat(getEnv('ARCHITXT_TRACE_PROFILE_SUGGEST_TEMPERATURE', '0.0')),
    max_tokens: getEnv('ARCHITXT_TRACE_PROFILE_SUGGEST_MAX_TOKENS', '') !== ''
      ? getInt('ARCHITXT_TRACE_PROFILE_SUGGEST_MAX_TOKENS', 0)
      : 4096,
    timeout_ms: getInt('ARCHITXT_TRACE_PROFILE_SUGGEST_TIMEOUT_MS', 300000),
    sample_budget_default: getInt('ARCHITXT_TRACE_PROFILE_SUGGEST_SAMPLE_BUDGET', 20000),
    system_prompt: getEnv(
      'ARCHITXT_TRACE_PROFILE_SUGGEST_SYSTEM_PROMPT',
      [
        'You are an expert telemetry/trace profile author for a system called Architxt.',
        'Given a raw sample from a log or trace file, choose one of the supported engines and',
        'return a complete, valid trace profile JSON object that can be used as the parser.config section',
        'of an Architxt trace profile.',
        '',
        'Supported engines: delimited, plaintext, json-lines, json-nd.',
        '- delimited: CSV/TSV/pipe-delimited files. Records may span multiple rows; a new record starts when a configured key column matches a regex.',
        '- plaintext: Line-oriented logs. A new record starts when a line matches a regex. Supports XML/JSON payload stitching.',
        '- json-lines: NDJSON / JSON-lines. Each line is a JSON object; records may be grouped by a path+pattern.',
        '- json-nd: pretty-printed JSON object/array spanning multiple lines.',
        '',
        'Return only a JSON object with this exact top-level shape:',
        '{',
        '  "engine": "plaintext|delimited|json-lines|json-nd",',
        '  "reasoning": "one-sentence reason for the choice",',
        '  "config": { "parser": { "module": "plaintext|delimited|json-lines|json-nd", "config": { ... } } }',
        '}',
        '',
        'Important: use only the short engine/module names (delimited, plaintext, json-lines, json-nd).',
        'Do not use fully-qualified names such as architxt.parsers.delimited.',
        'The config.parser.config must be a real, engine-specific configuration using the canonical nested shape:',
        '{',
        '  "input":   { "encoding": "utf-8", "delimiter": "...", "quoteChar": "\"", "hasHeader": true },',
        '  "records": { "recordStartPattern": "...", "recordStartRule": { "keyColumn": 0, "keyRegex": "...", "minColumns": N }, "variants": [...], "payloadStitching": "xml|json|none", "multilineColumn": "..." }',
        '}',
        'Do not use flat keys such as stitchPayload, payloadStartPattern, or payloadEndPattern.',
        'Use "records.payloadStitching": "xml" for XML/SOAP payloads and "json" for JSON payloads.',
        'Each variant object must use the key "regex" (not "pattern") and may include "selector".',
        'Do NOT include "fieldMap" or "defaults" inside variants; the parser only detects rows.',
        'For plaintext, include records.recordStartPattern and at least one variant with a regex that identifies the start of a row.',
        'The first variant must match every record-start line (i.e. it should be roughly the same shape as records.recordStartPattern).',
        'Add additional variants only for extended shapes such as lines that carry extra markers.',
        'This ensures every record that matches records.recordStartPattern also matches at least one variant, which is how coverage is counted.',
        'Avoid anchoring the end of recordStartPattern or variant regexes with "$" unless the line truly ends exactly there; prefer "\\s*" or a trailing catch-all so embedded metadata or trailing whitespace does not silently produce zero records.',
        'Do not assume fixed token lengths (such as exact hex-character counts) for IDs unless the sample proves every value has that length; use a repeating class such as [0-9a-f]+ instead.',
        'For delimited, include input.delimiter and a records.recordStartRule (or recordStartPattern).',
        'If the delimited file has embedded XML/JSON/SOAP payloads that contain their own quotes, set input.quoteChar to an empty string so the parser does not treat those quotes as field delimiters.',
        'For json-lines and json-nd, use records.recordStartPath and records.recordStartPattern only to select rows.',
        'Do not invent fields that are not in the engine schema.',
        '',
        'The parser emits raw detected rows. Each row is one logical record, possibly spanning multiple physical lines, with at minimum the keys "raw" and "unparsed".',
        'No field extraction, kind mapping, sorting, or relationship extraction happens at this stage.',
      ].join('\n'),
    ),
  },
  traceFieldExtract: {
    provider: getEnv('ARCHITXT_TRACE_FIELD_EXTRACT_PROVIDER', 'ollama_cloud'),
    model: getEnv('ARCHITXT_TRACE_FIELD_EXTRACT_MODEL', providers.ollama_cloud.default_model),
    temperature: parseFloat(getEnv('ARCHITXT_TRACE_FIELD_EXTRACT_TEMPERATURE', '0.0')),
    max_tokens: getEnv('ARCHITXT_TRACE_FIELD_EXTRACT_MAX_TOKENS', '') !== ''
      ? getInt('ARCHITXT_TRACE_FIELD_EXTRACT_MAX_TOKENS', 0)
      // 16384: the histogram prompt grew (entries + nameMap injections + contexts)
      // and a reasoning model can burn the whole budget on reasoning before any
      // JSON — at 4096 the response ends finishReason:"length" with empty content.
      : 16384,
    timeout_ms: getInt('ARCHITXT_TRACE_FIELD_EXTRACT_TIMEOUT_MS', 300000),
    // Minimum number of example values a nameMap group must list to count as a
    // real named field — groups with fewer values are too thin to be meaningful.
    min_name_map_values: getInt('ARCHITXT_TRACE_FIELD_EXTRACT_MIN_NAME_MAP_VALUES', 5),
  },
  traceExtract: {
    // Stage timeout for the extract-trace pipeline stage. Promise.race rejects
    // the stage at this deadline; in-loop abort checks make it cooperative.
    timeout_ms: getInt('ARCHITXT_TRACE_EXTRACT_TIMEOUT_MS', 600000),
    // Files larger than this are parsed in record-boundary-aware chunks
    // (chunker.js) instead of whole-file, bounding peak memory.
    chunk_threshold_bytes: getInt('ARCHITXT_TRACE_EXTRACT_CHUNK_THRESHOLD_BYTES', 50 * 1024 * 1024),
    // Records per chunk when chunked parsing is active.
    chunk_size: getInt('ARCHITXT_TRACE_EXTRACT_CHUNK_SIZE', 5000),
    // Cap on emitted document-md chars; output is truncated with a marker so the
    // result stays well under express.json's 50mb body limit.
    max_output_chars: getInt('ARCHITXT_TRACE_EXTRACT_MAX_OUTPUT_CHARS', 10 * 1024 * 1024),
  },
};

/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';


// Config API — entity tag format discovery
export const configApi = {
  getEntityFormat: () =>
    fetchApi<{
      activeKey: string;
      active: {
        key: string;
        displayName: string;
        regexSource: string;
        regexFlags: string;
        presentInIndicator: string;
      };
      registry: Record<
        string,
        {
          key: string;
          displayName: string;
          regexSource: string;
          regexFlags: string;
          presentInIndicator: string;
        }
      >;
    }>('/config/entity-format'),

  settings: () => fetchApi<SettingsSnapshot>('/config/settings'),

  /** Safe read-only snapshot of enabled contextual-graph patch roles. */
  contextualGraph: () => fetchApi<ContextualGraphConfig>('/config/contextual-graph'),
};

// Settings API (legacy alias — prefer configApi.settings for new code)

// Settings API (legacy alias — prefer configApi.settings for new code)
export const settingsApi = {
  get: () => configApi.settings(),
};


export interface PromptSection {
  enabled:     { value: boolean | '—'; envVar: string };
  provider:    { value: string; envVar: string };
  model:       { value: string; envVar: string };
  temperature: { value: number | '—'; envVar: string };
  task_prompt: { value: string; envVar: string };
  system_prompt:{ value: string; envVar: string };
  timeout_ms:  { value: number | '—'; envVar: string };
}


export interface DiagramPromptSection extends PromptSection {
  batch_size:   { value: number | '—'; envVar: string };
  max_batches:  { value: number | '—'; envVar: string };
  concurrency:  { value: number | '—'; envVar: string };
}


export type ConfigValue = { value: string | boolean | number | number | string[] | null; envVar: string };


export interface SettingsSnapshot {
  prompts: {
    diagram_description: DiagramPromptSection | null;
    document_denoise_llm: PromptSection | null;
    document_denoise: Record<string, ConfigValue>;
  };
  docling: {
    service_url: ConfigValue;
  };
  entity_tag: {
    active_key: ConfigValue;
    active_name: ConfigValue;
    synced_fields: ConfigValue;
    sync_name: ConfigValue;
  };
  entity_match: {
    pattern: ConfigValue;
    description: ConfigValue;
  };
  server: {
    port: ConfigValue;
    host: ConfigValue;
    env: ConfigValue;
  };
  ui: {
    port: ConfigValue;
    api_base_url: ConfigValue;
  };
  trace_profile_suggest: {
    provider: ConfigValue;
    model: ConfigValue;
    temperature: ConfigValue;
    max_tokens: ConfigValue;
    timeout_ms: ConfigValue;
    sample_budget: ConfigValue;
  };
}


export interface ContextualGraphConfig {
  // Legacy field; the server now returns {} for compatibility.
  patchRoles?: Record<string, boolean>;
}

// Contextual Graph API


import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docs: [
    'intro',
    'benefits',
    'use-cases',
    {
      type: 'category',
      label: 'Getting Started',
      collapsed: false,
      items: [
        'getting-started/prerequisites',
        'getting-started/installation',
        'getting-started/configuration',
        'getting-started/servers',
        'getting-started/quick-start',
      ],
    },
    'monitoring',
    {
      type: 'category',
      label: 'Core Concepts',
      collapsed: false,
      items: ['core-concepts/entities', 'core-concepts/edge-types', 'core-concepts/mapping-reference', 'core-concepts/documents', 'core-concepts/mental-models', 'core-concepts/contexts', 'core-concepts/metadata', 'core-concepts/tags', 'core-concepts/bank-settings', 'core-concepts/directives', 'core-concepts/aql'],
    },
    {
      type: 'category',
      label: 'Views',
      collapsed: false,
      items: ['views/overview', 'views/entities-panel', 'views/canvas', 'views/detail-panel'],
    },
    {
      type: 'category',
      label: 'Workspace',
      collapsed: false,
      items: [
        'workspace/overview',
        'workspace/contextual-data',
        'workspace/reflect-queries-and-session-items',
        'workspace/preview-and-curated-pages',
        {
          type: 'category',
          label: 'Focus areas',
          collapsed: false,
          items: ['workspace/focus-narrative', 'workspace/focus-diagram', 'workspace/focus-table', 'workspace/focus-graph', 'workspace/focus-evidence'],
        },
      ],
    },
    {
      type: 'category',
      label: 'Context Graph',
      collapsed: false,
      items: ['context-patches/overview', 'context-patches/graph', 'context-patches/candidates', 'context-patches/mental-models', 'context-patches/sync-jobs', 'context-patches/bank-graph-settings'],
    },
    {
      type: 'category',
      label: 'Hindsight Sync',
      collapsed: false,
      items: ['hindsight-sync/overview', 'hindsight-sync/documents', 'hindsight-sync/entities', 'hindsight-sync/mental-models', 'hindsight-sync/directives', 'hindsight-sync/bank-settings'],
    },
    {
      type: 'category',
      label: 'Trace Profiles',
      collapsed: false,
      items: [
        'trace-profiles/overview',
        'trace-profiles/concepts',
        'trace-profiles/config-reference',
        'trace-profiles/sequence-mining',
        'trace-profiles/profile-modal',
        'trace-profiles/api-routes',
      ],
    },
    {
      type: 'category',
      label: 'MCP Server',
      collapsed: false,
      items: [
        'mcp-server/overview',
        'mcp-server/mcp-server-tools',
        'mcp-server/mcp-server-async',
        'mcp-server/mcp-server-protocol',
      ],
    },
  ],
};

export default sidebars;

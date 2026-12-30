/**
 * System taxonomy and scope seed data.
 *
 * All taxonomy and scope items are plain rows in `tags` — the meta layer is
 * carried by tag_kind / tag_parent_id / tag_display_name / tag_description.
 * Seeded rows use tag_generated_by = 'system' so the existing CRUD guards
 * make them read-only (non-deletable, non-editable). User-defined children
 * and scopes are created with 'user' and remain fully manageable.
 *
 *   taxonomy (tag_kind = 'taxonomy'):
 *     base types (tag_parent_id = NULL):
 *       ARCHITXT-MODEL, ARCHITXT-REFERENCE, ARCHITXT-CHANGE
 *     children (tag_parent_id = base type tag_id):
 *       MODEL     -> ARCHITXT-COMPONENT-DESIGN, ARCHITXT-REPO, ARCHITXT-TRACE
 *       REFERENCE -> ARCHITXT-DOMAINS, ARCHITXT-ADRS, ARCHITXT-BUSINESS-CAPABILITIES, ARCHITXT-SYSTEM-DOCUMENTATION
 *       CHANGE    -> ARCHITXT-REQUIREMENTS, ARCHITXT-MSD-SAD, ARCHITXT-DSD, ARCHITXT-HLD
 *   scopes (tag_kind = 'scope', no parent):
 *     none seeded — scopes are user-defined only (attached to CHANGE docs)
 */
export const TAXONOMY_BASE_TYPES = [
  {
    name: 'ARCHITXT-MODEL',
    display_name: 'Model',
    description: 'Taxonomy base type for mental model artifacts.',
    children: [
      { name: 'ARCHITXT-COMPONENT-DESIGN', display_name: 'Component Design', description: 'Component design models.', source_type: 'document' },
      { name: 'ARCHITXT-REPO', display_name: 'Repository', description: 'Repository-level mental models.', source_type: 'repository' },
      { name: 'ARCHITXT-TRACE', display_name: 'Trace', description: 'Trace-derived mental models.', source_type: 'trace' },
    ],
  },
  {
    name: 'ARCHITXT-REFERENCE',
    display_name: 'Reference',
    description: 'Taxonomy base type for reference documentation artifacts.',
    children: [
      { name: 'ARCHITXT-DOMAINS', display_name: 'Domains', description: 'Domain reference documents.' },
      { name: 'ARCHITXT-ADRS', display_name: 'ADRs', description: 'Architecture decision records.' },
      { name: 'ARCHITXT-BUSINESS-CAPABILITIES', display_name: 'Business Capabilities', description: 'Business capability references.' },
      { name: 'ARCHITXT-SYSTEM-DOCUMENTATION', display_name: 'System Documentation', description: 'System-level documentation references.' },
    ],
  },
  {
    name: 'ARCHITXT-CHANGE',
    display_name: 'Change',
    description: 'Taxonomy base type for change-related artifacts.',
    children: [
      { name: 'ARCHITXT-REQUIREMENTS', display_name: 'Requirements', description: 'Requirement documents.' },
      { name: 'ARCHITXT-MSD-SAD', display_name: 'MSD / SAD', description: 'Solution architecture documents.' },
      { name: 'ARCHITXT-DSD', display_name: 'DSD', description: 'Detailed design documents.' },
      { name: 'ARCHITXT-HLD', display_name: 'HLD', description: 'High-level design documents.' },
    ],
  },
];

// No system scopes are seeded: MODEL/REFERENCE/CHANGE map 1:1 onto their scope
// implicitly, so ARCHITXT-SCOPE-* system tags are removed (see ensure-schema).
export const SYSTEM_SCOPES = [];

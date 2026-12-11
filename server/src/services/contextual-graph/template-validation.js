/**
 * Scope-format rules for contextual-graph derivation scopes.
 *
 * The scope of a template (mm_derivation_scope) is the source of truth; the
 * legacy template_roles table and mm_template_role column are removed.
 */

const SCOPE_RULES = {
  node: {
    extIdTail: '-{entity-id}',
    nameTail: ' {entity-name}',
    extIdRegex: /^(.+)-\{entity-id\}$/,
    nameRegex: /^(.+) \{entity-name\}$/,
    requiredQueryPlaceholders: ['{entity-name}', '{entity-id}'],
  },
  edge: {
    extIdTail: '-{source-id}|{target-id}',
    nameTail: ' {source-name} <-> {target-name}',
    extIdRegex: /^(.+)-\{source-id\}\|\{target-id\}$/,
    nameRegex: /^(.+) \{source-name\} <-> \{target-name\}$/,
    requiredQueryPlaceholders: ['{source-name}', '{source-id}', '{target-name}', '{target-id}'],
  },
  seed: {
    extIdTail: '-{seed-id}',
    nameTail: ' {seed-name}',
    extIdRegex: /^(.+)-\{seed-id\}$/,
    nameRegex: /^(.+) \{seed-name\}$/,
    requiredQueryPlaceholders: ['{seed-id}', '{seed-name}'],
  },
};

/**
 * Validate the format of a scope-based contextual template.
 *
 * Returns an object describing whether the template ext_id, name, and source_query
 * conform to the required patterns for the given derivation_scope. Generic
 * templates (scope 'none') are not validated by this function.
 *
 * @param {object} params
 * @param {string} params.scope 'node'|'edge'|'seed'
 * @param {string} params.extId
 * @param {string} params.name
 * @param {string} params.sourceQuery
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateScopeBasedTemplate({ scope, extId, name, sourceQuery }) {
  const rules = SCOPE_RULES[scope];
  if (!rules) {
    return { valid: false, errors: [`Unhandled derivation scope: ${scope}`] };
  }

  const errors = [];

  if (!rules.extIdRegex.test(extId ?? '')) {
    errors.push(`External ID must be "<prefix>${rules.extIdTail}".`);
  }

  if (!rules.nameRegex.test(name ?? '')) {
    errors.push(`Name must be "<prefix>${rules.nameTail}".`);
  }

  const query = sourceQuery ?? '';
  for (const placeholder of rules.requiredQueryPlaceholders) {
    if (!query.includes(placeholder)) {
      errors.push(`Source query must contain ${placeholder}.`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Extract the user-editable prefix from a scope-based template ext_id or name.
 * Returns null if the value does not match the expected scope format.
 *
 * @param {string} scope
 * @param {'extId'|'name'} field
 * @param {string} value
 * @returns {string|null}
 */
export function extractScopeTemplatePrefix(scope, field, value) {
  const rules = SCOPE_RULES[scope];
  if (!rules) return null;
  const regex = field === 'name' ? rules.nameRegex : rules.extIdRegex;
  const match = regex.exec(value ?? '');
  return match ? match[1] : null;
}

/**
 * Build the full ext_id/name for a scope-based template from a user prefix.
 *
 * @param {string} scope
 * @param {'extId'|'name'} field
 * @param {string} prefix
 * @returns {string|null}
 */
export function buildScopeTemplateValue(scope, field, prefix) {
  const rules = SCOPE_RULES[scope];
  if (!rules) return null;
  const tail = field === 'name' ? rules.nameTail : rules.extIdTail;
  return `${prefix}${tail}`;
}

/**
 * Human-readable instruction describing the required format for a derivation scope.
 *
 * @param {string} scope
 * @returns {string|null}
 */
export function getScopeTemplateInstructions(scope) {
  const rules = SCOPE_RULES[scope];
  if (!rules) return null;
  return `External ID must end with \"${rules.extIdTail}\" and Name must end with \"${rules.nameTail}\". Source query must include: ${rules.requiredQueryPlaceholders.join(', ')}.`;
}

import { stmt } from '../cache.js';
import { createLogger } from '../utils/logger.js';
import { ENTITY_TAG_REGEX_SOURCE } from '../entity-tag-format.js';
import { composeFragments, loadFragment } from './fragment-loader.js';
import { parseSectionDirectives } from './section-directives.js';
import { buildEdgeVocabularyFragment } from './edge-vocabulary.js';

const logger = createLogger('prompt-templates');

export const VALID_MODES = new Set([
  'generic',
  'sys_entity_summary',
  'sys_entity_capabilities',
  'sys_edge_context',
  'sys_patch',
]);

/**
 * Load a prompt template row from the database by name.
 * @param {object} db
 * @param {string} name
 * @returns {object|undefined}
 */
export function getTemplateByName(db, name) {
  return stmt(db, 'SELECT * FROM prompt_templates WHERE pt_name = ?').get(name);
}

/**
 * Extract the per-section authoring rules from the shared prompt fragments so
 * the MCP caller-facing envelope text surfaces the SAME rules the LLM is
 * prompted with — one source of truth, no hand-copied drift. Served in full:
 * the fragments are a few KB each, far below MCP client truncation limits.
 *
 * Returns { tables: string, diagrams: string } — the full bullet blocks that
 * define each item's required fields.
 */
export function extractSectionAuthoringRules() {
  const tableRules = loadFragment('output-format-table-contextual.md');
  const diagramRules = loadFragment('output-format-diagram-contextual.md');
  const pick = (text, startMarker) => {
    const start = text.indexOf(startMarker);
    return start === -1 ? text : text.slice(start).trimEnd();
  };
  return {
    tables: pick(tableRules, 'For each `tables[]` item:'),
    diagrams: pick(diagramRules, 'For each `diagrams[]` item:'),
  };
}

/**
 * Compose a prompt from a template row and runtime variables.
 *
 * @param {object} template - prompt_templates row.
 * @param {Record<string, string>} variables - Map of {{ARCHITXT_*}} variable names to values.
 * @returns {{prompt: string, mode: string}}
 * @throws {Error} If a required variable is missing or if the composed prompt would be empty.
 */
export function composePrompt(template, variables = {}) {
  if (!template) {
    throw new Error('Template is required');
  }
  if (!VALID_MODES.has(template.pt_mode)) {
    throw new Error(`Invalid template mode: ${template.pt_mode}`);
  }

  const required = JSON.parse(template.pt_variables || '[]');
  const missing = required.filter((key) => {
    const value = variables[key];
    return value === undefined || value === null;
  });
  if (missing.length > 0) {
    throw new Error(`Missing required variables for template ${template.pt_name}: ${missing.join(', ')}`);
  }

  const fragments = JSON.parse(template.pt_fragments || '[]');
  const fragmentText = composeFragments(fragments);
  const body = template.pt_body || '';
  const composed = fragmentText ? `${body}\n\n${fragmentText}` : body;
  if (composed.trim() === '') {
    throw new Error(`Composed prompt for template ${template.pt_name} is empty`);
  }

  // Substitute variables.
  let prompt = composed;
  for (const [key, value] of Object.entries(variables)) {
    if (typeof value !== 'string') continue;
    const pattern = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
    prompt = prompt.replace(pattern, value);
  }

  // Strip optional (non-required) ARCHITXT placeholders that were not provided.
  // Required variables are validated above; this lets templates include optional
  // variables such as ARCHITXT_CORPUS without forcing every caller to supply them.
  const requiredSet = new Set(required);
  const corpusRequired = requiredSet.has('ARCHITXT_CORPUS');
  const corpusProvided = Object.prototype.hasOwnProperty.call(variables, 'ARCHITXT_CORPUS') &&
    typeof variables.ARCHITXT_CORPUS === 'string' &&
    variables.ARCHITXT_CORPUS.trim() !== '';

  // If ARCHITXT_CORPUS is optional and not supplied, remove the entire source
  // material section so the heading doesn't dangle at the end of the prompt.
  if (!corpusRequired && !corpusProvided) {
    prompt = prompt.replace(
      /\n{0,2}## Source material\s*\n\s*\{\{ARCHITXT_CORPUS\}\}\s*\n{0,2}/i,
      '\n'
    );
  }

  prompt = prompt.replace(/\\{\\{ARCHITXT_[A-Z_]+\\}\\}/g, (match) => {
    const key = match.slice(2, -2);
    if (requiredSet.has(key)) return match; // leave required placeholders for the warning below
    return '';
  });

  // Warn if any required {{ARCHITXT_*}} placeholders remain.
  const remaining = prompt.match(/\\{\\{ARCHITXT_[A-Z_]+\\}\\}/g) || [];
  if (remaining.length > 0) {
    logger.warn('Unsubstituted ARCHITXT variables in composed prompt', { template: template.pt_name, remaining });
  }

  return {
    prompt,
    mode: template.pt_mode,
  };
}

/**
 * Convenience: load template by name and compose it.
 *
 * @param {object} db
 * @param {string} name
 * @param {Record<string, string>} variables
 * @returns {{prompt: string, mode: string}}
 */
export function loadAndCompose(db, name, variables) {
  const template = getTemplateByName(db, name);
  if (!template) {
    throw new Error(`Prompt template not found: ${name}`);
  }
  const variablesWithEdgeVocab = {
    ARCHITXT_EDGE_VOCABULARY: buildEdgeVocabularyFragment(db),
    ...variables,
  };
  return composePrompt(template, variablesWithEdgeVocab);
}

/**
 * Compose a full prompt for a derived mental model.
 *
 * @param {{graph?:Array<{name?:string,content:string}>, table?:Array, diagram?:Array, narrative?:Array<{name?:string,content:string}>}} sectionFocus
 * @returns {{active: string[], empty: string[]}}
 */
function computeSectionState(sectionFocus) {
  const active = [];
  const empty = [];
  const hasGraph = Array.isArray(sectionFocus?.graph) && sectionFocus.graph.length > 0;
  const hasTables = Array.isArray(sectionFocus?.table) && sectionFocus.table.length > 0;
  const hasDiagrams = Array.isArray(sectionFocus?.diagram) && sectionFocus.diagram.length > 0;
  const hasNarrative = Array.isArray(sectionFocus?.narrative) && sectionFocus.narrative.length > 0;
  if (hasGraph) active.push('graph');
  else empty.push('graph');
  if (hasTables) active.push('tables');
  else empty.push('tables');
  if (hasDiagrams) active.push('diagrams');
  else empty.push('diagrams');
  if (hasNarrative) active.push('narrative');
  else empty.push('narrative');
  // If no directives at all, narrative is the default fallback.
  if (active.length === 0) {
    return { active: ['narrative'], empty: ['graph', 'tables', 'diagrams'] };
  }
  return { active, empty };
}

function countForSection(activeSection, sectionFocus) {
  // Map active section label back to the focus array key and length.
  const keyMap = {
    graph: 'graph',
    tables: 'table',
    diagrams: 'diagram',
    narrative: 'narrative',
  };
  const key = keyMap[activeSection];
  const arr = sectionFocus?.[key];
  const count = Array.isArray(arr) ? arr.length : 0;
  const unit = activeSection === 'graph'
    ? `graph object${count === 1 ? '' : 's'}`
    : `${activeSection.replace(/s$/, '')} output item${count === 1 ? '' : 's'}`;
  return `${count} ${unit}`;
}

export const DIAGRAM_TYPE_TO_FRAGMENT = {
  flowchart: 'output-format-diagram-flowchart.md',
  sequenceDiagram: 'output-format-diagram-sequence.md',
  classDiagram: 'output-format-diagram-class.md',
  'stateDiagram-v2': 'output-format-diagram-state.md',
  erDiagram: 'output-format-diagram-er.md',
  journey: 'output-format-diagram-journey.md',
  gantt: 'output-format-diagram-gantt.md',
  pie: 'output-format-diagram-pie.md',
  timeline: 'output-format-diagram-timeline.md',
  'radar-beta': 'output-format-diagram-radar.md',
  'architecture-beta': 'output-format-diagram-architecture.md',
  mindmap: 'output-format-diagram-mindmap.md',
  'venn-beta': 'output-format-diagram-venn.md',
};

/**
 * Build conditional output-format fragments based on parsed section directives.
 *
 * Only includes schema fragments when the corresponding directive is present,
 * keeping prompt size minimal and preventing the LLM from hallucinating
 * unrequested sections.
 *
 * @param {{graph?:Array<{name?:string,content:string}>, table?:Array, diagram?:Array, narrative?:Array<{name?:string,content:string}>}} sectionFocus
 * @returns {string[]}
 */
export function buildConditionalFragments(sectionFocus) {
  const extra = [];
  const hasGraph = Array.isArray(sectionFocus?.graph) && sectionFocus.graph.length > 0;
  const hasTables = Array.isArray(sectionFocus?.table) && sectionFocus.table.length > 0;
  const hasDiagrams = Array.isArray(sectionFocus?.diagram) && sectionFocus.diagram.length > 0;
  const hasNarrative = Array.isArray(sectionFocus?.narrative) && sectionFocus.narrative.length > 0;
  const hasAnyDirective = hasGraph || hasTables || hasDiagrams || hasNarrative;

  // Only include the narrative rules fragment when narrative is explicitly
  // requested or when no directives are present at all (legacy bare-topic
  // fallback). If only structured sections are requested, leave narrative out
  // so the model is not tempted to emit prose in an inactive envelope bucket.
  if (!hasAnyDirective || hasNarrative) {
    extra.push('output-format-narrative-contextual.md');
  }
  if (hasGraph) {
    extra.push('output-format-graph-contextual.md');
  }
  if (hasTables) {
    extra.push('output-format-table-contextual.md');
  }
  if (hasDiagrams) {
    extra.push('output-format-diagram-contextual.md');
    const requestedTypes = new Set(
      sectionFocus.diagram
        .map((d) => d.type?.trim())
        .filter(Boolean)
    );
    if (requestedTypes.size > 0) {
      for (const type of requestedTypes) {
        const fragment = DIAGRAM_TYPE_TO_FRAGMENT[type];
        if (fragment && !extra.includes(fragment)) {
          extra.push(fragment);
        }
      }
    } else {
      // No explicit type requested; include all diagram syntax fragments so the
      // model can pick a valid type safely.
      for (const fragment of Object.values(DIAGRAM_TYPE_TO_FRAGMENT)) {
        if (!extra.includes(fragment)) {
          extra.push(fragment);
        }
      }
    }
  }
  return extra;
}

/**
 * Extract the exact title/name from a rendered focus variable string.
 * Returns the raw name or an empty string when unnamed.
 *
 * @param {string} rendered
 * @returns {string}
 */
function extractFocusName(rendered) {
  if (!rendered?.trim()) return '';
  const line = rendered.trim().replace(/^- /, '');
  const namedMatch = line.match(/^\*\*(.+?)\*\*\s*(?:—|\().*$/);
  if (namedMatch) return namedMatch[1].trim();
  return '';
}

/**
 * Compose a set of extra name variables from the effective section focus.
 *
 * @param {{graph?:Array<{name?:string,content:string}>, table?:Array, diagram?:Array, narrative?:Array<{name?:string,content:string}>}} effectiveFocus
 * @param {Record<string,string>} baseVariables
 * @returns {Record<string,string>}
 */
function buildNameVariables(effectiveFocus, baseVariables) {
  // When multiple entries of the same type are requested, leave the scalar name
  // variable empty. The per-section fragment then derives each item's exact title
  // from the corresponding bullet in ARCHITXT_*_FOCUS instead of anchoring on
  // the first name.
  const narrativeCount = Array.isArray(effectiveFocus?.narrative) ? effectiveFocus.narrative.length : 0;
  const graphCount = Array.isArray(effectiveFocus?.graph) ? effectiveFocus.graph.length : 0;
  const tableCount = Array.isArray(effectiveFocus?.table) ? effectiveFocus.table.length : 0;
  const diagramCount = Array.isArray(effectiveFocus?.diagram) ? effectiveFocus.diagram.length : 0;
  const names = {
    ARCHITXT_NARRATIVE_NAME: narrativeCount <= 1
      ? ((effectiveFocus?.narrative?.[0]?.name) || extractFocusName(baseVariables.ARCHITXT_NARRATIVE_FOCUS || ''))
      : '',
    ARCHITXT_GRAPH_NAME: graphCount <= 1
      ? ((effectiveFocus?.graph?.[0]?.name) || extractFocusName(baseVariables.ARCHITXT_GRAPH_FOCUS || ''))
      : '',
    ARCHITXT_TABLE_NAME: tableCount <= 1
      ? ((effectiveFocus?.table?.[0]?.name) || extractFocusName(baseVariables.ARCHITXT_TABLE_FOCUS || ''))
      : '',
    ARCHITXT_DIAGRAM_NAME: diagramCount <= 1
      ? ((effectiveFocus?.diagram?.[0]?.name) || extractFocusName(baseVariables.ARCHITXT_DIAGRAM_FOCUS || ''))
      : '',
  };

  if (tableCount > 1) {
    names.ARCHITXT_TABLE_NAME = '';
  } else if (!names.ARCHITXT_TABLE_NAME) {
    const firstTable = effectiveFocus?.table?.[0];
    if (firstTable?.name) {
      names.ARCHITXT_TABLE_NAME = firstTable.name;
    } else {
      const tableFocus = baseVariables.ARCHITXT_TABLE_FOCUS || '';
      const firstLine = tableFocus.split('\n').find((l) => l.trim()) || '';
      names.ARCHITXT_TABLE_NAME = extractFocusName(firstLine);
    }
  }

  if (diagramCount > 1) {
    names.ARCHITXT_DIAGRAM_NAME = '';
  } else if (!names.ARCHITXT_DIAGRAM_NAME) {
    const firstDiagram = effectiveFocus?.diagram?.[0];
    if (firstDiagram?.name) {
      names.ARCHITXT_DIAGRAM_NAME = firstDiagram.name;
    } else {
      const diagramFocus = baseVariables.ARCHITXT_DIAGRAM_FOCUS || '';
      const firstLine = diagramFocus.split('\n').find((l) => l.trim()) || '';
      names.ARCHITXT_DIAGRAM_NAME = extractFocusName(firstLine);
    }
  }

  return names;
}

/**
 * Merge conditional fragments into a template's static fragment list.
 *
 * Places `section-focus.md` immediately after `contextual-patch.md` and before
 * the conditional output-format fragments so the model sees exact requested
 * names before the detailed per-section rules.
 *
 * @param {object} template - prompt_templates row (pt_fragments is a JSON string)
 * @param {string[]} extraFragments
 * @returns {object} New template-like object with merged fragments
 */
function mergeFragments(template, extraFragments) {
  const base = JSON.parse(template.pt_fragments || '[]');
  const patchIndex = base.indexOf('contextual-patch.md');
  const focusIndex = base.indexOf('section-focus.md');
  const hasFocus = focusIndex !== -1;

  if (hasFocus) {
    // Remove section-focus.md from its current position; it will be reinserted
    // right after contextual-patch.md, followed by the mapping rules.
    base.splice(focusIndex, 1);
  }

  // Deduplicate extra fragments against the base list.
  const uniqueExtra = extraFragments.filter((f) => !base.includes(f));

  if (patchIndex !== -1 && uniqueExtra.length > 0) {
    base.splice(patchIndex + 1, 0, ...uniqueExtra);
  } else if (uniqueExtra.length > 0) {
    base.push(...uniqueExtra);
  }

  if (hasFocus) {
    const newPatchIndex = base.indexOf('contextual-patch.md');
    const insertAt = newPatchIndex !== -1 ? newPatchIndex + 1 : 0;
    base.splice(insertAt, 0, 'section-focus.md');
    // Mapping rules are now generated dynamically inside section-focus.md via
    // the ARCHITXT_OUTPUT_DIRECTIVES variable, so the static mapping fragment
    // is no longer needed.
  }

  return {
    ...template,
    pt_fragments: JSON.stringify(base),
  };
}

/**
 * Format active/empty section instructions for injection into a composed prompt.
 *
 * @param {{active: string[], empty: string[]}} sectionState
 * @returns {string}
 */
function formatSectionInstructions({ active, empty, sectionFocus }) {
  const lines = [];
  lines.push('### Section rules');
  lines.push('');
  lines.push(`Active output sections: ${active.map((s) => `\`${s}\``).join(', ')}.`);
  lines.push(`Empty output sections (must remain exactly as shown in the envelope example): ${empty.map((s) => `\`${s}\``).join(', ')}.`);
  lines.push('');
  lines.push(`You MUST emit exactly ${active.length > 0 ? active.map((s) => `${countForSection(s, sectionFocus)}`).join(', ') : 'the sections listed above'}. Do not emit more or fewer items than requested.`);
  lines.push('');
  if (!active.includes('narrative')) {
    lines.push('Do not answer the topic in narrative prose. Set `narrative` to an empty string and express all findings through the structured output sections above.');
    lines.push('');
  } else {
    lines.push('Narrative is active: you may use it for concise human-readable prose, but only for the bullets listed under `### Narrative` in the output directives below. Graph, table, and diagram bullets produce their own structured sections; do not create extra narrative entries summarising them.');
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Inject section instructions into a composed prompt, placing them before
 * the "## Output directives" heading if it exists.
 *
 * @param {string} prompt
 * @param {string} instructions
 * @returns {string}
 */
function injectBeforeOutputDirectives(prompt, instructions) {
  const match = prompt.match(/\n## Output directives/i);
  if (match) {
    const idx = match.index;
    return prompt.slice(0, idx) + '\n' + instructions + '\n' + prompt.slice(idx);
  }
  return prompt + '\n' + instructions;
}

/**
 * Build the unified output directives block.
 *
 * Lists every section (narrative, graph, tables, diagrams) with its mapping rule
 * inline. Active sections show their focus bullets; inactive sections explicitly
 * tell the model to return the empty envelope structure.
 *
 * @param {{graph?:Array,table?:Array,diagram?:Array,narrative?:Array}} effectiveFocus
 * @returns {string}
 */
function formatOutputDirectives(effectiveFocus) {
  const sectionOrder = ['narrative', 'graph', 'table', 'diagram'];
  const sectionTitles = {
    narrative: 'Narrative',
    graph: 'Graph',
    table: 'Tables',
    diagram: 'Diagrams',
  };
  const sectionRules = {
    narrative: 'emit one item in `narratives[]` per bullet.',
    graph: 'emit one `graph` object for the first graph bullet. Additional graph bullets are intentionally ignored; do not write prose about them.',
    table: 'emit one item in `tables[]` per bullet.',
    diagram: 'emit one item in `diagrams[]` per bullet.',
  };
  const emptyStructure = {
    narrative: 'Return an empty narrative structure.',
    graph: 'Return an empty graph structure.',
    table: 'Return an empty tables structure.',
    diagram: 'Return an empty diagrams structure.',
  };

  const lines = [
    'The following named output sections were requested. Use the provided titles exactly as given.',
    '',
  ];

  for (const key of sectionOrder) {
    const bullets = effectiveFocus?.[key];
    const isActive = Array.isArray(bullets) && bullets.length > 0;
    lines.push(`### ${sectionTitles[key]} → ${sectionRules[key]}`);
    if (isActive) {
      const rendered = formatFocusVariable(bullets);
      if (rendered) {
        lines.push(rendered);
      } else {
        lines.push(emptyStructure[key]);
      }
    } else {
      lines.push(emptyStructure[key]);
    }
    lines.push('');
  }

  lines.push('A section requested as one type must not appear as any other type (narrative, graph, table, diagram) unless it was explicitly requested as multiple types.');
  lines.push('');
  lines.push('A table, graph, or diagram section is already expressed in its own structured form. You must NOT create extra `narratives[]` entries that merely describe or summarise table, graph, or diagram sections.');
  lines.push('');
  lines.push('Before returning, verify:');
  lines.push('1. `narratives[]` contains only sections requested as narratives.');
  lines.push('2. `graph` contains only the single requested graph title, if any.');
  lines.push('3. `tables[]` contains only sections requested as tables.');
  lines.push('4. `diagrams[]` contains only sections requested as diagrams.');
  lines.push('5. No requested section appears in more than one envelope bucket.');
  lines.push('');

  return lines.join('\n');
}

function buildFocusFromDirectives(topic) {
  const { intentText, sectionFocus } = parseSectionDirectives(topic || '');
  // AQL's fallback for a bare topic returns a string in sectionFocus.narrative.
  // The rest of the pipeline expects arrays, so normalize strings to a single-item
  // array so counts and cardinality rules work correctly.
  const normalizeFocus = (raw) => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) return [{ content: raw.trim() }];
    return undefined;
  };
  const normalizedFocus = {
    graph: normalizeFocus(sectionFocus?.graph),
    table: normalizeFocus(sectionFocus?.table),
    diagram: normalizeFocus(sectionFocus?.diagram),
    narrative: normalizeFocus(sectionFocus?.narrative),
  };
  return {
    topic: intentText,
    sectionFocus: normalizedFocus,
    focusVariables: {
      ARCHITXT_GRAPH_FOCUS: formatFocusVariable(normalizedFocus.graph || ''),
      ARCHITXT_TABLE_FOCUS: formatFocusVariable(normalizedFocus.table || ''),
      ARCHITXT_DIAGRAM_FOCUS: formatFocusVariable(normalizedFocus.diagram || ''),
      ARCHITXT_NARRATIVE_FOCUS: formatFocusVariable(normalizedFocus.narrative || ''),
    },
  };
}
const ENTITY_TAG_RE = new RegExp(ENTITY_TAG_REGEX_SOURCE, 'g');
const PARENTHETICAL_ID_RE = /\s*\([^)]*\)/g;

/**
 * Strip UI entity tokens and parenthetical IDs from a string so they do not leak
 * into generated output formats that have their own bracket or parenthesis syntax
 * (e.g. Mermaid diagrams).
 *
 * Entity tags like `[[RatingSys (Company:COM-AAA)]]` are replaced with their
 * matched text (`RatingSys`). Any remaining parenthetical identifiers, such as
 * catalog names that include `(COM-AAA)`, are also removed.
 */
export function sanitizeOutputTokens(str) {
  if (typeof str !== 'string') return str;
  return str
    .replace(ENTITY_TAG_RE, (_, matchedText) => matchedText.trim())
    .replace(PARENTHETICAL_ID_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @deprecated Use sanitizeOutputTokens.
 */
function stripEntityTags(str) {
  return sanitizeOutputTokens(str);
}

/**
 * Format a raw focus string (or array of strings / table directives) into bullet
 * or blank.
 *
 * When an array of strings is provided, each item becomes its own bullet line.
 * When an array of table/narrative/graph directives is provided, each renders as:
 *   - **Name** — description  (if name is present)
 *   - description               (if name is omitted; LLM should generate one)
 *
 * This aligns with SECTION_DIRECTIVE_CONFIG cardinality rules in the frontend:
 *   - #graph, #narrative, #table, #diagram -> arrays of directives
 *
 * @param {string|{name?:string,content:string}|string[]|{name?:string,content:string}[]|{name:string,type:string,content:string}[]} [raw]
 * @returns {string}
 */
export function formatFocusVariable(raw) {
  // Single named content entry (graph/narrative) or legacy plain string.
  if (!Array.isArray(raw) && typeof raw === 'object' && raw !== null && 'content' in raw) {
    const { name, content } = /** @type {{name?:string,content:string}} */ (raw);
    const cleanedContent = stripEntityTags(content?.trim() || '');
    const cleanedName = name?.trim() ? stripEntityTags(name.trim()) : '';
    if (!cleanedContent) return '';
    if (cleanedName) return `- **${cleanedName}** — ${cleanedContent}`;
    return `- ${cleanedContent}`;
  }

  // Legacy plain string.
  if (!Array.isArray(raw)) {
    if (!raw || typeof raw !== 'string' || raw.trim() === '') return '';
    return `- ${stripEntityTags(raw.trim())}`;
  }

  // Diagram directives
  if (raw.length > 0 && typeof raw[0] === 'object' && raw[0] !== null && 'type' in raw[0]) {
    const directives = /** @type {{name:string,type:string,content:string}[]} */ (raw);
    const lines = directives
      .filter((d) => d.type?.trim() !== '' && d.content?.trim() !== '')
      .map((d) => {
        const type = d.type.trim();
        const content = stripEntityTags(d.content.trim());
        const name = d.name?.trim() ? stripEntityTags(d.name.trim()) : '';
        if (name) return `- **${name}** (${type}) — ${content}`;
        return `- (${type}) — ${content}`;
      });
    return lines.join('\n');
  }

  // Table directives
  if (raw.length > 0 && typeof raw[0] === 'object' && raw[0] !== null && 'content' in raw[0]) {
    const directives = /** @type {{name?:string,content:string}[]} */ (raw);
    const lines = directives
      .filter((d) => d.content?.trim() !== '')
      .map((d) => {
        const content = stripEntityTags(d.content.trim());
        const name = d.name?.trim() ? stripEntityTags(d.name.trim()) : '';
        if (name) return `- **${name}** — ${content}`;
        return `- ${content}`;
      });
    return lines.join('\n');
  }

  // String array (legacy graph/narrative multiple scopes, or legacy table array)
  const lines = raw
    .filter((s) => typeof s === 'string' && s.trim() !== '')
    .map((s) => `- ${stripEntityTags(s.trim())}`);
  return lines.join('\n');
}

/**
 * Derive effective section focus from parsed directives and merged variables.
 *
 * The caller may pass directives in the topic text (parsed) OR as explicit
 * focus variables (synthesize handler). We take the union of both so that
 * callers who supply section_focus as variables still get the right fragments.
 *
 * @param {{graph?:Array<{name?:string,content:string}>, table?:Array, diagram?:Array, narrative?:Array<{name?:string,content:string}>}} parsedSectionFocus
 * @param {{ARCHITXT_GRAPH_FOCUS?:string, ARCHITXT_TABLE_FOCUS?:string, ARCHITXT_DIAGRAM_FOCUS?:string, ARCHITXT_NARRATIVE_FOCUS?:string}} merged
 * @returns {{graph?:Array<{name?:string,content:string}>, table?:Array, diagram?:Array, narrative?:Array<{name?:string,content:string}>}}
 */
function computeEffectiveFocus(parsedSectionFocus, merged) {
  const effectiveFocus = {
    ...parsedSectionFocus,
  };
  if (merged.ARCHITXT_GRAPH_FOCUS?.trim()) {
    const lines = merged.ARCHITXT_GRAPH_FOCUS.trim().split('\n').filter((l) => l.trim());
    effectiveFocus.graph = lines.map((line) => {
      const namedMatch = line.match(/^\*\*(.+?)\*\*\s*—\s*(.+)$/);
      if (namedMatch) return { name: namedMatch[1].trim(), content: namedMatch[2].trim() };
      return { content: line.replace(/^- /, '').trim() };
    });
  }
  if (merged.ARCHITXT_TABLE_FOCUS?.trim()) {
    const lines = merged.ARCHITXT_TABLE_FOCUS.trim().split('\n').filter((l) => l.trim());
    effectiveFocus.table = lines.map((line) => {
      const m = line.match(/^\*\*(.+?)\*\*\s*—\s*(.+)$/);
      if (m) return { name: m[1].trim(), content: m[2].trim() };
      return { content: line.replace(/^- /, '').trim() };
    });
  }
  if (merged.ARCHITXT_DIAGRAM_FOCUS?.trim()) {
    const lines = merged.ARCHITXT_DIAGRAM_FOCUS.trim().split('\n').filter((l) => l.trim());
    effectiveFocus.diagram = lines.map((line) => {
      const namedMatch = line.match(/^- \*\*(.+?)\*\*\s*\((.+?)\)\s*—\s*(.+)$/);
      if (namedMatch) return { name: namedMatch[1].trim(), type: namedMatch[2].trim(), content: namedMatch[3].trim() };
      const anonMatch = line.match(/^- \((.+?)\)\s*—\s*(.+)$/);
      if (anonMatch) return { type: anonMatch[1].trim(), content: anonMatch[2].trim() };
      return { content: line.replace(/^- /, '').trim() };
    });
  }
  if (merged.ARCHITXT_NARRATIVE_FOCUS?.trim()) {
    const lines = merged.ARCHITXT_NARRATIVE_FOCUS.trim().split('\n').filter((l) => l.trim());
    effectiveFocus.narrative = lines.map((line) => {
      const namedMatch = line.match(/^\*\*(.+?)\*\*\s*—\s*(.+)$/);
      if (namedMatch) return { name: namedMatch[1].trim(), content: namedMatch[2].trim() };
      return { content: line.replace(/^- /, '').trim() };
    });
  }
  return effectiveFocus;
}

/**
 * Compose a full prompt for a derived mental model.
 *
 * @param {object} db
 * @param {string} templateName - prompt_templates.pt_name for the model's prompt
 *   template (contextual-graph system templates use their seeded system name;
 *   all others use mental_models.mm_returns, falling back to 'generic').
 * @param {string} topic - rendered mm_source_query after single-brace substitution
 * @param {Record<string, string>} [focusVariables] - Optional per-section focus variables
 *   (ARCHITXT_GRAPH_FOCUS, ARCHITXT_TABLE_FOCUS, ARCHITXT_DIAGRAM_FOCUS, ARCHITXT_NARRATIVE_FOCUS).
 * @returns {Promise<string>}
 */
export async function composeMentalModelPrompt(db, templateName, topic, focusVariables = {}) {
  const template = getTemplateByName(db, templateName);
  if (!template) {
    throw new Error(`Prompt template not found: ${templateName}`);
  }

  // Parse directives from the topic to determine which sections are active
  const { topic: parsedTopic, focusVariables: parsedFocus, sectionFocus: parsedSectionFocus } = buildFocusFromDirectives(topic);

  // Merge parsed focus with caller-supplied focus (caller wins for overrides)
  const merged = {
    ARCHITXT_TOPIC: parsedTopic || '',
    ARCHITXT_GRAPH_FOCUS: '',
    ARCHITXT_TABLE_FOCUS: '',
    ARCHITXT_DIAGRAM_FOCUS: '',
    ARCHITXT_NARRATIVE_FOCUS: '',
    ...parsedFocus,
    ...focusVariables,
  };

  // Build conditional output-format fragments based on which sections are active.
  // The caller may pass directives in the topic text (parsed) OR as explicit
  // focus variables (synthesize handler). We take the union of both so that
  // callers who supply section_focus as variables still get the right fragments.
  const effectiveFocus = computeEffectiveFocus(parsedSectionFocus, merged);
  const nameVariables = buildNameVariables(effectiveFocus, merged);

  // Generate the unified output directives block directly from the effective
  // focus so inactive sections are shown as empty and active sections show
  // their actual bullets, with no references to already-substituted constants.
  const outputDirectives = formatOutputDirectives(effectiveFocus);
  const variablesWithNames = {
    ...merged,
    ...nameVariables,
    ARCHITXT_OUTPUT_DIRECTIVES: outputDirectives,
    ARCHITXT_EDGE_VOCABULARY: buildEdgeVocabularyFragment(db),
  };

  const extra = buildConditionalFragments(effectiveFocus);
  const effectiveTemplate = extra.length > 0 ? mergeFragments(template, extra) : template;
  const { prompt } = composePrompt(effectiveTemplate, variablesWithNames);
  const sectionState = computeSectionState(effectiveFocus);
  const instructions = formatSectionInstructions({ ...sectionState, sectionFocus: effectiveFocus });
  return injectBeforeOutputDirectives(prompt, instructions).trimEnd();
}

/**
 * Resolve the prompt template row for a mental model item.
 *
 * Contextual-graph system templates are looked up by the mental model's
 * ext_id (stored in the prompt-templates legacy name column seeded from the
 * system role id); all other models fall back to `returns` and then generic.
 *
 * @param {object} db
 * @param {object} item - { model_ext_id?, role?, returns?, source_query }
 * @param {Map<string, object>} templatesByName - preloaded prompt_templates rows
 * @param {object|null} genericTemplate - fallback prompt template
 * @returns {object|null} { template, lookupKey }
 */
function resolvePromptTemplate(db, item, templatesByName, genericTemplate) {
  const keys = [item.model_ext_id, item.role, item.returns].filter(Boolean);
  for (const key of keys) {
    const template = templatesByName.get(key);
    if (template) return { template, lookupKey: key };
  }
  // Legacy mapping: system template ext_ids never matched a prompt_templates
  // name, so the seeded prompt rows use the old system role id. Try the known
  // role id for a template ext_id.
  const TEMPLATE_EXT_ID_TO_ROLE = {
    'entity-summary-{entity-id}': 'sys_entity_summary',
    'entity-capabilities-{entity-id}': 'sys_entity_capabilities',
    'edge-ctx-{source-id}|{target-id}': 'sys_edge_context',
  };
  const roleForExtId = item.model_ext_id ? TEMPLATE_EXT_ID_TO_ROLE[item.model_ext_id] : null;
  if (roleForExtId) {
    const template = templatesByName.get(roleForExtId);
    if (template) return { template, lookupKey: roleForExtId };
  }
  if (genericTemplate) return { template: genericTemplate, lookupKey: keys[0] || 'generic' };
  return null;
}

/**
 * Compose many mental-model prompts in one pass.
 *
 * This avoids rebuilding the entity catalog and re-looking-up templates for
 * every row, which is the dominant cost when diffing banks with hundreds of
 * derived mental models.
 *
 * @param {object} db
 * @param {Array<{returns: string, source_query: string, model_ext_id?: string, role?: string}>} items
 * @returns {Promise<Array<{composed_query: string|null, compose_error?: string}>>}
 */
export async function composeMentalModelPromptBatch(db, items) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  const templatesByName = new Map();

  // Pre-load every unique template so we don't query per row.
  const uniqueNames = new Set();
  const TEMPLATE_EXT_ID_TO_ROLE = {
    'entity-summary-{entity-id}': 'sys_entity_summary',
    'entity-capabilities-{entity-id}': 'sys_entity_capabilities',
    'edge-ctx-{source-id}|{target-id}': 'sys_edge_context',
  };
  for (const item of items) {
    for (const key of [item.model_ext_id, item.role, item.returns]) {
      if (key) uniqueNames.add(key);
    }
    const roleForExtId = item.model_ext_id ? TEMPLATE_EXT_ID_TO_ROLE[item.model_ext_id] : null;
    if (roleForExtId) uniqueNames.add(roleForExtId);
  }
  for (const name of uniqueNames) {
    const template = getTemplateByName(db, name);
    if (template) templatesByName.set(name, template);
  }

  // Load the generic fallback once, used for roles that don't have a dedicated template.
  const genericTemplate = getTemplateByName(db, 'generic');

  const results = [];
  for (const item of items) {
    const resolved = resolvePromptTemplate(db, item, templatesByName, genericTemplate);
    if (!resolved) {
      const lookupKey = item.model_ext_id || item.role || item.returns;
      results.push({ composed_query: null, compose_error: `Prompt template not found: ${lookupKey}` });
      continue;
    }
    const { template, lookupKey } = resolved;

    try {
      const { topic: parsedTopic, focusVariables: parsedFocus, sectionFocus } = buildFocusFromDirectives(item.source_query);
      const variables = {
        ARCHITXT_TOPIC: parsedTopic || '',
        ARCHITXT_GRAPH_FOCUS: '',
        ARCHITXT_TABLE_FOCUS: '',
        ARCHITXT_DIAGRAM_FOCUS: '',
        ARCHITXT_NARRATIVE_FOCUS: '',
        ...parsedFocus,
      };

      const effectiveFocus = computeEffectiveFocus(sectionFocus, variables);
      const nameVariables = buildNameVariables(effectiveFocus, variables);
      const outputDirectives = formatOutputDirectives(effectiveFocus);
      const variablesWithNames = { ...variables, ...nameVariables, ARCHITXT_OUTPUT_DIRECTIVES: outputDirectives, ARCHITXT_EDGE_VOCABULARY: buildEdgeVocabularyFragment(db) };
      const extra = buildConditionalFragments(effectiveFocus);
      const effectiveTemplate = extra.length > 0 ? mergeFragments(template, extra) : template;
      const { prompt } = composePrompt(effectiveTemplate, variablesWithNames);
      const sectionState = computeSectionState(effectiveFocus);
      const instructions = formatSectionInstructions({ ...sectionState, sectionFocus: effectiveFocus });
      const finalPrompt = injectBeforeOutputDirectives(prompt, instructions).trimEnd();
      results.push({ composed_query: finalPrompt });
    } catch (err) {
      logger.warn('Failed to compose mental model prompt in batch', {
        template: lookupKey,
        error: err.message,
      });
      results.push({ composed_query: null, compose_error: err.message });
    }
  }

  return results;
}

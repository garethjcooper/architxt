import { Router } from 'express';
import { db } from '../db/connection.js';
import { createLogger } from '../utils/logger.js';
import { 
  handleGetById, 
  handleDeleteById, 
  validateId,
  validateRequiredString,
  validateEnum,
  handleCrudResult
} from '../utils/route-helpers.js';
import {
  getTag,
  createTag,
  updateTag,
  deleteTag,
  listTags,
  getTagUsageCounts,
  listTaxonomy,
  listScopes,
  createTaxonomyChild,
  createScope
} from '../db/crud/tags.js';

const logger = createLogger('tags-route');
const router = Router();

// DB → API name transform
const toApiTag = (dbRow) => ({
  id: dbRow.tag_id,
  name: dbRow.tag_name,
  generated_by: dbRow.tag_generated_by,
  display_name: dbRow.tag_display_name ?? null,
  description: dbRow.tag_description ?? null,
  kind: dbRow.tag_kind ?? null,
  parent_id: dbRow.tag_parent_id ?? null,
  parent_name: dbRow.parent_name ?? null,
  source_type: dbRow.tag_source_type ?? null,
  usage_count: dbRow.usage_count || 0,
  created_at: dbRow.tag_created_at,
  updated_at: dbRow.tag_updated_at
});

const TAXONOMY_PREFIX = 'ARCHITXT-';
const SCOPE_PREFIX = 'ARCHITXT-SCOPE-';

/** Validate a required string body field and return it, sending 400 on failure. */
function requireBodyString({ req, res, field }) {
  const value = req.body?.[field];
  if (typeof value !== 'string' || value.trim() === '') {
    res.status(400).json({ error: `${field} is required` });
    return null;
  }
  return value.trim();
}

/** Enforce the ARCHITXT- prefix rule for taxonomy tag names at the route layer. */
function validateTaxonomyName({ res, name }) {
  if (!name.startsWith(TAXONOMY_PREFIX)) {
    res.status(400).json({ error: `Taxonomy tag names must start with "${TAXONOMY_PREFIX}"` });
    return false;
  }
  return true;
}

/** Enforce the ARCHITXT-SCOPE- prefix rule for scope names at the route layer. */
function validateScopeName({ res, name }) {
  if (!name.startsWith(SCOPE_PREFIX)) {
    res.status(400).json({ error: `Scope names must start with "${SCOPE_PREFIX}"` });
    return false;
  }
  return true;
}

/**
 * @openapi
 * /tags:
 *   get:
 *     summary: List tags
 *     description: Retrieve all tags with document usage count
 *     tags: [Tags]
 *     responses:
 *       200:
 *         description: List of tags
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Tag'
 *       500:
 *         description: Server error
 */
router.get('/', async (req, res) => {
  const start = Date.now();

  const result = await listTags(db, {
    limit: req.query.limit,
    offset: req.query.offset,
  });

  // Add usage count (documents using each tag) via CRUD
  if (result.success && result.data.length > 0) {
    const tagIds = result.data.map((t) => t.tag_id);
    const countResult = await getTagUsageCounts(db, tagIds);
    if (countResult.success) {
      result.data = result.data.map((tag) => ({
        ...tag,
        usage_count: countResult.data.get(tag.tag_id) || 0,
      }));
    }
  }

  handleCrudResult({
    res,
    result,
    notFoundError: null, // list doesn't 404
    successStatus: 200,
    successData: result.success ? result.data.map(toApiTag) : null,
    logger,
    method: 'GET',
    path: '/tags',
    start
  });
});

/**
 * @openapi
 * /tags/taxonomy:
 *   get:
 *     summary: List taxonomy tree
 *     description: Taxonomy base types with their child tags nested under each
 *     tags: [Tags]
 *     responses:
 *       200:
 *         description: Taxonomy tree
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 allOf:
 *                   - $ref: '#/components/schemas/Tag'
 *                   - type: object
 *                     properties:
 *                       children:
 *                         type: array
 *                         items:
 *                           $ref: '#/components/schemas/Tag'
 */
router.get('/taxonomy', async (req, res) => {
  const start = Date.now();
  const result = await listTaxonomy(db);
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map((b) => ({ ...toApiTag(b), children: b.children.map(toApiTag) })) : null,
    logger,
    method: 'GET',
    path: '/tags/taxonomy',
    start
  });
});

/**
 * @openapi
 * /tags/taxonomy/{parentId}/children:
 *   post:
 *     summary: Create a user-defined taxonomy child
 *     description: Create a new taxonomy tag under a base type. Name must start with ARCHITXT-
 *     tags: [Tags]
 *     parameters:
 *       - in: path
 *         name: parentId
 *         required: true
 *         schema:
 *           type: integer
 *         description: Taxonomy base type tag ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string }
 *               display_name: { type: string }
 *               description: { type: string }
 *     responses:
 *       201: { description: Child created }
 *       400: { description: Validation error (bad name/prefix or parent) }
 *       404: { description: Parent base type not found }
 */
router.post('/taxonomy/:parentId/children', async (req, res) => {
  const start = Date.now();
  const path = `/tags/taxonomy/${req.params.parentId}/children`;
  const idCheck = validateId({ req, res, paramName: 'parentId', logger, path: '/tags/taxonomy', start });
  if (!idCheck.valid) return;
  const name = requireBodyString({ req, res, field: 'name' });
  if (!name) return;
  if (!validateTaxonomyName({ res, name })) return;
  const displayName = typeof req.body?.display_name === 'string' ? req.body.display_name : null;
  const description = typeof req.body?.description === 'string' ? req.body.description : null;
  const sourceType = typeof req.body?.source_type === 'string' ? req.body.source_type : null;
  const result = await createTaxonomyChild(db, idCheck.id, { tag_name: name, tag_display_name: displayName, tag_description: description, tag_source_type: sourceType });
  handleCrudResult({
    res,
    result,
    notFoundError: 'Taxonomy base type not found',
    successStatus: 201,
    successData: { id: result.data },
    logger,
    method: 'POST',
    path,
    start
  });
});

/**
 * @openapi
 * /tags/scopes:
 *   get:
 *     summary: List scopes
 *     description: All scope tags (system + user-defined)
 *     tags: [Tags]
 *     responses:
 *       200:
 *         description: List of scopes
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Tag'
 */
router.get('/scopes', async (req, res) => {
  const start = Date.now();
  const result = await listScopes(db);
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 200,
    successData: result.success ? result.data.map(toApiTag) : null,
    logger,
    method: 'GET',
    path: '/tags/scopes',
    start
  });
});

/**
 * @openapi
 * /tags/scopes:
 *   post:
 *     summary: Create a user-defined scope
 *     description: Create a new scope. Name must start with ARCHITXT-SCOPE-
 *     tags: [Tags]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string }
 *               display_name: { type: string }
 *               description: { type: string }
 *     responses:
 *       201: { description: Scope created }
 *       400: { description: Validation error (bad name/prefix) }
 *       409: { description: Scope name already exists }
 */
router.post('/scopes', async (req, res) => {
  const start = Date.now();
  const path = '/tags/scopes';
  const name = requireBodyString({ req, res, field: 'name' });
  if (!name) return;
  if (!validateScopeName({ res, name })) return;
  const displayName = typeof req.body?.display_name === 'string' ? req.body.display_name : null;
  const description = typeof req.body?.description === 'string' ? req.body.description : null;
  const result = await createScope(db, { tag_name: name, tag_display_name: displayName, tag_description: description });
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 201,
    successData: { id: result.data },
    logger,
    method: 'POST',
    path,
    start
  });
});

/**
 * @openapi
 * /tags/{id}:
 *   get:
 *     summary: Get tag by ID
 *     description: Retrieve a single tag by its integer ID
 *     tags: [Tags]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Tag ID
 *     responses:
 *       200:
 *         description: Tag found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Tag'
 *       400:
 *         description: Invalid tag ID
 *       404:
 *         description: Tag not found
 *       500:
 *         description: Server error
 */
router.get('/:id', handleGetById({
  db,
  crudFn: getTag,
  resourceName: 'tag',
  logger,
  basePath: '/tags',
  transform: toApiTag
}));

/**
 * @openapi
 * /tags:
 *   post:
 *     summary: Create tag
 *     description: Create a new tag with a name
 *     tags: [Tags]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *             properties:
 *               name:
 *                 type: string
 *                 description: Tag name
 *               generated_by:
 *                 type: string
 *                 enum: [user, import]
 *                 default: user
 *     responses:
 *       201:
 *         description: Tag created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: integer
 *       400:
 *         description: Validation error
 *       409:
 *         description: Tag name already exists
 *       500:
 *         description: Server error
 */
router.post('/', async (req, res) => {
  const start = Date.now();
  const path = '/tags';
  
  // Validate fields (responses already sent if invalid)
  const nameCheck = validateRequiredString({ req, res, field: 'name', logger, path, start });
  if (!nameCheck.valid) return;
  
  const sourceCheck = validateEnum({ req, res, field: 'generated_by', allowed: ['user', 'import'], defaultValue: 'user', logger, path, start });
  if (!sourceCheck.valid) return;

  // ARCHITXT-* names are reserved for the taxonomy/scope meta layer.
  if (nameCheck.value.startsWith(TAXONOMY_PREFIX)) {
    res.status(400).json({ error: `Tag names starting with "${TAXONOMY_PREFIX}" are reserved — use /tags/taxonomy or /tags/scopes` });
    return;
  }
  
  // CRUD
  const result = await createTag(db, {
    tag_name: nameCheck.value,
    tag_generated_by: sourceCheck.value
  });
  
  handleCrudResult({
    res,
    result,
    notFoundError: null,
    successStatus: 201,
    successData: { id: result.data },
    logger,
    method: 'POST',
    path,
    start
  });
});

/**
 * @openapi
 * /tags/{id}:
 *   put:
 *     summary: Update tag name
 *     description: Update tag name only
 *     tags: [Tags]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Tag ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *             properties:
 *               name:
 *                 type: string
 *     responses:
 *       200:
 *         description: Tag updated
 *       400:
 *         description: Validation error
 *       404:
 *         description: Tag not found
 *       500:
 *         description: Server error
 */
router.put('/:id', async (req, res) => {
  const start = Date.now();
  const path = `/tags/${req.params.id}`;
  
  // Validate ID
  const idCheck = validateId({ req, res, paramName: 'id', logger, path: '/tags', start });
  if (!idCheck.valid) return;
  
  // Validate field
  const nameCheck = validateRequiredString({ req, res, field: 'name', logger, path, start });
  if (!nameCheck.valid) return;

  // ARCHITXT-* names are reserved for the taxonomy/scope meta layer.
  if (nameCheck.value.startsWith(TAXONOMY_PREFIX)) {
    res.status(400).json({ error: `Tag names starting with "${TAXONOMY_PREFIX}" are reserved — use /tags/taxonomy or /tags/scopes` });
    return;
  }

  // The tag tree parent is fixed at creation time. PUT never re-parents;
  // parent changes are rejected so taxonomy structure stays stable.
  if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'parent_id')) {
    res.status(400).json({ error: 'parent_id cannot be changed after creation' });
    return;
  }

  // Document type (source_type) is likewise fixed at creation time.
  if (Object.prototype.hasOwnProperty.call(req.body ?? {}, 'source_type')) {
    res.status(400).json({ error: 'source_type cannot be changed after creation' });
    return;
  }

  const displayName = typeof req.body?.display_name === 'string' ? req.body.display_name : null;
  const description = typeof req.body?.description === 'string' ? req.body.description : null;

  // CRUD
  const result = await updateTag(db, idCheck.id, { tag_name: nameCheck.value, tag_display_name: displayName, tag_description: description });
  
  handleCrudResult({
    res,
    result,
    notFoundError: 'Tag not found',
    successStatus: 200,
    successData: { success: true },
    logger,
    method: 'PUT',
    path,
    start
  });
});

/**
 * @openapi
 * /tags/{id}:
 *   delete:
 *     summary: Delete tag
 *     description: Delete a tag by ID
 *     tags: [Tags]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Tag ID
 *     responses:
 *       204:
 *         description: Deleted successfully
 *       400:
 *         description: Invalid tag ID
 *       404:
 *         description: Tag not found
 *       500:
 *         description: Server error
 */
router.delete('/:id', handleDeleteById({
  db,
  crudFn: deleteTag,
  resourceName: 'tag',
  logger,
  basePath: '/tags'
}));

export default router;

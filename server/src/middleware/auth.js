import { timingSafeEqual } from 'crypto';
import { config } from '../config.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('auth');

/**
 * Optional bearer-token gate for /api/v1/* and /mcp*.
 *
 * When ARCHITXT_API_KEY is unset (localhost dev default) all requests pass.
 * When set, requests must carry `Authorization: Bearer <key>`; comparison is
 * constant-time. Kept deliberately small: a future multi-user keys table slots
 * in behind this same middleware without touching route handlers.
 */
export const authMiddleware = (req, res, next) => {
  const expected = config.server.apiKey;
  if (!expected) return next();
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length === b.length && a.length > 0 && timingSafeEqual(a, b)) return next();
  logger.info('auth rejected', { path: req.path, method: req.method });
  return res.status(401).json({ success: false, error: 'unauthorized', code: 'AUTH_REQUIRED' });
};

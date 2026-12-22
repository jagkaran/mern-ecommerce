"use strict";

/**
 * Parse and clamp pagination query parameters.
 *
 * @param {import('express').Request} req - HTTP request carrying ?page and ?limit
 * @param {object} [opts]
 * @param {number} [opts.defaultLimit=10] - fallback when ?limit is absent/invalid
 * @param {number} [opts.maxLimit=100] - hard cap on ?limit
 * @returns {{ page: number, limit: number, skip: number }}
 *   page is >= 1, limit is clamped to [1, maxLimit], skip = (page - 1) * limit
 */
function parsePagination(req, { defaultLimit = 10, maxLimit = 100 } = {}) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number(req.query.limit) || defaultLimit));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

module.exports = { parsePagination };

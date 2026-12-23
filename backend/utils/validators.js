/**
 * Shared validation utilities for backend routes.
 * Centralizes common validation patterns to reduce duplication across controllers.
 *
 * Usage:
 *   const { isValidObjectId, validateObjectId, sanitizeString, parsePagination } = require('../utils/validators');
 *
 *   // In route handlers:
 *   const error = validateObjectId(req.params.id, 'Product');
 *   if (error) return next(error);
 */

const ObjectId = require("mongoose").Types.ObjectId;
const ErrorHandler = require("./errorHandler");

/**
 * Validate MongoDB ObjectId format.
 * @param {string} id
 * @returns {boolean}
 */
function isValidObjectId(id) {
  return ObjectId.isValid(id) && String(id).match(/^[0-9a-fA-F]{24}$/);
}

/**
 * Validate ObjectId and return ErrorHandler if invalid.
 * @param {string} id
 * @param {string} fieldName - for error message
 * @returns {ErrorHandler|null}
 */
function validateObjectId(id, fieldName = "ID") {
  if (!id || !isValidObjectId(id)) {
    return new ErrorHandler(`${fieldName} is not a valid MongoDB ObjectId`, 400);
  }
  return null;
}

/**
 * Sanitize string input (trim, lowercase for certain fields).
 * @param {string} value
 * @param {object} options
 * @returns {string|null}
 */
function sanitizeString(value, { lowercase = false, trim = true } = {}) {
  if (value === null || value === undefined) return null;
  let result = String(value);
  if (trim) result = result.trim();
  if (lowercase) result = result.toLowerCase();
  return result;
}

/**
 * Validate pagination query parameters.
 * @param {object} query
 * @param {object} options
 * @returns {object} { page, limit, skip }
 */
function parsePagination(query, { defaultPage = 1, defaultLimit = 20, maxLimit = 100 } = {}) {
  const page = Math.max(1, Number(query.page) || defaultPage);
  const limit = Math.min(maxLimit, Number(query.limit) || defaultLimit);
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

module.exports = {
  isValidObjectId,
  validateObjectId,
  sanitizeString,
  parsePagination,
};

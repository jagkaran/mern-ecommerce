/**
 * Cache Middleware
 * Provides in-memory caching for frequently accessed data
 *
 * DESIGN:
 * - `cache(name, ttl)` or `cache(ttl)` — optional name prefixes the cache key
 *   so related routes share a namespace; without a name the raw URL is the key.
 * - Only 2xx responses are cached (never cache errors/redirects).
 * - maxKeys caps total entries; when exceeded the oldest entries are evicted
 *   (NodeCache has no native LRU, so we evict by insertion order approximation
 *   via keys() — sufficient for the small, read-heavy product/coupon sets).
 * - Coupon cache is intentionally NOT applied here (see B1): coupon routes
 *   bypass caching so eligibility is always evaluated fresh against current
 *   cart state.
 */

const NodeCache = require("node-cache");

// Create cache instance with 10 minute default TTL
const cache = new NodeCache({
  stdTTL: 600, // 10 minutes
  checkperiod: 120, // Check for expired items every 2 minutes
  useClones: false, // Don't clone objects for better performance
});

/** Max entries before eviction kicks in (keeps memory bounded). */
const MAX_KEYS = 500;

/** Insertion-order approximation: keys added first are evicted first. */
const evictOldest = () => {
  const keys = cache.keys();
  if (keys.length === 0) return;
  // Evict the oldest 10% (rounded up, at least 1) to make room.
  const count = Math.max(1, Math.ceil(keys.length * 0.1));
  keys.slice(0, count).forEach((k) => cache.del(k));
};

/**
 * Cache middleware factory.
 *
 * @param {string|number} nameOrDuration - Cache key namespace (string) OR
 *   TTL in seconds when called as `cache(ttl)`.
 * @param {number} [ttl] - TTL in seconds (default 600). Required when a
 *   `name` is given; ignored when called as `cache(ttl)`.
 * @returns {Function} Express middleware
 */
exports.cache = (nameOrDuration, ttl = 600) => {
  let name, duration;
  if (typeof nameOrDuration === "number") {
    duration = nameOrDuration;
    name = null;
  } else {
    name = String(nameOrDuration);
    duration = Number(ttl) || 600;
  }

  return (req, res, next) => {
    // Only cache GET requests
    if (req.method !== "GET") {
      return next();
    }

    // Dev cache-bust: presence of ?v=<anything> flushes every cached entry
    // whose URL path matches this request, then re-runs the handler. No-op in
    // production traffic — only triggers when the caller adds the param.
    if (req.query.v) {
      const pathKey = req.originalUrl.split("?")[0];
      cache.keys().forEach((key) => {
        if (key.includes(pathKey)) cache.del(key);
      });
      return next();
    }

    // Generate cache key from (optional) name + URL and query params
    const key = name ? `cache:${name}:${req.originalUrl}` : `cache:${req.originalUrl}`;

    // Check if data is cached
    const cachedData = cache.get(key);
    if (cachedData) {
      return res.json(cachedData);
    }

    // Store original json method
    const originalJson = res.json.bind(res);

    // Override json method to cache response (2xx only)
    res.json = (body) => {
      // Send response first
      const result = originalJson(body);

      // Only cache successful responses, never errors/redirects
      if (res.statusCode >= 200 && res.statusCode < 300) {
        // Enforce maxKeys — evict oldest before adding
        if (cache.keys().length >= MAX_KEYS) {
          evictOldest();
        }
        cache.set(key, body, duration);
      }

      return result;
    };

    next();
  };
};

/**
 * Cache invalidation middleware
 * @param {string} pattern - Cache key pattern to invalidate
 * @returns {Function} Express middleware
 */
exports.invalidateCache = (pattern) => {
  return (req, res, next) => {
    // Invalidate cache after successful POST/PUT/DELETE
    const originalJson = res.json.bind(res);

    res.json = (body) => {
      // Invalidate cache keys matching pattern
      const keys = cache.keys();
      keys.forEach((key) => {
        if (key.includes(pattern)) {
          cache.del(key);
        }
      });

      return originalJson(body);
    };

    next();
  };
};

/**
 * Invalidate specific cache key
 * @param {string} key - Cache key to invalidate
 */
exports.invalidateKey = (key) => {
  cache.del(key);
};

/**
 * Invalidate all cache keys matching a pattern
 * @param {string} pattern - Pattern to match
 */
exports.invalidatePattern = (pattern) => {
  return (req, res, next) => {
    // Invalidate cache keys matching pattern
    const keys = cache.keys();
    keys.forEach((key) => {
      if (key.includes(pattern)) {
        cache.del(key);
      }
    });

    next();
  };
};

/**
 * Clear all cache
 */
exports.clearAll = () => {
  cache.flushAll();
};

/**
 * Get cache statistics
 * @returns {Object} Cache statistics
 */
exports.getStats = () => {
  return {
    keys: cache.keys().length,
    stats: cache.getStats(),
  };
};

/**
 * Get cached value
 * @param {string} key - Cache key
 * @returns {*} Cached value or undefined
 */
exports.get = (key) => {
  return cache.get(key);
};

/**
 * Set cached value
 * @param {string} key - Cache key
 * @param {*} value - Value to cache
 * @param {number} ttl - Time to live in seconds
 */
exports.set = (key, value, ttl) => {
  cache.set(key, value, ttl);
};

/**
 * Delete cached value
 * @param {string} key - Cache key
 */
exports.del = (key) => {
  cache.del(key);
};

module.exports = {
  cache: exports.cache,
  invalidateCache: exports.invalidateCache,
  invalidateKey: exports.invalidateKey,
  invalidatePattern: exports.invalidatePattern,
  clearAll: exports.clearAll,
  getStats: exports.getStats,
  get: exports.get,
  set: exports.set,
  del: exports.del,
};

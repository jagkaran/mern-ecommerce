"use strict";
const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = require("express-rate-limit");

/**
 * Creates a Redis store if REDIS_URL is configured, otherwise returns undefined
 * (express-rate-limit will use its default in-memory store).
 * This allows graceful degradation without Redis.
 *
 * @returns {import('express-rate-limit').Store | undefined}
 */
function getRedisStore(prefix = "rl:") {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) return undefined;

  try {
    const Redis = require("ioredis");
    const RedisStore = require("rate-limit-redis");
    const client = new Redis(redisUrl, {
      enableReadyCheck: true,
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 50, 2000),
    });
    client.on("error", (err) => {
      // Log but don't crash - fallback to memory
      console.warn("[rateLimiter] Redis connection error:", err.message);
    });
    // Per-limiter prefix so the auth, product and user limiters never
    // collide in the same Redis DB.
    return new RedisStore({
      sendCommand: (...args) => client.call(...args),
      prefix,
    });
  } catch (err) {
    console.warn("[rateLimiter] Redis unavailable, using memory store:", err.message);
    return undefined;
  }
}

const store = getRedisStore();

/**
 * Factory that creates a per-authenticated-user rate limiter.
 * Uses req.user._id as the key when the user is resolved (i.e. after
 * isAuthenticatedUser middleware), falling back to req.ip for unauthenticated
 * requests so the limiter is still effective before login. ipKeyGenerator
 * normalises IPv6 so ipv4-mapped addresses can't bypass per-IP quotas.
 *
 * @param {number} limit     - Maximum number of requests allowed per window.
 * @param {number} windowMin - Window duration in minutes.
 * @param {string} prefix    - Redis key prefix for this limiter, so multiple
 *                             limiters sharing one Redis DB don't collide.
 * @returns {import('express').RequestHandler} Express middleware
 */
const createUserLimiter = (limit = 60, windowMin = 15, prefix = "rl:user:") =>
  rateLimit({
    windowMs: windowMin * 60 * 1000,
    limit,
    keyGenerator: (req) => req.user?._id?.toString() ?? ipKeyGenerator(req.ip),
    message: { success: false, message: "Too many requests. Please slow down." },
    standardHeaders: true,
    legacyHeaders: false,
    store,
    prefix,
    // If the store (Redis) errors, don't block requests — fail open.
    passOnStoreError: true,
  });

/**
 * Default per-user limiter: 60 mutation requests per 15 minutes.
 * Apply after isAuthenticatedUser so req.user is populated.
 *
 * @type {import('express').RequestHandler}
 */
const userRateLimiter = createUserLimiter(60, 15, "rl:user:");

/**
 * Stricter limiter for sensitive account operations (password change, profile update).
 * 10 requests per 15 minutes per user.
 *
 * @type {import('express').RequestHandler}
 */
const sensitiveUserLimiter = createUserLimiter(10, 15, "rl:sensitive:");

module.exports = { userRateLimiter, sensitiveUserLimiter, createUserLimiter };

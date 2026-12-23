const express = require("express");
const cookieParser = require("cookie-parser");
const app = express();
const fileUpload = require("express-fileupload");
const errorMiddleware = require("./middleware/error");
const path = require("path");

// Security middleware
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const mongoSanitize = require("./middleware/mongoSanitize"); // ponytail: local in-place replacement for express-mongo-sanitize@2.2.0, which reassigns req.query (illegal in Express 5)
const { xss } = require("express-xss-sanitizer");
const compression = require("compression");

// Per-user rate limiters (applied after isAuthenticatedUser resolves req.user)
const { userRateLimiter, sensitiveUserLimiter } = require("./middleware/rateLimiter");

// Redis store for distributed rate limiting (optional - falls back to memory)
// One Redis client, one prefixed store per limiter so the auth / product /
// global limiters never collide in the same Redis DB.
let rateLimitStoreFactory;
try {
  const Redis = require("ioredis");
  const RedisStore = require("rate-limit-redis");
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) {
    const client = new Redis(redisUrl, {
      enableReadyCheck: true,
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 50, 2000),
    });
    client.on("error", (err) => console.warn("[rateLimit] Redis error:", err.message));
    rateLimitStoreFactory = (prefix) =>
      new RedisStore({
        sendCommand: (...args) => client.call(...args),
        prefix,
      });
    console.info("[rateLimit] Redis store enabled for distributed rate limiting");
  } else {
    console.info("[rateLimit] REDIS_URL not set — using in-memory store (single instance only)");
  }
} catch (_err) {
  console.warn("[rateLimit] Redis unavailable, falling back to in-memory store");
}

// NOTE: dotenv is intentionally NOT loaded here.
// server.js loads it first (via __dirname) before requiring this module,
// so all env vars are already in process.env by the time this file runs.

// Trust the first proxy in front of the app (nginx, Render, Railway, etc.).
app.set("trust proxy", 1);

// Restore qs-based query parsing. Express 5 ships with the "simple" parser
// (Node's querystring) which can't decode bracket notation, so
// ?price[gte]=0 arrives as a flat key "price[gte]" and ApiFeatures can't
// see the nested {price:{gte:"0"}} shape. The "simple" parser change was
// part of Express 5's prototype-pollution hardening; qs is safe here
// because the parsed object flows straight into a Mongo filter spread
// ({...req.query}) and never into Object.assign or similar sinks.
// ponytail: switch to a hand-rolled parser if qs CVE concerns resurface.
app.set("query parser", "extended");

// HTTP security headers
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://js.stripe.com"],
        frameSrc: ["'self'", "https://js.stripe.com"],
        connectSrc: ["'self'", "https://api.stripe.com"],
        imgSrc: ["'self'", "data:", "https://res.cloudinary.com"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        styleSrcElem: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      },
    },
    strictTransportSecurity: {
      maxAge: 31_536_000,
      includeSubDomains: true,
    },
  })
);

// CORS
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE"],
  })
);

// Gzip compression
app.use(compression());

// Request ID + structured access log (echoes X-Request-Id back, stamps
// req.id for handlers + error middleware). Before rate limiters + body
// parsers so 413/429 still get a logged reqId.
const requestLogger = require("./middleware/requestLogger");
app.use(requestLogger);

// ─── IP-based rate limiters (before body parsing) ────────────────────────────

// Tight limit on auth endpoints — bypassed in E2E only outside production.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.E2E_BYPASS_LIMITS ? 1_000_000 : 20,
  message: { success: false, message: "Too many requests, please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  store: rateLimitStoreFactory ? rateLimitStoreFactory("rl:auth:") : undefined,
  // Fail open: if Redis errors, don't block login/register/forgot requests.
  passOnStoreError: true,
  // Guard: E2E bypass is never active in production, even if the env var
  // is accidentally set (e.g. copied from a CI .env into a live deployment).
  skip: (_req, _res) =>
    process.env.NODE_ENV?.toLowerCase() !== "production" && !!process.env.E2E_BYPASS_LIMITS,
});
app.use("/api/v1/login", authLimiter);
app.use("/api/v1/register", authLimiter);
app.use("/api/v1/password/forgot", authLimiter);

// General limit on product listing endpoints — bypassed entirely in E2E
// (Playwright hits these endpoints dozens of times per spec).
const productLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // Allow a generous ceiling even in dev; tests get effectively unlimited.
  limit: process.env.E2E_BYPASS_LIMITS ? 1_000_000 : 100,
  message: { success: false, message: "Too many requests, please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  store: rateLimitStoreFactory ? rateLimitStoreFactory("rl:auth:") : undefined,
  // Fail open: if Redis errors, don't block login/register/forgot requests.
  passOnStoreError: true,
  skip: (_req, _res) =>
    process.env.NODE_ENV?.toLowerCase() !== "production" && !!process.env.E2E_BYPASS_LIMITS,
});
app.use("/api/v1/products", productLimiter);
app.use("/api/v1/product/:id", productLimiter);
app.use("/api/v1/products/categories", productLimiter);

// Floor limit for every other /api/v1 route. The two limiters above stay as
// the tight limits on the endpoints that need them; this one only exists so
// that no route is completely unlimited (CodeQL js/missing-rate-limiting, 46
// handlers). Deliberately generous — it should never trip for a real user,
// only for a flood. Stripe's webhook is excluded because Stripe retries on
// failure and a 429 there would silently lose payment confirmations.
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.E2E_BYPASS_LIMITS ? 1_000_000 : 300,
  message: { success: false, message: "Too many requests, please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  store: rateLimitStoreFactory ? rateLimitStoreFactory("rl:auth:") : undefined,
  // Fail open: if Redis errors, don't block login/register/forgot requests.
  passOnStoreError: true,
  skip: (req) =>
    (process.env.NODE_ENV?.toLowerCase() !== "production" && !!process.env.E2E_BYPASS_LIMITS) ||
    req.path === "/payment/webhook",
});
app.use("/api/v1", globalLimiter);

// ─── Per-user rate limiters (keyed on req.user._id after auth resolves) ───────
// These paths are registered BEFORE body parsers so limits engage early,
// but the actual user resolution happens inside isAuthenticatedUser which
// runs per-route — the keyGenerator falls back to IP until user is known.
app.use("/api/v1/review", userRateLimiter);
app.use("/api/v1/order/new", userRateLimiter);
app.use("/api/v1/payment/process", userRateLimiter);
app.use("/api/v1/admin/", userRateLimiter);
app.use("/api/v1/password/update", sensitiveUserLimiter);
app.use("/api/v1/me/update", sensitiveUserLimiter);
// /order/claim mints a User and a JWT — same blast radius as
// /password/update. Throttle it the same way to keep brute-force attacks
// expensive. Keyed by IP because the requester is anonymous here.
app.use("/api/v1/order/claim", sensitiveUserLimiter);

// ─── Body parsers ─────────────────────────────────────────────────────────────

// Stripe webhook REQUIRES the raw request body for HMAC-SHA256 signature
// verification. express.json() below rewrites req.body to a parsed object,
// which changes the bytes Stripe signs -> signature check always fails.
// Mount the raw parser at app-level for the webhook path so it short-circuits
// express.json() before the global JSON body parser runs.
app.use("/api/v1/payment/webhook", express.raw({ type: "application/json" }));

// Per-route body size overrides for image-upload endpoints.
const uploadJsonParser = express.json({ limit: "10mb" });
const uploadUrlencodedParser = express.urlencoded({ limit: "10mb", extended: true });

app.use("/api/v1/register", uploadJsonParser, uploadUrlencodedParser);
app.use("/api/v1/me/update", uploadJsonParser, uploadUrlencodedParser);
app.use("/api/v1/admin/product/new", uploadJsonParser, uploadUrlencodedParser);
app.use("/api/v1/admin/product/:id", uploadJsonParser, uploadUrlencodedParser);

// Global limit for all other routes
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ limit: "1mb", extended: true }));
app.use(cookieParser());

// Cap multipart file uploads at 5 MB.
app.use(
  fileUpload({
    limits: { fileSize: 5 * 1024 * 1024 },
    abortOnLimit: true,
    responseOnLimit: JSON.stringify({
      success: false,
      message: "File too large. Maximum size is 5 MB.",
    }),
  })
);

// Data sanitisation
app.use(mongoSanitize);
app.use(xss()); // express-xss-sanitizer

// ─── CSRF protection (double-submit cookie, webhook excluded) ─────────────────
// Must come AFTER cookieParser (needs req.cookies) and BEFORE route mounts.
// GET /api/v1/csrf-token lets the React app hydrate the token on mount.
// All subsequent POST/PUT/DELETE requests must include X-CSRF-Token header.
//
// Enabled in every environment except 'test'. Supertest does not maintain
// cookies between requests the way a browser does, so CSRF would block all
// mutation tests. CSRF is a browser-specific attack vector and does not
// apply to server-to-server test runners. Staging/preview deployments are
// now protected (previously only production was).
const currentEnv = process.env.NODE_ENV?.toLowerCase();
if (currentEnv !== "test") {
  const { csrfProtection, generateCsrfToken } = require("./middleware/csrf");
  app.get("/api/v1/csrf-token", generateCsrfToken);
  app.use(csrfProtection);
}

// ─── Request logging ──────────────────────────────────────────────────────────
// Structured timing + method + IP logging via Winston. Redacts sensitive body
// fields. Covers every request before it hits any route.
const bodyLogger = require("./middleware/logger");
app.use(bodyLogger);

// ─── API Routes ───────────────────────────────────────────────────────────────
const product = require("./routes/productRoute");
const user = require("./routes/userRoute");
const order = require("./routes/orderRoute");
const payment = require("./routes/paymentRoute");
const health = require("./routes/healthRoute");
const currency = require("./routes/currencyRoute");
const geo = require("./routes/geoRoute");
const { publicRouter: couponPublic, adminRouter: couponAdmin } = require("./routes/couponRoute");

app.use("/api/v1/", health);
app.use("/api/v1/", product);
app.use("/api/v1/", user);
app.use("/api/v1/", order);
app.use("/api/v1/", payment);
app.use("/api/v1/currency", currency);
app.use("/api/v1/geo", geo);
app.use("/api/v1/coupon", couponPublic);
app.use("/api/v1/", couponAdmin);

// API 404 catch-all — any /api route that didn't match above
app.use("/api", (_req, res) => {
  res.status(404).json({ success: false, message: "Not found" });
});

// Serve React build + SPA fallback — PRODUCTION ONLY.
if (process.env.NODE_ENV?.toLowerCase() === "production") {
  // Hashed assets (index-DQ0UQA25.js) are immutable: cache for a year.
  // index.html must never be cached so new deploys reach clients immediately.
  app.use(
    express.static(path.join(__dirname, "../frontend/build"), {
      setHeaders: (res, filePath) => {
        const file = filePath.split(/[/\\]/).pop();
        if (file === "index.html") {
          res.setHeader("Cache-Control", "no-cache");
        } else if (/\.[a-f0-9]{8,}\./.test(file)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    })
  );

  // Express 5 uses path-to-regexp@8 which requires NAMED wildcards.
  // Bare "*" now throws TypeError: Missing parameter name at index 1: *.
  // The new {*splat} syntax captures the whole tail as `req.params.splat`.
  app.get("/{*splat}", (req, res) => {
    res.sendFile(path.resolve(__dirname, "../frontend/build/index.html"));
  });
}

// Error middleware — MUST be last
app.use(errorMiddleware);

module.exports = app;

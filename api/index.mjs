// src/server/vercelHandler.ts
import "dotenv/config";

// src/server/config/env.ts
import crypto2 from "node:crypto";

// src/server/middleware/errorHandler.ts
import { ZodError } from "zod";

// src/server/middleware/requestLogger.ts
import crypto from "node:crypto";
var SENSITIVE_KEY_PATTERN = /^(password|passwordhash|password_hash|token|session|secret|code|code_verifier|codeverifier|authorization|cookie|set-cookie|flw_secret_key|paystack_secret_key|google_client_secret|database_url|direct_database_url|apikey|api_key)$/i;
function sanitizeLogValue(value, depth = 0) {
  if (depth > 4) return "[TRUNCATED]";
  if (value === null || value === void 0) return value;
  if (typeof value === "string") {
    if (/^Bearer\s+/i.test(value)) return "Bearer [REDACTED]";
    if (value.length > 500) return `${value.slice(0, 200)}...[REDACTED_LEN_${value.length}]`;
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeLogValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}
function emitStructuredLog(level, event, fields) {
  const entry = {
    level,
    event,
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    environment: getAppEnvironment(),
    ...sanitizeLogValue(fields) || {}
  };
  const serialized = JSON.stringify(entry);
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else if (process.env.NODE_ENV !== "test" || process.env.NITOSI_LOG_IN_TEST === "true") {
    console.log(serialized);
  }
}
function deriveErrorCategory(statusCode, code) {
  if (statusCode < 400) return void 0;
  if (code) return code;
  if (statusCode === 401 || statusCode === 403) return "AUTH_OR_ACCESS_DENIED";
  if (statusCode === 404) return "NOT_FOUND";
  if (statusCode === 409) return "CONFLICT";
  if (statusCode === 429) return "RATE_LIMITED";
  if (statusCode >= 500) return "SERVER_ERROR";
  return "CLIENT_ERROR";
}
function getRequestId(req) {
  if (req?.requestId) return req.requestId;
  const headerVal = req?.headers["x-request-id"];
  if (typeof headerVal === "string" && /^[a-zA-Z0-9._-]{8,64}$/.test(headerVal.trim())) {
    return headerVal.trim();
  }
  return crypto.randomUUID();
}
function requestLogger(req, res, next) {
  const startNs = process.hrtime.bigint();
  const requestId = getRequestId(req);
  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const statusCode = res.statusCode;
    const routePath = req.route?.path ? `${req.baseUrl || ""}${req.route.path}` : req.path;
    const errorCode = res.locals?.errorCode;
    const errorCategory = deriveErrorCategory(statusCode, errorCode);
    const level = statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";
    emitStructuredLog(level, "http_request", {
      requestId,
      method: req.method,
      route: routePath,
      statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      errorCategory,
      userId: req.authUser?.id,
      sessionId: req.authSessionId,
      correlationId: req.headers["x-correlation-id"] || requestId
    });
  });
  next();
}

// src/server/middleware/errorHandler.ts
var AppError = class extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
};
var UnauthorizedError = class extends AppError {
  constructor(message = "Authentication required.") {
    super(401, "UNAUTHORIZED", message);
  }
};
var ForbiddenError = class extends AppError {
  constructor(message = "Forbidden.") {
    super(403, "FORBIDDEN", message);
  }
};
var NotFoundError = class extends AppError {
  constructor(message = "Resource not found.") {
    super(404, "NOT_FOUND", message);
  }
};
var ConflictError = class extends AppError {
  constructor(message = "Action violates current workflow state.") {
    super(409, "CONFLICT", message);
  }
};
var ServiceUnavailableError = class extends AppError {
  constructor(code = "SERVICE_UNAVAILABLE", message = "Service temporarily unavailable. Please try again.") {
    super(503, code, message);
  }
};
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
function isDatabaseConnectivityError(err) {
  if (!err || typeof err !== "object") return false;
  const e = err;
  const pgConnectivityCodes = /* @__PURE__ */ new Set([
    "ECONNREFUSED",
    "ENOTFOUND",
    "ETIMEDOUT",
    "ECONNRESET",
    "EHOSTUNREACH",
    "08000",
    "08001",
    "08003",
    "08004",
    "08006",
    "57P01",
    "57P02",
    "57P03",
    "53300"
  ]);
  if (e.code && pgConnectivityCodes.has(e.code)) return true;
  const msg = String(e.message || "").toLowerCase();
  return msg.includes("connection terminated") || msg.includes("timeout exceeded when trying to connect") || msg.includes("connect econnrefused") || msg.includes("the database system is starting up");
}
function logObservedError(context, err, requestId) {
  emitStructuredLog("error", "observed_error", {
    requestId,
    context,
    errorCategory: err instanceof AppError ? err.code : "UNHANDLED_ERROR",
    message: err instanceof Error ? err.message : String(err),
    stack: process.env.NODE_ENV !== "production" && err instanceof Error ? err.stack : void 0
  });
}
function errorHandler(err, req, res, _next) {
  const requestId = getRequestId(req);
  if (err instanceof ZodError) {
    res.locals.errorCode = "VALIDATION_ERROR";
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: err.issues[0]?.message || "Invalid request input.",
        requestId,
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message }))
      }
    });
    return;
  }
  if (err instanceof AppError) {
    res.locals.errorCode = err.code;
    if (err.statusCode >= 500) {
      logObservedError(`${req.method} ${req.path}`, err, requestId);
    }
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        requestId
      }
    });
    return;
  }
  if (isDatabaseConnectivityError(err)) {
    res.locals.errorCode = "DATABASE_UNAVAILABLE";
    logObservedError(`${req.method} ${req.path}`, err, requestId);
    res.status(503).json({
      error: {
        code: "DATABASE_UNAVAILABLE",
        message: "Temporary database connectivity issue. Please try again shortly.",
        requestId
      }
    });
    return;
  }
  if (err && typeof err === "object" && err.code === "23505") {
    res.locals.errorCode = "CONFLICT";
    res.status(409).json({
      error: {
        code: "CONFLICT",
        message: "A record with this identifier or email already exists.",
        requestId
      }
    });
    return;
  }
  res.locals.errorCode = "INTERNAL_ERROR";
  logObservedError(`${req.method} ${req.path}`, err, requestId);
  res.status(500).json({
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred while processing your request.",
      requestId
    }
  });
}

// src/server/config/env.ts
var DEV_TEST_FALLBACK_SESSION_SECRET = crypto2.createHash("sha256").update("nitosi-local-dev-and-test-session-secret-v1").digest("hex");
var KNOWN_PLACEHOLDERS = /* @__PURE__ */ new Set([
  "my_session_secret",
  "changeme",
  "secret",
  "replace_me",
  "replace-with-session-secret",
  "dev-secret",
  "test-secret",
  "my_gemini_api_key",
  "my_app_url"
]);
var EnvConfigurationError = class extends AppError {
  constructor(message, keys = []) {
    super(500, "SERVER_CONFIGURATION_ERROR", message);
    this.missingOrInvalidKeys = keys;
  }
};
function getAppEnvironment() {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return "test";
  }
  const vercelEnv = process.env.VERCEL_ENV?.trim().toLowerCase();
  if (vercelEnv === "production") {
    return "production";
  }
  if (vercelEnv === "preview") {
    return "preview";
  }
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    return "production";
  }
  return "development";
}
function isProductionLikeRuntime() {
  const env = getAppEnvironment();
  return env === "production" || env === "preview";
}
function isPlaceholder(value) {
  return KNOWN_PLACEHOLDERS.has(value.trim().toLowerCase());
}
function sanitizeEnvScalar(raw) {
  let value = (raw ?? "").trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2 || value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    value = value.slice(1, -1).trim();
  }
  return value;
}
function sanitizePostgresUrlInput(rawUrl) {
  let value = sanitizeEnvScalar(rawUrl);
  const keyPrefixMatch = value.match(/^[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.+)$/);
  if (keyPrefixMatch) {
    value = sanitizeEnvScalar(keyPrefixMatch[1]);
  }
  return value;
}
function sanitizeGatewaySecret(rawSecret) {
  const normalized = (rawSecret ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\u00A0/g, " ");
  let value = sanitizeEnvScalar(normalized);
  value = value.replace(/^export\s+/i, "").trim();
  const envAssignMatch = value.match(/^[A-Z][A-Z0-9_]{2,}\s*=\s*(.+)$/);
  if (envAssignMatch) {
    value = sanitizeEnvScalar(envAssignMatch[1]);
  }
  value = value.replace(/^Bearer\s+/i, "").trim();
  value = value.replace(/^(?:\\r|\\n)+|(?:\\r|\\n)+$/g, "").trim();
  value = sanitizeEnvScalar(value);
  return value;
}
function classifyKeyPrefix(provider, value) {
  if (!value) return "none";
  if (/^sk_live_/i.test(value)) return "sk_live_***";
  if (/^sk_test_/i.test(value)) return "sk_test_***";
  if (/^pk_live_/i.test(value)) return "pk_live_***";
  if (/^pk_test_/i.test(value)) return "pk_test_***";
  if (/^FLWSECK_TEST/i.test(value)) return "FLWSECK_TEST***";
  if (/^FLWSECK-/i.test(value)) return "FLWSECK-***";
  if (/^FLWPUBK/i.test(value)) return "FLWPUBK***";
  return `${provider.toLowerCase()}_unrecognized(len=${value.length})`;
}
function inspectGatewayCredential(provider, rawOverride) {
  const raw = rawOverride !== void 0 ? rawOverride : provider === "PAYSTACK" ? process.env.PAYSTACK_SECRET_KEY : process.env.FLW_SECRET_KEY;
  const clean = sanitizeGatewaySecret(raw);
  if (!clean) {
    return {
      provider,
      configured: false,
      validFormat: false,
      issue: "MISSING",
      prefixClassification: "none",
      keyLength: 0,
      key: null
    };
  }
  const prefixClassification = classifyKeyPrefix(provider, clean);
  const keyLength = clean.length;
  if (isPlaceholder(clean)) {
    return {
      provider,
      configured: true,
      validFormat: false,
      issue: "PLACEHOLDER",
      prefixClassification,
      keyLength,
      key: null
    };
  }
  if (/\s/.test(clean)) {
    return {
      provider,
      configured: true,
      validFormat: false,
      issue: "CONTAINS_WHITESPACE",
      prefixClassification,
      keyLength,
      key: null
    };
  }
  if (provider === "PAYSTACK" && /^pk_(live|test)_/i.test(clean) || provider === "FLUTTERWAVE" && /^FLWPUBK/i.test(clean)) {
    return {
      provider,
      configured: true,
      validFormat: false,
      issue: "PUBLIC_KEY_USED",
      prefixClassification,
      keyLength,
      key: null
    };
  }
  if (provider === "PAYSTACK" && /^FLW(SECK|PUBK)/i.test(clean) || provider === "FLUTTERWAVE" && /^(sk|pk)_(live|test)_/i.test(clean)) {
    return {
      provider,
      configured: true,
      validFormat: false,
      issue: "WRONG_PROVIDER_KEY",
      prefixClassification,
      keyLength,
      key: null
    };
  }
  if (provider === "PAYSTACK" && !/^sk_(live|test)_/i.test(clean) || provider === "FLUTTERWAVE" && !/^FLWSECK/i.test(clean)) {
    return {
      provider,
      configured: true,
      validFormat: false,
      issue: "INVALID_PREFIX",
      prefixClassification,
      keyLength,
      key: null
    };
  }
  return {
    provider,
    configured: true,
    validFormat: true,
    issue: "OK",
    prefixClassification,
    keyLength,
    key: clean
  };
}
function validateSessionSecretValue(secret, strict) {
  const trimmed = sanitizeEnvScalar(secret);
  if (!trimmed) {
    if (strict) {
      throw new EnvConfigurationError(
        "Missing SESSION_SECRET environment variable. Generate a strong secret (e.g. `openssl rand -hex 32`) and set it in Vercel before starting the application.",
        ["SESSION_SECRET"]
      );
    }
    return null;
  }
  if (isPlaceholder(trimmed)) {
    throw new EnvConfigurationError(
      "Invalid SESSION_SECRET configuration: placeholder values are not permitted.",
      ["SESSION_SECRET"]
    );
  }
  if (strict && trimmed.length < 32) {
    throw new EnvConfigurationError(
      "Invalid SESSION_SECRET configuration: must be at least 32 characters long in production/preview environments.",
      ["SESSION_SECRET"]
    );
  }
  return trimmed;
}
function getRequiredSessionSecret() {
  const strict = isProductionLikeRuntime();
  const configured = validateSessionSecretValue(process.env.SESSION_SECRET, strict);
  if (configured) {
    return configured;
  }
  return DEV_TEST_FALLBACK_SESSION_SECRET;
}
function isLocalhostPostgresUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}
function validatePostgresUrl(rawUrl, varName) {
  const trimmed = sanitizePostgresUrlInput(rawUrl);
  if (!trimmed) {
    throw new EnvConfigurationError(
      `Missing ${varName} environment variable. Provide a Supabase PostgreSQL connection string (postgresql://...).`,
      [varName]
    );
  }
  if (/sqlite|\.sqlite|file:/i.test(trimmed)) {
    throw new EnvConfigurationError(
      `Invalid ${varName} configuration: SQLite connection strings are not permitted in PostgreSQL runtime.`,
      [varName]
    );
  }
  if (!/^postgres(ql)?:\/\//i.test(trimmed)) {
    throw new EnvConfigurationError(
      `Invalid ${varName} configuration: connection URL must begin with postgres:// or postgresql://.`,
      [varName]
    );
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) {
      throw new Error("Missing database host");
    }
  } catch {
    throw new EnvConfigurationError(`Invalid ${varName} configuration: malformed PostgreSQL URL.`, [varName]);
  }
  return trimmed;
}
function getDatabaseConnectionConfig(overrideUrl) {
  const connectionString = validatePostgresUrl(
    overrideUrl ?? process.env.DATABASE_URL,
    overrideUrl ? "DATABASE_URL" : "DATABASE_URL"
  );
  const directRaw = process.env.DIRECT_DATABASE_URL?.trim();
  const directConnectionString = directRaw ? validatePostgresUrl(directRaw, "DIRECT_DATABASE_URL") : void 0;
  const isLocal = isLocalhostPostgresUrl(connectionString);
  const sslModeParam = (() => {
    try {
      return new URL(connectionString).searchParams.get("sslmode")?.toLowerCase() || "";
    } catch {
      return "";
    }
  })();
  let ssl = false;
  if (sslModeParam === "disable") {
    ssl = false;
  } else if (!isLocal || sslModeParam === "require" || sslModeParam === "verify-full" || sslModeParam === "no-verify") {
    const strictVerify = process.env.PGSSL_REJECT_UNAUTHORIZED === "true" || sslModeParam === "verify-full";
    ssl = { rejectUnauthorized: strictVerify };
  }
  const isServerless = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);
  return {
    connectionString,
    directConnectionString,
    ssl,
    maxPoolSize: isServerless ? 5 : 10,
    idleTimeoutMillis: isServerless ? 1e4 : 3e4,
    connectionTimeoutMillis: 8e3
  };
}
function getAppBaseUrl() {
  const explicit = sanitizeEnvScalar(process.env.APP_URL);
  if (explicit && !isPlaceholder(explicit)) {
    return explicit.replace(/\/+$/, "");
  }
  const vercelUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim() || process.env.VERCEL_URL?.trim();
  if (vercelUrl) {
    const withScheme = /^https?:\/\//i.test(vercelUrl) ? vercelUrl : `https://${vercelUrl}`;
    return withScheme.replace(/\/+$/, "");
  }
  if (!isProductionLikeRuntime()) {
    return "http://localhost:3000";
  }
  return null;
}
function getAllowedCorsOrigins() {
  const origins = /* @__PURE__ */ new Set();
  const rawList = process.env.ALLOWED_CORS_ORIGINS?.trim();
  if (rawList) {
    for (const part of rawList.split(",")) {
      const candidate = part.trim().replace(/\/+$/, "");
      if (candidate && candidate !== "*") {
        try {
          origins.add(new URL(candidate).origin);
        } catch {
          throw new EnvConfigurationError(
            `Invalid ALLOWED_CORS_ORIGINS entry (${candidate}). Must be a valid URL origin without wildcards.`,
            ["ALLOWED_CORS_ORIGINS"]
          );
        }
      }
    }
  }
  const appUrl = getAppBaseUrl();
  if (appUrl) {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
    }
  }
  if (process.env.VERCEL_URL?.trim()) {
    try {
      origins.add(new URL(`https://${process.env.VERCEL_URL.trim()}`).origin);
    } catch {
    }
  }
  if (process.env.VERCEL_BRANCH_URL?.trim()) {
    try {
      origins.add(new URL(`https://${process.env.VERCEL_BRANCH_URL.trim()}`).origin);
    } catch {
    }
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()) {
    try {
      origins.add(new URL(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`).origin);
    } catch {
    }
  }
  if (!isProductionLikeRuntime()) {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
    origins.add("http://localhost:5173");
  }
  return Array.from(origins);
}
function validateServerEnv(options) {
  const environment = getAppEnvironment();
  const isProdOrPreview = environment === "production" || environment === "preview";
  const requireDb = options?.requireDatabase ?? isProdOrPreview;
  validateSessionSecretValue(process.env.SESSION_SECRET, isProdOrPreview);
  let hasDatabaseUrl = Boolean(sanitizePostgresUrlInput(process.env.DATABASE_URL));
  if (requireDb || hasDatabaseUrl) {
    const cleanDbUrl = validatePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL");
    process.env.DATABASE_URL = cleanDbUrl;
    hasDatabaseUrl = true;
  }
  if (process.env.DIRECT_DATABASE_URL?.trim()) {
    const cleanDirectUrl = validatePostgresUrl(process.env.DIRECT_DATABASE_URL, "DIRECT_DATABASE_URL");
    process.env.DIRECT_DATABASE_URL = cleanDirectUrl;
  }
  const rawAppUrl = sanitizeEnvScalar(process.env.APP_URL);
  if (rawAppUrl && !isPlaceholder(rawAppUrl)) {
    try {
      const parsed = new URL(rawAppUrl);
      if (environment === "production" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
        throw new EnvConfigurationError(
          "Invalid APP_URL configuration: localhost URLs are not allowed in production.",
          ["APP_URL"]
        );
      }
    } catch (err) {
      if (err instanceof EnvConfigurationError) throw err;
      throw new EnvConfigurationError("Invalid APP_URL configuration: must be a valid http(s) URL.", ["APP_URL"]);
    }
  }
  const googleClientId = sanitizeEnvScalar(process.env.GOOGLE_CLIENT_ID);
  const googleClientSecret = sanitizeEnvScalar(process.env.GOOGLE_CLIENT_SECRET);
  const googleRedirectUri = sanitizeEnvScalar(process.env.GOOGLE_REDIRECT_URI);
  if (googleClientId && !googleClientSecret || !googleClientId && googleClientSecret) {
    throw new EnvConfigurationError(
      "Incomplete Google OAuth configuration: both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together.",
      ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]
    );
  }
  if (googleRedirectUri) {
    try {
      const parsed = new URL(googleRedirectUri);
      if (environment === "production" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
        throw new EnvConfigurationError(
          "Invalid GOOGLE_REDIRECT_URI configuration: localhost redirect URI is not allowed in production.",
          ["GOOGLE_REDIRECT_URI"]
        );
      }
      if (environment === "production" && parsed.protocol !== "https:") {
        throw new EnvConfigurationError(
          "Invalid GOOGLE_REDIRECT_URI configuration: HTTPS is required in production.",
          ["GOOGLE_REDIRECT_URI"]
        );
      }
    } catch (err) {
      if (err instanceof EnvConfigurationError) throw err;
      throw new EnvConfigurationError("Invalid GOOGLE_REDIRECT_URI configuration: malformed URL.", ["GOOGLE_REDIRECT_URI"]);
    }
  }
  const allowedOrigins = getAllowedCorsOrigins();
  return {
    environment,
    hasDatabaseUrl,
    hasGoogleOAuth: Boolean(googleClientId && googleClientSecret),
    appBaseUrl: getAppBaseUrl(),
    allowedOrigins
  };
}

// src/server/db/client.ts
import { Pool, types } from "pg";
types.setTypeParser(1184, (val) => new Date(val).toISOString());
types.setTypeParser(1114, (val) => (/* @__PURE__ */ new Date(val + "Z")).toISOString());
types.setTypeParser(20, (val) => {
  const parsed = Number(val);
  return Number.isSafeInteger(parsed) ? parsed : val;
});
function wrapPoolClient(client) {
  const executor = {
    async query(sql, params = []) {
      const res = await client.query(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async queryOne(sql, params = []) {
      const res = await client.query(sql, params);
      return res.rows[0] ?? void 0;
    },
    async execute(sql, params = []) {
      const res = await client.query(sql, params);
      return { rowCount: res.rowCount ?? 0 };
    },
    async exec(sql) {
      await client.query(sql);
    },
    async withTransaction(fn) {
      const savepoint = `sp_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
      await client.query(`SAVEPOINT ${savepoint}`);
      try {
        const result = await fn(executor);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (err) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => {
        });
        throw err;
      }
    }
  };
  return executor;
}
function createPgPoolExecutor(connectionString) {
  const config = getDatabaseConnectionConfig(connectionString);
  const pool = new Pool({
    connectionString: config.connectionString,
    ssl: config.ssl,
    max: config.maxPoolSize,
    idleTimeoutMillis: config.idleTimeoutMillis,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    allowExitOnIdle: true
  });
  pool.on("error", (err) => {
    emitStructuredLog("error", "postgres_pool_error", {
      errorCategory: "DATABASE_POOL_ERROR",
      message: err.message
    });
  });
  return {
    async query(sql, params = []) {
      const res = await pool.query(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    },
    async queryOne(sql, params = []) {
      const res = await pool.query(sql, params);
      return res.rows[0] ?? void 0;
    },
    async execute(sql, params = []) {
      const res = await pool.query(sql, params);
      return { rowCount: res.rowCount ?? 0 };
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async withTransaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tx = wrapPoolClient(client);
        const result = await fn(tx);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {
        });
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    }
  };
}
var dbInstance = null;
var directDbInstance = null;
function getDb() {
  if (!dbInstance) {
    dbInstance = createPgPoolExecutor();
  }
  return dbInstance;
}
function getDirectDb() {
  if (dbInstance && isTestDbActive) {
    return dbInstance;
  }
  const directUrl = process.env.DIRECT_DATABASE_URL?.trim();
  if (!directUrl) {
    return getDb();
  }
  if (!directDbInstance) {
    directDbInstance = createPgPoolExecutor(directUrl);
  }
  return directDbInstance;
}
var isTestDbActive = false;
async function withTransaction(fn) {
  return getDb().withTransaction(fn);
}
async function checkDatabaseHealth() {
  const started = Date.now();
  await getDb().queryOne("SELECT 1 AS ok");
  return {
    ok: true,
    latencyMs: Date.now() - started
  };
}
function toIso(value) {
  if (!value) return (/* @__PURE__ */ new Date()).toISOString();
  if (value instanceof Date) return value.toISOString();
  const str = String(value);
  const parsed = Date.parse(str);
  return Number.isNaN(parsed) ? str : new Date(parsed).toISOString();
}
function toIsoOrNull(value) {
  if (value === null || value === void 0 || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  const str = String(value);
  const parsed = Date.parse(str);
  return Number.isNaN(parsed) ? str : new Date(parsed).toISOString();
}
function toBool(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "true" || normalized === "t" || normalized === "1";
  }
  return false;
}
function toInt(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return fallback;
}
function toNum(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}
function parseJsonColumn(value, fallback) {
  if (value === null || value === void 0) return fallback;
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

// src/server/db/migrations.ts
var INITIAL_POSTGRES_MIGRATION_SQL = `
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  password_hash TEXT,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  phone_normalized TEXT,
  is_ussd_guest BOOLEAN NOT NULL DEFAULT FALSE,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'MERCHANT_OWNER', 'MERCHANT_STAFF', 'ADMIN')),
  default_area TEXT NOT NULL DEFAULT 'Oke-Fia',
  saved_address TEXT NOT NULL DEFAULT '',
  notify_sms BOOLEAN NOT NULL DEFAULT TRUE,
  notify_email BOOLEAN NOT NULL DEFAULT TRUE,
  is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
  ON users (LOWER(email))
  WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_phone_normalized
  ON users (phone_normalized)
  WHERE phone_normalized IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'MERCHANT_OWNER', 'MERCHANT_STAFF', 'ADMIN')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
  ON user_sessions (user_id, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS organisations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organisation_memberships (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('MERCHANT_OWNER', 'MERCHANT_STAFF')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organisation_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_org_memberships_user_unique
  ON organisation_memberships (user_id);

CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS')),
  category_label TEXT NOT NULL,
  tagline TEXT NOT NULL,
  description TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (verification_status IN (
      'UNVERIFIED', 'PENDING', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'SUSPENDED'
    )),
  pcn_license_ref TEXT,
  superintendent_pharmacist TEXT,
  area TEXT NOT NULL,
  address TEXT NOT NULL,
  landmark TEXT NOT NULL DEFAULT '',
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  hero_image_url TEXT NOT NULL,
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  hours_verified BOOLEAN NOT NULL DEFAULT FALSE,
  average_response_minutes INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_businesses_type_area ON businesses (type, area);
CREATE INDEX IF NOT EXISTS idx_businesses_org ON businesses (organisation_id);
CREATE INDEX IF NOT EXISTS idx_businesses_pub ON businesses (verification_status, is_demo);
CREATE INDEX IF NOT EXISTS idx_businesses_discovery_cursor ON businesses (verification_status, is_demo, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_businesses_fts ON businesses USING GIN (
  to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(category_label, '') || ' ' || coalesce(tagline, '') || ' ' || coalesce(area, ''))
);
CREATE INDEX IF NOT EXISTS idx_businesses_name_trgm ON businesses USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_businesses_category_trgm ON businesses USING GIN (category_label gin_trgm_ops);

CREATE TABLE IF NOT EXISTS business_hours (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  day_of_week INTEGER NOT NULL CHECK (day_of_week >= 0 AND day_of_week <= 6),
  open_time TEXT NOT NULL,
  close_time TEXT NOT NULL,
  is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (business_id, day_of_week)
);

CREATE TABLE IF NOT EXISTS business_verifications (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  submitted_business_name TEXT NOT NULL DEFAULT '',
  submitted_category TEXT NOT NULL DEFAULT '',
  submitted_address TEXT NOT NULL DEFAULT '',
  submitted_area TEXT NOT NULL DEFAULT '',
  submitted_phone TEXT NOT NULL DEFAULT '',
  submitted_license_ref TEXT NOT NULL DEFAULT '',
  submitted_pharmacist_name TEXT NOT NULL DEFAULT '',
  submitted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ,
  reviewer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  decision_status TEXT NOT NULL CHECK (decision_status IN (
    'UNVERIFIED', 'PENDING', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'SUSPENDED'
  )),
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_business_verifications_biz
  ON business_verifications (business_id, reviewed_at DESC, submitted_at DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS business_verification_photos (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  verification_id TEXT REFERENCES business_verifications(id) ON DELETE SET NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  storage_key TEXT NOT NULL UNIQUE,
  uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_verification_photos_biz
  ON business_verification_photos (business_id, verification_id);

CREATE TABLE IF NOT EXISTS business_verification_photo_blobs (
  storage_key TEXT PRIMARY KEY REFERENCES business_verification_photos(storage_key) ON DELETE CASCADE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pharmacy_products (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  generic_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  strength_or_pack TEXT NOT NULL,
  category TEXT NOT NULL,
  requires_pharmacist_review BOOLEAN NOT NULL DEFAULT FALSE,
  requires_prescription BOOLEAN NOT NULL DEFAULT FALSE,
  regulatory_classification TEXT NOT NULL DEFAULT 'NOT_APPROVED'
    CHECK (regulatory_classification IN (
      'ELIGIBLE_ORDINARY',
      'REQUIRES_PHARMACIST_REVIEW',
      'REQUIRES_PRESCRIPTION',
      'PROHIBITED_CONTROLLED',
      'NOT_APPROVED'
    )),
  listing_status TEXT NOT NULL DEFAULT 'PENDING_ADMIN_APPROVAL'
    CHECK (listing_status IN ('ACTIVE', 'PAUSED', 'PENDING_ADMIN_APPROVAL')),
  availability_confidence TEXT NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (availability_confidence IN ('PROVIDER_CONFIRMED', 'AWAITING_CONFIRMATION', 'UNVERIFIED', 'UNAVAILABLE')),
  indicative_price_kobo INTEGER,
  stock_quantity INTEGER NOT NULL DEFAULT 15 CHECK (stock_quantity >= 0),
  last_confirmed_at TIMESTAMPTZ,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pharmacy_products_biz ON pharmacy_products (business_id);
CREATE INDEX IF NOT EXISTS idx_pharmacy_products_fts ON pharmacy_products USING GIN (
  to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(brand, '') || ' ' || coalesce(generic_name, '') || ' ' || coalesce(category, ''))
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_products_name_trgm ON pharmacy_products USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pharmacy_products_generic_trgm ON pharmacy_products USING GIN (generic_name gin_trgm_ops);

CREATE TABLE IF NOT EXISTS availability_enquiries (
  id TEXT PRIMARY KEY,
  reference_code TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  pharmacy_product_id TEXT REFERENCES pharmacy_products(id) ON DELETE SET NULL,
  requested_query TEXT NOT NULL,
  quantity_requested INTEGER NOT NULL DEFAULT 1,
  customer_note TEXT NOT NULL DEFAULT '',
  fulfilment_preference TEXT NOT NULL CHECK (fulfilment_preference IN ('COLLECTION', 'DELIVERY')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'RESPONDED', 'CONFIRMED_AVAILABLE', 'UNAVAILABLE', 'EXPIRED', 'CANCELLED')),
  expires_at TIMESTAMPTZ NOT NULL,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_enquiries_biz_status ON availability_enquiries (business_id, status);
CREATE INDEX IF NOT EXISTS idx_enquiries_customer ON availability_enquiries (customer_id);

CREATE TABLE IF NOT EXISTS enquiry_responses (
  id TEXT PRIMARY KEY,
  enquiry_id TEXT NOT NULL UNIQUE REFERENCES availability_enquiries(id) ON DELETE CASCADE,
  responder_user_id TEXT NOT NULL REFERENCES users(id),
  responder_name TEXT NOT NULL,
  status_set TEXT NOT NULL CHECK (status_set IN ('RESPONDED', 'CONFIRMED_AVAILABLE', 'UNAVAILABLE')),
  availability_confidence TEXT NOT NULL CHECK (availability_confidence IN ('PROVIDER_CONFIRMED', 'AWAITING_CONFIRMATION', 'UNVERIFIED', 'UNAVAILABLE')),
  quoted_price_kobo INTEGER,
  collection_ready_text TEXT,
  eligible_for_local_delivery BOOLEAN NOT NULL DEFAULT FALSE,
  pharmacist_note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  menu_category TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  price_kobo INTEGER NOT NULL CHECK (price_kobo > 0),
  prep_time_minutes INTEGER NOT NULL DEFAULT 20,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  dietary_note TEXT,
  image_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_menu_items_biz ON menu_items (business_id);
CREATE INDEX IF NOT EXISTS idx_menu_items_fts ON menu_items USING GIN (
  to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(menu_category, '') || ' ' || coalesce(description, ''))
);
CREATE INDEX IF NOT EXISTS idx_menu_items_name_trgm ON menu_items USING GIN (name gin_trgm_ops);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  order_category TEXT NOT NULL DEFAULT 'RESTAURANT' CHECK (order_category IN ('PHARMACY', 'RESTAURANT')),
  customer_id TEXT NOT NULL REFERENCES users(id),
  business_id TEXT NOT NULL REFERENCES businesses(id),
  fulfilment_method TEXT NOT NULL CHECK (fulfilment_method IN ('DELIVERY', 'COLLECTION')),
  delivery_area TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  delivery_instructions TEXT NOT NULL DEFAULT '',
  requires_pharmacist_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
  requires_prescription_validation BOOLEAN NOT NULL DEFAULT FALSE,
  prescription_reference TEXT,
  prescription_verified BOOLEAN NOT NULL DEFAULT FALSE,
  subtotal_kobo INTEGER NOT NULL,
  delivery_fee_kobo INTEGER NOT NULL,
  service_fee_kobo INTEGER NOT NULL,
  total_kobo INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN (
      'PENDING',
      'AWAITING_PHARMACY_CONFIRMATION',
      'AWAITING_PRESCRIPTION_VERIFICATION',
      'ACCEPTED',
      'PREPARING',
      'READY',
      'READY_FOR_COLLECTION',
      'READY_FOR_DISPATCH',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'REJECTED',
      'CANCELLED',
      'PAYMENT_FAILED',
      'REFUND_PENDING',
      'REFUNDED'
    )),
  payment_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (payment_status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED')),
  payment_provider TEXT NOT NULL CHECK (payment_provider IN ('FLUTTERWAVE', 'PAYSTACK')),
  payment_reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT,
  order_channel TEXT NOT NULL DEFAULT 'WEB' CHECK (order_channel IN ('WEB', 'USSD')),
  ussd_session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_biz_status ON orders (business_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders (customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_customer_idempotency
  ON orders (customer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id TEXT REFERENCES menu_items(id),
  pharmacy_product_id TEXT REFERENCES pharmacy_products(id),
  item_name TEXT NOT NULL,
  unit_price_kobo INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total_kobo INTEGER NOT NULL,
  CHECK (menu_item_id IS NOT NULL OR pharmacy_product_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

CREATE TABLE IF NOT EXISTS order_status_history (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_status_history_order ON order_status_history (order_id, created_at ASC);

CREATE TABLE IF NOT EXISTS delivery_partners (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  zone TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS delivery_requests (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  partner_id TEXT NOT NULL REFERENCES delivery_partners(id),
  status TEXT NOT NULL CHECK (status IN ('REQUESTED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'ISSUE_REPORTED')),
  estimated_minutes INTEGER NOT NULL DEFAULT 30,
  is_approaching_destination BOOLEAN NOT NULL DEFAULT FALSE,
  proof_note TEXT,
  issue_report TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('FLUTTERWAVE', 'PAYSTACK')),
  reference TEXT NOT NULL UNIQUE,
  amount_kobo INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN',
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED')),
  gateway_transaction_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  reference TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('ENQUIRY', 'ORDER', 'SYSTEM')),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  reference_code TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('ENQUIRY_ISSUE', 'ORDER_DELIVERY', 'VERIFICATION', 'PAYMENT', 'GENERAL')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
  resolution_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  actor_id TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'SUCCESS' CHECK (outcome IN ('SUCCESS', 'FAILURE')),
  request_id TEXT,
  details TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id ON audit_logs (request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS system_configurations (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS background_jobs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  run_at TIMESTAMPTZ NOT NULL,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_run ON background_jobs (status, run_at);

CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  actor_role TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('GOOGLE')),
  provider_subject TEXT NOT NULL,
  email TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_subject)
);

CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user ON oauth_accounts (user_id);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  return_route TEXT NOT NULL DEFAULT 'home',
  intent_id TEXT,
  flow_mode TEXT NOT NULL DEFAULT 'popup',
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS oauth_handoffs (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  intent_id TEXT,
  return_route TEXT NOT NULL DEFAULT 'home',
  is_new_account BOOLEAN NOT NULL DEFAULT FALSE,
  linked_existing_account BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oauth_handoffs_expires ON oauth_handoffs (expires_at);

CREATE TABLE IF NOT EXISTS purchase_intents (
  id TEXT PRIMARY KEY,
  intent_type TEXT NOT NULL CHECK (intent_type IN ('DIRECT_CHECKOUT', 'CART_CHECKOUT', 'PHARMACY_ENQUIRY')),
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  business_slug TEXT NOT NULL,
  return_route TEXT NOT NULL DEFAULT 'business-detail',
  payload_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_purchase_intents_expires ON purchase_intents (expires_at);

CREATE TABLE IF NOT EXISTS ussd_sessions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'AFRICAS_TALKING',
  provider_session_id TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  service_code TEXT NOT NULL,
  menu_state TEXT NOT NULL,
  context_json JSONB NOT NULL,
  last_input_seq INTEGER NOT NULL DEFAULT 0,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (provider, provider_session_id)
);

CREATE INDEX IF NOT EXISTS idx_ussd_sessions_phone ON ussd_sessions (phone_number);
CREATE INDEX IF NOT EXISTS idx_ussd_sessions_expires ON ussd_sessions (expires_at);

CREATE TABLE IF NOT EXISTS ussd_callback_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_session_id TEXT NOT NULL,
  input_seq INTEGER NOT NULL,
  raw_text TEXT NOT NULL,
  response_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_session_id, input_seq, raw_text)
);

ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_verification_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_verification_photo_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pharmacy_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE availability_enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiry_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE ussd_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ussd_callback_events ENABLE ROW LEVEL SECURITY;
`;
var PAYMENT_INTEGRITY_MIGRATION_SQL = `
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS payment_mode TEXT NOT NULL DEFAULT 'LIVE'
    CHECK (payment_mode IN ('LIVE', 'SANDBOX')),
  ADD COLUMN IF NOT EXISTS reconciliation_status TEXT NOT NULL DEFAULT 'NONE'
    CHECK (reconciliation_status IN ('NONE', 'PENDING_RECONCILIATION', 'RECONCILED')),
  ADD COLUMN IF NOT EXISTS reconciliation_note TEXT,
  ADD COLUMN IF NOT EXISTS last_error_code TEXT,
  ADD COLUMN IF NOT EXISTS last_error_message TEXT,
  ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_ref
  ON payment_webhook_events (reference);

CREATE INDEX IF NOT EXISTS idx_payments_reconciliation
  ON payments (reconciliation_status, status)
  WHERE reconciliation_status <> 'NONE';
`;
var MIGRATIONS = [
  {
    id: "001_initial_nitosi_postgres",
    sql: INITIAL_POSTGRES_MIGRATION_SQL
  },
  {
    id: "002_payment_integrity_and_reconciliation",
    sql: PAYMENT_INTEGRITY_MIGRATION_SQL
  }
];
var MIGRATION_ADVISORY_LOCK_KEY = 72839104;
async function runMigrations(executor) {
  const db = executor ?? getDirectDb();
  const applied = [];
  const skipped = [];
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  const preCheckRes = await db.query("SELECT id FROM schema_migrations");
  const preCheckSet = new Set(preCheckRes.rows.map((r) => r.id));
  if (MIGRATIONS.every((m) => preCheckSet.has(m.id))) {
    return {
      applied: [],
      skipped: MIGRATIONS.map((m) => m.id)
    };
  }
  let lockAcquired = false;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const lockRes = await db.queryOne(
        "SELECT pg_try_advisory_lock($1) AS acquired",
        [MIGRATION_ADVISORY_LOCK_KEY]
      );
      if (lockRes?.acquired) {
        lockAcquired = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    } catch {
      break;
    }
  }
  try {
    const appliedRes = await db.query("SELECT id FROM schema_migrations");
    const appliedSet = new Set(appliedRes.rows.map((r) => r.id));
    for (const migration of MIGRATIONS) {
      if (appliedSet.has(migration.id)) {
        skipped.push(migration.id);
        continue;
      }
      await db.withTransaction(async (tx) => {
        await tx.exec(migration.sql);
        await tx.execute(
          "INSERT INTO schema_migrations (id, applied_at) VALUES ($1, NOW()) ON CONFLICT (id) DO NOTHING",
          [migration.id]
        );
      });
      applied.push(migration.id);
    }
    return { applied, skipped };
  } finally {
    if (lockAcquired) {
      await db.query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_KEY]).catch(() => {
      });
    }
  }
}

// src/server/db/seed.ts
import crypto4 from "node:crypto";

// src/server/middleware/auth.ts
import crypto3 from "node:crypto";
var SESSION_COOKIE_NAME = "nitosi_session";
var SESSION_TTL_MS = 1e3 * 60 * 60 * 24 * 7;
var CLOCK_SKEW_TOLERANCE_MS = 3e4;
var ALLOWED_ROLES = /* @__PURE__ */ new Set(["CUSTOMER", "MERCHANT_OWNER", "MERCHANT_STAFF", "ADMIN"]);
function hashPassword(password) {
  const salt = crypto3.randomBytes(16).toString("hex");
  const derived = crypto3.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, "hex");
    const derivedBuf = crypto3.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto3.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}
async function signAuthToken(userId, role) {
  const secret = getRequiredSessionSecret();
  const sid = crypto3.randomUUID();
  const nowMs = Date.now();
  const expMs = nowMs + SESSION_TTL_MS;
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(expMs).toISOString();
  const db = getDb();
  await db.execute(
    `INSERT INTO user_sessions (id, user_id, role, expires_at, revoked_at, created_at)
     VALUES ($1, $2, $3, $4, NULL, $5)`,
    [sid, userId, role, expiresAt, createdAt]
  );
  const payload = {
    sub: userId,
    role,
    sid,
    iat: nowMs,
    exp: expMs
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto3.createHmac("sha256", secret).update(payloadB64).digest("base64url");
  return `${payloadB64}.${sig}`;
}
function verifyAuthTokenSignature(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig || !/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sig)) {
    return null;
  }
  const secret = getRequiredSessionSecret();
  const expectedSig = crypto3.createHmac("sha256", secret).update(payloadB64).digest("base64url");
  try {
    const sigBuf = Buffer.from(sig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expectedBuf.length || !crypto3.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const nowMs = Date.now();
    if (typeof decoded.sub !== "string" || !decoded.sub || typeof decoded.sid !== "string" || !decoded.sid || typeof decoded.role !== "string" || !ALLOWED_ROLES.has(decoded.role) || typeof decoded.exp !== "number" || !Number.isFinite(decoded.exp) || decoded.exp <= nowMs) {
      return null;
    }
    if (typeof decoded.iat === "number") {
      if (!Number.isFinite(decoded.iat) || decoded.iat > nowMs + CLOCK_SKEW_TOLERANCE_MS) {
        return null;
      }
    }
    return {
      sub: decoded.sub,
      role: decoded.role,
      sid: decoded.sid,
      iat: typeof decoded.iat === "number" ? decoded.iat : nowMs,
      exp: decoded.exp
    };
  } catch {
    return null;
  }
}
async function verifyAuthToken(token, requestId) {
  const decoded = verifyAuthTokenSignature(token);
  if (!decoded) return null;
  const db = getDb();
  const sessionRow = await db.queryOne(
    `SELECT id, user_id, revoked_at, expires_at
     FROM user_sessions
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [decoded.sid, decoded.sub]
  );
  if (!sessionRow) {
    return null;
  }
  if (sessionRow.revoked_at !== null) {
    return null;
  }
  if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
    await db.execute(
      `INSERT INTO audit_logs (id, event_id, actor_id, actor_email, actor_role, action, entity_type, entity_id, outcome, request_id, details, metadata_json, created_at)
         VALUES ($1, $2, $3, '', $4, 'SESSION_EXPIRED', 'SESSION', $5, 'FAILURE', $6, 'Session expired before request', '{}'::jsonb, NOW())
         ON CONFLICT (event_id) DO NOTHING`,
      [crypto3.randomUUID(), `session-expired-${decoded.sid}`, decoded.sub, decoded.role, decoded.sid, requestId || null]
    ).catch(() => {
    });
    return null;
  }
  return decoded;
}
async function revokeAuthSession(sessionId) {
  if (!sessionId) return;
  const db = getDb();
  await db.execute("UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1", [sessionId]);
}
async function revokeAllUserSessions(userId) {
  const db = getDb();
  await db.execute("UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1", [userId]);
}
function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}
function isHttpsRequest(req) {
  const proto = typeof req.headers["x-forwarded-proto"] === "string" ? req.headers["x-forwarded-proto"].split(",")[0]?.trim().toLowerCase() : "";
  return req.secure || proto === "https";
}
function shouldUseCrossSiteCookie(req) {
  if (!isHttpsRequest(req)) return false;
  const fetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  const host = ((typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"].split(",")[0]?.trim() : null) || req.get("host") || "").toLowerCase();
  return fetchDest === "iframe" || fetchSite === "cross-site" || host.endsWith(".run.app");
}
function setSessionCookie(req, res, token) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1e3);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSec}`
  ];
  if (shouldUseCrossSiteCookie(req)) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else if (isHttpsRequest(req)) {
    parts.push("SameSite=Lax", "Secure");
  } else {
    parts.push("SameSite=Lax");
  }
  res.append("Set-Cookie", parts.join("; "));
}
function clearSessionCookie(req, res) {
  const parts = [`${SESSION_COOKIE_NAME}=`, "Path=/", "HttpOnly", "Max-Age=0"];
  if (shouldUseCrossSiteCookie(req)) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else if (isHttpsRequest(req)) {
    parts.push("SameSite=Lax", "Secure");
  } else {
    parts.push("SameSite=Lax");
  }
  res.append("Set-Cookie", parts.join("; "));
}
function isSafeCookieMutationRequest(req) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }
  const xRequestedWith = req.headers["x-requested-with"];
  const originHeader = typeof req.headers.origin === "string" ? req.headers.origin : null;
  const hostHeader = (typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"].split(",")[0]?.trim() : null) || req.get("host") || "";
  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host;
      if (hostHeader && originHost.toLowerCase() !== hostHeader.toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  if (xRequestedWith === "fetch" || xRequestedWith === "XMLHttpRequest") {
    return true;
  }
  return Boolean(originHeader && hostHeader);
}
async function loadAuthUserById(userId) {
  const db = getDb();
  const row = await db.queryOne(
    `SELECT u.id, u.email, u.full_name, u.phone, u.role, u.default_area, u.saved_address,
            u.notify_sms, u.notify_email, u.is_suspended, u.is_ussd_guest,
            m.organisation_id, o.name AS organisation_name
     FROM users u
     LEFT JOIN organisation_memberships m ON m.user_id = u.id
     LEFT JOIN organisations o ON o.id = m.organisation_id
     WHERE u.id = $1
     LIMIT 1`,
    [userId]
  );
  if (!row || toBool(row.is_suspended) || toBool(row.is_ussd_guest)) {
    return null;
  }
  return {
    id: row.id,
    email: row.email || "",
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    organisationId: row.organisation_id,
    organisationName: row.organisation_name,
    defaultArea: row.default_area,
    savedAddress: row.saved_address,
    notifySms: toBool(row.notify_sms),
    notifyEmail: toBool(row.notify_email)
  };
}
async function attachOptionalAuth(req, _res, next) {
  try {
    const header = req.headers.authorization;
    let token = null;
    let viaCookie = false;
    if (header && header.startsWith("Bearer ")) {
      token = header.slice("Bearer ".length).trim();
    } else {
      const cookies = parseCookies(req.headers.cookie);
      if (cookies[SESSION_COOKIE_NAME]) {
        token = cookies[SESSION_COOKIE_NAME];
        viaCookie = true;
      }
    }
    if (!token) {
      req.authUser = null;
      req.authSessionId = null;
      next();
      return;
    }
    if (viaCookie && !isSafeCookieMutationRequest(req)) {
      req.authUser = null;
      req.authSessionId = null;
      next();
      return;
    }
    const payload = await verifyAuthToken(token, req.requestId);
    if (!payload) {
      emitStructuredLog("warn", "auth_token_rejected", {
        requestId: req.requestId,
        route: req.path,
        errorCategory: "INVALID_OR_EXPIRED_SESSION",
        viaCookie
      });
      req.authUser = null;
      req.authSessionId = null;
      next();
      return;
    }
    const user = await loadAuthUserById(payload.sub);
    if (!user) {
      req.authUser = null;
      req.authSessionId = null;
      next();
      return;
    }
    req.authUser = user;
    req.authSessionId = payload.sid;
    next();
  } catch (err) {
    next(err);
  }
}
function rejectIfAuthenticated(req, actionLabel = "switch accounts") {
  if (!req.authUser) return;
  const roleLabel = req.authUser.role === "ADMIN" ? "an administrator" : req.authUser.role === "MERCHANT_OWNER" || req.authUser.role === "MERCHANT_STAFF" ? "a business account" : "an individual customer";
  throw new ConflictError(
    `You are currently signed in as ${roleLabel} (${req.authUser.email || req.authUser.fullName}). Log out before trying to ${actionLabel}.`
  );
}
function requireAuth(req, _res, next) {
  if (!req.authUser) {
    next(new UnauthorizedError("Please sign in to access this workspace."));
    return;
  }
  next();
}
function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.authUser) {
      next(new UnauthorizedError("Authentication required."));
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      next(new ForbiddenError("You do not have permission for this action."));
      return;
    }
    next();
  };
}
function requireMerchantTenant(req) {
  if (!req.authUser) {
    throw new UnauthorizedError("Merchant authentication required.");
  }
  if (req.authUser.role !== "MERCHANT_OWNER" && req.authUser.role !== "MERCHANT_STAFF") {
    throw new ForbiddenError("Merchant workspace access only.");
  }
  if (!req.authUser.organisationId) {
    throw new ForbiddenError("No organisation membership linked to this account.");
  }
  return { user: req.authUser, organisationId: req.authUser.organisationId };
}

// src/server/db/seed.ts
function shouldSeedDemoData() {
  const flag = process.env.NITOSI_SEED_DEMO?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return process.env.NODE_ENV !== "production";
}
async function ensureBaseSystemConfigAndPartners(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const configs = [
    ["enquiry_expiry_minutes", "120", "Minutes before unanswered pharmacy availability enquiries automatically expire"],
    ["service_fee_percent", "2.5", "Platform coordination fee percentage on eligible orders (capped at \u20A6450)"],
    ["active_launch_city", "Osogbo, Osun State", "Primary operational launch market"],
    [
      "pharmacy_online_checkout_enabled",
      "true",
      "Regulatory gate (PCN Electronic Pharmacy Regulations 2026): sandbox demo enabled when true; must stay disabled in live production until PCN aggregator registration is confirmed."
    ]
  ];
  for (const [key, value, description] of configs) {
    await db.execute(
      `INSERT INTO system_configurations (key, value, description, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING`,
      [key, value, description, now]
    );
  }
  const existingPartners = await db.query(
    "SELECT id FROM delivery_partners ORDER BY id ASC LIMIT 2"
  );
  if (existingPartners.rows.length >= 2) {
    return { partner1Id: existingPartners.rows[0].id, partner2Id: existingPartners.rows[1].id };
  }
  const partner1Id = crypto4.randomUUID();
  const partner2Id = crypto4.randomUUID();
  await db.execute(
    "INSERT INTO delivery_partners (id, name, phone, zone, is_active) VALUES ($1, $2, $3, $4, TRUE) ON CONFLICT (id) DO NOTHING",
    [partner1Id, "Osun Swift Dispatch (Central)", "+234 803 412 8890", "Oke-Fia / Olaiya / Oja Oba"]
  );
  await db.execute(
    "INSERT INTO delivery_partners (id, name, phone, zone, is_active) VALUES ($1, $2, $3, $4, TRUE) ON CONFLICT (id) DO NOTHING",
    [partner2Id, "Aje Express Riders", "+234 805 719 3304", "Alekuwodo / Dada Estate / Lameco"]
  );
  return { partner1Id, partner2Id };
}
async function seedInitialData(executor) {
  const db = executor ?? getDb();
  const { partner1Id } = await ensureBaseSystemConfigAndPartners(db);
  if (!shouldSeedDemoData()) {
    return;
  }
  const countRow = await db.queryOne("SELECT COUNT(*)::int AS count FROM businesses");
  if (Number(countRow?.count ?? 0) > 0) {
    await ensureUpgradeDemoRecords(db);
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const inTwoHours = new Date(Date.now() + 2 * 60 * 60 * 1e3).toISOString();
  await db.withTransaction(async (tx) => {
    const existingCheck = await tx.queryOne("SELECT COUNT(*)::int AS count FROM businesses");
    if (Number(existingCheck?.count ?? 0) > 0) {
      return;
    }
    const customerId = crypto4.randomUUID();
    const pharmOwner1Id = crypto4.randomUUID();
    const pharmOwner2Id = crypto4.randomUUID();
    const restOwner1Id = crypto4.randomUUID();
    const restOwner2Id = crypto4.randomUUID();
    const insertUserSql = `
      INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    `;
    await tx.execute(insertUserSql, [
      customerId,
      "ada.customer@nitosi.ng",
      hashPassword("CustomerDemo2026!"),
      "Adesewa Ogunleye",
      "+234 806 341 9021",
      "CUSTOMER",
      "Oke-Fia",
      "Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo",
      now,
      now
    ]);
    await tx.execute(insertUserSql, [
      pharmOwner1Id,
      "pharmacist@oluyolecare.ng",
      hashPassword("MerchantDemo2026!"),
      "Pharm. Folake Oyekanmi",
      "+234 803 771 2045",
      "MERCHANT_OWNER",
      "Oke-Fia",
      "",
      now,
      now
    ]);
    await tx.execute(insertUserSql, [
      pharmOwner2Id,
      "desk@alafiacommunal.ng",
      hashPassword("MerchantDemo2026!"),
      "Pharm. Tunde Adeyemi",
      "+234 802 918 4410",
      "MERCHANT_OWNER",
      "Olaiya",
      "",
      now,
      now
    ]);
    await tx.execute(insertUserSql, [
      restOwner1Id,
      "kitchen@oriolokun.ng",
      hashPassword("MerchantDemo2026!"),
      "Chef Biodun Adebisi",
      "+234 809 551 7820",
      "MERCHANT_OWNER",
      "Dada Estate",
      "",
      now,
      now
    ]);
    await tx.execute(insertUserSql, [
      restOwner2Id,
      "orders@asawabistro.ng",
      hashPassword("MerchantDemo2026!"),
      "Kemi Afolabi",
      "+234 813 224 6109",
      "MERCHANT_OWNER",
      "Ring Road / Lameco",
      "",
      now,
      now
    ]);
    const orgPharm1 = crypto4.randomUUID();
    const orgPharm2 = crypto4.randomUUID();
    const orgPharm3 = crypto4.randomUUID();
    const orgRest1 = crypto4.randomUUID();
    const orgRest2 = crypto4.randomUUID();
    const orgLocal1 = crypto4.randomUUID();
    const insertOrgSql = "INSERT INTO organisations (id, name, slug, created_at) VALUES ($1, $2, $3, $4)";
    await tx.execute(insertOrgSql, [orgPharm1, "Oluyole Care Apothecary Ltd", "oluyole-care-org", now]);
    await tx.execute(insertOrgSql, [orgPharm2, "Alafia Communal Pharmacy", "alafia-communal-org", now]);
    await tx.execute(insertOrgSql, [orgPharm3, "Ibukun Oluwa Pharmacy", "ibukun-oluwa-org", now]);
    await tx.execute(insertOrgSql, [orgRest1, "Ori-Olokun Heritage Kitchen", "ori-olokun-org", now]);
    await tx.execute(insertOrgSql, [orgRest2, "Asawa Contemporary Bistro", "asawa-bistro-org", now]);
    await tx.execute(insertOrgSql, [orgLocal1, "Odua Botanical & Home Goods", "odua-botanical-org", now]);
    const insertMemberSql = "INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES ($1, $2, $3, $4, $5)";
    await tx.execute(insertMemberSql, [crypto4.randomUUID(), orgPharm1, pharmOwner1Id, "MERCHANT_OWNER", now]);
    await tx.execute(insertMemberSql, [crypto4.randomUUID(), orgPharm2, pharmOwner2Id, "MERCHANT_OWNER", now]);
    await tx.execute(insertMemberSql, [crypto4.randomUUID(), orgRest1, restOwner1Id, "MERCHANT_OWNER", now]);
    await tx.execute(insertMemberSql, [crypto4.randomUUID(), orgRest2, restOwner2Id, "MERCHANT_OWNER", now]);
    const bizPharm1 = crypto4.randomUUID();
    const bizPharm2 = crypto4.randomUUID();
    const bizPharm3 = crypto4.randomUUID();
    const bizRest1 = crypto4.randomUUID();
    const bizRest2 = crypto4.randomUUID();
    const bizLocal1 = crypto4.randomUUID();
    const insertBizSql = `
      INSERT INTO businesses (
        id, organisation_id, slug, name, type, category_label, tagline, description,
        verification_status, pcn_license_ref, superintendent_pharmacist,
        area, address, landmark, latitude, longitude, phone, email, hero_image_url,
        is_featured, is_demo, hours_verified, average_response_minutes, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11,
        $12, $13, $14, $15, $16, $17, $18, $19,
        $20, TRUE, $21, $22, $23, $24
      )
    `;
    await tx.execute(insertBizSql, [
      bizPharm1,
      orgPharm1,
      "oluyole-care-pharmacy-oke-fia",
      "Oluyole Care Pharmacy",
      "PHARMACY",
      "Community Pharmacy",
      "Verified prescription guidance, everyday wellness & rapid Osogbo dispatch.",
      "Licensed community pharmacy serving Oke-Fia and Government House axis with dedicated cold-chain storage, chronic care refills, and direct pharmacist availability checks.",
      "VERIFIED",
      "PCN-OS-2024-0184",
      "Pharm. Folake Oyekanmi (FPSN)",
      "Oke-Fia",
      "28 Alekuwodo-Oke Fia Link Road, Osogbo",
      "Opposite State Secretariat Annex Gate",
      7.7758,
      4.5452,
      "+234 803 771 2045",
      "care@oluyolecare.ng",
      "/images/pharm_oluyole_store.jpg",
      false,
      true,
      9,
      now,
      now
    ]);
    await tx.execute(insertBizSql, [
      bizPharm2,
      orgPharm2,
      "alafia-communal-pharmacy-olaiya",
      "Alafia Communal Pharmacy",
      "PHARMACY",
      "Clinical & Paediatric Pharmacy",
      "Direct dispensary ordering and pharmacist checks for paediatric & family care.",
      "Positioned at the heart of Olaiya Junction. Every order or availability check is overseen by an on-duty pharmacist before leaving the counter.",
      "VERIFIED",
      "PCN-OS-2023-0912",
      "Pharm. Tunde Adeyemi",
      "Olaiya",
      "112 Station Road, Olaiya Junction, Osogbo",
      "Beside Olaiya Flyover North Ramp",
      7.7689,
      4.5571,
      "+234 802 918 4410",
      "desk@alafiacommunal.ng",
      "/images/pharm_alafia_counter.jpg",
      false,
      true,
      14,
      now,
      now
    ]);
    await tx.execute(insertBizSql, [
      bizPharm3,
      orgPharm3,
      "ibukun-oluwa-pharmacy-oja-oba",
      "Ibukun Oluwa Pharmacy",
      "PHARMACY",
      "Neighbourhood Dispensary",
      "Evening-hours community dispensary near Oja Oba central axis.",
      "Serving Oja Oba and Isale Osun households. Provider license documentation is currently undergoing annual N\xEDt\xF2s\xED re-verification.",
      "PENDING_REVIEW",
      "PCN-OS-2025-PENDING",
      "Pharm. Segun Babalola",
      "Oja Oba",
      "74 Catholic Mission Road, Oja Oba, Osogbo",
      "Two minutes from Ataoja Palace Square",
      7.7621,
      4.5635,
      "+234 807 402 1955",
      "hello@ibukunpharmacy.ng",
      "/images/pharm_ibukun_dispensary.jpg",
      false,
      false,
      22,
      now,
      now
    ]);
    await tx.execute(insertBizSql, [
      bizRest1,
      orgRest1,
      "ori-olokun-heritage-kitchen-dada-estate",
      "Ori-Olokun Heritage Kitchen",
      "RESTAURANT",
      "Contemporary Yoruba Kitchen",
      "Wood-fired party Jollof, pounded yam & slow-braised goat meat.",
      "Rooted in Osun culinary tradition with disciplined kitchen hygiene, sealed heat-retaining packaging, and direct local rider handoff.",
      "VERIFIED",
      null,
      null,
      "Dada Estate",
      "19 Oba Adesoji Aderemi Way, Dada Estate, Osogbo",
      "Adjacent to Dada Estate Community Hall",
      7.7845,
      4.5712,
      "+234 809 551 7820",
      "kitchen@oriolokun.ng",
      "/images/rest_oriolokun_dining.jpg",
      false,
      true,
      12,
      now,
      now
    ]);
    await tx.execute(insertBizSql, [
      bizRest2,
      orgRest2,
      "asawa-contemporary-bistro-lameco",
      "Asawa Contemporary Bistro",
      "RESTAURANT",
      "Grills, Bowls & Artisanal Drinks",
      "Charred suya platters, herb rice bowls & cold-pressed hibiscus zobo.",
      "An independent Osogbo dining room along Ring Road offering freshly grilled proteins, roasted plantain platters, and house-brewed botanical beverages.",
      "VERIFIED",
      null,
      null,
      "Ring Road / Lameco",
      "42 Ring Road, Lameco Roundabout, Osogbo",
      "Opposite Lameco Fuel Station Plaza",
      7.7892,
      4.5398,
      "+234 813 224 6109",
      "orders@asawabistro.ng",
      "/images/rest_asawa_grill.jpg",
      false,
      true,
      10,
      now,
      now
    ]);
    await tx.execute(insertBizSql, [
      bizLocal1,
      orgLocal1,
      "odua-botanical-home-goods-alekuwodo",
      "Odua Botanical & Home Goods",
      "LOCAL_BUSINESS",
      "Natural Care & Household Pantry",
      "Cold-pressed shea, black soap formulations & locally sourced provisions.",
      "Independent Osogbo maker of small-batch botanical skin care, raw Osun honey, and household essentials.",
      "VERIFIED",
      null,
      null,
      "Alekuwodo",
      "8B Fagbewesa Street, Alekuwodo, Osogbo",
      "Opposite Union Bank Annex",
      7.7724,
      4.5498,
      "+234 806 882 3100",
      "studio@oduabotanical.ng",
      "/images/local_odua_botanical.jpg",
      false,
      true,
      18,
      now,
      now
    ]);
    const insertHourSql = "INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed) VALUES ($1, $2, $3, $4, $5, $6)";
    for (const bizId of [bizPharm1, bizPharm2, bizPharm3, bizRest1, bizRest2, bizLocal1]) {
      for (let day = 0; day < 7; day++) {
        const isSunday = day === 0;
        const isLocalClosed = bizId === bizLocal1 && isSunday;
        await tx.execute(insertHourSql, [
          crypto4.randomUUID(),
          bizId,
          day,
          isSunday ? "12:00" : "08:00",
          isSunday ? "19:30" : "21:30",
          isLocalClosed
        ]);
      }
    }
    const prod1 = crypto4.randomUUID();
    const prod2 = crypto4.randomUUID();
    const prod3 = crypto4.randomUUID();
    const prod4 = crypto4.randomUUID();
    const prod5 = crypto4.randomUUID();
    const prod6 = crypto4.randomUUID();
    const prod7 = crypto4.randomUUID();
    const prod8 = crypto4.randomUUID();
    const insertProductSql = `
      INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11,
        $12, $13, $14,
        $15, $16, $17, $18, $19, $20
      )
    `;
    await tx.execute(insertProductSql, [
      prod1,
      bizPharm1,
      "Coartem 80/480mg",
      "Novartis",
      "Artemether / Lumefantrine",
      "Standard adult antimalarial combination blister course checked by dispensary staff before release.",
      "/images/prod_coartem_blister.jpg",
      "6 Tablets (Adult Course)",
      "Antimalarial Therapy",
      true,
      false,
      "REQUIRES_PHARMACIST_REVIEW",
      "ACTIVE",
      "PROVIDER_CONFIRMED",
      38e4,
      18,
      now,
      "Pharmacist confirmation required before dispatch.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod2,
      bizPharm1,
      "Emzor Paracetamol 500mg",
      "Emzor",
      "Acetaminophen",
      "Everyday household analgesic & fever relief caplets sealed in tamper-evident foil packs.",
      "/images/prod_paracetamol_pack.jpg",
      "Pack of 24 Caplets",
      "Pain & Fever Relief",
      false,
      false,
      "ELIGIBLE_ORDINARY",
      "ACTIVE",
      "PROVIDER_CONFIRMED",
      95e3,
      45,
      now,
      "Eligible OTC item stocked at Oke-Fia counter.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod3,
      bizPharm1,
      "Lantus SoloStar Insulin Pen",
      "Sanofi",
      "Insulin Glargine 100 IU/mL",
      "Cold-chain prefilled insulin pen stored between 2\xB0C and 8\xB0C. Valid prescription required.",
      "/images/prod_insulin_pen.jpg",
      "3mL Prefilled Pen (Cold Chain)",
      "Diabetes & Endocrine Care",
      true,
      true,
      "REQUIRES_PRESCRIPTION",
      "ACTIVE",
      "AWAITING_CONFIRMATION",
      185e4,
      6,
      null,
      "Cold-chain stock check & prescription validation required.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod8,
      bizPharm1,
      "Tramadol 50mg Capsules",
      "Restricted Schedule",
      "Tramadol Hydrochloride",
      "Controlled opioid analgesic \u2014 strictly excluded from online commerce under Nigerian regulations.",
      "/images/prod_tramadol_restricted.jpg",
      "Blister of 10 Capsules",
      "Controlled Substances",
      true,
      true,
      "PROHIBITED_CONTROLLED",
      "PAUSED",
      "UNAVAILABLE",
      null,
      0,
      now,
      "Controlled drug: cannot be purchased or delivered online.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod4,
      bizPharm2,
      "Augmentin 625mg",
      "GSK",
      "Amoxicillin / Clavulanic Acid",
      "Prescription antibiotic tablets. Must present a verifiable clinician prescription reference at checkout.",
      "/images/prod_augmentin_pack.jpg",
      "14 Film-Coated Tablets",
      "Antibacterial Therapy",
      true,
      true,
      "REQUIRES_PRESCRIPTION",
      "ACTIVE",
      "PROVIDER_CONFIRMED",
      112e4,
      12,
      now,
      "Requires valid clinical prescription verification prior to dispensing.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod5,
      bizPharm2,
      "ORS + Zinc Paediatric Kit",
      "Emzor",
      "Oral Rehydration Salts & Zinc 20mg",
      "Co-packaged rehydration sachets and dispersible zinc tablets for family hydration care.",
      "/images/prod_ors_zinc.jpg",
      "5 Sachets + 10 Tablets",
      "Paediatric Care",
      false,
      false,
      "ELIGIBLE_ORDINARY",
      "ACTIVE",
      "PROVIDER_CONFIRMED",
      16e4,
      30,
      now,
      "Readily available at Olaiya dispensing window.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod6,
      bizPharm2,
      "Ventolin Evohaler 100mcg",
      "GSK",
      "Salbutamol Sulfate Inhaler",
      "Metered-dose bronchodilator inhaler for clinician-managed respiratory care.",
      "/images/prod_ventolin_inhaler.jpg",
      "200 Metered Doses",
      "Respiratory Care",
      true,
      true,
      "REQUIRES_PRESCRIPTION",
      "ACTIVE",
      "UNAVAILABLE",
      68e4,
      0,
      now,
      "Currently out of stock at Olaiya branch; submit an enquiry for restock ETA.",
      now,
      now
    ]);
    await tx.execute(insertProductSql, [
      prod7,
      bizPharm3,
      "Vitamin C + Zinc Effervescent",
      "Vitabiotics",
      "Ascorbic Acid 1000mg / Zinc",
      "Daily wellness effervescent tablets awaiting N\xEDt\xF2s\xED administrative product review.",
      "/images/prod_vitaminc_effervescent.jpg",
      "Tube of 20 Tablets",
      "Daily Wellness",
      false,
      false,
      "NOT_APPROVED",
      "PENDING_ADMIN_APPROVAL",
      "UNVERIFIED",
      28e4,
      20,
      null,
      "Awaiting N\xEDt\xF2s\xED product approval & pharmacy verification.",
      now,
      now
    ]);
    const enq1 = crypto4.randomUUID();
    await tx.execute(
      `INSERT INTO availability_enquiries (
        id, reference_code, customer_id, business_id, pharmacy_product_id,
        requested_query, quantity_requested, customer_note, fulfilment_preference,
        status, expires_at, responded_at, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        enq1,
        "ENQ-OSG-1042",
        customerId,
        bizPharm1,
        prod3,
        "Lantus SoloStar Insulin Pen (100 IU/mL)",
        1,
        "Checking cold-chain availability before coming from Oke-Fia.",
        "COLLECTION",
        "PENDING",
        inTwoHours,
        null,
        now,
        now
      ]
    );
    const menu1 = crypto4.randomUUID();
    const menu2 = crypto4.randomUUID();
    const menu3 = crypto4.randomUUID();
    const menu4 = crypto4.randomUUID();
    const menu5 = crypto4.randomUUID();
    const menu6 = crypto4.randomUUID();
    const insertMenuSql = `
      INSERT INTO menu_items (
        id, business_id, menu_category, name, description, price_kobo, prep_time_minutes,
        is_available, dietary_note, image_url, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, $8, $9, $10, $11)
    `;
    await tx.execute(insertMenuSql, [
      menu1,
      bizRest1,
      "Signature Mains",
      "Smoky Firewood Jollof & Peppered Goat",
      "Long-grain party Jollof cooked over seasoned wood, served with slow-braised goat meat and sweet plantain.",
      65e4,
      25,
      "Contains spicy ata rodo glaze",
      "/images/menu_jollof_goat.jpg",
      now,
      now
    ]);
    await tx.execute(insertMenuSql, [
      menu2,
      bizRest1,
      "Heritage Swallow",
      "Iyan (Pounded Yam) & Egusi Ijebu",
      "Hand-pounded yam paired with slow-simmered melon seed soup, assorted beef, and fresh ugu greens.",
      58e4,
      30,
      "Traditional family portion",
      "/images/menu_iyan_egusi.jpg",
      now,
      now
    ]);
    await tx.execute(insertMenuSql, [
      menu3,
      bizRest1,
      "Sides & Drinks",
      "Chilled Spiced Zobo Carafe (500ml)",
      "House-steeped hibiscus petals with fresh ginger, cloves, and pineapple peel.",
      14e4,
      5,
      "Naturally sweetened",
      "/images/menu_zobo_drink.jpg",
      now,
      now
    ]);
    await tx.execute(insertMenuSql, [
      menu4,
      bizRest2,
      "Open Flame Grills",
      "Lameco Charred Beef Suya Platter",
      "250g tender sirloin dusted in toasted yaji peanut spice, red onions, charred tomatoes, and warm masa.",
      52e4,
      20,
      "Contains groundnuts",
      "/images/menu_suya_platter.jpg",
      now,
      now
    ]);
    await tx.execute(insertMenuSql, [
      menu5,
      bizRest2,
      "Grain Bowls",
      "Ofada Herb Rice & Ayamase Sauce",
      "Unpolished local Ofada rice with smoky green pepper designer stew, boiled egg, and crispy dodo.",
      61e4,
      22,
      "Gluten-free",
      "/images/menu_ofada_rice.jpg",
      now,
      now
    ]);
    await tx.execute(insertMenuSql, [
      menu6,
      bizRest2,
      "Beverages",
      "Fresh Tigernut & Date Milk (400ml)",
      "Cold-pressed kunu aya blended with whole dates and a hint of nutmeg.",
      18e4,
      5,
      "Dairy-free",
      "/images/menu_tigernut_drink.jpg",
      now,
      now
    ]);
    const ord1 = crypto4.randomUUID();
    await tx.execute(
      `INSERT INTO orders (
        id, order_number, order_category, customer_id, business_id, fulfilment_method,
        delivery_area, delivery_address, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference,
        created_at, updated_at
      ) VALUES ($1, $2, 'RESTAURANT', $3, $4, $5, $6, $7, $8, FALSE, FALSE, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        ord1,
        "ORD-OSG-2081",
        customerId,
        bizRest1,
        "DELIVERY",
        "Oke-Fia",
        "Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo",
        "Call at the cream gate upon arrival",
        79e4,
        7e4,
        19750,
        879750,
        "PREPARING",
        "PAID",
        "FLUTTERWAVE",
        "FLW-NIT-2081-DEMO",
        now,
        now
      ]
    );
    await tx.execute(
      "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7)",
      [crypto4.randomUUID(), ord1, menu1, "Smoky Firewood Jollof & Peppered Goat", 65e4, 1, 65e4]
    );
    await tx.execute(
      "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7)",
      [crypto4.randomUUID(), ord1, menu3, "Chilled Spiced Zobo Carafe (500ml)", 14e4, 1, 14e4]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ord1, "PENDING", "Order placed and awaiting verified payment", "Adesewa Ogunleye", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ord1, "ACCEPTED", "Payment verified via Flutterwave webhook; kitchen accepted", "Chef Biodun Adebisi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ord1, "PREPARING", "Kitchen is preparing your firewood Jollof", "Chef Biodun Adebisi", now]
    );
    await tx.execute(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
       VALUES ($1, $2, 'FLUTTERWAVE', 'FLW-NIT-2081-DEMO', 879750, 'NGN', 'PAID', '99182746', $3, $4)`,
      [crypto4.randomUUID(), ord1, now, now]
    );
    await tx.execute(
      `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
       VALUES ($1, $2, $3, 'ASSIGNED', 28, FALSE, $4, $5)`,
      [crypto4.randomUUID(), ord1, partner1Id, now, now]
    );
    const ordPharm = crypto4.randomUUID();
    await tx.execute(
      `INSERT INTO orders (
        id, order_number, order_category, customer_id, business_id, fulfilment_method,
        delivery_area, delivery_address, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference,
        created_at, updated_at
      ) VALUES ($1, $2, 'PHARMACY', $3, $4, $5, $6, $7, $8, FALSE, FALSE, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [
        ordPharm,
        "ORD-OSG-3014",
        customerId,
        bizPharm1,
        "DELIVERY",
        "Oke-Fia",
        "Plot 14, Gbongan Road, near Oke-Fia Roundabout, Osogbo",
        "Hand directly to Adesewa at reception",
        19e4,
        7e4,
        4750,
        264750,
        "OUT_FOR_DELIVERY",
        "PAID",
        "PAYSTACK",
        "PSK-NIT-3014-DEMO",
        now,
        now
      ]
    );
    await tx.execute(
      "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7)",
      [crypto4.randomUUID(), ordPharm, prod2, "Emzor Paracetamol 500mg (Pack of 24 Caplets)", 95e3, 2, 19e4]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ordPharm, "PENDING", "Pharmacy order submitted", "Adesewa Ogunleye", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ordPharm, "ACCEPTED", "Dispensary team verified eligibility & accepted order", "Pharm. Folake Oyekanmi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ordPharm, "PREPARING", "Sealed in tamper-evident N\xEDt\xF2s\xED pharmacy bag", "Pharm. Folake Oyekanmi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ordPharm, "READY_FOR_DISPATCH", "Ready for Osun Swift Dispatch rider handoff", "Pharm. Folake Oyekanmi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto4.randomUUID(), ordPharm, "OUT_FOR_DELIVERY", "Rider collected parcel and is approaching Oke-Fia Roundabout", "Osun Swift Dispatch", now]
    );
    await tx.execute(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
       VALUES ($1, $2, 'PAYSTACK', 'PSK-NIT-3014-DEMO', 264750, 'NGN', 'PAID', 'PSK-910283', $3, $4)`,
      [crypto4.randomUUID(), ordPharm, now, now]
    );
    await tx.execute(
      `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
       VALUES ($1, $2, $3, 'IN_TRANSIT', 4, TRUE, $4, $5)`,
      [crypto4.randomUUID(), ordPharm, partner1Id, now, now]
    );
    await tx.execute(
      "INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES ($1, $2, $3, $4, $5, FALSE, $6)",
      [
        crypto4.randomUUID(),
        pharmOwner1Id,
        "New availability enquiry ENQ-OSG-1042",
        "Customer requested Lantus SoloStar Insulin Pen (100 IU/mL) for collection.",
        "ENQUIRY",
        now
      ]
    );
  });
}
async function ensureUpgradeDemoRecords(db) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const oluyole = await db.queryOne(
    "SELECT id FROM businesses WHERE slug = 'oluyole-care-pharmacy-oke-fia' LIMIT 1"
  );
  if (!oluyole) return;
  const hasTramadol = await db.queryOne(
    "SELECT id FROM pharmacy_products WHERE business_id = $1 AND name LIKE 'Tramadol%' LIMIT 1",
    [oluyole.id]
  );
  if (!hasTramadol) {
    await db.execute(
      `INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES (
        $1, $2, 'Tramadol 50mg Capsules', 'Restricted Schedule', 'Tramadol Hydrochloride',
        'Controlled opioid analgesic \u2014 strictly excluded from online commerce under Nigerian regulations.',
        '/images/prod_tramadol_restricted.jpg',
        'Blister of 10 Capsules', 'Controlled Substances', TRUE, TRUE,
        'PROHIBITED_CONTROLLED', 'PAUSED', 'UNAVAILABLE', NULL, 0, $3,
        'Controlled drug: cannot be purchased or delivered online.', $4, $5
      )`,
      [crypto4.randomUUID(), oluyole.id, now, now, now]
    );
  }
}

// src/server/services/googleAuthService.ts
import crypto13 from "node:crypto";

// src/server/services/jobScheduler.ts
import crypto5 from "node:crypto";
async function createNotificationSafe(params) {
  try {
    const db = getDb();
    await db.execute(
      "INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES ($1, $2, $3, $4, $5, FALSE, $6)",
      [crypto5.randomUUID(), params.userId, params.title, params.message, params.category, (/* @__PURE__ */ new Date()).toISOString()]
    );
  } catch (err) {
    logObservedError("notification_dispatch", err);
  }
}
async function expireOverdueEnquiries() {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const overdue = await withTransaction(async (tx) => {
    const res = await tx.query(
      `SELECT e.id, e.reference_code, e.customer_id, b.name AS business_name
       FROM availability_enquiries e
       JOIN businesses b ON b.id = e.business_id
       WHERE e.status IN ('PENDING', 'RESPONDED') AND e.expires_at <= $1`,
      [nowIso]
    );
    if (res.rows.length === 0) return [];
    for (const row of res.rows) {
      await tx.execute("UPDATE availability_enquiries SET status = 'EXPIRED', updated_at = $1 WHERE id = $2", [
        nowIso,
        row.id
      ]);
    }
    return res.rows;
  });
  for (const row of overdue) {
    await createNotificationSafe({
      userId: row.customer_id,
      title: `Enquiry ${row.reference_code} expired`,
      message: `${row.business_name} did not confirm within the response window. You may submit a fresh enquiry to another verified pharmacy.`,
      category: "ENQUIRY"
    });
  }
  return overdue.length;
}
async function runPendingBackgroundJobs() {
  const expiredCount = await expireOverdueEnquiries();
  const db = getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const jobsRes = await db.query(
    `SELECT id, job_type, payload_json, attempts
     FROM background_jobs
     WHERE status = 'PENDING' AND run_at <= $1
     ORDER BY run_at ASC
     LIMIT 25`,
    [nowIso]
  );
  let processed = 0;
  for (const job of jobsRes.rows) {
    try {
      const claimRes = await db.execute(
        "UPDATE background_jobs SET status = 'RUNNING', attempts = attempts + 1, updated_at = $1 WHERE id = $2 AND status = 'PENDING'",
        [nowIso, job.id]
      );
      if (claimRes.rowCount === 0) continue;
      const payload = parseJsonColumn(job.payload_json, {});
      if (job.job_type === "DISPATCH_NOTIFICATION" && typeof payload.userId === "string") {
        await createNotificationSafe({
          userId: payload.userId,
          title: String(payload.title || "N\xEDt\xF2s\xED Update"),
          message: String(payload.message || ""),
          category: payload.category || "SYSTEM"
        });
      }
      await db.execute("UPDATE background_jobs SET status = 'COMPLETED', updated_at = $1 WHERE id = $2", [
        nowIso,
        job.id
      ]);
      processed += 1;
    } catch (err) {
      const nextStatus = Number(job.attempts) + 1 >= 3 ? "FAILED" : "PENDING";
      await db.execute(
        "UPDATE background_jobs SET status = $1, last_error = $2, updated_at = $3 WHERE id = $4",
        [nextStatus, err instanceof Error ? err.message : String(err), nowIso, job.id]
      );
      logObservedError(`background_job:${job.job_type}`, err);
    }
  }
  return { processed, expiredCount };
}

// src/server/services/analyticsService.ts
import crypto6 from "node:crypto";
var FORBIDDEN_HEALTH_KEYS = /* @__PURE__ */ new Set([
  "requestedQuery",
  "medicineName",
  "diagnosis",
  "prescription",
  "pharmacistNote",
  "customerNote",
  "productName"
]);
async function trackAnalyticsEvent(eventName, actorRole, metadata = {}) {
  try {
    const sanitized = {};
    for (const [key, val] of Object.entries(metadata)) {
      if (!FORBIDDEN_HEALTH_KEYS.has(key)) {
        sanitized[key] = val;
      }
    }
    const db = getDb();
    await db.execute(
      "INSERT INTO analytics_events (id, event_name, actor_role, metadata_json, created_at) VALUES ($1, $2, $3, $4::jsonb, $5)",
      [crypto6.randomUUID(), eventName, actorRole, JSON.stringify(sanitized), (/* @__PURE__ */ new Date()).toISOString()]
    );
  } catch {
  }
}
async function getAnalyticsSummary() {
  const db = getDb();
  const searches = await db.queryOne(
    "SELECT COUNT(*)::int AS c FROM analytics_events WHERE event_name = 'universal_search'"
  );
  const enquiries = await db.queryOne("SELECT COUNT(*)::int AS c FROM availability_enquiries");
  const confirmed = await db.queryOne(
    "SELECT COUNT(*)::int AS c FROM availability_enquiries WHERE status = 'CONFIRMED_AVAILABLE'"
  );
  const orders = await db.queryOne("SELECT COUNT(*)::int AS c FROM orders");
  const paid = await db.queryOne(
    "SELECT COUNT(*)::int AS c FROM orders WHERE payment_status = 'PAID'"
  );
  return {
    totalSearches: Number(searches?.c ?? 0),
    enquiriesSubmitted: Number(enquiries?.c ?? 0),
    enquiriesConfirmed: Number(confirmed?.c ?? 0),
    ordersPlaced: Number(orders?.c ?? 0),
    ordersPaid: Number(paid?.c ?? 0)
  };
}

// src/server/services/adminService.ts
import crypto12 from "node:crypto";

// src/server/services/searchService.ts
var DEFAULT_DISCOVERY_LIMIT = 5;
var MAX_DISCOVERY_LIMIT = 20;
function getLagosNowParts() {
  const lagosNow = new Date(Date.now() + 60 * 60 * 1e3);
  const dayOfWeek = lagosNow.getUTCDay();
  const hh = String(lagosNow.getUTCHours()).padStart(2, "0");
  const mm = String(lagosNow.getUTCMinutes()).padStart(2, "0");
  return { dayOfWeek, currentHHMM: `${hh}:${mm}` };
}
function computeIsOpenNow(hours, hoursVerified) {
  if (!hoursVerified || hours.length === 0) return false;
  const { dayOfWeek, currentHHMM } = getLagosNowParts();
  const today = hours.find((h) => h.dayOfWeek === dayOfWeek);
  if (!today || today.isClosed) return false;
  return currentHHMM >= today.openTime && currentHHMM <= today.closeTime;
}
async function loadHoursForBusinessIds(businessIds) {
  const result = /* @__PURE__ */ new Map();
  if (businessIds.length === 0) return result;
  const db = getDb();
  const rowsRes = await db.query(
    `SELECT business_id, day_of_week, open_time, close_time, is_closed
     FROM business_hours
     WHERE business_id = ANY($1::text[])
     ORDER BY day_of_week ASC`,
    [businessIds]
  );
  for (const r of rowsRes.rows) {
    const list = result.get(r.business_id) || [];
    list.push({
      dayOfWeek: toInt(r.day_of_week),
      openTime: r.open_time,
      closeTime: r.close_time,
      isClosed: toBool(r.is_closed)
    });
    result.set(r.business_id, list);
  }
  return result;
}
function mapBusinessRow(row, hoursMap) {
  const id = String(row.id);
  const hoursVerified = toBool(row.hours_verified);
  const hours = hoursMap.get(id) || [];
  return {
    id,
    organisationId: String(row.organisation_id),
    slug: String(row.slug),
    name: String(row.name),
    type: row.type,
    categoryLabel: String(row.category_label),
    tagline: String(row.tagline),
    description: String(row.description),
    verificationStatus: row.verification_status,
    pcnLicenseRef: row.pcn_license_ref ? String(row.pcn_license_ref) : null,
    superintendentPharmacist: row.superintendent_pharmacist ? String(row.superintendent_pharmacist) : null,
    area: String(row.area),
    address: String(row.address),
    landmark: String(row.landmark || ""),
    latitude: toNum(row.latitude),
    longitude: toNum(row.longitude),
    phone: String(row.phone),
    email: String(row.email),
    heroImageUrl: String(row.hero_image_url),
    isFeatured: toBool(row.is_featured),
    isDemo: toBool(row.is_demo),
    hoursVerified,
    isOpenNow: computeIsOpenNow(hours, hoursVerified),
    hours,
    averageResponseMinutes: row.average_response_minutes !== null && row.average_response_minutes !== void 0 ? toInt(row.average_response_minutes) : null,
    createdAt: toIso(row.created_at)
  };
}
function isDemoDiscoveryVisible() {
  const showFlag = process.env.NITOSI_SHOW_DEMO?.trim().toLowerCase();
  if (showFlag === "true") return true;
  if (showFlag === "false") return false;
  return process.env.NODE_ENV !== "production";
}
function mapPharmacyProductRow(p, biz) {
  return {
    id: String(p.id),
    businessId: biz.id,
    businessName: biz.name,
    businessSlug: biz.slug,
    businessArea: biz.area,
    businessVerificationStatus: biz.verificationStatus,
    name: String(p.name),
    brand: String(p.brand || ""),
    genericName: String(p.generic_name || ""),
    description: String(p.description || ""),
    imageUrl: p.image_url ? String(p.image_url) : null,
    strengthOrPack: String(p.strength_or_pack),
    category: String(p.category),
    requiresPharmacistReview: toBool(p.requires_pharmacist_review),
    requiresPrescription: toBool(p.requires_prescription),
    regulatoryClassification: p.regulatory_classification || "NOT_APPROVED",
    listingStatus: p.listing_status || "PENDING_ADMIN_APPROVAL",
    availabilityConfidence: p.availability_confidence,
    indicativePriceKobo: p.indicative_price_kobo !== null && p.indicative_price_kobo !== void 0 ? toInt(p.indicative_price_kobo) : null,
    stockQuantity: toInt(p.stock_quantity, 0),
    lastConfirmedAt: toIsoOrNull(p.last_confirmed_at),
    notes: p.notes ? String(p.notes) : null
  };
}
async function isPharmacyCheckoutEnabled() {
  const db = getDb();
  const row = await db.queryOne(
    "SELECT value FROM system_configurations WHERE key = 'pharmacy_online_checkout_enabled' LIMIT 1"
  );
  return row?.value === "true";
}
function encodeCursor(cursor) {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}
function decodeCursor(raw) {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed.d !== 0 && parsed.d !== 1 || typeof parsed.c !== "string" || !parsed.c || typeof parsed.i !== "string" || !parsed.i) {
      throw new Error("Malformed cursor fields");
    }
    return { d: parsed.d, c: parsed.c, i: parsed.i };
  } catch {
    throw new AppError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
  }
}
async function listBusinessesPaginated(filters) {
  const db = getDb();
  const rawLimit = typeof filters?.limit === "number" && Number.isFinite(filters.limit) ? Math.trunc(filters.limit) : DEFAULT_DISCOVERY_LIMIT;
  const limit = Math.min(MAX_DISCOVERY_LIMIT, Math.max(1, rawLimit));
  const clauses = ["b.verification_status = 'VERIFIED'"];
  const params = [];
  const pushParam = (val) => {
    params.push(val);
    return `$${params.length}`;
  };
  if (!isDemoDiscoveryVisible()) {
    clauses.push("b.is_demo = FALSE");
  }
  if (filters?.type) {
    clauses.push(`b.type = ${pushParam(filters.type)}`);
  }
  if (filters?.area && filters.area !== "All Osogbo") {
    clauses.push(`b.area = ${pushParam(filters.area)}`);
  }
  if (filters?.openNowOnly) {
    const { dayOfWeek, currentHHMM } = getLagosNowParts();
    const pDay = pushParam(dayOfWeek);
    const pOpen = pushParam(currentHHMM);
    const pClose = pushParam(currentHHMM);
    clauses.push(
      `b.hours_verified = TRUE AND EXISTS (
        SELECT 1 FROM business_hours bh
        WHERE bh.business_id = b.id
          AND bh.day_of_week = ${pDay}
          AND bh.is_closed = FALSE
          AND bh.open_time <= ${pOpen}
          AND bh.close_time >= ${pClose}
      )`
    );
  }
  if (filters?.cursor) {
    const cur = decodeCursor(filters.cursor);
    const curDemoBool = cur.d === 1;
    const pDemo = pushParam(curDemoBool);
    const pCreated = pushParam(cur.c);
    const pId = pushParam(cur.i);
    clauses.push(
      `(b.is_demo > ${pDemo} OR (b.is_demo = ${pDemo} AND (b.created_at < ${pCreated}::timestamptz OR (b.created_at = ${pCreated}::timestamptz AND b.id < ${pId}))))`
    );
  }
  const pLimit = pushParam(limit + 1);
  const whereSql = `WHERE ${clauses.join(" AND ")}`;
  const rowsRes = await db.query(
    `SELECT b.id, b.organisation_id, b.slug, b.name, b.type, b.category_label, b.tagline, b.description,
            b.verification_status, b.pcn_license_ref, b.superintendent_pharmacist,
            b.area, b.address, b.landmark, b.latitude, b.longitude, b.phone, b.email, b.hero_image_url,
            b.is_featured, b.is_demo, b.hours_verified, b.average_response_minutes, b.created_at
     FROM businesses b
     ${whereSql}
     ORDER BY b.is_demo ASC, b.created_at DESC, b.id DESC
     LIMIT ${pLimit}`,
    params
  );
  const hasMore = rowsRes.rows.length > limit;
  const pageRows = hasMore ? rowsRes.rows.slice(0, limit) : rowsRes.rows;
  const hoursMap = await loadHoursForBusinessIds(pageRows.map((r) => String(r.id)));
  const businesses = pageRows.map((r) => mapBusinessRow(r, hoursMap));
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && lastRow ? encodeCursor({
    d: toBool(lastRow.is_demo) ? 1 : 0,
    c: toIso(lastRow.created_at),
    i: String(lastRow.id)
  }) : null;
  return {
    businesses,
    nextCursor,
    hasMore
  };
}
async function listBusinesses(filters) {
  const db = getDb();
  const clauses = [];
  const params = [];
  const pushParam = (val) => {
    params.push(val);
    return `$${params.length}`;
  };
  if (!filters?.includeUnverified) {
    clauses.push("verification_status = 'VERIFIED'");
  } else if (!filters?.includeSuspended) {
    clauses.push("verification_status != 'SUSPENDED'");
  }
  if (!filters?.includeDemo && !isDemoDiscoveryVisible()) {
    clauses.push("is_demo = FALSE");
  }
  if (filters?.type) {
    clauses.push(`type = ${pushParam(filters.type)}`);
  }
  if (filters?.area && filters.area !== "All Osogbo") {
    clauses.push(`area = ${pushParam(filters.area)}`);
  }
  if (filters?.verifiedOnly) {
    clauses.push("verification_status = 'VERIFIED'");
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rowsRes = await db.query(
    `SELECT * FROM businesses ${whereSql}
     ORDER BY is_demo ASC,
              CASE WHEN verification_status = 'VERIFIED' THEN 0 ELSE 1 END,
              created_at DESC,
              id DESC`,
    params
  );
  const hoursMap = await loadHoursForBusinessIds(rowsRes.rows.map((r) => String(r.id)));
  const mapped = rowsRes.rows.map((r) => mapBusinessRow(r, hoursMap));
  if (filters?.openNowOnly) {
    return mapped.filter((b) => b.hoursVerified && b.isOpenNow);
  }
  return mapped;
}
async function getBusinessBySlugOrId(slugOrId, options) {
  const db = getDb();
  const extraClauses = [];
  if (!options?.includeUnverified) {
    extraClauses.push("verification_status = 'VERIFIED'");
    if (!isDemoDiscoveryVisible()) {
      extraClauses.push("is_demo = FALSE");
    }
  }
  const extraSql = extraClauses.length > 0 ? `AND ${extraClauses.join(" AND ")}` : "";
  const row = await db.queryOne(
    `SELECT * FROM businesses WHERE (slug = $1 OR id = $2) ${extraSql} LIMIT 1`,
    [slugOrId, slugOrId]
  );
  if (!row) return null;
  const hoursMap = await loadHoursForBusinessIds([String(row.id)]);
  const business = mapBusinessRow(row, hoursMap);
  const productRes = await db.query(
    "SELECT * FROM pharmacy_products WHERE business_id = $1 ORDER BY availability_confidence ASC, name ASC",
    [business.id]
  );
  const pharmacyProducts = productRes.rows.map((p) => mapPharmacyProductRow(p, business));
  const menuRes = await db.query(
    "SELECT * FROM menu_items WHERE business_id = $1 ORDER BY menu_category ASC, name ASC",
    [business.id]
  );
  const menuItems = menuRes.rows.map((m) => ({
    id: String(m.id),
    businessId: business.id,
    menuCategory: String(m.menu_category),
    name: String(m.name),
    description: String(m.description),
    priceKobo: toInt(m.price_kobo),
    prepTimeMinutes: toInt(m.prep_time_minutes),
    isAvailable: toBool(m.is_available),
    dietaryNote: m.dietary_note ? String(m.dietary_note) : null,
    imageUrl: m.image_url ? String(m.image_url) : null
  }));
  return {
    business,
    pharmacyProducts,
    menuItems,
    pharmacyCheckoutEnabled: await isPharmacyCheckoutEnabled()
  };
}
async function universalSearch(params) {
  const db = getDb();
  const q = params.query.trim();
  await trackAnalyticsEvent("universal_search", params.actorRole ?? null, {
    hasQuery: q.length > 0,
    area: params.area || "All Osogbo",
    category: params.category || "ALL"
  });
  const allBusinesses = await listBusinesses({
    area: params.area,
    verifiedOnly: true,
    openNowOnly: params.openNowOnly
  });
  const allowedBizIds = allBusinesses.map((b) => b.id);
  const bizById = new Map(allBusinesses.map((b) => [b.id, b]));
  let matchedBizIds = /* @__PURE__ */ new Set();
  let pharmacyProducts = [];
  let menuItems = [];
  if (allowedBizIds.length === 0) {
    return {
      query: q,
      pharmacyCheckoutEnabled: await isPharmacyCheckoutEnabled(),
      pharmacies: [],
      pharmacyProducts: [],
      restaurants: [],
      menuItems: [],
      localBusinesses: []
    };
  }
  if (!q) {
    for (const b of allBusinesses) matchedBizIds.add(b.id);
  } else {
    const likePattern = `%${q}%`;
    const bizMatchRes = await db.query(
      `SELECT id FROM businesses
       WHERE id = ANY($1::text[])
         AND (
           to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(category_label, '') || ' ' || coalesce(tagline, '') || ' ' || coalesce(area, ''))
             @@ websearch_to_tsquery('simple', $2)
           OR name ILIKE $3
           OR category_label ILIKE $3
           OR tagline ILIKE $3
           OR area ILIKE $3
           OR similarity(name, $2) >= 0.25
           OR similarity(category_label, $2) >= 0.28
         )
       ORDER BY similarity(name, $2) DESC`,
      [allowedBizIds, q, likePattern]
    );
    matchedBizIds = new Set(bizMatchRes.rows.map((r) => r.id));
  }
  const pharmacies = params.category && params.category !== "ALL" && params.category !== "PHARMACY" ? [] : allBusinesses.filter((b) => b.type === "PHARMACY" && matchedBizIds.has(b.id));
  const restaurants = params.category && params.category !== "ALL" && params.category !== "RESTAURANT" ? [] : allBusinesses.filter((b) => b.type === "RESTAURANT" && matchedBizIds.has(b.id));
  const localBusinesses = params.category && params.category !== "ALL" && params.category !== "LOCAL_BUSINESS" ? [] : allBusinesses.filter((b) => b.type === "LOCAL_BUSINESS" && matchedBizIds.has(b.id));
  if (!params.category || params.category === "ALL" || params.category === "PHARMACY") {
    const prodRes = q ? await db.query(
      `SELECT * FROM pharmacy_products
           WHERE business_id = ANY($1::text[])
             AND (
               to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(brand, '') || ' ' || coalesce(generic_name, '') || ' ' || coalesce(category, ''))
                 @@ websearch_to_tsquery('simple', $2)
               OR name ILIKE $3
               OR brand ILIKE $3
               OR generic_name ILIKE $3
               OR category ILIKE $3
               OR similarity(name, $2) >= 0.25
               OR similarity(generic_name, $2) >= 0.25
             )
           ORDER BY GREATEST(similarity(name, $2), similarity(generic_name, $2)) DESC, name ASC`,
      [allowedBizIds, q, `%${q}%`]
    ) : await db.query(
      "SELECT * FROM pharmacy_products WHERE business_id = ANY($1::text[]) ORDER BY name ASC",
      [allowedBizIds]
    );
    pharmacyProducts = prodRes.rows.filter((p) => bizById.has(String(p.business_id))).map((p) => {
      const b = bizById.get(String(p.business_id));
      return mapPharmacyProductRow(p, b);
    }).sort((a, b) => {
      const bizA = bizById.get(a.businessId);
      const bizB = bizById.get(b.businessId);
      if (bizA && bizB && bizA.isDemo !== bizB.isDemo) return bizA.isDemo ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }
  if (!params.category || params.category === "ALL" || params.category === "RESTAURANT") {
    const menuRes = q ? await db.query(
      `SELECT * FROM menu_items
           WHERE business_id = ANY($1::text[])
             AND (
               to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(menu_category, '') || ' ' || coalesce(description, ''))
                 @@ websearch_to_tsquery('simple', $2)
               OR name ILIKE $3
               OR menu_category ILIKE $3
               OR description ILIKE $3
               OR similarity(name, $2) >= 0.25
             )
           ORDER BY similarity(name, $2) DESC, name ASC`,
      [allowedBizIds, q, `%${q}%`]
    ) : await db.query(
      "SELECT * FROM menu_items WHERE business_id = ANY($1::text[]) ORDER BY name ASC",
      [allowedBizIds]
    );
    menuItems = menuRes.rows.filter((m) => bizById.has(String(m.business_id))).map((m) => {
      const b = bizById.get(String(m.business_id));
      return {
        id: String(m.id),
        businessId: b.id,
        businessName: b.name,
        businessSlug: b.slug,
        businessArea: b.area,
        businessVerificationStatus: b.verificationStatus,
        menuCategory: String(m.menu_category),
        name: String(m.name),
        description: String(m.description),
        priceKobo: toInt(m.price_kobo),
        prepTimeMinutes: toInt(m.prep_time_minutes),
        isAvailable: toBool(m.is_available),
        dietaryNote: m.dietary_note ? String(m.dietary_note) : null,
        imageUrl: m.image_url ? String(m.image_url) : null
      };
    }).sort((a, b) => {
      const bizA = bizById.get(a.businessId);
      const bizB = bizById.get(b.businessId);
      if (bizA && bizB && bizA.isDemo !== bizB.isDemo) return bizA.isDemo ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }
  return {
    query: q,
    pharmacyCheckoutEnabled: await isPharmacyCheckoutEnabled(),
    pharmacies,
    pharmacyProducts,
    restaurants,
    menuItems,
    localBusinesses
  };
}

// src/server/services/orderService.ts
import crypto9 from "node:crypto";

// src/shared/stateMachines.ts
var ENQUIRY_TRANSITIONS = {
  PENDING: ["RESPONDED", "CONFIRMED_AVAILABLE", "UNAVAILABLE", "EXPIRED", "CANCELLED"],
  RESPONDED: ["CONFIRMED_AVAILABLE", "UNAVAILABLE", "EXPIRED", "CANCELLED"],
  CONFIRMED_AVAILABLE: ["CANCELLED"],
  UNAVAILABLE: [],
  EXPIRED: [],
  CANCELLED: []
};
var ORDER_TRANSITIONS = {
  PENDING: [
    "AWAITING_PHARMACY_CONFIRMATION",
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "ACCEPTED",
    "REJECTED",
    "CANCELLED",
    "PAYMENT_FAILED"
  ],
  AWAITING_PHARMACY_CONFIRMATION: [
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "ACCEPTED",
    "REJECTED",
    "CANCELLED",
    "REFUND_PENDING"
  ],
  AWAITING_PRESCRIPTION_VERIFICATION: [
    "ACCEPTED",
    "REJECTED",
    "CANCELLED",
    "REFUND_PENDING"
  ],
  PAYMENT_FAILED: [
    "PENDING",
    "AWAITING_PHARMACY_CONFIRMATION",
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "CANCELLED"
  ],
  ACCEPTED: ["PREPARING", "CANCELLED", "REFUND_PENDING"],
  PREPARING: ["READY", "READY_FOR_COLLECTION", "READY_FOR_DISPATCH", "CANCELLED", "REFUND_PENDING"],
  READY: ["OUT_FOR_DELIVERY", "DELIVERED", "REFUND_PENDING"],
  READY_FOR_COLLECTION: ["DELIVERED", "CANCELLED", "REFUND_PENDING"],
  READY_FOR_DISPATCH: ["OUT_FOR_DELIVERY", "DELIVERED", "REFUND_PENDING"],
  OUT_FOR_DELIVERY: ["DELIVERED", "REFUND_PENDING"],
  DELIVERED: ["REFUND_PENDING"],
  REJECTED: ["REFUND_PENDING", "REFUNDED"],
  CANCELLED: ["REFUND_PENDING", "REFUNDED"],
  REFUND_PENDING: ["REFUNDED"],
  REFUNDED: []
};
function canTransitionEnquiry(from, to) {
  return ENQUIRY_TRANSITIONS[from]?.includes(to) ?? false;
}
function canTransitionOrder(from, to) {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}
var AREA_DELIVERY_FEE_KOBO = {
  "Oke-Fia": 7e4,
  Olaiya: 7e4,
  "Oja Oba": 8e4,
  Alekuwodo: 75e3,
  "Dada Estate": 85e3,
  "Ring Road / Lameco": 95e3,
  Osunjela: 11e4
};
function calculateOrderTotalsKobo(params) {
  const subtotalKobo = params.lineItems.reduce(
    (sum, item) => sum + item.unitPriceKobo * item.quantity,
    0
  );
  const deliveryFeeKobo = params.fulfilmentMethod === "DELIVERY" ? AREA_DELIVERY_FEE_KOBO[params.deliveryArea] ?? 9e4 : 0;
  const serviceFeeKobo = Math.min(45e3, Math.round(subtotalKobo * 0.025));
  const totalKobo = subtotalKobo + deliveryFeeKobo + serviceFeeKobo;
  return {
    subtotalKobo,
    deliveryFeeKobo,
    serviceFeeKobo,
    totalKobo
  };
}

// src/server/services/deliveryService.ts
import crypto7 from "node:crypto";
async function assignPartnerDeliveryForOrder(db, orderId, deliveryArea) {
  const existing = await db.queryOne("SELECT id FROM delivery_requests WHERE order_id = $1 LIMIT 1", [orderId]);
  if (existing) return;
  const partnersRes = await db.query(
    "SELECT id, zone FROM delivery_partners WHERE is_active = TRUE"
  );
  if (partnersRes.rows.length === 0) return;
  const matched = partnersRes.rows.find((p) => p.zone.toLowerCase().includes(deliveryArea.toLowerCase())) || partnersRes.rows[0];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await db.execute(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES ($1, $2, $3, 'ASSIGNED', 25, FALSE, $4, $5)`,
    [crypto7.randomUUID(), orderId, matched.id, nowIso, nowIso]
  );
}
async function updateDeliveryProgress(actor, orderId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const notification = await withTransaction(async (tx) => {
    const reqRow = await tx.queryOne(
      `SELECT d.id, o.customer_id, o.order_number, o.status AS order_status, b.organisation_id
       FROM delivery_requests d
       JOIN orders o ON o.id = d.order_id
       JOIN businesses b ON b.id = o.business_id
       WHERE d.order_id = $1 LIMIT 1`,
      [orderId]
    );
    if (!reqRow) throw new NotFoundError("Delivery request not found for this order.");
    if (actor.role !== "ADMIN" && reqRow.organisation_id !== actor.organisationId) {
      throw new ForbiddenError("Not authorised to update this delivery.");
    }
    if (input.isApproachingDestination && input.status !== "IN_TRANSIT") {
      throw new ConflictError("Approaching destination can only be marked while delivery is in transit.");
    }
    const approaching = input.status === "IN_TRANSIT" && Boolean(input.isApproachingDestination);
    await tx.execute(
      `UPDATE delivery_requests
       SET status = $1,
           is_approaching_destination = $2,
           estimated_minutes = CASE WHEN $3 THEN 4 ELSE estimated_minutes END,
           proof_note = COALESCE($4, proof_note),
           issue_report = COALESCE($5, issue_report),
           updated_at = $6
       WHERE id = $7`,
      [input.status, approaching, approaching, input.proofNote ?? null, input.issueReport ?? null, nowIso, reqRow.id]
    );
    if (input.status === "IN_TRANSIT" && reqRow.order_status !== "OUT_FOR_DELIVERY") {
      await tx.execute("UPDATE orders SET status = 'OUT_FOR_DELIVERY', updated_at = $1 WHERE id = $2", [
        nowIso,
        orderId
      ]);
    }
    if (input.status === "DELIVERED") {
      await tx.execute("UPDATE orders SET status = 'DELIVERED', updated_at = $1 WHERE id = $2", [nowIso, orderId]);
    }
    return {
      userId: reqRow.customer_id,
      title: `Delivery update for ${reqRow.order_number}`,
      message: input.issueReport ? `Delivery issue noted: ${input.issueReport}` : approaching ? `Your order ${reqRow.order_number} w\xE0 n\xEDt\xF2s\xED! Rider is nearly at your drop-off point.` : input.status === "IN_TRANSIT" ? "Your order is on its way!" : `Partner delivery status: ${input.status.replace(/_/g, " ").toLowerCase()}.`
    };
  });
  await createNotificationSafe({
    ...notification,
    category: "ORDER"
  });
}

// src/server/services/paymentService.ts
import crypto8 from "node:crypto";
var DEFAULT_GATEWAY_TIMEOUT_MS = 12e3;
var GatewayTimeoutError = class extends Error {
  constructor(message = "Gateway request timed out.") {
    super(message);
    this.name = "GatewayTimeoutError";
  }
};
var orderPaymentLocks = /* @__PURE__ */ new Map();
async function withOrderPaymentLock(orderId, fn) {
  const previous = orderPaymentLocks.get(orderId) || Promise.resolve();
  let releaseCurrent;
  const currentDone = new Promise((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = previous.catch(() => void 0).then(() => currentDone);
  orderPaymentLocks.set(orderId, chained);
  await previous.catch(() => void 0);
  try {
    return await fn();
  } finally {
    releaseCurrent();
    if (orderPaymentLocks.get(orderId) === chained) {
      orderPaymentLocks.delete(orderId);
    }
  }
}
async function fetchWithTimeout(fetchImpl, url, init, timeoutMs = DEFAULT_GATEWAY_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;
  const externalSignal = init.signal;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new GatewayTimeoutError(`Gateway request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut || err instanceof GatewayTimeoutError || err instanceof Error && err.name === "AbortError" && timedOut) {
      throw new GatewayTimeoutError(`Gateway request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}
async function parseGatewayJsonResponse(resp, provider, requestId) {
  const rawText = await resp.text().catch(() => "");
  if (!rawText || !rawText.trim()) {
    emitStructuredLog("error", "payment_gateway_empty_response", {
      requestId,
      provider,
      httpStatus: resp.status
    });
    return { ok: false, rawSnippet: "" };
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      emitStructuredLog("error", "payment_gateway_malformed_response", {
        requestId,
        provider,
        httpStatus: resp.status
      });
      return { ok: false, rawSnippet: rawText.slice(0, 120) };
    }
    return { ok: true, data: parsed };
  } catch {
    emitStructuredLog("error", "payment_gateway_invalid_json", {
      requestId,
      provider,
      httpStatus: resp.status
    });
    return { ok: false, rawSnippet: rawText.slice(0, 120) };
  }
}
function isGatewayAuthFailure(httpStatus, message) {
  if (httpStatus === 401 || httpStatus === 403) return true;
  return /invalid\s+(authorization\s+)?key|invalid\s+secret|unauthorized|authentication\s+failed|bearer/i.test(
    message
  );
}
function generatePaymentReference(provider) {
  const prefix = provider === "FLUTTERWAVE" ? "FLW" : "PSK";
  const timePart = Date.now().toString(36).toUpperCase().slice(-5);
  const randPart = crypto8.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-NIT-${timePart}${randPart}`;
}
function canUseSandboxPaymentFallback() {
  if (getAppEnvironment() === "test") {
    return true;
  }
  if (!isProductionLikeRuntime() && process.env.NITOSI_PAYMENT_MODE?.trim().toUpperCase() === "SANDBOX") {
    return true;
  }
  return false;
}
function resolveCheckoutOrigin(requestOrigin) {
  if (requestOrigin) {
    try {
      const parsed = new URL(requestOrigin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
    }
  }
  return getAppBaseUrl() || "http://localhost:3000";
}
function resolveGatewayCustomerEmail(customer) {
  const raw = customer.email?.trim() || "";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return raw;
  }
  const cleanId = customer.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "guest";
  return `customer-${cleanId}@nitosi.ng`;
}
function sanitizeHttpsCheckoutUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
function timingSafeHexOrStringEqual(actual, expected) {
  if (!actual || !expected) return false;
  const aBuf = Buffer.from(actual, "utf8");
  const bBuf = Buffer.from(expected, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto8.timingSafeEqual(aBuf, bBuf);
}
function getDeterministicSandboxWebhookSecret() {
  return crypto8.createHmac("sha256", getRequiredSessionSecret()).update("nitosi-sandbox-webhook-v1").digest("hex");
}
function getSandboxWebhookSecret() {
  if (!canUseSandboxPaymentFallback()) {
    throw new ForbiddenError("Sandbox payment verification is disabled in this environment.");
  }
  return getDeterministicSandboxWebhookSecret();
}
function signSandboxWebhookPayload(_provider, reference, amountKobo) {
  return crypto8.createHmac("sha256", getSandboxWebhookSecret()).update(`${reference}:${amountKobo}`).digest("hex");
}
async function recordPaymentErrorDiagnosticBestEffort(params) {
  try {
    const db = getDb();
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (params.pendingReconciliationNote) {
      await db.execute(
        `UPDATE payments
         SET reconciliation_status = 'PENDING_RECONCILIATION',
             reconciliation_note = $1,
             last_error_code = $2,
             last_error_message = $3,
             updated_at = $4
         WHERE order_id = $5`,
        [
          params.pendingReconciliationNote.slice(0, 400),
          params.errorCode.slice(0, 80),
          params.errorMessage.slice(0, 300),
          nowIso,
          params.orderId
        ]
      );
    } else {
      await db.execute(
        `UPDATE payments
         SET last_error_code = $1,
             last_error_message = $2,
             updated_at = $3
         WHERE order_id = $4`,
        [params.errorCode.slice(0, 80), params.errorMessage.slice(0, 300), nowIso, params.orderId]
      );
    }
  } catch (err) {
    emitStructuredLog("error", "payment_diagnostic_update_failed", {
      orderId: params.orderId,
      errorCode: params.errorCode,
      message: err instanceof Error ? err.message : String(err)
    });
  }
}
function getInvalidCredentialUserMessage(provider, issue) {
  const label = provider === "PAYSTACK" ? "Paystack" : "Flutterwave";
  const expectedPrefix = provider === "PAYSTACK" ? "sk_live_... or sk_test_..." : "FLWSECK-... or FLWSECK_TEST-...";
  if (issue === "PUBLIC_KEY_USED") {
    return `${label} secret key is misconfigured (a public key was provided instead of a secret key).`;
  }
  if (issue === "WRONG_PROVIDER_KEY") {
    const other = provider === "PAYSTACK" ? "Flutterwave" : "Paystack";
    return `${label} secret key is misconfigured (a ${other} key was provided instead of a ${label} secret key).`;
  }
  if (issue === "INVALID_PREFIX") {
    return `${label} secret key has an invalid format (expected a ${label} secret key starting with ${expectedPrefix}).`;
  }
  if (issue === "CONTAINS_WHITESPACE") {
    return `${label} secret key contains invalid whitespace or formatting.`;
  }
  if (issue === "PLACEHOLDER") {
    return `${label} secret key uses a placeholder value and is not ready for checkout.`;
  }
  return `${label} credentials are invalid on the server.`;
}
async function initializeOrderPayment(customer, orderId, overrideProvider, requestId, options) {
  const cleanOrderId = orderId.trim();
  return withOrderPaymentLock(cleanOrderId, async () => {
    const db = getDb();
    const order = await db.queryOne(
      `SELECT o.id, o.customer_id, o.order_number, o.total_kobo, o.status, o.payment_status,
              o.payment_provider, o.payment_reference,
              o.requires_pharmacist_confirmation, o.requires_prescription_validation,
              p.reconciliation_status
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.id = $1
       LIMIT 1`,
      [cleanOrderId]
    );
    if (!order) throw new NotFoundError("Order not found.");
    if (order.customer_id !== customer.id) throw new ForbiddenError("Cannot initialize payment for another customer.");
    if (order.payment_status === "PAID") throw new ConflictError("Order is already paid.");
    if (order.payment_status === "REFUNDED" || order.status === "CANCELLED" || order.status === "REJECTED") {
      throw new ConflictError("This order can no longer be paid.");
    }
    const totalKobo = toInt(order.total_kobo);
    if (totalKobo <= 0) {
      throw new ConflictError("Order total must be greater than zero to initialize payment.");
    }
    const provider = overrideProvider || order.payment_provider;
    const cred = inspectGatewayCredential(provider);
    const providerLabel = provider === "PAYSTACK" ? "Paystack" : "Flutterwave";
    const envVarName = provider === "PAYSTACK" ? "PAYSTACK_SECRET_KEY" : "FLW_SECRET_KEY";
    if (!cred.configured) {
      if (!canUseSandboxPaymentFallback()) {
        emitStructuredLog("error", "payment_gateway_not_configured", {
          requestId,
          orderId: cleanOrderId,
          provider,
          keyConfigured: false,
          prefixClassification: cred.prefixClassification
        });
        await recordPaymentErrorDiagnosticBestEffort({
          orderId: cleanOrderId,
          errorCode: "PAYMENT_GATEWAY_NOT_CONFIGURED",
          errorMessage: `${envVarName} is missing in ${getAppEnvironment()} environment.`
        });
        throw new ServiceUnavailableError(
          "PAYMENT_GATEWAY_NOT_CONFIGURED",
          `${providerLabel} checkout is not configured on the server. Set ${envVarName} in environment variables.`
        );
      }
    } else if (!cred.validFormat || !cred.key) {
      emitStructuredLog("error", "payment_gateway_invalid_credential", {
        requestId,
        orderId: cleanOrderId,
        provider,
        keyConfigured: true,
        issue: cred.issue,
        prefixClassification: cred.prefixClassification
      });
      const safeMessage = getInvalidCredentialUserMessage(provider, cred.issue);
      await recordPaymentErrorDiagnosticBestEffort({
        orderId: cleanOrderId,
        errorCode: "PAYMENT_GATEWAY_AUTH_ERROR",
        errorMessage: `${cred.issue} (${cred.prefixClassification})`
      });
      throw new AppError(502, "PAYMENT_GATEWAY_AUTH_ERROR", safeMessage);
    }
    const shouldRotateReference = order.payment_status !== "PENDING" || order.status === "PAYMENT_FAILED" || provider !== order.payment_provider || order.reconciliation_status === "PENDING_RECONCILIATION";
    const paymentReference = shouldRotateReference ? generatePaymentReference(provider) : order.payment_reference;
    const restoredStatus = order.status === "PAYMENT_FAILED" ? toBool(order.requires_prescription_validation) ? "AWAITING_PRESCRIPTION_VERIFICATION" : toBool(order.requires_pharmacist_confirmation) ? "AWAITING_PHARMACY_CONFIRMATION" : "PENDING" : order.status;
    const fetchImpl = options?.fetchFn || fetch;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
    const appOrigin = resolveCheckoutOrigin(options?.requestOrigin);
    const customerEmail = resolveGatewayCustomerEmail(customer);
    const callbackUrl = `${appOrigin}/?payment_provider=${provider}&payment_ref=${encodeURIComponent(paymentReference)}&order_id=${encodeURIComponent(cleanOrderId)}`;
    let liveCheckoutUrl = null;
    if (cred.validFormat && cred.key) {
      try {
        const endpointUrl = provider === "FLUTTERWAVE" ? "https://api.flutterwave.com/v3/payments" : "https://api.paystack.co/transaction/initialize";
        const payload = provider === "FLUTTERWAVE" ? {
          tx_ref: paymentReference,
          amount: Number((totalKobo / 100).toFixed(2)),
          currency: "NGN",
          redirect_url: callbackUrl,
          customer: {
            email: customerEmail,
            name: customer.fullName,
            phonenumber: customer.phone || ""
          },
          meta: {
            orderId: cleanOrderId,
            orderNumber: order.order_number,
            customerId: customer.id
          },
          customizations: {
            title: "N\xEDt\xF2s\xED Osogbo Order",
            description: `Order ${order.order_number}`
          }
        } : {
          reference: paymentReference,
          amount: totalKobo,
          currency: "NGN",
          email: customerEmail,
          callback_url: callbackUrl,
          metadata: {
            orderId: cleanOrderId,
            orderNumber: order.order_number,
            customerId: customer.id
          }
        };
        const resp = await fetchWithTimeout(
          fetchImpl,
          endpointUrl,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cred.key}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
          },
          timeoutMs
        );
        const parsed = await parseGatewayJsonResponse(resp, provider, requestId);
        if (!parsed.ok) {
          await recordPaymentErrorDiagnosticBestEffort({
            orderId: cleanOrderId,
            errorCode: "PAYMENT_GATEWAY_INVALID_RESPONSE",
            errorMessage: `${providerLabel} returned an unreadable response (HTTP ${resp.status}).`
          });
          throw new AppError(
            502,
            "PAYMENT_GATEWAY_INVALID_RESPONSE",
            `${providerLabel} returned a malformed response while starting checkout. Please try again.`
          );
        }
        const json = parsed.data;
        const rawGatewayMessage = typeof json.message === "string" ? json.message.trim() : "";
        const gatewayAccepted = provider === "FLUTTERWAVE" ? resp.ok && json.status === "success" : resp.ok && json.status === true;
        if (!gatewayAccepted) {
          const authFailed = isGatewayAuthFailure(resp.status, rawGatewayMessage);
          const errorCode = authFailed ? "PAYMENT_GATEWAY_AUTH_ERROR" : "PAYMENT_GATEWAY_ERROR";
          emitStructuredLog("error", "payment_gateway_init_rejected", {
            requestId,
            orderId: cleanOrderId,
            provider,
            keyConfigured: true,
            prefixClassification: cred.prefixClassification,
            keyLength: cred.keyLength,
            httpStatus: resp.status,
            errorCategory: errorCode,
            gatewayMessage: rawGatewayMessage || null
          });
          await recordPaymentErrorDiagnosticBestEffort({
            orderId: cleanOrderId,
            errorCode,
            errorMessage: rawGatewayMessage || `${providerLabel} HTTP ${resp.status}`
          });
          throw new AppError(
            502,
            errorCode,
            authFailed ? `${providerLabel} gateway rejected authentication${rawGatewayMessage ? ` ("${rawGatewayMessage}")` : ""}. Please verify your ${providerLabel} secret key configuration or try another payment method.` : rawGatewayMessage || `${providerLabel} could not initialize this payment session. Please try again.`
          );
        }
        const rawCheckoutUrl = provider === "FLUTTERWAVE" ? json.data?.link : json.data?.authorization_url;
        const checkoutUrl = sanitizeHttpsCheckoutUrl(rawCheckoutUrl);
        if (!checkoutUrl) {
          emitStructuredLog("error", "payment_gateway_missing_checkout_url", {
            requestId,
            orderId: cleanOrderId,
            provider,
            httpStatus: resp.status
          });
          await recordPaymentErrorDiagnosticBestEffort({
            orderId: cleanOrderId,
            errorCode: "PAYMENT_GATEWAY_INVALID_RESPONSE",
            errorMessage: `${providerLabel} accepted initialization without a valid HTTPS checkout URL.`
          });
          throw new AppError(
            502,
            "PAYMENT_GATEWAY_INVALID_RESPONSE",
            `${providerLabel} did not return a valid secure checkout URL. Please try again.`
          );
        }
        liveCheckoutUrl = checkoutUrl;
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err instanceof GatewayTimeoutError) {
          emitStructuredLog("error", "payment_gateway_timeout", {
            requestId,
            orderId: cleanOrderId,
            provider,
            reference: paymentReference,
            prefixClassification: cred.prefixClassification
          });
          await recordPaymentErrorDiagnosticBestEffort({
            orderId: cleanOrderId,
            errorCode: "PAYMENT_GATEWAY_TIMEOUT",
            errorMessage: err.message,
            pendingReconciliationNote: `Attempted ${provider} checkout (${paymentReference}) timed out awaiting gateway response.`
          });
          throw new AppError(
            504,
            "PAYMENT_GATEWAY_TIMEOUT",
            `${providerLabel} took too long to respond. Your order is saved safely \u2014 please retry payment.`
          );
        }
        emitStructuredLog("error", "payment_gateway_network_error", {
          requestId,
          orderId: cleanOrderId,
          provider,
          prefixClassification: cred.prefixClassification,
          message: err instanceof Error ? err.message : String(err)
        });
        await recordPaymentErrorDiagnosticBestEffort({
          orderId: cleanOrderId,
          errorCode: "PAYMENT_GATEWAY_NETWORK_ERROR",
          errorMessage: err instanceof Error ? err.message : "Network error"
        });
        throw new AppError(
          502,
          "PAYMENT_GATEWAY_NETWORK_ERROR",
          `Unable to reach ${providerLabel} payment gateway right now. Please try again.`
        );
      }
    }
    const paymentMode = liveCheckoutUrl ? "LIVE" : "SANDBOX";
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    try {
      await withTransaction(async (tx) => {
        const lockedOrder = await tx.queryOne(
          "SELECT payment_status FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE",
          [cleanOrderId]
        );
        if (!lockedOrder) throw new NotFoundError("Order not found.");
        if (lockedOrder.payment_status === "PAID") {
          throw new ConflictError("Order is already paid.");
        }
        await tx.execute(
          `UPDATE orders
           SET payment_status = 'INITIALIZED',
               payment_provider = $1,
               payment_reference = $2,
               status = $3,
               updated_at = $4
           WHERE id = $5`,
          [provider, paymentReference, restoredStatus, nowIso, cleanOrderId]
        );
        await tx.execute(
          `UPDATE payments
           SET status = 'INITIALIZED',
               provider = $1,
               reference = $2,
               payment_mode = $3,
               reconciliation_status = 'NONE',
               reconciliation_note = NULL,
               last_error_code = NULL,
               last_error_message = NULL,
               updated_at = $4
           WHERE order_id = $5`,
          [provider, paymentReference, paymentMode, nowIso, cleanOrderId]
        );
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      emitStructuredLog("error", "payment_state_persistence_failed", {
        requestId,
        orderId: cleanOrderId,
        provider,
        reference: paymentReference,
        mode: paymentMode,
        message: err instanceof Error ? err.message : String(err)
      });
      if (liveCheckoutUrl) {
        await recordPaymentErrorDiagnosticBestEffort({
          orderId: cleanOrderId,
          errorCode: "PAYMENT_STATE_PERSISTENCE_ERROR",
          errorMessage: err instanceof Error ? err.message : "Failed to persist initialized payment state.",
          pendingReconciliationNote: `${provider} checkout session (${paymentReference}) was created by the gateway, but persisting INITIALIZED state failed.`
        });
      }
      throw new AppError(
        500,
        "PAYMENT_STATE_PERSISTENCE_ERROR",
        "Checkout session could not be recorded safely. Please check your order status or retry payment."
      );
    }
    await recordAuditLogSafe({
      actor: customer,
      action: "PAYMENT_INITIALIZED",
      entityType: "ORDER",
      entityId: cleanOrderId,
      requestId,
      details: `Payment initialized via ${provider} (${paymentMode}) for ${order.order_number}`,
      metadata: { provider, reference: paymentReference, amountKobo: totalKobo, mode: paymentMode }
    });
    if (liveCheckoutUrl) {
      return {
        provider,
        reference: paymentReference,
        amountKobo: totalKobo,
        currency: "NGN",
        mode: "LIVE",
        checkoutUrl: liveCheckoutUrl
      };
    }
    const sandboxSig = signSandboxWebhookPayload(provider, paymentReference, totalKobo);
    return {
      provider,
      reference: paymentReference,
      amountKobo: totalKobo,
      currency: "NGN",
      mode: "SANDBOX",
      checkoutUrl: null,
      sandboxVerificationToken: sandboxSig
    };
  });
}
var NIGERIAN_USSD_BANKS = [
  { code: "058", label: "GTBank", dialHint: "*737#" },
  { code: "044", label: "Access Bank", dialHint: "*901#" },
  { code: "011", label: "First Bank", dialHint: "*894#" },
  { code: "033", label: "UBA", dialHint: "*919#" },
  { code: "057", label: "Zenith Bank", dialHint: "*966#" },
  { code: "050", label: "Ecobank", dialHint: "*326#" }
];
async function initializeUssdBankCharge(params) {
  const bank = NIGERIAN_USSD_BANKS.find((b) => b.code === params.bankCode);
  if (!bank) {
    throw new ConflictError("Unsupported Nigerian bank USSD code.");
  }
  return withOrderPaymentLock(params.orderId.trim(), async () => {
    const db = getDb();
    const order = await db.queryOne(
      `SELECT o.id, o.customer_id, o.order_number, o.total_kobo, o.status, o.payment_status,
              o.payment_provider, o.payment_reference, p.reconciliation_status
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.id = $1 LIMIT 1`,
      [params.orderId.trim()]
    );
    if (!order) throw new NotFoundError("Order not found.");
    if (order.customer_id !== params.customerId) {
      throw new ForbiddenError("Cannot initialize USSD payment for another customer.");
    }
    if (order.payment_status === "PAID") {
      throw new ConflictError("Order is already paid.");
    }
    const totalKobo = toInt(order.total_kobo);
    if (totalKobo <= 0) {
      throw new ConflictError("Order total must be greater than zero to initialize payment.");
    }
    const cred = inspectGatewayCredential("FLUTTERWAVE");
    if (!cred.configured) {
      if (!canUseSandboxPaymentFallback()) {
        emitStructuredLog("error", "ussd_gateway_not_configured", {
          requestId: params.requestId,
          orderId: order.id,
          provider: "FLUTTERWAVE",
          keyConfigured: false
        });
        await recordPaymentErrorDiagnosticBestEffort({
          orderId: order.id,
          errorCode: "PAYMENT_GATEWAY_NOT_CONFIGURED",
          errorMessage: "FLW_SECRET_KEY is missing in environment variables."
        });
        throw new ServiceUnavailableError(
          "PAYMENT_GATEWAY_NOT_CONFIGURED",
          "Flutterwave USSD checkout is not configured on the server. Set FLW_SECRET_KEY in environment variables."
        );
      }
    } else if (!cred.validFormat || !cred.key) {
      emitStructuredLog("error", "ussd_gateway_invalid_credential", {
        requestId: params.requestId,
        orderId: order.id,
        provider: "FLUTTERWAVE",
        issue: cred.issue,
        prefixClassification: cred.prefixClassification
      });
      const safeMsg = getInvalidCredentialUserMessage("FLUTTERWAVE", cred.issue);
      await recordPaymentErrorDiagnosticBestEffort({
        orderId: order.id,
        errorCode: "PAYMENT_GATEWAY_AUTH_ERROR",
        errorMessage: `${cred.issue} (${cred.prefixClassification})`
      });
      throw new AppError(502, "PAYMENT_GATEWAY_AUTH_ERROR", safeMsg);
    }
    const shouldRotateReference = order.payment_provider !== "FLUTTERWAVE" || order.payment_status !== "PENDING" || order.status === "PAYMENT_FAILED" || order.reconciliation_status === "PENDING_RECONCILIATION";
    const paymentReference = shouldRotateReference ? generatePaymentReference("FLUTTERWAVE") : order.payment_reference;
    const email = resolveGatewayCustomerEmail({
      id: order.customer_id,
      email: params.customerEmail || ""
    });
    const fetchImpl = params.fetchFn || fetch;
    const timeoutMs = params.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
    const markUssdFailure = async (errorCode, errorMessage) => {
      const failIso = (/* @__PURE__ */ new Date()).toISOString();
      await withTransaction(async (tx) => {
        await tx.execute(
          `UPDATE orders
           SET payment_status = 'FAILED',
               payment_provider = 'FLUTTERWAVE',
               payment_reference = $1,
               updated_at = $2
           WHERE id = $3`,
          [paymentReference, failIso, order.id]
        );
        await tx.execute(
          `UPDATE payments
           SET status = 'FAILED',
               provider = 'FLUTTERWAVE',
               reference = $1,
               payment_mode = 'LIVE',
               reconciliation_status = 'NONE',
               last_error_code = $2,
               last_error_message = $3,
               failed_at = $4,
               updated_at = $4
           WHERE order_id = $5`,
          [paymentReference, errorCode.slice(0, 80), errorMessage.slice(0, 300), failIso, order.id]
        );
      });
    };
    if (cred.validFormat && cred.key) {
      try {
        const resp = await fetchWithTimeout(
          fetchImpl,
          "https://api.flutterwave.com/v3/charges?type=ussd",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cred.key}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              tx_ref: paymentReference,
              account_bank: bank.code,
              amount: Number((totalKobo / 100).toFixed(2)),
              currency: "NGN",
              email,
              phone_number: params.customerPhone,
              fullname: params.customerName || "Nitosi Customer"
            })
          },
          timeoutMs
        );
        const parsed = await parseGatewayJsonResponse(resp, "FLUTTERWAVE", params.requestId);
        if (!parsed.ok) {
          await markUssdFailure(
            "PAYMENT_GATEWAY_INVALID_RESPONSE",
            `Flutterwave USSD returned unreadable JSON (HTTP ${resp.status})`
          );
          return {
            provider: "FLUTTERWAVE",
            reference: paymentReference,
            orderNumber: order.order_number,
            amountKobo: totalKobo,
            bankCode: bank.code,
            bankLabel: bank.label,
            mode: "LIVE",
            failed: true,
            errorCode: "PAYMENT_GATEWAY_INVALID_RESPONSE",
            bankInstruction: "Bank USSD service returned an unreadable response. Please retry or choose another bank."
          };
        }
        const json = parsed.data;
        const note = json.meta?.authorization?.note || json.data?.meta?.authorization?.note || json.data?.payment_code || null;
        if (resp.ok && json.status === "success" && typeof note === "string" && note.trim().length > 0) {
          const cleanNote = note.trim();
          const nowIso2 = (/* @__PURE__ */ new Date()).toISOString();
          try {
            await withTransaction(async (tx) => {
              const lockedOrder = await tx.queryOne(
                "SELECT payment_status FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE",
                [order.id]
              );
              if (lockedOrder?.payment_status === "PAID") {
                throw new ConflictError("Order is already paid.");
              }
              await tx.execute(
                `UPDATE orders
                 SET payment_status = 'INITIALIZED',
                     payment_provider = 'FLUTTERWAVE',
                     payment_reference = $1,
                     updated_at = $2
                 WHERE id = $3`,
                [paymentReference, nowIso2, order.id]
              );
              await tx.execute(
                `UPDATE payments
                 SET status = 'INITIALIZED',
                     provider = 'FLUTTERWAVE',
                     reference = $1,
                     payment_mode = 'LIVE',
                     reconciliation_status = 'NONE',
                     reconciliation_note = NULL,
                     last_error_code = NULL,
                     last_error_message = NULL,
                     updated_at = $2
                 WHERE order_id = $3`,
                [paymentReference, nowIso2, order.id]
              );
            });
          } catch (err) {
            if (err instanceof AppError) throw err;
            await recordPaymentErrorDiagnosticBestEffort({
              orderId: order.id,
              errorCode: "PAYMENT_STATE_PERSISTENCE_ERROR",
              errorMessage: err instanceof Error ? err.message : "Failed to persist USSD initialization state.",
              pendingReconciliationNote: `Flutterwave USSD prompt (${paymentReference}) succeeded but persisting INITIALIZED state failed.`
            });
            throw new AppError(
              500,
              "PAYMENT_STATE_PERSISTENCE_ERROR",
              "USSD prompt could not be saved safely. Please check your order status before retrying."
            );
          }
          return {
            provider: "FLUTTERWAVE",
            reference: paymentReference,
            orderNumber: order.order_number,
            amountKobo: totalKobo,
            bankCode: bank.code,
            bankLabel: bank.label,
            mode: "LIVE",
            failed: false,
            bankInstruction: cleanNote
          };
        }
        const rawMsg = typeof json.message === "string" ? json.message.trim() : "";
        const authFailed = isGatewayAuthFailure(resp.status, rawMsg);
        const errorCode = !resp.ok || json.status !== "success" ? authFailed ? "PAYMENT_GATEWAY_AUTH_ERROR" : "PAYMENT_GATEWAY_ERROR" : "PAYMENT_GATEWAY_INVALID_RESPONSE";
        emitStructuredLog("error", "ussd_gateway_init_rejected", {
          requestId: params.requestId,
          orderId: order.id,
          provider: "FLUTTERWAVE",
          prefixClassification: cred.prefixClassification,
          httpStatus: resp.status,
          errorCategory: errorCode,
          gatewayMessage: rawMsg || null
        });
        await markUssdFailure(errorCode, rawMsg || `Flutterwave USSD HTTP ${resp.status}`);
        return {
          provider: "FLUTTERWAVE",
          reference: paymentReference,
          orderNumber: order.order_number,
          amountKobo: totalKobo,
          bankCode: bank.code,
          bankLabel: bank.label,
          mode: "LIVE",
          failed: true,
          errorCode,
          bankInstruction: rawMsg || "Bank USSD prompt failed. Please try another bank."
        };
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err instanceof GatewayTimeoutError) {
          emitStructuredLog("error", "ussd_gateway_timeout", {
            requestId: params.requestId,
            orderId: order.id,
            provider: "FLUTTERWAVE",
            reference: paymentReference
          });
          await recordPaymentErrorDiagnosticBestEffort({
            orderId: order.id,
            errorCode: "PAYMENT_GATEWAY_TIMEOUT",
            errorMessage: err.message,
            pendingReconciliationNote: `Attempted Flutterwave USSD charge (${paymentReference}) timed out.`
          });
          return {
            provider: "FLUTTERWAVE",
            reference: paymentReference,
            orderNumber: order.order_number,
            amountKobo: totalKobo,
            bankCode: bank.code,
            bankLabel: bank.label,
            mode: "LIVE",
            failed: true,
            errorCode: "PAYMENT_GATEWAY_TIMEOUT",
            bankInstruction: "Bank USSD request timed out. Your order is saved; retry anytime via Check an order."
          };
        }
        emitStructuredLog("error", "ussd_gateway_network_error", {
          requestId: params.requestId,
          orderId: order.id,
          provider: "FLUTTERWAVE",
          message: err instanceof Error ? err.message : String(err)
        });
        await markUssdFailure(
          "PAYMENT_GATEWAY_NETWORK_ERROR",
          err instanceof Error ? err.message : "Network error"
        );
        return {
          provider: "FLUTTERWAVE",
          reference: paymentReference,
          orderNumber: order.order_number,
          amountKobo: totalKobo,
          bankCode: bank.code,
          bankLabel: bank.label,
          mode: "LIVE",
          failed: true,
          errorCode: "PAYMENT_GATEWAY_NETWORK_ERROR",
          bankInstruction: "Bank USSD service unreachable. Your order is saved; retry anytime via Check an order."
        };
      }
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await withTransaction(async (tx) => {
      await tx.execute(
        `UPDATE orders
         SET payment_status = 'INITIALIZED',
             payment_provider = 'FLUTTERWAVE',
             payment_reference = $1,
             updated_at = $2
         WHERE id = $3`,
        [paymentReference, nowIso, order.id]
      );
      await tx.execute(
        `UPDATE payments
         SET status = 'INITIALIZED',
             provider = 'FLUTTERWAVE',
             reference = $1,
             payment_mode = 'SANDBOX',
             reconciliation_status = 'NONE',
             reconciliation_note = NULL,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = $2
         WHERE order_id = $3`,
        [paymentReference, nowIso, order.id]
      );
    });
    const sandboxSig = signSandboxWebhookPayload("FLUTTERWAVE", paymentReference, totalKobo);
    const nairaTotal = `N${Math.round(totalKobo / 100).toLocaleString("en-NG")}`;
    return {
      provider: "FLUTTERWAVE",
      reference: paymentReference,
      orderNumber: order.order_number,
      amountKobo: totalKobo,
      bankCode: bank.code,
      bankLabel: bank.label,
      mode: "SANDBOX",
      failed: false,
      bankInstruction: `SANDBOX TEST: Dial ${bank.dialHint} or confirm ${paymentReference} (${nairaTotal})`,
      sandboxVerificationToken: sandboxSig
    };
  });
}
async function recordVerifiedPaymentOutcome(params) {
  if (params.currency && params.currency.trim().toUpperCase() !== "NGN") {
    throw new ConflictError(`Unsupported payment currency (${params.currency.trim()}). Expected NGN.`);
  }
  if (!params.gatewayTransactionId || params.gatewayTransactionId.trim().length < 2) {
    throw new ConflictError("Missing valid gateway transaction identifier.");
  }
  const outcome = await withTransaction(async (tx) => {
    const duplicate = await tx.queryOne(
      "SELECT id FROM payment_webhook_events WHERE event_id = $1 LIMIT 1",
      [params.eventId]
    );
    const order = await tx.queryOne(
      `SELECT o.id, o.order_number, o.customer_id, o.total_kobo, o.status, o.payment_status,
              o.payment_provider, o.payment_reference, b.organisation_id, b.name AS business_name
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.payment_reference = $1
       LIMIT 1
       FOR UPDATE OF o`,
      [params.reference]
    );
    if (!order) throw new NotFoundError("Referenced order not found.");
    if (params.expectedCustomerId && order.customer_id !== params.expectedCustomerId) {
      throw new ForbiddenError("Cannot verify or complete payment for another customer.");
    }
    const paymentRow = await tx.queryOne(
      `SELECT id, provider, reference, amount_kobo, currency, status, payment_mode
       FROM payments
       WHERE order_id = $1
       LIMIT 1
       FOR UPDATE`,
      [order.id]
    );
    if (!paymentRow) {
      throw new ConflictError("Payment record missing for order.");
    }
    if (order.payment_provider !== paymentRow.provider || order.payment_reference !== paymentRow.reference || toInt(paymentRow.amount_kobo) !== toInt(order.total_kobo)) {
      throw new ConflictError("Order and payment records are out of sync. Manual reconciliation required.");
    }
    if (params.provider !== order.payment_provider || params.provider !== paymentRow.provider) {
      throw new ConflictError(
        `Payment provider mismatch: expected ${order.payment_provider}, received ${params.provider}.`
      );
    }
    if (params.expectedMode && paymentRow.payment_mode !== params.expectedMode) {
      throw new ForbiddenError(
        `Payment mode mismatch: ${paymentRow.payment_mode} payments cannot be settled via ${params.expectedMode} path.`
      );
    }
    if (duplicate || order.payment_status === "PAID" || order.payment_status === "REFUNDED" || paymentRow.status === "PAID" || paymentRow.status === "REFUNDED") {
      return {
        idempotentDuplicate: true,
        orderStatus: order.status,
        paymentStatus: order.payment_status,
        staffIds: [],
        order
      };
    }
    const totalKobo = toInt(order.total_kobo);
    if (params.status === "successful" && params.amountKobo !== totalKobo) {
      throw new ConflictError("Payment amount does not match server-calculated order total.");
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await tx.execute(
      `INSERT INTO payment_webhook_events (id, provider, event_id, reference, payload_json, verified, processed_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, TRUE, $6)`,
      [
        crypto8.randomUUID(),
        params.provider,
        params.eventId,
        params.reference,
        JSON.stringify({
          reference: params.reference,
          amountKobo: params.amountKobo,
          currency: (params.currency || "NGN").toUpperCase(),
          status: params.status,
          source: params.verificationSource
        }),
        nowIso
      ]
    );
    if (params.status === "successful") {
      await tx.execute(
        `UPDATE payments
         SET status = 'PAID',
             gateway_transaction_id = $1,
             paid_at = $2,
             reconciliation_status = 'RECONCILED',
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = $2
         WHERE order_id = $3`,
        [params.gatewayTransactionId.trim(), nowIso, order.id]
      );
      await tx.execute("UPDATE orders SET payment_status = 'PAID', updated_at = $1 WHERE id = $2", [
        nowIso,
        order.id
      ]);
      await tx.execute(
        "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [
          crypto8.randomUUID(),
          order.id,
          order.status,
          `Payment verified via ${params.provider} (${params.gatewayTransactionId.trim()}).`,
          params.verificationSource === "SANDBOX_COMPLETE" ? "Sandbox Payment Gateway" : "Payment Gateway",
          nowIso
        ]
      );
      const staffRes = await tx.query(
        "SELECT user_id FROM organisation_memberships WHERE organisation_id = $1",
        [order.organisation_id]
      );
      return {
        idempotentDuplicate: false,
        orderStatus: order.status,
        paymentStatus: "PAID",
        staffIds: staffRes.rows.map((s) => s.user_id),
        order
      };
    }
    await tx.execute(
      `UPDATE payments
       SET status = 'FAILED',
           gateway_transaction_id = COALESCE(NULLIF($1, ''), gateway_transaction_id),
           failed_at = $2,
           last_error_code = 'PAYMENT_FAILED',
           last_error_message = 'Gateway reported payment failed.',
           updated_at = $2
       WHERE order_id = $3`,
      [params.gatewayTransactionId.trim(), nowIso, order.id]
    );
    await tx.execute(
      "UPDATE orders SET payment_status = 'FAILED', status = 'PAYMENT_FAILED', updated_at = $1 WHERE id = $2",
      [nowIso, order.id]
    );
    return {
      idempotentDuplicate: false,
      orderStatus: "PAYMENT_FAILED",
      paymentStatus: "FAILED",
      staffIds: [],
      order
    };
  });
  if (!outcome.idempotentDuplicate && outcome.paymentStatus === "PAID") {
    for (const userId of outcome.staffIds) {
      await createNotificationSafe({
        userId,
        title: `Paid order ${outcome.order.order_number}`,
        message: "Verified payment received. Ready for team review and acceptance.",
        category: "ORDER"
      });
    }
    await createNotificationSafe({
      userId: outcome.order.customer_id,
      title: `Payment confirmed for ${outcome.order.order_number}`,
      message: `Lovely! Your order is in \u2014 ${outcome.order.business_name} has received it.`,
      category: "ORDER"
    });
    await trackAnalyticsEvent("payment_verified", "CUSTOMER", {
      provider: params.provider,
      mode: params.expectedMode || "LIVE",
      amountKobo: toInt(outcome.order.total_kobo)
    });
    await recordAuditLogSafe({
      actorId: outcome.order.customer_id,
      actorRole: "SYSTEM",
      action: "PAYMENT_CONFIRMED",
      entityType: "ORDER",
      entityId: outcome.order.id,
      requestId: params.requestId,
      details: `Payment confirmed via ${params.provider} (${params.verificationSource}) for ${outcome.order.order_number}`,
      metadata: { provider: params.provider, reference: params.reference, source: params.verificationSource }
    });
  }
  return {
    idempotentDuplicate: outcome.idempotentDuplicate,
    orderId: outcome.order.id,
    orderNumber: outcome.order.order_number,
    orderStatus: outcome.orderStatus,
    paymentStatus: outcome.paymentStatus
  };
}
async function verifyAndProcessPaymentWebhook(params) {
  const sig = params.signatureHeader?.trim() || "";
  if (params.provider === "FLUTTERWAVE") {
    const flwWebhookSecret = sanitizeGatewaySecret(process.env.FLW_WEBHOOK_HASH);
    if (!flwWebhookSecret) {
      emitStructuredLog("error", "webhook_secret_missing", {
        requestId: params.requestId,
        provider: "FLUTTERWAVE"
      });
      throw new ServiceUnavailableError(
        "PAYMENT_GATEWAY_NOT_CONFIGURED",
        "Flutterwave webhook verification is not configured on the server."
      );
    }
    if (!sig || !timingSafeHexOrStringEqual(sig, flwWebhookSecret)) {
      throw new UnauthorizedError("Invalid payment webhook signature.");
    }
  } else {
    const paystackCred = inspectGatewayCredential("PAYSTACK");
    if (!paystackCred.configured) {
      emitStructuredLog("error", "webhook_secret_missing", {
        requestId: params.requestId,
        provider: "PAYSTACK"
      });
      throw new ServiceUnavailableError(
        "PAYMENT_GATEWAY_NOT_CONFIGURED",
        "Paystack webhook verification is not configured on the server."
      );
    }
    if (!paystackCred.validFormat || !paystackCred.key) {
      emitStructuredLog("error", "webhook_secret_invalid", {
        requestId: params.requestId,
        provider: "PAYSTACK",
        issue: paystackCred.issue,
        prefixClassification: paystackCred.prefixClassification
      });
      throw new UnauthorizedError("Invalid payment webhook signature.");
    }
    if (!params.rawBody || params.rawBody.length === 0) {
      throw new UnauthorizedError("Missing raw webhook request body for signature verification.");
    }
    const expectedHmac = crypto8.createHmac("sha512", paystackCred.key).update(params.rawBody).digest("hex");
    if (!sig || !timingSafeHexOrStringEqual(sig.toLowerCase(), expectedHmac.toLowerCase())) {
      throw new UnauthorizedError("Invalid payment webhook signature.");
    }
  }
  const outcome = await recordVerifiedPaymentOutcome({
    provider: params.provider,
    eventId: params.eventId,
    reference: params.reference,
    amountKobo: params.amountKobo,
    currency: params.currency,
    gatewayTransactionId: params.gatewayTransactionId,
    status: params.status,
    verificationSource: "WEBHOOK",
    expectedMode: "LIVE",
    requestId: params.requestId
  });
  return {
    idempotentDuplicate: outcome.idempotentDuplicate,
    orderStatus: outcome.orderStatus,
    paymentStatus: outcome.paymentStatus
  };
}
async function completeSandboxPayment(params) {
  if (!canUseSandboxPaymentFallback()) {
    throw new ForbiddenError("Sandbox payment completion is disabled in this environment.");
  }
  const sig = params.sandboxSignatureHeader?.trim() || "";
  const expectedSig = signSandboxWebhookPayload(params.provider, params.reference, params.amountKobo);
  if (!sig || !timingSafeHexOrStringEqual(sig, expectedSig)) {
    throw new UnauthorizedError("Invalid sandbox payment signature.");
  }
  const outcome = await recordVerifiedPaymentOutcome({
    provider: params.provider,
    eventId: params.eventId,
    reference: params.reference,
    amountKobo: params.amountKobo,
    currency: "NGN",
    gatewayTransactionId: params.gatewayTransactionId,
    status: params.status,
    verificationSource: "SANDBOX_COMPLETE",
    expectedMode: "SANDBOX",
    expectedCustomerId: params.actor && params.actor.role !== "ADMIN" ? params.actor.id : void 0,
    requestId: params.requestId
  });
  return {
    idempotentDuplicate: outcome.idempotentDuplicate,
    orderStatus: outcome.orderStatus,
    paymentStatus: outcome.paymentStatus
  };
}
async function verifyOrderPaymentWithGateway(actor, input, requestId, options) {
  const cleanRef = input.reference.trim();
  const db = getDb();
  const order = await db.queryOne(
    `SELECT id, customer_id, order_number, total_kobo, status, payment_status, payment_provider, payment_reference
     FROM orders
     WHERE payment_reference = $1
     LIMIT 1`,
    [cleanRef]
  );
  if (!order) {
    throw new NotFoundError("Payment reference not found.");
  }
  if (input.orderId && input.orderId.trim() !== order.id) {
    throw new ConflictError("Payment reference does not match the specified order.");
  }
  if (actor.role !== "ADMIN" && order.customer_id !== actor.id) {
    throw new ForbiddenError("Cannot verify payment for another customer\u2019s order.");
  }
  const provider = input.provider || order.payment_provider;
  if (provider !== order.payment_provider) {
    throw new ConflictError(
      `Payment verification provider mismatch: order uses ${order.payment_provider}, requested ${provider}.`
    );
  }
  if (order.payment_status === "PAID") {
    return {
      idempotentDuplicate: true,
      orderId: order.id,
      orderNumber: order.order_number,
      provider,
      reference: order.payment_reference,
      orderStatus: order.status,
      paymentStatus: "PAID"
    };
  }
  const fetchImpl = options?.fetchFn || fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
  if (provider === "PAYSTACK") {
    const paystackCred = inspectGatewayCredential("PAYSTACK");
    if (!paystackCred.configured) {
      throw new ServiceUnavailableError(
        "PAYMENT_GATEWAY_NOT_CONFIGURED",
        "Paystack verification is not configured on the server. Set PAYSTACK_SECRET_KEY."
      );
    }
    if (!paystackCred.validFormat || !paystackCred.key) {
      throw new AppError(
        502,
        "PAYMENT_GATEWAY_AUTH_ERROR",
        getInvalidCredentialUserMessage("PAYSTACK", paystackCred.issue)
      );
    }
    let json;
    try {
      const resp = await fetchWithTimeout(
        fetchImpl,
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(order.payment_reference)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${paystackCred.key}` }
        },
        timeoutMs
      );
      const parsed = await parseGatewayJsonResponse(resp, "PAYSTACK", requestId);
      if (!parsed.ok) {
        throw new AppError(
          502,
          "PAYMENT_GATEWAY_INVALID_RESPONSE",
          "Paystack returned a malformed response during verification."
        );
      }
      json = parsed.data;
      if (!resp.ok || !json.status || !json.data) {
        const msg = json.message || "";
        const authErr = isGatewayAuthFailure(resp.status, msg);
        throw new AppError(
          502,
          authErr ? "PAYMENT_GATEWAY_AUTH_ERROR" : "PAYMENT_GATEWAY_ERROR",
          authErr ? `Paystack gateway rejected authentication${msg ? ` ("${msg}")` : ""}.` : msg || "Could not verify transaction with Paystack."
        );
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err instanceof GatewayTimeoutError) {
        throw new AppError(504, "PAYMENT_GATEWAY_TIMEOUT", "Paystack verification timed out. Please try again.");
      }
      throw new AppError(502, "PAYMENT_GATEWAY_NETWORK_ERROR", "Unable to reach Paystack verification endpoint.");
    }
    if (json.data.reference && json.data.reference !== order.payment_reference) {
      throw new ConflictError("Gateway verification reference mismatch.");
    }
    if (json.data.currency && json.data.currency.toUpperCase() !== "NGN") {
      throw new ConflictError("Unsupported payment currency returned by Paystack.");
    }
    const txStatus2 = String(json.data.status || "").toLowerCase();
    if (txStatus2 === "success") {
      const result = await recordVerifiedPaymentOutcome({
        provider: "PAYSTACK",
        eventId: `verify:PAYSTACK:${order.payment_reference}:${json.data.id ?? "ok"}`,
        reference: order.payment_reference,
        amountKobo: toInt(json.data.amount),
        currency: json.data.currency,
        gatewayTransactionId: String(json.data.id || order.payment_reference),
        status: "successful",
        verificationSource: "GATEWAY_VERIFY",
        expectedMode: "LIVE",
        requestId
      });
      return {
        idempotentDuplicate: result.idempotentDuplicate,
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        provider: "PAYSTACK",
        reference: order.payment_reference,
        orderStatus: result.orderStatus,
        paymentStatus: result.paymentStatus
      };
    }
    if (txStatus2 === "failed" || txStatus2 === "reversed") {
      const result = await recordVerifiedPaymentOutcome({
        provider: "PAYSTACK",
        eventId: `verify:PAYSTACK:${order.payment_reference}:failed:${json.data.id ?? "0"}`,
        reference: order.payment_reference,
        amountKobo: toInt(json.data.amount),
        currency: json.data.currency,
        gatewayTransactionId: String(json.data.id || order.payment_reference),
        status: "failed",
        verificationSource: "GATEWAY_VERIFY",
        expectedMode: "LIVE",
        requestId
      });
      return {
        idempotentDuplicate: result.idempotentDuplicate,
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        provider: "PAYSTACK",
        reference: order.payment_reference,
        orderStatus: result.orderStatus,
        paymentStatus: result.paymentStatus,
        message: "Paystack reported that this payment attempt failed."
      };
    }
    return {
      idempotentDuplicate: false,
      orderId: order.id,
      orderNumber: order.order_number,
      provider: "PAYSTACK",
      reference: order.payment_reference,
      orderStatus: order.status,
      paymentStatus: order.payment_status,
      message: "Payment has not been completed at Paystack yet. You can complete or retry payment anytime."
    };
  }
  const flwCred = inspectGatewayCredential("FLUTTERWAVE");
  if (!flwCred.configured) {
    throw new ServiceUnavailableError(
      "PAYMENT_GATEWAY_NOT_CONFIGURED",
      "Flutterwave verification is not configured on the server. Set FLW_SECRET_KEY."
    );
  }
  if (!flwCred.validFormat || !flwCred.key) {
    throw new AppError(
      502,
      "PAYMENT_GATEWAY_AUTH_ERROR",
      getInvalidCredentialUserMessage("FLUTTERWAVE", flwCred.issue)
    );
  }
  if (input.gatewayStatus?.toLowerCase() === "cancelled") {
    return {
      idempotentDuplicate: false,
      orderId: order.id,
      orderNumber: order.order_number,
      provider: "FLUTTERWAVE",
      reference: order.payment_reference,
      orderStatus: order.status,
      paymentStatus: order.payment_status,
      message: "Checkout was cancelled before payment completed. Your order stays saved so you can retry anytime."
    };
  }
  const cleanTxId = input.transactionId?.trim();
  const verifyUrl = cleanTxId && /^[A-Za-z0-9_-]+$/.test(cleanTxId) ? `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(cleanTxId)}/verify` : `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(order.payment_reference)}`;
  let flwJson;
  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      verifyUrl,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${flwCred.key}` }
      },
      timeoutMs
    );
    const parsed = await parseGatewayJsonResponse(resp, "FLUTTERWAVE", requestId);
    if (!parsed.ok) {
      throw new AppError(
        502,
        "PAYMENT_GATEWAY_INVALID_RESPONSE",
        "Flutterwave returned a malformed response during verification."
      );
    }
    flwJson = parsed.data;
    if (!resp.ok || flwJson.status !== "success" || !flwJson.data) {
      const msg = flwJson.message || "";
      const authErr = isGatewayAuthFailure(resp.status, msg);
      throw new AppError(
        502,
        authErr ? "PAYMENT_GATEWAY_AUTH_ERROR" : "PAYMENT_GATEWAY_ERROR",
        authErr ? `Flutterwave gateway rejected authentication${msg ? ` ("${msg}")` : ""}.` : msg || "Could not verify transaction with Flutterwave."
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err instanceof GatewayTimeoutError) {
      throw new AppError(504, "PAYMENT_GATEWAY_TIMEOUT", "Flutterwave verification timed out. Please try again.");
    }
    throw new AppError(502, "PAYMENT_GATEWAY_NETWORK_ERROR", "Unable to reach Flutterwave verification endpoint.");
  }
  if (flwJson.data.tx_ref && flwJson.data.tx_ref !== order.payment_reference) {
    throw new ConflictError("Gateway verification reference mismatch.");
  }
  if (flwJson.data.currency && flwJson.data.currency.toUpperCase() !== "NGN") {
    throw new ConflictError("Unsupported payment currency returned by Flutterwave.");
  }
  const paidMajor = Number(flwJson.data.charged_amount ?? flwJson.data.amount ?? 0);
  const paidKobo = Number.isFinite(paidMajor) ? Math.round(paidMajor * 100) : 0;
  const txStatus = String(flwJson.data.status || "").toLowerCase();
  if (txStatus === "successful") {
    const result = await recordVerifiedPaymentOutcome({
      provider: "FLUTTERWAVE",
      eventId: `verify:FLUTTERWAVE:${order.payment_reference}:${flwJson.data.id ?? "ok"}`,
      reference: order.payment_reference,
      amountKobo: paidKobo,
      currency: flwJson.data.currency,
      gatewayTransactionId: String(flwJson.data.id || order.payment_reference),
      status: "successful",
      verificationSource: "GATEWAY_VERIFY",
      expectedMode: "LIVE",
      requestId
    });
    return {
      idempotentDuplicate: result.idempotentDuplicate,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      provider: "FLUTTERWAVE",
      reference: order.payment_reference,
      orderStatus: result.orderStatus,
      paymentStatus: result.paymentStatus
    };
  }
  if (txStatus === "failed") {
    const result = await recordVerifiedPaymentOutcome({
      provider: "FLUTTERWAVE",
      eventId: `verify:FLUTTERWAVE:${order.payment_reference}:failed:${flwJson.data.id ?? "0"}`,
      reference: order.payment_reference,
      amountKobo: paidKobo,
      currency: flwJson.data.currency,
      gatewayTransactionId: String(flwJson.data.id || order.payment_reference),
      status: "failed",
      verificationSource: "GATEWAY_VERIFY",
      expectedMode: "LIVE",
      requestId
    });
    return {
      idempotentDuplicate: result.idempotentDuplicate,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      provider: "FLUTTERWAVE",
      reference: order.payment_reference,
      orderStatus: result.orderStatus,
      paymentStatus: result.paymentStatus,
      message: "Flutterwave reported that this payment attempt failed."
    };
  }
  return {
    idempotentDuplicate: false,
    orderId: order.id,
    orderNumber: order.order_number,
    provider: "FLUTTERWAVE",
    reference: order.payment_reference,
    orderStatus: order.status,
    paymentStatus: order.payment_status,
    message: "Payment has not been completed at Flutterwave yet. You can complete or retry payment anytime."
  };
}
async function findInconsistentPaymentRecords() {
  const db = getDb();
  const [
    initMismatchRes,
    pendingReconcileRes,
    providerRefRes,
    amountRes,
    paidAuditRes,
    paidParityRes,
    dupWebhookRes
  ] = await Promise.all([
    db.query(
      `SELECT o.id AS order_id, o.order_number, o.payment_status AS order_payment_status,
              p.status AS payment_status, o.payment_provider AS provider, o.payment_reference AS reference
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE (o.payment_status = 'INITIALIZED' AND (p.id IS NULL OR p.status <> 'INITIALIZED'))
          OR (p.status = 'INITIALIZED' AND o.payment_status <> 'INITIALIZED')`
    ),
    db.query(
      `SELECT o.id AS order_id, o.order_number, p.provider, p.reference,
              p.reconciliation_note, p.last_error_code
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE p.reconciliation_status = 'PENDING_RECONCILIATION'
       ORDER BY p.updated_at DESC`
    ),
    db.query(
      `SELECT o.id AS order_id, o.order_number, o.payment_provider AS order_provider,
              p.provider AS payment_provider, o.payment_reference AS order_reference,
              p.reference AS payment_reference
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE p.id IS NULL
          OR o.payment_provider <> p.provider
          OR o.payment_reference <> p.reference`
    ),
    db.query(
      `SELECT o.id AS order_id, o.order_number, o.total_kobo AS order_total_kobo,
              p.amount_kobo AS payment_amount_kobo
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE p.id IS NULL OR o.total_kobo <> p.amount_kobo`
    ),
    db.query(
      `SELECT o.id AS order_id, o.order_number, o.payment_status AS order_payment_status,
              p.status AS payment_status, p.payment_mode, p.gateway_transaction_id,
              COALESCE(ev.verified_count, 0)::int AS verified_events
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       LEFT JOIN (
         SELECT reference, COUNT(*) AS verified_count
         FROM payment_webhook_events
         WHERE verified = TRUE
         GROUP BY reference
       ) ev ON ev.reference = o.payment_reference
       WHERE (o.payment_status = 'PAID' OR p.status = 'PAID')
         AND (p.gateway_transaction_id IS NULL OR p.gateway_transaction_id = '' OR COALESCE(ev.verified_count, 0) = 0)`
    ),
    db.query(
      `SELECT o.id AS order_id, o.order_number, o.payment_status AS order_payment_status,
              p.status AS payment_status
       FROM orders o
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE (o.payment_status = 'PAID' AND (p.status IS NULL OR p.status <> 'PAID'))
          OR (p.status = 'PAID' AND o.payment_status <> 'PAID')`
    ),
    db.query(
      `SELECT reference, COUNT(*)::int AS event_count
       FROM payment_webhook_events
       GROUP BY reference
       HAVING COUNT(*) > 1`
    )
  ]);
  return {
    checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
    initializedOrdersWithoutInitializedPayment: initMismatchRes.rows.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: String(r.order_number),
      orderPaymentStatus: String(r.order_payment_status),
      paymentStatus: r.payment_status ? String(r.payment_status) : null,
      provider: String(r.provider),
      reference: String(r.reference)
    })),
    pendingReconciliationPayments: pendingReconcileRes.rows.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: String(r.order_number),
      provider: String(r.provider),
      reference: String(r.reference),
      reconciliationNote: r.reconciliation_note ? String(r.reconciliation_note) : null,
      lastErrorCode: r.last_error_code ? String(r.last_error_code) : null
    })),
    providerOrReferenceMismatches: providerRefRes.rows.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: String(r.order_number),
      orderProvider: String(r.order_provider),
      paymentProvider: r.payment_provider ? String(r.payment_provider) : null,
      orderReference: String(r.order_reference),
      paymentReference: r.payment_reference ? String(r.payment_reference) : null
    })),
    amountMismatches: amountRes.rows.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: String(r.order_number),
      orderTotalKobo: toInt(r.order_total_kobo),
      paymentAmountKobo: r.payment_amount_kobo !== null && r.payment_amount_kobo !== void 0 ? toInt(r.payment_amount_kobo) : null
    })),
    paidWithoutVerifiedGatewayRecord: paidAuditRes.rows.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: String(r.order_number),
      orderPaymentStatus: String(r.order_payment_status),
      paymentStatus: r.payment_status ? String(r.payment_status) : null,
      paymentMode: r.payment_mode ? String(r.payment_mode) : null,
      gatewayTransactionId: r.gateway_transaction_id ? String(r.gateway_transaction_id) : null,
      verifiedWebhookEventsCount: toInt(r.verified_events)
    })),
    paidParityMismatches: paidParityRes.rows.map((r) => ({
      orderId: String(r.order_id),
      orderNumber: String(r.order_number),
      orderPaymentStatus: String(r.order_payment_status),
      paymentStatus: r.payment_status ? String(r.payment_status) : null
    })),
    duplicateReferenceWebhookEvents: dupWebhookRes.rows.map((r) => ({
      reference: String(r.reference),
      eventCount: toInt(r.event_count)
    }))
  };
}
async function reconcilePendingPayments(actor, options) {
  const db = getDb();
  const limit = Math.max(1, Math.min(options?.limit ?? 20, 100));
  const candidatesRes = await db.query(
    `SELECT o.id AS order_id, o.order_number, o.payment_provider AS provider,
            o.payment_reference AS reference, p.reconciliation_status
     FROM orders o
     JOIN payments p ON p.order_id = o.id
     WHERE p.payment_mode = 'LIVE'
       AND o.payment_status IN ('PENDING', 'INITIALIZED')
       AND (p.reconciliation_status = 'PENDING_RECONCILIATION' OR o.payment_status = 'INITIALIZED')
     ORDER BY o.updated_at ASC
     LIMIT $1`,
    [limit]
  );
  const results = [];
  let settledCount = 0;
  let failedCount = 0;
  let unresolvedCount = 0;
  for (const candidate of candidatesRes.rows) {
    try {
      const verified = await verifyOrderPaymentWithGateway(
        actor,
        {
          reference: candidate.reference,
          orderId: candidate.order_id,
          provider: candidate.provider
        },
        options?.requestId,
        { fetchFn: options?.fetchFn, timeoutMs: options?.timeoutMs }
      );
      if (verified.paymentStatus === "PAID") {
        settledCount++;
        results.push({
          orderId: candidate.order_id,
          orderNumber: candidate.order_number,
          provider: candidate.provider,
          reference: candidate.reference,
          outcome: "SETTLED",
          detail: "Gateway confirmed successful settlement; order marked PAID."
        });
      } else if (verified.paymentStatus === "FAILED") {
        failedCount++;
        await db.execute(
          "UPDATE payments SET reconciliation_status = 'RECONCILED', reconciliation_note = 'Gateway confirmed payment failed.', updated_at = $1 WHERE order_id = $2",
          [(/* @__PURE__ */ new Date()).toISOString(), candidate.order_id]
        );
        results.push({
          orderId: candidate.order_id,
          orderNumber: candidate.order_number,
          provider: candidate.provider,
          reference: candidate.reference,
          outcome: "MARKED_FAILED",
          detail: "Gateway confirmed transaction failed."
        });
      } else {
        unresolvedCount++;
        results.push({
          orderId: candidate.order_id,
          orderNumber: candidate.order_number,
          provider: candidate.provider,
          reference: candidate.reference,
          outcome: "STILL_PENDING",
          detail: verified.message || "Gateway shows payment is not completed yet."
        });
      }
    } catch (err) {
      unresolvedCount++;
      const message = err instanceof Error ? err.message : "Unable to confirm gateway outcome.";
      await recordPaymentErrorDiagnosticBestEffort({
        orderId: candidate.order_id,
        errorCode: err instanceof AppError ? err.code : "RECONCILIATION_UNRESOLVED",
        errorMessage: message,
        pendingReconciliationNote: `Reconciliation check could not establish outcome for ${candidate.provider} (${candidate.reference}): ${message}`
      });
      results.push({
        orderId: candidate.order_id,
        orderNumber: candidate.order_number,
        provider: candidate.provider,
        reference: candidate.reference,
        outcome: "UNRESOLVED",
        detail: message
      });
    }
  }
  return {
    checkedCount: candidatesRes.rows.length,
    settledCount,
    failedCount,
    unresolvedCount,
    results
  };
}
async function refundOrderPayment(actor, orderId, reason, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const order = await withTransaction(async (tx) => {
    const found = await tx.queryOne("SELECT id, order_number, customer_id, payment_status FROM orders WHERE id = $1 LIMIT 1 FOR UPDATE", [
      orderId
    ]);
    if (!found) throw new NotFoundError("Order not found.");
    if (found.payment_status !== "PAID") {
      throw new ConflictError("Only paid orders can be refunded.");
    }
    await tx.execute("UPDATE payments SET status = 'REFUNDED', updated_at = $1 WHERE order_id = $2", [
      nowIso,
      orderId
    ]);
    await tx.execute("UPDATE orders SET payment_status = 'REFUNDED', status = 'CANCELLED', updated_at = $1 WHERE id = $2", [
      nowIso,
      orderId
    ]);
    await recordAuditLogSafe(
      {
        actor,
        action: "PAYMENT_REFUNDED",
        entityType: "ORDER",
        entityId: orderId,
        requestId,
        details: reason
      },
      tx
    );
    return found;
  });
  await createNotificationSafe({
    userId: order.customer_id,
    title: `Refund processed for ${order.order_number}`,
    message: reason,
    category: "ORDER"
  });
  return { status: "REFUNDED" };
}
async function getGatewayDiagnostics(options) {
  const paystackCred = inspectGatewayCredential("PAYSTACK");
  const flwCred = inspectGatewayCredential("FLUTTERWAVE");
  const flwWebhookConfigured = Boolean(sanitizeGatewaySecret(process.env.FLW_WEBHOOK_HASH));
  const paystackDiag = {
    envVar: "PAYSTACK_SECRET_KEY",
    configured: paystackCred.configured,
    validFormat: paystackCred.validFormat,
    issue: paystackCred.issue,
    prefixClassification: paystackCred.prefixClassification,
    keyLength: paystackCred.keyLength,
    webhookSecretConfigured: Boolean(paystackCred.key)
  };
  const flwDiag = {
    envVar: "FLW_SECRET_KEY",
    configured: flwCred.configured,
    validFormat: flwCred.validFormat,
    issue: flwCred.issue,
    prefixClassification: flwCred.prefixClassification,
    keyLength: flwCred.keyLength,
    webhookSecretConfigured: flwWebhookConfigured
  };
  if (options?.probe) {
    const fetchImpl = options.fetchFn || fetch;
    const timeoutMs = options.timeoutMs ?? 8e3;
    if (paystackCred.validFormat && paystackCred.key) {
      try {
        const resp = await fetchWithTimeout(
          fetchImpl,
          "https://api.paystack.co/transaction?perPage=1",
          {
            method: "GET",
            headers: { Authorization: `Bearer ${paystackCred.key}` }
          },
          timeoutMs
        );
        const parsed = await parseGatewayJsonResponse(resp, "PAYSTACK");
        const msg = parsed.ok && typeof parsed.data.message === "string" ? parsed.data.message : null;
        paystackDiag.liveProbe = {
          attempted: true,
          ok: Boolean(resp.ok && parsed.ok && parsed.data.status === true),
          httpStatus: resp.status,
          gatewayMessage: msg
        };
      } catch (err) {
        paystackDiag.liveProbe = {
          attempted: true,
          ok: false,
          httpStatus: null,
          gatewayMessage: err instanceof Error ? err.message : "Probe request failed"
        };
      }
    } else {
      paystackDiag.liveProbe = {
        attempted: false,
        ok: false,
        httpStatus: null,
        gatewayMessage: paystackCred.configured ? `Skipped due to ${paystackCred.issue}` : "PAYSTACK_SECRET_KEY missing"
      };
    }
    if (flwCred.validFormat && flwCred.key) {
      try {
        const resp = await fetchWithTimeout(
          fetchImpl,
          "https://api.flutterwave.com/v3/banks/NG",
          {
            method: "GET",
            headers: { Authorization: `Bearer ${flwCred.key}` }
          },
          timeoutMs
        );
        const parsed = await parseGatewayJsonResponse(resp, "FLUTTERWAVE");
        const msg = parsed.ok && typeof parsed.data.message === "string" ? parsed.data.message : null;
        flwDiag.liveProbe = {
          attempted: true,
          ok: Boolean(resp.ok && parsed.ok && parsed.data.status === "success"),
          httpStatus: resp.status,
          gatewayMessage: msg
        };
      } catch (err) {
        flwDiag.liveProbe = {
          attempted: true,
          ok: false,
          httpStatus: null,
          gatewayMessage: err instanceof Error ? err.message : "Probe request failed"
        };
      }
    } else {
      flwDiag.liveProbe = {
        attempted: false,
        ok: false,
        httpStatus: null,
        gatewayMessage: flwCred.configured ? `Skipped due to ${flwCred.issue}` : "FLW_SECRET_KEY missing"
      };
    }
  }
  return {
    environment: getAppEnvironment(),
    vercelEnv: process.env.VERCEL_ENV?.trim() || null,
    nodeEnv: process.env.NODE_ENV?.trim() || null,
    sandboxFallbackEnabled: canUseSandboxPaymentFallback(),
    paystack: paystackDiag,
    flutterwave: flwDiag
  };
}

// src/server/services/orderService.ts
async function hydrateOrders(orderRows) {
  if (orderRows.length === 0) return [];
  const db = getDb();
  const orderIds = orderRows.map((o) => String(o.id));
  const [itemsRes, historyRes, deliveryRes] = await Promise.all([
    db.query("SELECT * FROM order_items WHERE order_id = ANY($1::text[])", [orderIds]),
    db.query("SELECT * FROM order_status_history WHERE order_id = ANY($1::text[]) ORDER BY created_at ASC", [orderIds]),
    db.query(
      `SELECT d.*, p.name AS partner_name, p.phone AS partner_phone
       FROM delivery_requests d
       JOIN delivery_partners p ON p.id = d.partner_id
       WHERE d.order_id = ANY($1::text[])`,
      [orderIds]
    )
  ]);
  const itemsMap = /* @__PURE__ */ new Map();
  for (const i of itemsRes.rows) {
    const oid = String(i.order_id);
    const list = itemsMap.get(oid) || [];
    list.push({
      id: String(i.id),
      menuItemId: i.menu_item_id ? String(i.menu_item_id) : null,
      pharmacyProductId: i.pharmacy_product_id ? String(i.pharmacy_product_id) : null,
      itemName: String(i.item_name),
      unitPriceKobo: toInt(i.unit_price_kobo),
      quantity: toInt(i.quantity),
      lineTotalKobo: toInt(i.line_total_kobo)
    });
    itemsMap.set(oid, list);
  }
  const historyMap = /* @__PURE__ */ new Map();
  for (const h of historyRes.rows) {
    const oid = String(h.order_id);
    const list = historyMap.get(oid) || [];
    list.push({
      id: String(h.id),
      status: h.status,
      note: String(h.note || ""),
      actorName: String(h.actor_name),
      createdAt: toIso(h.created_at)
    });
    historyMap.set(oid, list);
  }
  const deliveryMap = /* @__PURE__ */ new Map();
  for (const dRow of deliveryRes.rows) {
    deliveryMap.set(String(dRow.order_id), {
      id: String(dRow.id),
      partnerName: String(dRow.partner_name),
      partnerPhone: String(dRow.partner_phone),
      status: dRow.status,
      estimatedMinutes: toInt(dRow.estimated_minutes),
      isApproachingDestination: toBool(dRow.is_approaching_destination),
      proofNote: dRow.proof_note ? String(dRow.proof_note) : null,
      issueReport: dRow.issue_report ? String(dRow.issue_report) : null,
      updatedAt: toIso(dRow.updated_at)
    });
  }
  return orderRows.map((o) => {
    const orderId = String(o.id);
    return {
      id: orderId,
      orderNumber: String(o.order_number),
      orderCategory: o.order_category || "RESTAURANT",
      orderChannel: o.order_channel === "USSD" ? "USSD" : "WEB",
      customerId: String(o.customer_id),
      customerName: String(o.customer_name),
      customerPhone: String(o.customer_phone),
      businessId: String(o.business_id),
      businessName: String(o.business_name),
      businessSlug: String(o.business_slug),
      businessPhone: String(o.business_phone || ""),
      businessArea: String(o.business_area || o.delivery_area),
      fulfilmentMethod: o.fulfilment_method,
      deliveryArea: String(o.delivery_area),
      deliveryAddress: String(o.delivery_address),
      deliveryInstructions: String(o.delivery_instructions || ""),
      requiresPharmacistConfirmation: toBool(o.requires_pharmacist_confirmation),
      requiresPrescriptionValidation: toBool(o.requires_prescription_validation),
      prescriptionReference: o.prescription_reference ? String(o.prescription_reference) : null,
      prescriptionVerified: toBool(o.prescription_verified),
      subtotalKobo: toInt(o.subtotal_kobo),
      deliveryFeeKobo: toInt(o.delivery_fee_kobo),
      serviceFeeKobo: toInt(o.service_fee_kobo),
      totalKobo: toInt(o.total_kobo),
      status: o.status,
      paymentStatus: o.payment_status,
      paymentProvider: o.payment_provider,
      paymentReference: String(o.payment_reference),
      createdAt: toIso(o.created_at),
      updatedAt: toIso(o.updated_at),
      items: itemsMap.get(orderId) || [],
      history: historyMap.get(orderId) || [],
      delivery: deliveryMap.get(orderId) || null
    };
  });
}
async function createOrder(customer, input, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const orderId = crypto9.randomUUID();
  const orderNumber = `ORD-OSG-${crypto9.randomBytes(3).toString("hex").toUpperCase()}`;
  const paymentReference = generatePaymentReference(input.paymentProvider);
  const businessId = input.businessId.trim();
  if (!businessId) {
    throw new ConflictError("Business identifier is required.");
  }
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const intentId = input.intentId?.trim() || null;
  const orderChannel = input.orderChannel === "USSD" ? "USSD" : "WEB";
  const ussdSessionId = input.ussdSessionId?.trim() || null;
  const pharmacyCheckoutEnabled = await isPharmacyCheckoutEnabled();
  const { row, wasExisting } = await withTransaction(async (tx) => {
    if (idempotencyKey) {
      const existingByKey = await tx.queryOne(
        `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
                b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
         FROM orders o
         JOIN users u ON u.id = o.customer_id
         JOIN businesses b ON b.id = o.business_id
         WHERE o.customer_id = $1 AND o.idempotency_key = $2 LIMIT 1`,
        [customer.id, idempotencyKey]
      );
      if (existingByKey) {
        return { row: existingByKey, wasExisting: true };
      }
    }
    if (intentId) {
      const intentRow = await tx.queryOne("SELECT id, user_id, consumed_order_id FROM purchase_intents WHERE id = $1 LIMIT 1", [intentId]);
      if (intentRow) {
        if (intentRow.user_id && intentRow.user_id !== customer.id) {
          throw new ForbiddenError("Cannot place order using another customer\u2019s saved selection.");
        }
        if (intentRow.consumed_order_id) {
          const consumedOrder = await tx.queryOne(
            `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
                    b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
             FROM orders o
             JOIN users u ON u.id = o.customer_id
             JOIN businesses b ON b.id = o.business_id
             WHERE o.id = $1 LIMIT 1`,
            [intentRow.consumed_order_id]
          );
          if (consumedOrder) {
            return { row: consumedOrder, wasExisting: true };
          }
        }
      }
    }
    if (input.customerPhone && input.customerPhone.trim().length >= 10) {
      await tx.execute("UPDATE users SET phone = $1, updated_at = $2 WHERE id = $3", [
        input.customerPhone.trim(),
        nowIso,
        customer.id
      ]);
    }
    const biz = await tx.queryOne("SELECT id, name, organisation_id, type, verification_status FROM businesses WHERE id = $1 LIMIT 1", [
      businessId
    ]);
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.verification_status === "SUSPENDED") {
      throw new ConflictError("This business is currently suspended.");
    }
    const isPharmacy = biz.type === "PHARMACY";
    const orderCategory = isPharmacy ? "PHARMACY" : "RESTAURANT";
    let requiresPharmacistConfirmation = false;
    let requiresPrescriptionValidation = false;
    let initialStatus = "PENDING";
    const prescriptionRef = input.prescriptionReference?.trim() || null;
    const resolvedItems = [];
    if (isPharmacy) {
      if (!pharmacyCheckoutEnabled) {
        throw new ForbiddenError(
          "Online pharmaceutical ordering is currently disabled under N\xEDt\xF2s\xED regulatory configuration. Please submit an availability enquiry to the pharmacy instead."
        );
      }
      if (biz.verification_status !== "VERIFIED") {
        throw new ForbiddenError(
          "Only verified licensed pharmacies may accept online pharmaceutical orders. Submit an availability enquiry instead."
        );
      }
      for (const reqItem of input.items) {
        if (!Number.isInteger(reqItem.quantity) || reqItem.quantity < 1 || reqItem.quantity > 25) {
          throw new ConflictError("Item quantity must be a whole number between 1 and 25.");
        }
        const pharmacyProductId = reqItem.pharmacyProductId?.trim() || "";
        if (!pharmacyProductId) {
          throw new ConflictError("Pharmacy orders must reference valid pharmacy products.");
        }
        const p = await tx.queryOne(
          `SELECT id, name, strength_or_pack, indicative_price_kobo, stock_quantity,
                  availability_confidence, requires_pharmacist_review, requires_prescription,
                  regulatory_classification, listing_status
           FROM pharmacy_products
           WHERE id = $1 AND business_id = $2 LIMIT 1`,
          [pharmacyProductId, biz.id]
        );
        if (!p) {
          throw new NotFoundError(`Pharmacy product ${pharmacyProductId} does not belong to ${biz.name}.`);
        }
        if (p.regulatory_classification === "PROHIBITED_CONTROLLED") {
          throw new ForbiddenError(
            `${p.name} is a controlled substance and is strictly prohibited from online sale or delivery.`
          );
        }
        if (p.regulatory_classification === "NOT_APPROVED" || p.listing_status !== "ACTIVE") {
          throw new ForbiddenError(
            `${p.name} has not received administrative approval for online pharmaceutical ordering.`
          );
        }
        const stockQty = toInt(p.stock_quantity);
        if (p.availability_confidence === "UNAVAILABLE" || stockQty < reqItem.quantity) {
          throw new ConflictError(`${p.name} does not have sufficient confirmed stock (${stockQty} available).`);
        }
        const unitPrice = p.indicative_price_kobo !== null ? toInt(p.indicative_price_kobo) : 0;
        if (unitPrice <= 0) {
          throw new ConflictError(`${p.name} requires an availability quote before ordering.`);
        }
        if (toBool(p.requires_prescription) || p.regulatory_classification === "REQUIRES_PRESCRIPTION") {
          requiresPrescriptionValidation = true;
        }
        if (toBool(p.requires_pharmacist_review) || p.regulatory_classification === "REQUIRES_PHARMACIST_REVIEW" || p.availability_confidence === "AWAITING_CONFIRMATION") {
          requiresPharmacistConfirmation = true;
        }
        const stockUpdate = await tx.execute(
          "UPDATE pharmacy_products SET stock_quantity = stock_quantity - $1, updated_at = $2 WHERE id = $3 AND stock_quantity >= $4",
          [reqItem.quantity, nowIso, p.id, reqItem.quantity]
        );
        if (stockUpdate.rowCount === 0) {
          throw new ConflictError(`${p.name} just ran out of available stock.`);
        }
        resolvedItems.push({
          menuItemId: null,
          pharmacyProductId: p.id,
          itemName: `${p.name} (${p.strength_or_pack})`,
          unitPriceKobo: unitPrice,
          quantity: reqItem.quantity,
          lineTotalKobo: unitPrice * reqItem.quantity
        });
      }
      if (requiresPrescriptionValidation && (!prescriptionRef || prescriptionRef.length < 4)) {
        throw new ConflictError(
          "A prescription reference from your prescribing clinician is required to order prescription-only medicines."
        );
      }
      if (requiresPrescriptionValidation) {
        initialStatus = "AWAITING_PRESCRIPTION_VERIFICATION";
      } else if (requiresPharmacistConfirmation) {
        initialStatus = "AWAITING_PHARMACY_CONFIRMATION";
      }
    } else {
      for (const reqItem of input.items) {
        if (!Number.isInteger(reqItem.quantity) || reqItem.quantity < 1 || reqItem.quantity > 25) {
          throw new ConflictError("Item quantity must be a whole number between 1 and 25.");
        }
        const menuItemId = reqItem.menuItemId?.trim() || "";
        if (!menuItemId) {
          throw new ConflictError("Menu orders must reference valid menu items.");
        }
        const m = await tx.queryOne("SELECT id, name, price_kobo, is_available FROM menu_items WHERE id = $1 AND business_id = $2 LIMIT 1", [
          menuItemId,
          biz.id
        ]);
        if (!m) throw new NotFoundError(`Menu item ${menuItemId} does not belong to ${biz.name}.`);
        if (!toBool(m.is_available)) throw new ConflictError(`${m.name} is currently marked unavailable.`);
        const unitPrice = toInt(m.price_kobo);
        resolvedItems.push({
          menuItemId: m.id,
          pharmacyProductId: null,
          itemName: m.name,
          unitPriceKobo: unitPrice,
          quantity: reqItem.quantity,
          lineTotalKobo: unitPrice * reqItem.quantity
        });
      }
    }
    const totals = calculateOrderTotalsKobo({
      lineItems: resolvedItems.map((i) => ({ unitPriceKobo: i.unitPriceKobo, quantity: i.quantity })),
      fulfilmentMethod: input.fulfilmentMethod,
      deliveryArea: input.deliveryArea
    });
    await tx.execute(
      `INSERT INTO orders (
        id, order_number, order_category, order_channel, ussd_session_id,
        customer_id, business_id, fulfilment_method,
        delivery_area, delivery_address, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        prescription_reference, prescription_verified,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference, idempotency_key,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, FALSE, $15, $16, $17, $18, $19, 'PENDING', $20, $21, $22, $23, $24)`,
      [
        orderId,
        orderNumber,
        orderCategory,
        orderChannel,
        ussdSessionId,
        customer.id,
        biz.id,
        input.fulfilmentMethod,
        input.deliveryArea,
        input.deliveryAddress,
        input.deliveryInstructions,
        requiresPharmacistConfirmation,
        requiresPrescriptionValidation,
        prescriptionRef,
        totals.subtotalKobo,
        totals.deliveryFeeKobo,
        totals.serviceFeeKobo,
        totals.totalKobo,
        initialStatus,
        input.paymentProvider,
        paymentReference,
        idempotencyKey,
        nowIso,
        nowIso
      ]
    );
    if (intentId) {
      await tx.execute(
        "UPDATE purchase_intents SET user_id = $1, consumed_order_id = $2, consumed_at = $3, updated_at = $4 WHERE id = $5",
        [customer.id, orderId, nowIso, nowIso, intentId]
      );
    }
    for (const item of resolvedItems) {
      await tx.execute(
        "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [
          crypto9.randomUUID(),
          orderId,
          item.menuItemId,
          item.pharmacyProductId,
          item.itemName,
          item.unitPriceKobo,
          item.quantity,
          item.lineTotalKobo
        ]
      );
    }
    const initialNote = isPharmacy ? requiresPrescriptionValidation ? "Lovely! Your pharmacy order is in and queued for pharmacist prescription verification." : requiresPharmacistConfirmation ? "Lovely! Your pharmacy order is in and awaiting pharmacist shelf confirmation." : "Lovely! Your pharmacy order is in and awaiting payment confirmation." : "Lovely! Your order is in and awaiting payment verification.";
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto9.randomUUID(), orderId, initialStatus, initialNote, customer.fullName, nowIso]
    );
    const initialCred = inspectGatewayCredential(input.paymentProvider);
    const initialPaymentMode = canUseSandboxPaymentFallback() && !initialCred.configured ? "SANDBOX" : "LIVE";
    await tx.execute(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, payment_mode, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'NGN', 'PENDING', $6, $7, $8)`,
      [
        crypto9.randomUUID(),
        orderId,
        input.paymentProvider,
        paymentReference,
        totals.totalKobo,
        initialPaymentMode,
        nowIso,
        nowIso
      ]
    );
    const fullRow = await tx.queryOne(
      `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
              b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1`,
      [orderId]
    );
    return { row: fullRow, wasExisting: false };
  });
  const order = (await hydrateOrders([row]))[0];
  if (!wasExisting) {
    await trackAnalyticsEvent("order_created", customer.role, {
      orderCategory: order.orderCategory,
      fulfilmentMethod: input.fulfilmentMethod,
      totalKobo: order.totalKobo
    });
    await recordAuditLogSafe({
      actor: customer,
      action: "ORDER_CREATED",
      entityType: "ORDER",
      entityId: order.id,
      requestId,
      details: `Order ${order.orderNumber} (${order.orderCategory}) created for ${order.businessName}`,
      metadata: { orderNumber: order.orderNumber, totalKobo: order.totalKobo }
    });
  }
  return order;
}
async function listCustomerOrders(customerId) {
  const db = getDb();
  const rowsRes = await db.query(
    `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM orders o
     JOIN users u ON u.id = o.customer_id
     JOIN businesses b ON b.id = o.business_id
     WHERE o.customer_id = $1
     ORDER BY o.created_at DESC`,
    [customerId]
  );
  return hydrateOrders(rowsRes.rows);
}
async function listMerchantOrders(organisationId) {
  const db = getDb();
  const rowsRes = await db.query(
    `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM orders o
     JOIN users u ON u.id = o.customer_id
     JOIN businesses b ON b.id = o.business_id
     WHERE b.organisation_id = $1
     ORDER BY CASE WHEN o.status IN (
       'PENDING','AWAITING_PHARMACY_CONFIRMATION','AWAITING_PRESCRIPTION_VERIFICATION',
       'ACCEPTED','PREPARING','READY','READY_FOR_COLLECTION','READY_FOR_DISPATCH','OUT_FOR_DELIVERY'
     ) THEN 0 ELSE 1 END, o.created_at DESC`,
    [organisationId]
  );
  return hydrateOrders(rowsRes.rows);
}
async function transitionMerchantOrderStatus(merchantUser, organisationId, orderId, nextStatus, note, options) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const { fullRow, prevStatus, customerId, orderNumber, businessName } = await withTransaction(async (tx) => {
    const row = await tx.queryOne(
      `SELECT o.id, o.order_number, o.order_category, o.customer_id, o.status, o.payment_status,
              o.fulfilment_method, o.delivery_area, o.requires_prescription_validation, o.prescription_verified,
              b.organisation_id, b.name AS business_name
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1 LIMIT 1`,
      [orderId]
    );
    if (!row) throw new NotFoundError("Order not found.");
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError("Cannot update another business\u2019s order.");
    }
    if (!canTransitionOrder(row.status, nextStatus)) {
      throw new ConflictError(`Order cannot transition from ${row.status} to ${nextStatus}.`);
    }
    if (nextStatus === "ACCEPTED" && row.payment_status !== "PAID") {
      throw new ConflictError("Cannot accept order before payment is verified server-side.");
    }
    if (row.status === "AWAITING_PRESCRIPTION_VERIFICATION" && nextStatus === "ACCEPTED" && !options?.verifyPrescription) {
      throw new ConflictError(
        "A pharmacist must explicitly verify the customer\u2019s prescription before accepting this order."
      );
    }
    if (nextStatus === "REJECTED" && (!note || note.trim().length < 3)) {
      throw new ConflictError("Provide a short reason when declining an order.");
    }
    const markPrescriptionVerified = Boolean(options?.verifyPrescription) || toBool(row.prescription_verified);
    await tx.execute("UPDATE orders SET status = $1, prescription_verified = $2, updated_at = $3 WHERE id = $4", [
      nextStatus,
      markPrescriptionVerified,
      nowIso,
      orderId
    ]);
    if (row.order_category === "PHARMACY" && (nextStatus === "REJECTED" || nextStatus === "CANCELLED")) {
      const itemsRes = await tx.query(
        "SELECT pharmacy_product_id, quantity FROM order_items WHERE order_id = $1 AND pharmacy_product_id IS NOT NULL",
        [orderId]
      );
      for (const item of itemsRes.rows) {
        await tx.execute("UPDATE pharmacy_products SET stock_quantity = stock_quantity + $1, updated_at = $2 WHERE id = $3", [
          toInt(item.quantity),
          nowIso,
          item.pharmacy_product_id
        ]);
      }
    }
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        crypto9.randomUUID(),
        orderId,
        nextStatus,
        note || `Status updated to ${nextStatus.replace(/_/g, " ").toLowerCase()}`,
        merchantUser.fullName,
        nowIso
      ]
    );
    if ((nextStatus === "READY" || nextStatus === "READY_FOR_DISPATCH") && row.fulfilment_method === "DELIVERY") {
      await assignPartnerDeliveryForOrder(tx, orderId, row.delivery_area);
    }
    if (nextStatus === "OUT_FOR_DELIVERY") {
      await tx.execute("UPDATE delivery_requests SET status = 'IN_TRANSIT', updated_at = $1 WHERE order_id = $2", [
        nowIso,
        orderId
      ]);
    }
    if (nextStatus === "DELIVERED") {
      await tx.execute(
        "UPDATE delivery_requests SET status = 'DELIVERED', is_approaching_destination = FALSE, proof_note = COALESCE(proof_note, 'Delivered! Handed to recipient.'), updated_at = $1 WHERE order_id = $2",
        [nowIso, orderId]
      );
    }
    const updatedRow = await tx.queryOne(
      `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
              b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1`,
      [orderId]
    );
    return {
      fullRow: updatedRow,
      prevStatus: row.status,
      customerId: row.customer_id,
      orderNumber: row.order_number,
      businessName: row.business_name
    };
  });
  const friendlyMsg = nextStatus === "ACCEPTED" ? `Good news! ${businessName} accepted your order.` : nextStatus === "READY" || nextStatus === "READY_FOR_COLLECTION" || nextStatus === "READY_FOR_DISPATCH" ? `Almost there. Your order from ${businessName} is ready.` : nextStatus === "OUT_FOR_DELIVERY" ? `Your order from ${businessName} is on its way!` : nextStatus === "DELIVERED" ? `Delivered! Hope everything from ${businessName} helps you well.` : `${businessName} updated your order status to ${nextStatus.replace(/_/g, " ").toLowerCase()}.`;
  await createNotificationSafe({
    userId: customerId,
    title: `Order ${orderNumber} update`,
    message: friendlyMsg,
    category: "ORDER"
  });
  await recordAuditLogSafe({
    actor: merchantUser,
    action: "ORDER_STATUS_CHANGED",
    entityType: "ORDER",
    entityId: orderId,
    requestId: options?.requestId,
    details: `Order ${orderNumber}: ${prevStatus} -> ${nextStatus}`,
    metadata: { prevStatus, nextStatus }
  });
  return (await hydrateOrders([fullRow]))[0];
}

// src/server/services/verificationService.ts
import crypto11 from "node:crypto";
import path from "node:path";

// src/server/services/storageService.ts
import crypto10 from "node:crypto";
var MAX_VERIFICATION_IMAGE_BYTES = 5 * 1024 * 1024;
var ALLOWED_MIME_TYPES = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp"]);
var EXT_BY_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};
function detectImageMimeFromMagicBytes(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) {
    return "image/jpeg";
  }
  if (buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71 && buf[4] === 13 && buf[5] === 10 && buf[6] === 26 && buf[7] === 10) {
    return "image/png";
  }
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}
function validateVerificationImageBuffer(params) {
  if (!Buffer.isBuffer(params.buffer) || params.buffer.length === 0) {
    throw new AppError(400, "EMPTY_FILE", "Uploaded photograph file is empty.");
  }
  if (params.buffer.length > MAX_VERIFICATION_IMAGE_BYTES) {
    throw new AppError(
      413,
      "FILE_TOO_LARGE",
      "Photograph exceeds the 5 MB maximum upload limit. Please compress or choose a smaller image."
    );
  }
  const detectedMime = detectImageMimeFromMagicBytes(params.buffer);
  if (!detectedMime) {
    throw new AppError(
      400,
      "UNSUPPORTED_IMAGE_FORMAT",
      "Unsupported file format. Please upload a valid JPEG, PNG, or WebP photograph."
    );
  }
  const normalizedDeclared = params.declaredMimeType?.split(";")[0]?.trim().toLowerCase();
  if (normalizedDeclared && normalizedDeclared !== "application/octet-stream" && (!ALLOWED_MIME_TYPES.has(normalizedDeclared) || normalizedDeclared !== detectedMime)) {
    throw new AppError(
      400,
      "MIME_MISMATCH",
      "Image content does not match declared file format. Upload a genuine JPEG, PNG, or WebP photo."
    );
  }
  const ext = EXT_BY_MIME[detectedMime];
  const storageKey = `${crypto10.randomUUID()}.${ext}`;
  return {
    storageKey,
    mimeType: detectedMime,
    sizeBytes: params.buffer.length
  };
}
async function saveVerificationImageBlob(params, executor) {
  const db = executor ?? getDb();
  await db.execute(
    `INSERT INTO business_verification_photo_blobs (storage_key, mime_type, size_bytes, data, created_at)
     VALUES ($1, $2, $3, $4, NOW())`,
    [params.storageKey, params.mimeType, params.buffer.length, params.buffer]
  );
}
async function readVerificationImage(storageKey, executor) {
  if (!/^[a-zA-Z0-9._-]+$/.test(storageKey)) {
    return null;
  }
  const db = executor ?? getDb();
  const row = await db.queryOne(
    "SELECT data FROM business_verification_photo_blobs WHERE storage_key = $1",
    [storageKey]
  );
  if (!row || !row.data) return null;
  return Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
}
async function deleteVerificationImage(storageKey, executor) {
  try {
    const db = executor ?? getDb();
    await db.execute("DELETE FROM business_verification_photo_blobs WHERE storage_key = $1", [storageKey]);
  } catch {
  }
}

// src/server/services/verificationService.ts
var CATEGORY_MAP = {
  PHARMACY: { businessType: "PHARMACY", categoryLabel: "Community Pharmacy" },
  RESTAURANT: { businessType: "RESTAURANT", categoryLabel: "Independent Kitchen" },
  RETAIL: { businessType: "LOCAL_BUSINESS", categoryLabel: "Retail Store" },
  OTHER_LOCAL_BUSINESS: { businessType: "LOCAL_BUSINESS", categoryLabel: "Other Local Business" }
};
function sanitizeFilename(raw) {
  const base = path.basename(raw || "premises.jpg").replace(/[^\w.-]+/g, "_");
  return base.slice(0, 120) || "premises.jpg";
}
function mapPhotoRow(r) {
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    verificationId: r.verification_id ? String(r.verification_id) : null,
    originalFilename: String(r.original_filename),
    mimeType: String(r.mime_type),
    sizeBytes: toInt(r.size_bytes),
    createdAt: toIso(r.created_at)
  };
}
async function getLatestVerificationForBusiness(businessId) {
  const db = getDb();
  const row = await db.queryOne(
    `SELECT bv.*, u.email AS reviewer_email
     FROM business_verifications bv
     LEFT JOIN users u ON u.id = bv.reviewer_id
     WHERE bv.business_id = $1
     ORDER BY COALESCE(bv.reviewed_at, bv.submitted_at, bv.created_at) DESC, bv.created_at DESC, bv.id DESC
     LIMIT 1`,
    [businessId]
  );
  if (!row) return null;
  const photoRes = await db.query(
    `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, created_at
     FROM business_verification_photos
     WHERE business_id = $1 AND verification_id = $2
     ORDER BY created_at ASC`,
    [businessId, String(row.id)]
  );
  return {
    id: String(row.id),
    businessId: String(row.business_id),
    submittedBusinessName: String(row.submitted_business_name || ""),
    submittedCategory: String(row.submitted_category || ""),
    submittedAddress: String(row.submitted_address || ""),
    submittedArea: String(row.submitted_area || ""),
    submittedPhone: String(row.submitted_phone || ""),
    submittedLicenseRef: String(row.submitted_license_ref || ""),
    submittedPharmacistName: String(row.submitted_pharmacist_name || ""),
    decisionStatus: row.decision_status,
    reviewNote: String(row.review_note || ""),
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    reviewerEmail: row.reviewer_email ? String(row.reviewer_email) : null,
    submittedAt: toIsoOrNull(row.submitted_at),
    reviewedAt: toIsoOrNull(row.reviewed_at),
    photos: photoRes.rows.map(mapPhotoRow)
  };
}
async function getMerchantVerificationWorkspace(organisationId) {
  const db = getDb();
  const biz = await db.queryOne(
    "SELECT id, verification_status FROM businesses WHERE organisation_id = $1 LIMIT 1",
    [organisationId]
  );
  if (!biz) throw new NotFoundError("Business not found for organisation.");
  const latestVerification = await getLatestVerificationForBusiness(biz.id);
  const draftRes = await db.query(
    `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, created_at
     FROM business_verification_photos
     WHERE business_id = $1 AND verification_id IS NULL
     ORDER BY created_at ASC`,
    [biz.id]
  );
  return {
    verificationStatus: biz.verification_status,
    latestVerification,
    draftPhotos: draftRes.rows.map(mapPhotoRow)
  };
}
async function uploadBusinessVerificationPhoto(params) {
  const validated = validateVerificationImageBuffer({
    buffer: params.buffer,
    declaredMimeType: params.declaredMimeType
  });
  const id = crypto11.randomUUID();
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const cleanName = sanitizeFilename(params.originalFilename);
  const businessId = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id, verification_status FROM businesses WHERE organisation_id = $1 LIMIT 1",
      [params.organisationId]
    );
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.verification_status === "PENDING" || biz.verification_status === "PENDING_REVIEW") {
      throw new ConflictError("Verification is currently under review. Modifications are locked until review finishes.");
    }
    const countRow = await tx.queryOne(
      "SELECT COUNT(*)::int AS c FROM business_verification_photos WHERE business_id = $1 AND verification_id IS NULL",
      [biz.id]
    );
    if (Number(countRow?.c ?? 0) >= 8) {
      throw new AppError(400, "TOO_MANY_DRAFT_PHOTOS", "Remove an unused draft photo before uploading another.");
    }
    await tx.execute(
      `INSERT INTO business_verification_photos (
        id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, uploaded_by, created_at
      ) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8)`,
      [id, biz.id, cleanName, validated.mimeType, validated.sizeBytes, validated.storageKey, params.userId, createdAt]
    );
    await saveVerificationImageBlob(
      {
        storageKey: validated.storageKey,
        mimeType: validated.mimeType,
        buffer: params.buffer
      },
      tx
    );
    return biz.id;
  });
  return {
    id,
    businessId,
    verificationId: null,
    originalFilename: cleanName,
    mimeType: validated.mimeType,
    sizeBytes: validated.sizeBytes,
    createdAt
  };
}
async function removeBusinessVerificationPhoto(organisationId, photoId) {
  const row = await withTransaction(async (tx) => {
    const found = await tx.queryOne(
      `SELECT p.id, p.storage_key, p.verification_id, b.organisation_id, b.verification_status
       FROM business_verification_photos p
       JOIN businesses b ON b.id = p.business_id
       WHERE p.id = $1
       LIMIT 1`,
      [photoId]
    );
    if (!found) throw new NotFoundError("Photograph not found.");
    if (found.organisation_id !== organisationId) {
      throw new ForbiddenError("You can only manage photographs for your own business.");
    }
    if (found.verification_status === "PENDING" || found.verification_status === "PENDING_REVIEW") {
      throw new ConflictError("Cannot delete photographs while verification is under administrative review.");
    }
    await tx.execute("DELETE FROM business_verification_photos WHERE id = $1", [photoId]);
    return found;
  });
  if (!row.verification_id) {
    await deleteVerificationImage(row.storage_key);
  }
}
async function submitBusinessVerification(params) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const uniquePhotoIds = Array.from(new Set(params.input.photoIds));
  const categoryInfo = CATEGORY_MAP[params.input.businessCategory];
  const businessId = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id, verification_status, pcn_license_ref, superintendent_pharmacist FROM businesses WHERE organisation_id = $1 LIMIT 1",
      [params.organisationId]
    );
    if (!biz) throw new NotFoundError("Business profile not found.");
    if (biz.verification_status === "PENDING" || biz.verification_status === "PENDING_REVIEW") {
      throw new ConflictError("Verification details are already pending administrative review.");
    }
    if (biz.verification_status === "VERIFIED") {
      throw new ConflictError("Your business is already verified.");
    }
    const ownedPhotosRes = await tx.query(
      `SELECT id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, created_at
       FROM business_verification_photos
       WHERE id = ANY($1::text[]) AND business_id = $2`,
      [uniquePhotoIds, biz.id]
    );
    if (ownedPhotosRes.rows.length !== uniquePhotoIds.length) {
      throw new AppError(
        400,
        "INVALID_VERIFICATION_PHOTOS",
        "One or more uploaded premises photographs could not be verified for your business."
      );
    }
    const verificationId = crypto11.randomUUID();
    const cleanPcn = params.input.pcnLicenseRef?.trim() || biz.pcn_license_ref || "";
    const cleanPharm = params.input.superintendentPharmacist?.trim() || biz.superintendent_pharmacist || "";
    await tx.execute(
      `INSERT INTO business_verifications (
        id, business_id, submitted_business_name, submitted_category, submitted_address, submitted_area,
        submitted_phone, submitted_license_ref, submitted_pharmacist_name, submitted_by, submitted_at,
        reviewer_id, decision_status, review_note, reviewed_at, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL, 'PENDING', '', NULL, $12)`,
      [
        verificationId,
        biz.id,
        params.input.businessName,
        params.input.businessCategory,
        params.input.address,
        params.input.area,
        params.input.phone,
        cleanPcn,
        cleanPharm,
        params.userId,
        nowIso,
        nowIso
      ]
    );
    for (const pRow of ownedPhotosRes.rows) {
      if (pRow.verification_id === null) {
        await tx.execute("UPDATE business_verification_photos SET verification_id = $1 WHERE id = $2", [
          verificationId,
          String(pRow.id)
        ]);
      } else {
        const baseStorageKey = String(pRow.storage_key).includes("-ref-") ? String(pRow.storage_key).slice(String(pRow.storage_key).lastIndexOf("-ref-") + 5) : String(pRow.storage_key);
        await tx.execute(
          `INSERT INTO business_verification_photos (
            id, business_id, verification_id, original_filename, mime_type, size_bytes, storage_key, uploaded_by, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            crypto11.randomUUID(),
            biz.id,
            verificationId,
            String(pRow.original_filename),
            String(pRow.mime_type),
            toInt(pRow.size_bytes),
            `${crypto11.randomUUID()}-ref-${baseStorageKey}`,
            params.userId,
            nowIso
          ]
        );
      }
    }
    await tx.execute(
      `UPDATE businesses
       SET name = $1,
           type = $2,
           category_label = $3,
           address = $4,
           area = $5,
           phone = $6,
           pcn_license_ref = NULLIF($7, ''),
           superintendent_pharmacist = NULLIF($8, ''),
           verification_status = 'PENDING',
           updated_at = $9
       WHERE id = $10`,
      [
        params.input.businessName,
        categoryInfo.businessType,
        categoryInfo.categoryLabel,
        params.input.address,
        params.input.area,
        params.input.phone,
        cleanPcn,
        cleanPharm,
        nowIso,
        biz.id
      ]
    );
    return biz.id;
  });
  await createNotificationSafe({
    userId: params.userId,
    title: "Verification submitted",
    message: `${params.input.businessName} is now pending review by N\xEDt\xF2s\xED Operations.`,
    category: "SYSTEM"
  });
  await recordAuditLogSafe({
    actorId: params.userId,
    actorEmail: params.userEmail || "",
    actorRole: params.userRole || "MERCHANT_OWNER",
    action: "BUSINESS_VERIFICATION_SUBMITTED",
    entityType: "BUSINESS",
    entityId: businessId,
    requestId: params.requestId,
    details: `${params.input.businessName} (${params.input.businessCategory}) submitted with ${uniquePhotoIds.length} premises photo(s).`
  });
  return await getLatestVerificationForBusiness(businessId);
}
async function getAuthorizedVerificationPhoto(actor, photoId) {
  const db = getDb();
  const row = await db.queryOne(
    `SELECT p.id, p.original_filename, p.mime_type, p.storage_key, b.organisation_id
     FROM business_verification_photos p
     JOIN businesses b ON b.id = p.business_id
     WHERE p.id = $1
     LIMIT 1`,
    [photoId]
  );
  if (!row) {
    throw new NotFoundError("Verification photograph not found.");
  }
  const isAdmin = actor.role === "ADMIN";
  const isOwner = Boolean(actor.organisationId && actor.organisationId === row.organisation_id);
  if (!isAdmin && !isOwner) {
    throw new ForbiddenError("Access to private verification photographs is restricted.");
  }
  const actualKey = row.storage_key.includes("-ref-") ? row.storage_key.slice(row.storage_key.lastIndexOf("-ref-") + 5) : row.storage_key;
  const buffer = await readVerificationImage(actualKey);
  if (!buffer) {
    throw new NotFoundError("Photograph file is no longer present in storage.");
  }
  return {
    buffer,
    mimeType: row.mime_type,
    filename: row.original_filename
  };
}

// src/server/services/adminService.ts
async function recordAuditLog(params, executor) {
  const db = executor ?? getDb();
  const id = crypto12.randomUUID();
  const eventId = crypto12.randomUUID();
  const actorId = params.actor?.id ?? params.actorId ?? "anonymous";
  const actorEmail = params.actor?.email ?? params.actorEmail ?? "";
  const actorRole = params.actor?.role ?? params.actorRole ?? "SYSTEM";
  const outcome = params.outcome ?? "SUCCESS";
  const safeMeta = params.metadata ? sanitizeLogValue(params.metadata) : {};
  await db.execute(
    `INSERT INTO audit_logs (
      id, event_id, actor_id, actor_email, actor_role, action,
      entity_type, entity_id, outcome, request_id, details, metadata_json, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, NOW())`,
    [
      id,
      eventId,
      actorId,
      actorEmail,
      actorRole,
      params.action,
      params.entityType,
      params.entityId,
      outcome,
      params.requestId ?? null,
      params.details,
      JSON.stringify(safeMeta)
    ]
  );
}
async function recordAuditLogSafe(params, executor) {
  try {
    await recordAuditLog(params, executor);
  } catch {
  }
}
async function getAdminDashboardOverview() {
  await expireOverdueEnquiries();
  const db = getDb();
  const usersRes = await db.query(
    `SELECT id, email, full_name, phone, role, default_area, is_suspended, created_at
     FROM users ORDER BY created_at DESC LIMIT 100`
  );
  const businesses = await listBusinesses({ includeSuspended: true, includeUnverified: true, includeDemo: true });
  const bizMap = new Map(businesses.map((b) => [b.id, b]));
  const productRes = await db.query(
    `SELECT * FROM pharmacy_products
     ORDER BY CASE WHEN listing_status = 'PENDING_ADMIN_APPROVAL' THEN 0 ELSE 1 END, created_at DESC`
  );
  const pharmacyProducts = productRes.rows.filter((p) => bizMap.has(String(p.business_id))).map((p) => {
    const b = bizMap.get(String(p.business_id));
    return mapPharmacyProductRow(p, b);
  });
  const enquiriesRes = await db.query(
    `SELECT e.id, e.reference_code, e.requested_query, e.status, e.fulfilment_preference,
            e.created_at, e.expires_at, b.name AS business_name, u.full_name AS customer_name
     FROM availability_enquiries e
     JOIN businesses b ON b.id = e.business_id
     JOIN users u ON u.id = e.customer_id
     ORDER BY e.created_at DESC LIMIT 60`
  );
  const orderRes = await db.query(
    `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM orders o
     JOIN users u ON u.id = o.customer_id
     JOIN businesses b ON b.id = o.business_id
     ORDER BY o.created_at DESC LIMIT 60`
  );
  const orders = await hydrateOrders(orderRes.rows);
  const ticketsRes = await db.query(
    `SELECT t.*, u.full_name AS user_name
     FROM support_tickets t
     JOIN users u ON u.id = t.user_id
     ORDER BY CASE WHEN t.status = 'OPEN' THEN 0 ELSE 1 END, t.created_at DESC`
  );
  const mappedTickets = ticketsRes.rows.map((t) => ({
    id: String(t.id),
    referenceCode: String(t.reference_code),
    userId: String(t.user_id),
    userName: String(t.user_name),
    subject: String(t.subject),
    category: t.category,
    description: String(t.description),
    status: t.status,
    resolutionNote: t.resolution_note ? String(t.resolution_note) : null,
    createdAt: toIso(t.created_at),
    updatedAt: toIso(t.updated_at)
  }));
  const auditRes = await db.query("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100");
  const auditLogs = auditRes.rows.map((a) => ({
    id: String(a.id),
    actorId: String(a.actor_id),
    actorEmail: String(a.actor_email),
    actorRole: String(a.actor_role),
    action: String(a.action),
    entityType: String(a.entity_type),
    entityId: String(a.entity_id),
    details: String(a.details),
    createdAt: toIso(a.created_at)
  }));
  const configRes = await db.query("SELECT * FROM system_configurations ORDER BY key ASC");
  const verificationsByBusinessId = {};
  for (const b of businesses) {
    verificationsByBusinessId[b.id] = await getLatestVerificationForBusiness(b.id);
  }
  return {
    users: usersRes.rows.map((u) => ({
      ...u,
      is_suspended: toBool(u.is_suspended) ? 1 : 0,
      created_at: toIso(u.created_at)
    })),
    businesses,
    verificationsByBusinessId,
    pharmacyProducts,
    enquiries: enquiriesRes.rows.map((e) => ({
      ...e,
      created_at: toIso(e.created_at),
      expires_at: toIso(e.expires_at)
    })),
    orders,
    tickets: mappedTickets,
    auditLogs,
    configurations: configRes.rows.map((c) => ({ ...c, updated_at: toIso(c.updated_at) })),
    analytics: await getAnalyticsSummary()
  };
}
async function classifyPharmacyProduct(admin, productId, input, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await withTransaction(async (tx) => {
    const existing = await tx.queryOne(
      "SELECT id, name FROM pharmacy_products WHERE id = $1 LIMIT 1",
      [productId]
    );
    if (!existing) throw new NotFoundError("Pharmacy product not found.");
    const requiresRx = input.regulatoryClassification === "REQUIRES_PRESCRIPTION";
    const requiresReview = input.regulatoryClassification === "REQUIRES_PHARMACIST_REVIEW" || input.regulatoryClassification === "REQUIRES_PRESCRIPTION";
    const effectiveListingStatus = input.regulatoryClassification === "PROHIBITED_CONTROLLED" ? "PAUSED" : input.listingStatus;
    await tx.execute(
      `UPDATE pharmacy_products
       SET regulatory_classification = $1, listing_status = $2, requires_prescription = $3, requires_pharmacist_review = $4, updated_at = $5
       WHERE id = $6`,
      [input.regulatoryClassification, effectiveListingStatus, requiresRx, requiresReview, nowIso, productId]
    );
  });
  await recordAuditLog({
    actor: admin,
    action: `PHARMACY_PRODUCT_${input.regulatoryClassification}`,
    entityType: "PHARMACY_PRODUCT",
    entityId: productId,
    requestId,
    details: `${input.listingStatus} \xB7 ${input.reason}`
  });
}
async function verifyOrSuspendBusiness(admin, businessId, input, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const outcome = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      `SELECT id, organisation_id, name, type, area, address, phone, verification_status, pcn_license_ref, superintendent_pharmacist
       FROM businesses WHERE id = $1 LIMIT 1`,
      [businessId]
    );
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.verification_status === input.verificationStatus && (input.verificationStatus === "VERIFIED" || input.verificationStatus === "REJECTED" || input.verificationStatus === "RESUBMISSION_REQUIRED" || input.verificationStatus === "SUSPENDED")) {
      throw new ConflictError(
        `Business is already marked ${input.verificationStatus.toLowerCase().replace(/_/g, " ")}.`
      );
    }
    await tx.execute(
      "UPDATE businesses SET verification_status = $1, hours_verified = $2, updated_at = $3 WHERE id = $4",
      [input.verificationStatus, Boolean(input.hoursVerified), nowIso, businessId]
    );
    const pendingRow = await tx.queryOne(
      `SELECT id FROM business_verifications
       WHERE business_id = $1 AND decision_status IN ('PENDING', 'PENDING_REVIEW')
       ORDER BY COALESCE(submitted_at, created_at) DESC, created_at DESC, id DESC
       LIMIT 1`,
      [businessId]
    );
    if (pendingRow) {
      await tx.execute(
        `UPDATE business_verifications
         SET reviewer_id = $1, decision_status = $2, review_note = $3, reviewed_at = $4
         WHERE id = $5`,
        [admin.id, input.verificationStatus, input.reviewNote, nowIso, pendingRow.id]
      );
    } else {
      await tx.execute(
        `INSERT INTO business_verifications (
          id, business_id, submitted_business_name, submitted_category, submitted_address, submitted_area, submitted_phone,
          submitted_license_ref, submitted_pharmacist_name, submitted_by, submitted_at,
          reviewer_id, decision_status, review_note, reviewed_at, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, NULL, $10, $11, $12, $13, $14)`,
        [
          crypto12.randomUUID(),
          businessId,
          biz.name,
          biz.type,
          biz.address,
          biz.area,
          biz.phone,
          biz.pcn_license_ref || "",
          biz.superintendent_pharmacist || "",
          admin.id,
          input.verificationStatus,
          input.reviewNote,
          nowIso,
          nowIso
        ]
      );
    }
    return biz;
  });
  const db = getDb();
  const membersRes = await db.query(
    "SELECT user_id FROM organisation_memberships WHERE organisation_id = $1",
    [outcome.organisation_id]
  );
  const statusHeadline = input.verificationStatus === "VERIFIED" ? "Business verified & live in discovery" : input.verificationStatus === "RESUBMISSION_REQUIRED" ? "Additional information requested" : input.verificationStatus === "REJECTED" ? "Verification declined" : input.verificationStatus === "SUSPENDED" ? "Business listing suspended" : "Verification status updated";
  for (const m of membersRes.rows) {
    await createNotificationSafe({
      userId: m.user_id,
      title: statusHeadline,
      message: `${outcome.name}: ${input.reviewNote}`,
      category: "SYSTEM"
    });
  }
  await recordAuditLog({
    actor: admin,
    action: `BUSINESS_${input.verificationStatus}`,
    entityType: "BUSINESS",
    entityId: businessId,
    requestId,
    details: input.reviewNote,
    metadata: { verificationStatus: input.verificationStatus, hoursVerified: input.hoursVerified }
  });
}
async function toggleUserSuspension(admin, userId, suspended, requestId) {
  const db = getDb();
  const res = await db.execute("UPDATE users SET is_suspended = $1, updated_at = $2 WHERE id = $3", [
    Boolean(suspended),
    (/* @__PURE__ */ new Date()).toISOString(),
    userId
  ]);
  if (res.rowCount === 0) throw new NotFoundError("User not found.");
  if (suspended) {
    await revokeAllUserSessions(userId);
  }
  await recordAuditLog({
    actor: admin,
    action: suspended ? "USER_SUSPENDED" : "USER_RESTORED",
    entityType: "USER",
    entityId: userId,
    requestId,
    details: suspended ? "Account suspended by N\xEDt\xF2s\xED operations administrator" : "Account restored"
  });
}
async function resolveSupportTicket(admin, ticketId, status, resolutionNote, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const db = getDb();
  const res = await db.execute(
    "UPDATE support_tickets SET status = $1, resolution_note = $2, updated_at = $3 WHERE id = $4",
    [status, resolutionNote, nowIso, ticketId]
  );
  if (res.rowCount === 0) throw new NotFoundError("Support ticket not found.");
  await recordAuditLog({
    actor: admin,
    action: `TICKET_${status}`,
    entityType: "SUPPORT_TICKET",
    entityId: ticketId,
    requestId,
    details: resolutionNote
  });
}
async function updateSystemConfiguration(admin, key, value, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const db = getDb();
  const res = await db.execute("UPDATE system_configurations SET value = $1, updated_at = $2 WHERE key = $3", [
    value,
    nowIso,
    key
  ]);
  if (res.rowCount === 0) throw new NotFoundError("Configuration key not found.");
  await recordAuditLog({
    actor: admin,
    action: "SYSTEM_CONFIG_UPDATED",
    entityType: "CONFIG",
    entityId: key,
    requestId,
    details: `Updated ${key} = ${value}`
  });
}

// src/server/services/googleAuthService.ts
var ALLOWED_RETURN_ROUTES = /* @__PURE__ */ new Set([
  "home",
  "search",
  "pharmacies",
  "restaurants",
  "business-detail",
  "account"
]);
function normalizeSafeReturnRoute(raw) {
  if (raw && ALLOWED_RETURN_ROUTES.has(raw)) {
    return raw;
  }
  return "home";
}
function hashOAuthCode(code) {
  return crypto13.createHash("sha256").update(code).digest("hex");
}
function getGoogleOAuthDiagnostics() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
  const missing = [];
  const warnings = [];
  if (!clientId || clientId === "MY_GOOGLE_CLIENT_ID") {
    missing.push("GOOGLE_CLIENT_ID");
  } else if (!clientId.endsWith(".apps.googleusercontent.com")) {
    warnings.push("GOOGLE_CLIENT_ID does not end with .apps.googleusercontent.com \u2014 verify Web application client ID.");
  }
  if (!clientSecret || clientSecret === "MY_GOOGLE_CLIENT_SECRET") {
    missing.push("GOOGLE_CLIENT_SECRET");
  }
  if (process.env.VITE_GOOGLE_CLIENT_SECRET) {
    warnings.push("Remove VITE_GOOGLE_CLIENT_SECRET immediately \u2014 OAuth secrets must remain strictly server-side.");
  }
  return {
    configured: missing.length === 0,
    missing,
    warnings
  };
}
function getGoogleOAuthCredentials() {
  const diag = getGoogleOAuthDiagnostics();
  if (!diag.configured) return null;
  return {
    clientId: process.env.GOOGLE_CLIENT_ID.trim(),
    clientSecret: process.env.GOOGLE_CLIENT_SECRET.trim()
  };
}
function logGoogleOAuthStartupDiagnostics() {
  const diag = getGoogleOAuthDiagnostics();
  const isProd = process.env.NODE_ENV === "production";
  const appUrl = process.env.APP_URL?.trim();
  if (!diag.configured) {
    const level = isProd ? console.warn : console.info;
    level(
      `[Nitosi Auth] Google Sign-In disabled cleanly: missing ${diag.missing.join(", ")}. Configure both Web OAuth 2.0 credentials on the server and add /api/auth/google/callback to Google Cloud Console Authorized Redirect URIs.`
    );
  } else {
    console.info(
      `[Nitosi Auth] Google Sign-In configured (callback path: /api/auth/google/callback${appUrl && appUrl !== "MY_APP_URL" ? `, APP_URL: ${appUrl}` : ""}).`
    );
  }
  for (const w of diag.warnings) {
    console.warn(`[Nitosi Auth] Warning: ${w}`);
  }
}
function isTrustedRequestHost(host) {
  const hostname = host.split(":")[0]?.toLowerCase() || "";
  if (!hostname || hostname === "0.0.0.0") return false;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".run.app") || hostname.endsWith(".vercel.app")) {
    return true;
  }
  const vercelHosts = [
    process.env.VERCEL_URL?.trim(),
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
  ].filter(Boolean);
  for (const vh of vercelHosts) {
    if (vh.toLowerCase() === hostname) {
      return true;
    }
  }
  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl && envAppUrl !== "MY_APP_URL") {
    try {
      if (new URL(envAppUrl).hostname.toLowerCase() === hostname) {
        return true;
      }
    } catch {
    }
  }
  return false;
}
function getGoogleRedirectUri(req) {
  const explicitRedirect = process.env.GOOGLE_REDIRECT_URI?.trim();
  if (explicitRedirect) {
    try {
      const parsed = new URL(explicitRedirect);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        if (!parsed.pathname || parsed.pathname === "/") {
          return `${parsed.origin}/api/auth/google/callback`;
        }
        return parsed.toString();
      }
    } catch {
    }
  }
  const forwardedProto = req.headers["x-forwarded-proto"]?.split(",")[0]?.trim();
  const forwardedHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim();
  const host = forwardedHost || req.get("host") || "";
  if (host && isTrustedRequestHost(host)) {
    const isLocal = host.startsWith("127.0.0.1") || host.startsWith("localhost");
    const proto = forwardedProto || (isLocal ? req.protocol || "http" : "https");
    return `${proto}://${host}/api/auth/google/callback`;
  }
  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl && envAppUrl !== "MY_APP_URL") {
    try {
      const parsed = new URL(envAppUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return `${parsed.origin}/api/auth/google/callback`;
      }
    } catch {
    }
  }
  return "http://127.0.0.1:3000/api/auth/google/callback";
}
var GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
var cachedGoogleJwks = null;
async function fetchGoogleJwks(fetchFn, forceRefresh = false) {
  if (!forceRefresh && cachedGoogleJwks && Date.now() < cachedGoogleJwks.expiresAt) {
    return cachedGoogleJwks.keys;
  }
  const res = await fetchFn(GOOGLE_JWKS_URL, { method: "GET" });
  if (!res.ok) {
    throw new UnauthorizedError("Unable to retrieve Google public signing keys for token verification.");
  }
  const body = await res.json();
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new UnauthorizedError("Google returned an empty JWKS keyset.");
  }
  let ttlMs = 60 * 60 * 1e3;
  const cc = res.headers.get("cache-control") || "";
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  if (maxAgeMatch) {
    const secs = Number(maxAgeMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      ttlMs = Math.min(secs * 1e3, 6 * 60 * 60 * 1e3);
    }
  }
  cachedGoogleJwks = { keys: body.keys, expiresAt: Date.now() + ttlMs };
  return body.keys;
}
function decodeJwtSegment(segment, label) {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new UnauthorizedError(`Unable to parse Google identity token ${label}.`);
  }
}
async function verifyGoogleIdTokenWithJwks(idToken, expectedNonce, expectedClientId, fetchFn = fetch) {
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new UnauthorizedError("Invalid Google identity token format received.");
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeJwtSegment(headerB64, "header");
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new UnauthorizedError("Unsupported Google identity token signing algorithm or missing key ID.");
  }
  let keys = await fetchGoogleJwks(fetchFn, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(fetchFn, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new UnauthorizedError("Google signing key for identity token could not be found.");
  }
  let signatureValid = false;
  try {
    const publicKey = crypto13.createPublicKey({ key: jwk, format: "jwk" });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const signature = Buffer.from(signatureB64, "base64url");
    signatureValid = crypto13.verify("RSA-SHA256", signingInput, publicKey, signature);
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    throw new UnauthorizedError("Google identity token signature verification failed.");
  }
  const claims = decodeJwtSegment(payloadB64, "claims");
  const iss = String(claims.iss || "");
  if (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") {
    throw new UnauthorizedError("Untrusted Google token issuer.");
  }
  const aud = String(claims.aud || "");
  if (aud !== expectedClientId) {
    throw new UnauthorizedError("Google token audience mismatch.");
  }
  const exp = Number(claims.exp || 0);
  if (!Number.isFinite(exp) || exp * 1e3 <= Date.now()) {
    throw new UnauthorizedError("Google identity token has expired.");
  }
  const nonce = String(claims.nonce || "");
  if (!nonce || nonce !== expectedNonce) {
    throw new UnauthorizedError("Google authentication nonce check failed.");
  }
  const sub = String(claims.sub || "").trim();
  const email = String(claims.email || "").trim().toLowerCase();
  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  if (!sub || !email) {
    throw new UnauthorizedError("Google account did not return a valid email identity.");
  }
  return {
    sub,
    email,
    emailVerified,
    name: String(claims.name || email.split("@")[0] || "N\xEDt\xF2s\xED Customer").trim(),
    picture: claims.picture ? String(claims.picture) : void 0
  };
}
async function createGoogleAuthUrl(params) {
  const diag = getGoogleOAuthDiagnostics();
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    throw new AppError(
      503,
      "GOOGLE_AUTH_UNCONFIGURED",
      `Google Sign-In is not configured (${diag.missing.join(", ")} missing on the server). Use email sign-in or configure server OAuth credentials.`
    );
  }
  const db = getDb();
  const state = crypto13.randomBytes(24).toString("base64url");
  const nonce = crypto13.randomBytes(24).toString("base64url");
  const codeVerifier = crypto13.randomBytes(32).toString("base64url");
  const codeChallenge = crypto13.createHash("sha256").update(codeVerifier).digest("base64url");
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(nowMs + 10 * 60 * 1e3).toISOString();
  const safeRoute = normalizeSafeReturnRoute(params.returnRoute);
  const flowMode = params.flowMode === "redirect" ? "redirect" : "popup";
  let validIntentId = null;
  if (params.intentId) {
    const intentRow = await db.queryOne("SELECT id FROM purchase_intents WHERE id = $1 LIMIT 1", [
      params.intentId
    ]);
    if (intentRow) validIntentId = intentRow.id;
  }
  await db.execute(
    `INSERT INTO oauth_states (
      state, nonce, code_verifier, redirect_uri, return_route, intent_id, flow_mode, expires_at, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [state, nonce, codeVerifier, params.redirectUri, safeRoute, validIntentId, flowMode, expiresAtIso, nowIso]
  );
  const authParams = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account"
  });
  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`,
    state
  };
}
async function handleGoogleCallback(query, deps = {}) {
  const db = getDb();
  const stateParam = typeof query.state === "string" ? query.state.trim() : "";
  if (!stateParam) {
    await recordAuditLogSafe({
      action: "GOOGLE_AUTH_FAILURE",
      entityType: "OAUTH",
      entityId: "missing_state",
      outcome: "FAILURE",
      requestId: deps.requestId,
      details: "Missing OAuth state parameter on callback."
    });
    return {
      status: "ERROR",
      intentId: null,
      returnRoute: "home",
      flowMode: "popup",
      message: "Missing OAuth state parameter. Please try signing in with Google again."
    };
  }
  const consumedState = await db.queryOne(
    `UPDATE oauth_states
     SET consumed_at = NOW()
     WHERE state = $1 AND consumed_at IS NULL AND expires_at > NOW()
     RETURNING state, nonce, code_verifier, redirect_uri, return_route, intent_id, flow_mode`,
    [stateParam]
  );
  if (!consumedState) {
    const existing = await db.queryOne(
      "SELECT consumed_at, expires_at, flow_mode FROM oauth_states WHERE state = $1 LIMIT 1",
      [stateParam]
    );
    const isExpired = Boolean(existing && !existing.consumed_at && new Date(existing.expires_at).getTime() <= Date.now());
    await recordAuditLogSafe({
      action: "GOOGLE_AUTH_FAILURE",
      entityType: "OAUTH",
      entityId: existing ? isExpired ? "expired_state" : "replayed_state" : "invalid_state",
      outcome: "FAILURE",
      requestId: deps.requestId,
      details: isExpired ? "Google OAuth state expired before callback." : existing ? "Google OAuth state replay attempt blocked." : "Invalid or unknown Google OAuth state."
    });
    if (isExpired) {
      return {
        status: "ERROR",
        intentId: null,
        returnRoute: "home",
        flowMode: existing?.flow_mode === "redirect" ? "redirect" : "popup",
        message: "Google sign-in timed out. Please try again."
      };
    }
    return {
      status: "ERROR",
      intentId: null,
      returnRoute: "home",
      flowMode: existing?.flow_mode === "redirect" ? "redirect" : "popup",
      message: "This Google sign-in link has already been used or is invalid. Please try again."
    };
  }
  const safeRoute = normalizeSafeReturnRoute(consumedState.return_route);
  const flowMode = consumedState.flow_mode === "redirect" ? "redirect" : "popup";
  if (query.error) {
    await recordAuditLogSafe({
      action: "GOOGLE_AUTH_FAILURE",
      entityType: "OAUTH",
      entityId: String(query.error),
      outcome: "FAILURE",
      requestId: deps.requestId,
      details: `Google returned OAuth error: ${query.error}`
    });
    if (query.error === "access_denied") {
      return {
        status: "CANCELLED",
        intentId: consumedState.intent_id,
        returnRoute: safeRoute,
        flowMode,
        message: "Google sign-in was cancelled. Your selection is still right here."
      };
    }
    return {
      status: "ERROR",
      intentId: consumedState.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: `Google sign-in could not complete (${query.error}).`
    };
  }
  const codeParam = typeof query.code === "string" ? query.code.trim() : "";
  if (!codeParam) {
    await recordAuditLogSafe({
      action: "GOOGLE_AUTH_FAILURE",
      entityType: "OAUTH",
      entityId: "missing_code",
      outcome: "FAILURE",
      requestId: deps.requestId,
      details: "Google authorization code missing on callback."
    });
    return {
      status: "ERROR",
      intentId: consumedState.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: "Google authorization code missing."
    };
  }
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    return {
      status: "ERROR",
      intentId: consumedState.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: "Google Sign-In credentials are not configured on the server."
    };
  }
  try {
    const fetchFn = deps.fetchFn || fetch;
    const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: codeParam,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: consumedState.redirect_uri,
        grant_type: "authorization_code",
        code_verifier: consumedState.code_verifier
      }).toString()
    });
    const tokenJson = await tokenRes.json();
    if (!tokenRes.ok || !tokenJson.id_token) {
      if (tokenJson.error === "redirect_uri_mismatch") {
        throw new UnauthorizedError(
          `Google redirect URI mismatch (${consumedState.redirect_uri}). Add this exact callback URI to Google Cloud Console.`
        );
      }
      if (tokenJson.error === "invalid_client") {
        throw new UnauthorizedError(
          "Google OAuth client credentials were rejected. Verify GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server."
        );
      }
      throw new UnauthorizedError(tokenJson.error_description || "Google rejected the authorization exchange.");
    }
    const identity = deps.verifyIdTokenFn ? await deps.verifyIdTokenFn(tokenJson.id_token, consumedState.nonce, creds.clientId) : await verifyGoogleIdTokenWithJwks(tokenJson.id_token, consumedState.nonce, creds.clientId, fetchFn);
    if (!identity.emailVerified) {
      throw new ForbiddenError("Please verify your Google email address before signing in to N\xEDt\xF2s\xED.");
    }
    const result = await withTransaction(async (tx) => {
      const txNow = (/* @__PURE__ */ new Date()).toISOString();
      let userId = null;
      let isNewAccount = false;
      let linkedExistingAccount = false;
      const existingOauth = await tx.queryOne(
        "SELECT id, user_id FROM oauth_accounts WHERE provider = 'GOOGLE' AND provider_subject = $1 LIMIT 1",
        [identity.sub]
      );
      if (existingOauth) {
        const userRow = await tx.queryOne(
          "SELECT id, is_suspended FROM users WHERE id = $1 LIMIT 1",
          [existingOauth.user_id]
        );
        if (!userRow || toBool(userRow.is_suspended)) {
          throw new ForbiddenError("This account has been suspended by N\xEDt\xF2s\xED Operations.");
        }
        userId = userRow.id;
        await tx.execute("UPDATE oauth_accounts SET email = $1, avatar_url = $2, updated_at = $3 WHERE id = $4", [
          identity.email,
          identity.picture || null,
          txNow,
          existingOauth.id
        ]);
      } else {
        const existingUser = await tx.queryOne(
          "SELECT id, role, is_suspended FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
          [identity.email]
        );
        if (existingUser) {
          if (toBool(existingUser.is_suspended)) {
            throw new ForbiddenError("This account has been suspended by N\xEDt\xF2s\xED Operations.");
          }
          const boundGoogle = await tx.queryOne(
            "SELECT provider_subject FROM oauth_accounts WHERE user_id = $1 AND provider = 'GOOGLE' LIMIT 1",
            [existingUser.id]
          );
          if (boundGoogle && boundGoogle.provider_subject !== identity.sub) {
            throw new ForbiddenError(
              "This account is already linked to a different Google identity. Sign in with that Google account or email password."
            );
          }
          userId = existingUser.id;
          linkedExistingAccount = true;
          if (!boundGoogle) {
            await tx.execute(
              `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
               VALUES ($1, $2, 'GOOGLE', $3, $4, TRUE, $5, $6, $7)`,
              [
                crypto13.randomUUID(),
                existingUser.id,
                identity.sub,
                identity.email,
                identity.picture || null,
                txNow,
                txNow
              ]
            );
          }
        } else {
          userId = crypto13.randomUUID();
          isNewAccount = true;
          await tx.execute(
            `INSERT INTO users (
              id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at
            ) VALUES ($1, $2, '!OAUTH_GOOGLE_ONLY!', $3, '', 'CUSTOMER', 'Oke-Fia', '', $4, $5)`,
            [userId, identity.email, identity.name, txNow, txNow]
          );
          await tx.execute(
            `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
             VALUES ($1, $2, 'GOOGLE', $3, $4, TRUE, $5, $6, $7)`,
            [crypto13.randomUUID(), userId, identity.sub, identity.email, identity.picture || null, txNow, txNow]
          );
        }
      }
      if (consumedState.intent_id) {
        await tx.execute("UPDATE purchase_intents SET user_id = COALESCE(user_id, $1), updated_at = $2 WHERE id = $3", [
          userId,
          txNow,
          consumedState.intent_id
        ]);
      }
      const handoffCode = crypto13.randomBytes(32).toString("base64url");
      const codeHash = hashOAuthCode(handoffCode);
      const handoffExpires = new Date(Date.now() + 2 * 60 * 1e3).toISOString();
      await tx.execute(
        `INSERT INTO oauth_handoffs (
          code_hash, user_id, intent_id, return_route, is_new_account, linked_existing_account, expires_at, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          codeHash,
          userId,
          consumedState.intent_id,
          safeRoute,
          isNewAccount,
          linkedExistingAccount,
          handoffExpires,
          txNow
        ]
      );
      return { handoffCode, userId, isNewAccount, linkedExistingAccount };
    });
    if (result.isNewAccount) {
      await createNotificationSafe({
        userId: result.userId,
        title: "Welcome to N\xEDt\xF2s\xED Osogbo",
        message: "Your Google account is ready. Add a phone number at checkout so riders and pharmacists can reach you.",
        category: "SYSTEM"
      });
    }
    await trackAnalyticsEvent("google_auth_completed", "CUSTOMER", {
      isNewAccount: result.isNewAccount,
      linkedExistingAccount: result.linkedExistingAccount
    });
    return {
      status: "SUCCESS",
      handoffCode: result.handoffCode,
      intentId: consumedState.intent_id,
      returnRoute: safeRoute,
      flowMode
    };
  } catch (err) {
    await recordAuditLogSafe({
      action: "GOOGLE_AUTH_FAILURE",
      entityType: "OAUTH",
      entityId: consumedState.state,
      outcome: "FAILURE",
      requestId: deps.requestId,
      details: err instanceof AppError ? err.message : "Google token exchange failed."
    });
    const msg = err instanceof AppError ? err.message : "Unable to complete Google sign-in right now.";
    return {
      status: "ERROR",
      intentId: consumedState.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: msg
    };
  }
}
async function exchangeGoogleHandoff(code, requestId) {
  const trimmed = code.trim();
  if (!trimmed) {
    throw new UnauthorizedError("Missing sign-in exchange code.");
  }
  const db = getDb();
  const codeHash = hashOAuthCode(trimmed);
  const consumed = await db.queryOne(
    `UPDATE oauth_handoffs
     SET consumed_at = NOW()
     WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
     RETURNING code_hash, user_id, intent_id, return_route, is_new_account, linked_existing_account`,
    [codeHash]
  );
  if (!consumed) {
    const existing = await db.queryOne("SELECT user_id, consumed_at, expires_at FROM oauth_handoffs WHERE code_hash = $1 LIMIT 1", [codeHash]);
    const isExpired = Boolean(existing && !existing.consumed_at && new Date(existing.expires_at).getTime() <= Date.now());
    await recordAuditLogSafe({
      actorId: existing?.user_id || "anonymous",
      action: "GOOGLE_AUTH_FAILURE",
      entityType: "OAUTH_HANDOFF",
      entityId: isExpired ? "expired_handoff" : existing ? "replayed_handoff" : "invalid_handoff",
      outcome: "FAILURE",
      requestId,
      details: isExpired ? "OAuth handoff exchange expired before redemption." : existing ? "Duplicate or replayed OAuth handoff exchange blocked." : "Invalid OAuth handoff code rejected."
    });
    if (isExpired) {
      throw new ConflictError("Sign-in session expired. Please sign in with Google again.");
    }
    throw new UnauthorizedError("This sign-in code is invalid or has already been used.");
  }
  const user = await loadAuthUserById(consumed.user_id);
  if (!user) {
    throw new ForbiddenError("Unable to sign in: account is unavailable or suspended.");
  }
  const token = await signAuthToken(user.id, user.role);
  await recordAuditLogSafe({
    actor: user,
    action: "GOOGLE_AUTH_SUCCESS",
    entityType: "USER",
    entityId: user.id,
    outcome: "SUCCESS",
    requestId,
    details: toBool(consumed.is_new_account) ? "Google Sign-In completed (new account)" : toBool(consumed.linked_existing_account) ? "Google Sign-In completed (linked existing account)" : "Google Sign-In completed"
  });
  return {
    token,
    user,
    intentId: consumed.intent_id,
    returnRoute: normalizeSafeReturnRoute(consumed.return_route),
    isNewAccount: toBool(consumed.is_new_account),
    linkedExistingAccount: toBool(consumed.linked_existing_account)
  };
}

// src/server/app.ts
import express3 from "express";
import path2 from "node:path";

// src/server/routes/authRoutes.ts
import crypto14 from "node:crypto";
import { Router } from "express";
import { z as z2 } from "zod";

// src/server/middleware/rateLimit.ts
var buckets = /* @__PURE__ */ new Map();
function rateLimit(options) {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const actor = req.authUser?.id ? `user:${req.authUser.id}` : ip;
    const key = `${options.keyPrefix}:${actor}`;
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.ceil((existing.resetAt - now) / 1e3);
      res.setHeader("Retry-After", String(retryAfterSec));
      next(new AppError(429, "RATE_LIMITED", "Too many requests. Please pause briefly and try again."));
      return;
    }
    existing.count += 1;
    next();
  };
}

// src/shared/validation.ts
import { z } from "zod";
var OSOGBO_AREAS = [
  "All Osogbo",
  "Oke-Fia",
  "Olaiya",
  "Oja Oba",
  "Alekuwodo",
  "Dada Estate",
  "Ring Road / Lameco",
  "Osunjela"
];
var ENTITY_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
var entityIdSchema = z.string().trim().min(1, "Identifier is required").max(128, "Identifier is too long").regex(ENTITY_ID_REGEX, "Invalid identifier format");
var optionalEntityIdSchema = z.preprocess(
  (val) => typeof val === "string" && val.trim() === "" ? void 0 : val,
  entityIdSchema.optional()
);
var nullableEntityIdSchema = z.preprocess(
  (val) => val === null || typeof val === "string" && val.trim() === "" ? null : val,
  entityIdSchema.nullable().optional()
);
var registerCustomerSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name").max(100),
  email: z.string().trim().email("Enter a valid email address"),
  phone: z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  defaultArea: z.string().trim().min(2).max(60).default("Oke-Fia"),
  savedAddress: z.string().trim().max(240).optional().default("")
});
var registerMerchantSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: z.string().trim().min(10).max(20),
  password: z.string().min(8).max(128),
  businessName: z.string().trim().min(2, "Enter business name").max(120),
  businessType: z.enum(["PHARMACY", "RESTAURANT", "LOCAL_BUSINESS"]).default("RESTAURANT"),
  area: z.string().trim().min(2).max(60).optional().default("Oke-Fia"),
  address: z.string().trim().min(3).max(240).optional().default("Osogbo"),
  landmark: z.string().trim().max(160).optional().default(""),
  pcnLicenseRef: z.string().trim().max(80).optional().default(""),
  superintendentPharmacist: z.string().trim().max(100).optional().default("")
});
var loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required")
});
var updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z.union([z.literal(""), z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20)]),
  defaultArea: z.string().trim().min(2).max(60),
  savedAddress: z.string().trim().max(240),
  notifySms: z.boolean(),
  notifyEmail: z.boolean()
});
var createEnquirySchema = z.object({
  businessId: entityIdSchema,
  pharmacyProductId: nullableEntityIdSchema,
  requestedQuery: z.string().trim().min(2, "Specify the product name or formulation").max(160),
  quantityRequested: z.number().int().min(1).max(20),
  customerNote: z.string().trim().max(320).optional().default(""),
  fulfilmentPreference: z.enum(["COLLECTION", "DELIVERY"])
});
var respondEnquirySchema = z.object({
  status: z.enum(["CONFIRMED_AVAILABLE", "UNAVAILABLE", "RESPONDED"]),
  quotedPriceNaira: z.number().min(0).max(2e6).nullable().optional(),
  collectionReadyText: z.string().trim().max(120).optional().default("Ready within 15 minutes at counter"),
  eligibleForLocalDelivery: z.boolean().default(false),
  pharmacistNote: z.string().trim().min(2, "Add a short confirmation note").max(400)
});
var createOrderSchema = z.object({
  businessId: entityIdSchema,
  orderCategory: z.enum(["PHARMACY", "RESTAURANT"]).optional(),
  fulfilmentMethod: z.enum(["DELIVERY", "COLLECTION"]),
  deliveryArea: z.string().trim().min(2).max(60),
  deliveryAddress: z.string().trim().min(4, "Enter your delivery address or collection note").max(240),
  deliveryInstructions: z.string().trim().max(240).optional().default(""),
  prescriptionReference: z.string().trim().max(160).optional().default(""),
  customerPhone: z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20).optional(),
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
  intentId: optionalEntityIdSchema,
  paymentProvider: z.enum(["FLUTTERWAVE", "PAYSTACK"]).default("FLUTTERWAVE"),
  items: z.array(
    z.object({
      menuItemId: optionalEntityIdSchema,
      pharmacyProductId: optionalEntityIdSchema,
      quantity: z.number().int().min(1).max(25)
    }).refine((item) => Boolean(item.menuItemId || item.pharmacyProductId), {
      message: "Each order item must reference a menu item or pharmacy product"
    })
  ).min(1, "Add at least one item to your order")
});
var updateOrderStatusSchema = z.object({
  nextStatus: z.enum([
    "AWAITING_PHARMACY_CONFIRMATION",
    "AWAITING_PRESCRIPTION_VERIFICATION",
    "ACCEPTED",
    "PREPARING",
    "READY",
    "READY_FOR_COLLECTION",
    "READY_FOR_DISPATCH",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "REJECTED",
    "CANCELLED",
    "REFUND_PENDING",
    "REFUNDED"
  ]),
  note: z.string().trim().max(240).optional().default(""),
  verifyPrescription: z.boolean().optional()
});
var createPharmacyProductSchema = z.object({
  name: z.string().trim().min(2).max(140),
  brand: z.string().trim().max(100).optional().default(""),
  genericName: z.string().trim().max(140).optional().default(""),
  description: z.string().trim().max(400).optional().default(""),
  strengthOrPack: z.string().trim().min(1).max(80),
  category: z.string().trim().min(2).max(80),
  requiresPharmacistReview: z.boolean().default(false),
  availabilityConfidence: z.enum([
    "PROVIDER_CONFIRMED",
    "AWAITING_CONFIRMATION",
    "UNVERIFIED",
    "UNAVAILABLE"
  ]),
  indicativePriceNaira: z.number().min(50).max(2e6).nullable().optional(),
  stockQuantity: z.number().int().min(0).max(5e3).default(10),
  notes: z.string().trim().max(240).optional().default("")
});
var adminClassifyProductSchema = z.object({
  regulatoryClassification: z.enum([
    "ELIGIBLE_ORDINARY",
    "REQUIRES_PHARMACIST_REVIEW",
    "REQUIRES_PRESCRIPTION",
    "PROHIBITED_CONTROLLED",
    "NOT_APPROVED"
  ]),
  listingStatus: z.enum(["ACTIVE", "PAUSED", "PENDING_ADMIN_APPROVAL"]),
  reason: z.string().trim().min(3).max(240)
});
var createMenuItemSchema = z.object({
  menuCategory: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(4).max(280),
  priceNaira: z.number().min(100).max(5e5),
  prepTimeMinutes: z.number().int().min(5).max(180).default(20),
  isAvailable: z.boolean().default(true),
  dietaryNote: z.string().trim().max(80).optional().default("")
});
var updateBusinessProfileSchema = z.object({
  tagline: z.string().trim().min(4).max(160),
  description: z.string().trim().min(10).max(600),
  phone: z.string().trim().min(10).max(20),
  address: z.string().trim().min(5).max(240),
  landmark: z.string().trim().max(160),
  area: z.string().trim().min(2).max(60)
});
var updateBusinessHoursSchema = z.object({
  hours: z.array(
    z.object({
      dayOfWeek: z.number().int().min(0).max(6),
      openTime: z.string().regex(/^\d{2}:\d{2}$/),
      closeTime: z.string().regex(/^\d{2}:\d{2}$/),
      isClosed: z.boolean()
    })
  ).length(7)
});
var createSupportTicketSchema = z.object({
  subject: z.string().trim().min(4).max(140),
  category: z.enum(["ENQUIRY_ISSUE", "ORDER_DELIVERY", "VERIFICATION", "PAYMENT", "GENERAL"]),
  description: z.string().trim().min(10).max(800)
});
var submitBusinessVerificationSchema = z.object({
  businessName: z.string().trim().min(2, "Enter your business name").max(120),
  businessCategory: z.enum(["PHARMACY", "RESTAURANT", "RETAIL", "OTHER_LOCAL_BUSINESS"]),
  address: z.string().trim().min(5, "Enter your street address or operating location").max(240),
  area: z.string().trim().min(2, "Select your Osogbo operating area").max(60).default("Oke-Fia"),
  phone: z.string().trim().min(10, "Enter a valid business phone number").max(20),
  photoIds: z.array(entityIdSchema).min(1, "Upload at least one photograph of your physical business premises").max(5, "Attach up to 5 photographs"),
  pcnLicenseRef: z.string().trim().max(80).optional().default(""),
  superintendentPharmacist: z.string().trim().max(100).optional().default("")
});
var adminVerifyBusinessSchema = z.object({
  verificationStatus: z.enum([
    "VERIFIED",
    "PENDING",
    "PENDING_REVIEW",
    "UNVERIFIED",
    "REJECTED",
    "RESUBMISSION_REQUIRED",
    "SUSPENDED"
  ]),
  hoursVerified: z.boolean().default(true),
  reviewNote: z.string().trim().min(3, "Enter a review note for audit history").max(300)
});
var createPurchaseIntentSchema = z.object({
  intentType: z.enum(["DIRECT_CHECKOUT", "CART_CHECKOUT", "PHARMACY_ENQUIRY"]),
  returnRoute: z.enum(["home", "search", "pharmacies", "restaurants", "business-detail", "account"]).default("business-detail"),
  businessId: entityIdSchema,
  businessSlug: z.string().trim().min(2).max(160),
  fulfilmentMethod: z.enum(["DELIVERY", "COLLECTION"]).default("DELIVERY"),
  deliveryArea: z.string().trim().max(60).optional(),
  deliveryAddress: z.string().trim().max(240).optional(),
  deliveryInstructions: z.string().trim().max(240).optional(),
  prescriptionReference: z.string().trim().max(160).optional(),
  paymentProvider: z.enum(["FLUTTERWAVE", "PAYSTACK"]).optional(),
  items: z.array(
    z.object({
      kind: z.enum(["MENU_ITEM", "PHARMACY_PRODUCT"]),
      id: entityIdSchema,
      name: z.string().trim().min(1).max(160),
      subtitle: z.string().trim().max(160).optional(),
      unitPriceKobo: z.number().int().min(0),
      quantity: z.number().int().min(1).max(25),
      imageUrl: z.string().trim().max(400).nullable().optional()
    })
  ).optional(),
  enquiry: z.object({
    pharmacyProductId: nullableEntityIdSchema,
    requestedQuery: z.string().trim().min(2).max(160),
    quantityRequested: z.number().int().min(1).max(20),
    customerNote: z.string().trim().max(320).default(""),
    fulfilmentPreference: z.enum(["COLLECTION", "DELIVERY"])
  }).optional()
});

// src/server/routes/authRoutes.ts
var authRouter = Router();
var authLimiter = rateLimit({ keyPrefix: "auth", windowMs: 6e4, maxRequests: 30 });
authRouter.post(
  "/register",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "register a new customer account");
    const input = registerCustomerSchema.parse(req.body);
    const db = getDb();
    const normalizedEmail = input.email.toLowerCase();
    const existing = await db.queryOne(
      "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
      [normalizedEmail]
    );
    if (existing) {
      throw new ConflictError("An account with this email already exists.");
    }
    const id = crypto14.randomUUID();
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `INSERT INTO users (
        id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, 'CUSTOMER', $6, $7, $8, $9)`,
      [
        id,
        normalizedEmail,
        hashPassword(input.password),
        input.fullName,
        input.phone,
        input.defaultArea,
        input.savedAddress,
        nowIso,
        nowIso
      ]
    );
    await createNotificationSafe({
      userId: id,
      title: "Welcome to N\xEDt\xF2s\xED Osogbo",
      message: "You can now track pharmacy orders, availability enquiries, and neighbourhood kitchen deliveries.",
      category: "SYSTEM"
    });
    const user = await loadAuthUserById(id);
    const token = await signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    await recordAuditLogSafe({
      actor: user,
      action: "USER_REGISTERED",
      entityType: "USER",
      entityId: user.id,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "Customer account registered via email/password",
      metadata: { role: user.role, area: user.defaultArea }
    });
    res.status(201).json({ token, user });
  })
);
authRouter.post(
  "/register-merchant",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "register a new business account");
    const input = registerMerchantSchema.parse(req.body);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const normalizedEmail = input.email.toLowerCase();
    const { userId, bizId } = await withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [normalizedEmail]
      );
      if (existing) {
        throw new ConflictError("An account with this email already exists.");
      }
      const newUserId = crypto14.randomUUID();
      const orgId = crypto14.randomUUID();
      const newBizId = crypto14.randomUUID();
      const baseSlug = input.businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
      const slug = `${baseSlug || "business"}-${crypto14.randomInt(100, 999)}`;
      await tx.execute(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'MERCHANT_OWNER', $6, '', $7, $8)`,
        [newUserId, normalizedEmail, hashPassword(input.password), input.fullName, input.phone, input.area, nowIso, nowIso]
      );
      await tx.execute("INSERT INTO organisations (id, name, slug, created_at) VALUES ($1, $2, $3, $4)", [
        orgId,
        input.businessName,
        `${slug}-org`,
        nowIso
      ]);
      await tx.execute(
        "INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES ($1, $2, $3, 'MERCHANT_OWNER', $4)",
        [crypto14.randomUUID(), orgId, newUserId, nowIso]
      );
      const defaultHero = input.businessType === "PHARMACY" ? "/images/pharm_oluyole_store.jpg" : input.businessType === "RESTAURANT" ? "/images/rest_oriolokun_dining.jpg" : "/images/local_odua_botanical.jpg";
      await tx.execute(
        `INSERT INTO businesses (
          id, organisation_id, slug, name, type, category_label, tagline, description,
          verification_status, pcn_license_ref, superintendent_pharmacist,
          area, address, landmark, latitude, longitude, phone, email, hero_image_url,
          is_featured, hours_verified, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'UNVERIFIED', $9, $10, $11, $12, $13, 7.7710, 4.5560, $14, $15, $16, FALSE, FALSE, $17, $18)`,
        [
          newBizId,
          orgId,
          slug,
          input.businessName,
          input.businessType,
          input.businessType === "PHARMACY" ? "Community Pharmacy" : input.businessType === "RESTAURANT" ? "Independent Kitchen" : "Local Business",
          "Newly registered Osogbo business awaiting verification.",
          "Complete business verification from your dashboard to go live in public discovery.",
          input.pcnLicenseRef || null,
          input.superintendentPharmacist || null,
          input.area,
          input.address,
          input.landmark,
          input.phone,
          normalizedEmail,
          defaultHero,
          nowIso,
          nowIso
        ]
      );
      for (let day = 0; day < 7; day++) {
        await tx.execute(
          "INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed) VALUES ($1, $2, $3, $4, $5, FALSE)",
          [crypto14.randomUUID(), newBizId, day, "08:30", "20:30"]
        );
      }
      return { userId: newUserId, bizId: newBizId };
    });
    const user = await loadAuthUserById(userId);
    const token = await signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    await recordAuditLogSafe({
      actor: user,
      action: "USER_REGISTERED",
      entityType: "USER",
      entityId: user.id,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "Merchant owner account registered"
    });
    await recordAuditLogSafe({
      actor: user,
      action: "BUSINESS_REGISTERED",
      entityType: "BUSINESS",
      entityId: bizId,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: `Registered ${input.businessName} (${input.businessType})`,
      metadata: { businessType: input.businessType, area: input.area }
    });
    res.status(201).json({ token, user });
  })
);
authRouter.post(
  "/login",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "sign into a different account");
    const input = loginSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const db = getDb();
    const row = await db.queryOne(
      "SELECT id, password_hash, is_suspended FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
      [normalizedEmail]
    );
    if (!row || !row.password_hash || !verifyPassword(input.password, row.password_hash)) {
      emitStructuredLog("warn", "login_failed", {
        requestId: req.requestId,
        route: "/api/auth/login",
        errorCategory: "INVALID_CREDENTIALS"
      });
      await recordAuditLogSafe({
        actorId: row?.id || "anonymous",
        actorEmail: normalizedEmail,
        actorRole: "USER",
        action: "LOGIN_FAILURE",
        entityType: "AUTH",
        entityId: "password_login",
        outcome: "FAILURE",
        requestId: req.requestId,
        details: "Invalid email or password sign-in attempt"
      });
      throw new UnauthorizedError("Invalid email or password.");
    }
    if (toBool(row.is_suspended)) {
      await recordAuditLogSafe({
        actorId: row.id,
        actorEmail: normalizedEmail,
        actorRole: "USER",
        action: "LOGIN_FAILURE",
        entityType: "AUTH",
        entityId: row.id,
        outcome: "FAILURE",
        requestId: req.requestId,
        details: "Suspended account login blocked"
      });
      throw new ForbiddenError("This account has been suspended by N\xEDt\xF2s\xED Operations.");
    }
    const user = await loadAuthUserById(row.id);
    if (!user) throw new UnauthorizedError("Unable to load account.");
    const token = await signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    await recordAuditLogSafe({
      actor: user,
      action: "LOGIN_SUCCESS",
      entityType: "USER",
      entityId: user.id,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "Password sign-in succeeded"
    });
    res.json({ token, user });
  })
);
authRouter.get(
  "/admin/status",
  asyncHandler(async (_req, res) => {
    const db = getDb();
    const countRow = await db.queryOne("SELECT COUNT(*)::int AS c FROM users WHERE role = 'ADMIN'");
    const passcodeConfigured = Boolean(process.env.NITOSI_ADMIN_PASSCODE?.trim());
    res.json({
      hasClaimedAdmin: toInt(countRow?.c ?? 0) > 0,
      passcodeConfigured
    });
  })
);
var adminClaimOrLoginSchema = z2.object({
  email: z2.string().trim().email(),
  fullName: z2.string().trim().min(2).max(100).optional(),
  password: z2.string().min(1).max(128)
});
authRouter.post(
  "/admin/claim",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "sign into operations admin");
    const input = adminClaimOrLoginSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const envPasscode = process.env.NITOSI_ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      const passBuf = Buffer.from(input.password, "utf8");
      const envBuf = Buffer.from(envPasscode, "utf8");
      if (passBuf.length !== envBuf.length || !crypto14.timingSafeEqual(passBuf, envBuf)) {
        await recordAuditLogSafe({
          actorEmail: normalizedEmail,
          actorRole: "ADMIN",
          action: "LOGIN_FAILURE",
          entityType: "ADMIN_AUTH",
          entityId: "passcode_claim",
          outcome: "FAILURE",
          requestId: req.requestId,
          details: "Invalid operations passcode attempt"
        });
        throw new UnauthorizedError("Invalid operations passcode.");
      }
      const adminId = await withTransaction(async (tx) => {
        const existingByEmail = await tx.queryOne(
          "SELECT id, role, is_suspended FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
          [normalizedEmail]
        );
        if (existingByEmail) {
          if (existingByEmail.role !== "ADMIN") {
            throw new ConflictError(
              "This email is already registered as a customer or business account. Use a dedicated operations email not already registered as a customer or merchant."
            );
          }
          if (toBool(existingByEmail.is_suspended)) {
            throw new ForbiddenError("This administrator account has been suspended by N\xEDt\xF2s\xED Operations.");
          }
          return existingByEmail.id;
        }
        const id = crypto14.randomUUID();
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        await tx.execute(
          `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
           VALUES ($1, $2, $3, $4, '+234 800 000 0000', 'ADMIN', 'Oke-Fia', '', $5, $6)`,
          [id, normalizedEmail, hashPassword(input.password), input.fullName || "N\xEDt\xF2s\xED Operations Lead", nowIso, nowIso]
        );
        return id;
      });
      const user2 = await loadAuthUserById(adminId);
      if (!user2) {
        throw new ForbiddenError("This administrator account is suspended or unavailable.");
      }
      const token2 = await signAuthToken(user2.id, user2.role);
      setSessionCookie(req, res, token2);
      await recordAuditLogSafe({
        actor: user2,
        action: "LOGIN_SUCCESS",
        entityType: "ADMIN_AUTH",
        entityId: user2.id,
        outcome: "SUCCESS",
        requestId: req.requestId,
        details: "Operations console sign-in via passcode"
      });
      res.json({ token: token2, user: user2 });
      return;
    }
    if (input.password.length < 8) {
      throw new UnauthorizedError("Password must be at least 8 characters.");
    }
    const userId = await withTransaction(async (tx) => {
      const adminCountRow = await tx.queryOne(
        "SELECT COUNT(*)::int AS c FROM users WHERE role = 'ADMIN'"
      );
      const hasAnyAdmin = toInt(adminCountRow?.c ?? 0) > 0;
      if (hasAnyAdmin) {
        const matchedAdmin = await tx.queryOne(
          "SELECT id, email, password_hash, is_suspended FROM users WHERE role = 'ADMIN' AND LOWER(email) = LOWER($1) LIMIT 1",
          [normalizedEmail]
        );
        if (!matchedAdmin || !matchedAdmin.password_hash || !verifyPassword(input.password, matchedAdmin.password_hash)) {
          throw new UnauthorizedError("Operations console already claimed. Sign in with the claimed administrator credentials.");
        }
        if (toBool(matchedAdmin.is_suspended)) {
          throw new ForbiddenError("This administrator account has been suspended by N\xEDt\xF2s\xED Operations.");
        }
        return matchedAdmin.id;
      }
      const emailConflict = await tx.queryOne(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [normalizedEmail]
      );
      if (emailConflict) {
        throw new ConflictError("Use a dedicated operations email not already registered as a customer or merchant.");
      }
      const id = crypto14.randomUUID();
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      await tx.execute(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
         VALUES ($1, $2, $3, $4, '+234 800 000 0000', 'ADMIN', 'Oke-Fia', '', $5, $6)`,
        [
          id,
          normalizedEmail,
          hashPassword(input.password),
          input.fullName || "N\xEDt\xF2s\xED Operations Administrator",
          nowIso,
          nowIso
        ]
      );
      return id;
    });
    const user = await loadAuthUserById(userId);
    if (!user) {
      throw new ForbiddenError("This administrator account is suspended or unavailable.");
    }
    const token = await signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    await recordAuditLogSafe({
      actor: user,
      action: "LOGIN_SUCCESS",
      entityType: "ADMIN_AUTH",
      entityId: user.id,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "Operations administrator sign-in succeeded"
    });
    res.json({ token, user });
  })
);
authRouter.get("/session", (req, res) => {
  res.json({
    authenticated: Boolean(req.authUser),
    user: req.authUser ?? null
  });
});
authRouter.post(
  "/logout",
  asyncHandler(async (req, res) => {
    const prevUser = req.authUser;
    const prevSessionId = req.authSessionId;
    await revokeAuthSession(prevSessionId);
    clearSessionCookie(req, res);
    await recordAuditLogSafe({
      actor: prevUser ?? null,
      actorId: prevUser?.id || "anonymous",
      actorRole: prevUser?.role || "USER",
      action: "LOGOUT",
      entityType: "SESSION",
      entityId: prevSessionId || "none",
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "User logged out and server session revoked"
    });
    res.json({ ok: true });
  })
);
authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.authUser });
});
authRouter.patch(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = updateProfileSchema.parse(req.body);
    const db = getDb();
    await db.execute(
      `UPDATE users
       SET full_name = $1, phone = $2, default_area = $3, saved_address = $4, notify_sms = $5, notify_email = $6, updated_at = $7
       WHERE id = $8`,
      [
        input.fullName,
        input.phone,
        input.defaultArea,
        input.savedAddress,
        Boolean(input.notifySms),
        Boolean(input.notifyEmail),
        (/* @__PURE__ */ new Date()).toISOString(),
        req.authUser.id
      ]
    );
    res.json({ user: await loadAuthUserById(req.authUser.id) });
  })
);
authRouter.get(
  "/notifications",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = getDb();
    const resRows = await db.query(
      "SELECT id, title, message, category, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30",
      [req.authUser.id]
    );
    res.json({
      notifications: resRows.rows.map((r) => ({
        id: r.id,
        title: r.title,
        message: r.message,
        category: r.category,
        isRead: toBool(r.is_read),
        createdAt: toIso(r.created_at)
      }))
    });
  })
);
authRouter.post(
  "/notifications/read-all",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = getDb();
    await db.execute("UPDATE notifications SET is_read = TRUE WHERE user_id = $1", [req.authUser.id]);
    res.json({ ok: true });
  })
);
authRouter.get(
  "/support-tickets",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = getDb();
    const rowsRes = await db.query("SELECT * FROM support_tickets WHERE user_id = $1 ORDER BY created_at DESC", [
      req.authUser.id
    ]);
    res.json({ tickets: rowsRes.rows });
  })
);
authRouter.post(
  "/support-tickets",
  requireAuth,
  asyncHandler(async (req, res) => {
    const input = createSupportTicketSchema.parse(req.body);
    const db = getDb();
    const id = crypto14.randomUUID();
    const ref = `TKT-OSG-${crypto14.randomInt(1e3, 9999)}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await db.execute(
      `INSERT INTO support_tickets (id, reference_code, user_id, subject, category, description, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'OPEN', $7, $8)`,
      [id, ref, req.authUser.id, input.subject, input.category, input.description, nowIso, nowIso]
    );
    res.status(201).json({
      ticket: {
        id,
        referenceCode: ref,
        subject: input.subject,
        category: input.category,
        description: input.description,
        status: "OPEN",
        createdAt: nowIso
      }
    });
  })
);
authRouter.get("/google/status", (req, res) => {
  const diag = getGoogleOAuthDiagnostics();
  res.json({
    configured: diag.configured,
    callbackPath: "/api/auth/google/callback",
    redirectUri: getGoogleRedirectUri(req),
    missing: diag.missing,
    warnings: diag.warnings
  });
});
authRouter.get(
  "/google/url",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "sign in with Google");
    const returnRoute = typeof req.query.returnRoute === "string" ? req.query.returnRoute : "home";
    const intentId = typeof req.query.intentId === "string" ? req.query.intentId : null;
    const flowMode = req.query.flowMode === "redirect" ? "redirect" : "popup";
    const redirectUri = getGoogleRedirectUri(req);
    const data = await createGoogleAuthUrl({
      redirectUri,
      returnRoute,
      intentId,
      flowMode
    });
    res.json(data);
  })
);
function renderGoogleCallbackHtml(payload, fallbackRelativeUrl) {
  const safePayload = JSON.stringify(payload).replace(/</g, "\\u003c");
  const safeFallback = JSON.stringify(fallbackRelativeUrl).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Signing in to N\xEDt\xF2s\xED...</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #EDE9DF; color: #22221F; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      .card { max-width: 380px; border: 1px solid rgba(34,34,31,.2); background: #F5F2EA; padding: 24px; }
    </style>
  </head>
  <body>
    <div class="card">
      <p>Completing Google sign-in for N\xEDt\xF2s\xED...</p>
    </div>
    <script>
      (function () {
        var data = ${safePayload};
        var fallbackUrl = ${safeFallback};
        var targetOrigin = window.location.origin;
        if (window.opener && !window.opener.closed) {
          try {
            window.opener.postMessage(data, targetOrigin);
            window.close();
            return;
          } catch (e) {}
        }
        window.location.replace(fallbackUrl);
      })();
    </script>
  </body>
</html>`;
}
authRouter.get(
  ["/google/callback", "/google/callback/"],
  asyncHandler(async (req, res) => {
    const outcome = await handleGoogleCallback(
      {
        code: typeof req.query.code === "string" ? req.query.code : void 0,
        state: typeof req.query.state === "string" ? req.query.state : void 0,
        error: typeof req.query.error === "string" ? req.query.error : void 0
      },
      { requestId: req.requestId }
    );
    if (outcome.status === "SUCCESS") {
      const qs2 = new URLSearchParams({
        google_auth_code: outcome.handoffCode,
        view: outcome.returnRoute
      });
      if (outcome.intentId) qs2.set("intent", outcome.intentId);
      res.status(200).type("html").send(
        renderGoogleCallbackHtml(
          {
            type: "NITOSI_GOOGLE_AUTH_SUCCESS",
            code: outcome.handoffCode,
            intentId: outcome.intentId,
            returnRoute: outcome.returnRoute
          },
          `/?${qs2.toString()}`
        )
      );
      return;
    }
    if (outcome.status === "CANCELLED") {
      const qs2 = new URLSearchParams({
        google_auth_cancelled: "1",
        view: outcome.returnRoute
      });
      if (outcome.intentId) qs2.set("intent", outcome.intentId);
      res.status(200).type("html").send(
        renderGoogleCallbackHtml(
          {
            type: "NITOSI_GOOGLE_AUTH_CANCELLED",
            intentId: outcome.intentId,
            returnRoute: outcome.returnRoute,
            message: outcome.message
          },
          `/?${qs2.toString()}`
        )
      );
      return;
    }
    const qs = new URLSearchParams({
      google_auth_error: outcome.message,
      view: outcome.returnRoute
    });
    if (outcome.intentId) qs.set("intent", outcome.intentId);
    res.status(200).type("html").send(
      renderGoogleCallbackHtml(
        {
          type: "NITOSI_GOOGLE_AUTH_ERROR",
          intentId: outcome.intentId,
          returnRoute: outcome.returnRoute,
          message: outcome.message
        },
        `/?${qs.toString()}`
      )
    );
  })
);
var exchangeSchema = z2.object({
  code: z2.string().trim().min(4).max(4096)
});
authRouter.post(
  "/google/exchange",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "complete another Google sign-in");
    const { code } = exchangeSchema.parse(req.body);
    const result = await exchangeGoogleHandoff(code, req.requestId);
    setSessionCookie(req, res, result.token);
    res.json(result);
  })
);

// src/server/routes/publicRoutes.ts
import { Router as Router2 } from "express";
var publicRouter = Router2();
publicRouter.get(
  "/health",
  asyncHandler(async (_req, res) => {
    const dbHealth = await checkDatabaseHealth();
    res.json({
      status: "ok",
      ok: dbHealth.ok,
      database: "postgresql",
      latencyMs: dbHealth.latencyMs,
      service: "nitosi-monolith",
      market: "Osogbo, Osun State"
    });
  })
);
publicRouter.get(
  "/search",
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const area = typeof req.query.area === "string" ? req.query.area : "All Osogbo";
    const category = typeof req.query.category === "string" ? req.query.category : "ALL";
    const verifiedOnly = req.query.verifiedOnly === "true";
    const openNowOnly = req.query.openNowOnly === "true";
    const results = await universalSearch({
      query: q,
      area,
      category,
      verifiedOnly,
      openNowOnly,
      actorRole: req.authUser?.role ?? null
    });
    res.json(results);
  })
);
var VALID_BUSINESS_TYPES = /* @__PURE__ */ new Set(["PHARMACY", "RESTAURANT", "LOCAL_BUSINESS"]);
publicRouter.get(
  "/businesses",
  asyncHandler(async (req, res) => {
    const rawType = typeof req.query.type === "string" ? req.query.type : void 0;
    const type = rawType && VALID_BUSINESS_TYPES.has(rawType) ? rawType : void 0;
    const area = typeof req.query.area === "string" ? req.query.area : void 0;
    const verifiedOnly = req.query.verifiedOnly === "true";
    const openNowOnly = req.query.openNowOnly === "true";
    const cursor = typeof req.query.cursor === "string" && req.query.cursor.trim() ? req.query.cursor.trim() : null;
    const parsedLimit = typeof req.query.limit === "string" && req.query.limit.trim() !== "" ? Number.parseInt(req.query.limit, 10) : DEFAULT_DISCOVERY_LIMIT;
    const result = await listBusinessesPaginated({
      type,
      area,
      verifiedOnly,
      openNowOnly,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : DEFAULT_DISCOVERY_LIMIT,
      cursor
    });
    res.json(result);
  })
);
publicRouter.get(
  "/businesses/:slugOrId",
  asyncHandler(async (req, res) => {
    const details = await getBusinessBySlugOrId(String(req.params.slugOrId));
    if (!details) {
      throw new NotFoundError("Business profile not found.");
    }
    res.json(details);
  })
);

// src/server/routes/enquiryRoutes.ts
import { Router as Router3 } from "express";

// src/server/services/pharmacyService.ts
import crypto15 from "node:crypto";
async function getConfiguredExpiryMinutes() {
  const db = getDb();
  const row = await db.queryOne(
    "SELECT value FROM system_configurations WHERE key = 'enquiry_expiry_minutes' LIMIT 1"
  );
  const parsed = row ? Number(row.value) : 120;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120;
}
async function hydrateEnquiries(rows) {
  if (rows.length === 0) return [];
  const db = getDb();
  const enquiryIds = rows.map((r) => String(r.id));
  const respRes = await db.query(
    "SELECT * FROM enquiry_responses WHERE enquiry_id = ANY($1::text[])",
    [enquiryIds]
  );
  const respMap = /* @__PURE__ */ new Map();
  for (const r of respRes.rows) {
    respMap.set(String(r.enquiry_id), r);
  }
  return rows.map((r) => {
    const respRow = respMap.get(String(r.id));
    const response = respRow ? {
      id: String(respRow.id),
      enquiryId: String(respRow.enquiry_id),
      responderName: String(respRow.responder_name),
      statusSet: respRow.status_set,
      availabilityConfidence: respRow.availability_confidence,
      quotedPriceKobo: respRow.quoted_price_kobo !== null && respRow.quoted_price_kobo !== void 0 ? toInt(respRow.quoted_price_kobo) : null,
      collectionReadyText: respRow.collection_ready_text ? String(respRow.collection_ready_text) : null,
      eligibleForLocalDelivery: toBool(respRow.eligible_for_local_delivery),
      pharmacistNote: String(respRow.pharmacist_note),
      createdAt: toIso(respRow.created_at)
    } : null;
    return {
      id: String(r.id),
      referenceCode: String(r.reference_code),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name),
      customerPhone: String(r.customer_phone),
      businessId: String(r.business_id),
      businessName: String(r.business_name),
      businessSlug: String(r.business_slug),
      businessPhone: String(r.business_phone),
      businessArea: String(r.business_area),
      pharmacyProductId: r.pharmacy_product_id ? String(r.pharmacy_product_id) : null,
      requestedQuery: String(r.requested_query),
      quantityRequested: toInt(r.quantity_requested),
      customerNote: String(r.customer_note || ""),
      fulfilmentPreference: r.fulfilment_preference,
      status: r.status,
      expiresAt: toIso(r.expires_at),
      respondedAt: toIsoOrNull(r.responded_at),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      response
    };
  });
}
async function createAvailabilityEnquiry(customer, input) {
  const expiryMins = await getConfiguredExpiryMinutes();
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + expiryMins * 60 * 1e3).toISOString();
  const id = crypto15.randomUUID();
  const referenceCode = `ENQ-OSG-${crypto15.randomInt(1e3, 9999)}`;
  const { createdRow, staffIds } = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id, name, organisation_id, type, verification_status FROM businesses WHERE id = $1 AND type = 'PHARMACY' LIMIT 1",
      [input.businessId]
    );
    if (!biz) {
      throw new NotFoundError("Participating pharmacy not found.");
    }
    if (biz.verification_status === "SUSPENDED") {
      throw new ConflictError("This pharmacy listing is currently suspended.");
    }
    if (input.pharmacyProductId) {
      const prod = await tx.queryOne("SELECT id FROM pharmacy_products WHERE id = $1 AND business_id = $2 LIMIT 1", [
        input.pharmacyProductId,
        biz.id
      ]);
      if (!prod) {
        throw new NotFoundError("Referenced pharmacy product does not belong to this pharmacy.");
      }
    }
    await tx.execute(
      `INSERT INTO availability_enquiries (
        id, reference_code, customer_id, business_id, pharmacy_product_id,
        requested_query, quantity_requested, customer_note, fulfilment_preference,
        status, expires_at, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', $10, $11, $12)`,
      [
        id,
        referenceCode,
        customer.id,
        biz.id,
        input.pharmacyProductId ?? null,
        input.requestedQuery,
        input.quantityRequested,
        input.customerNote,
        input.fulfilmentPreference,
        expiresAtIso,
        nowIso,
        nowIso
      ]
    );
    const row = await tx.queryOne(
      `SELECT e.*, u.full_name AS customer_name, u.phone AS customer_phone,
              b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE e.id = $1`,
      [id]
    );
    const staffRes = await tx.query(
      "SELECT user_id FROM organisation_memberships WHERE organisation_id = $1",
      [biz.organisation_id]
    );
    return { createdRow: row, staffIds: staffRes.rows.map((s) => s.user_id) };
  });
  for (const userId of staffIds) {
    await createNotificationSafe({
      userId,
      title: `New enquiry ${referenceCode}`,
      message: `A customer submitted an availability enquiry (${input.fulfilmentPreference.toLowerCase()}).`,
      category: "ENQUIRY"
    });
  }
  await trackAnalyticsEvent("enquiry_submitted", customer.role, {
    fulfilmentPreference: input.fulfilmentPreference,
    businessId: input.businessId
  });
  return (await hydrateEnquiries([createdRow]))[0];
}
async function listCustomerEnquiries(customerId) {
  await expireOverdueEnquiries();
  const db = getDb();
  const rowsRes = await db.query(
    `SELECT e.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM availability_enquiries e
     JOIN users u ON u.id = e.customer_id
     JOIN businesses b ON b.id = e.business_id
     WHERE e.customer_id = $1
     ORDER BY e.created_at DESC`,
    [customerId]
  );
  return hydrateEnquiries(rowsRes.rows);
}
async function listMerchantEnquiries(organisationId) {
  await expireOverdueEnquiries();
  const db = getDb();
  const rowsRes = await db.query(
    `SELECT e.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM availability_enquiries e
     JOIN users u ON u.id = e.customer_id
     JOIN businesses b ON b.id = e.business_id
     WHERE b.organisation_id = $1
     ORDER BY CASE WHEN e.status = 'PENDING' THEN 0 ELSE 1 END, e.created_at DESC`,
    [organisationId]
  );
  return hydrateEnquiries(rowsRes.rows);
}
async function respondToEnquiry(merchantUser, organisationId, enquiryId, input) {
  await expireOverdueEnquiries();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const { fullRow, notifyCustomerId, referenceCode, businessName } = await withTransaction(async (tx) => {
    const row = await tx.queryOne(
      `SELECT e.*, b.organisation_id, b.name AS business_name
       FROM availability_enquiries e
       JOIN businesses b ON b.id = e.business_id
       WHERE e.id = $1 LIMIT 1`,
      [enquiryId]
    );
    if (!row) {
      throw new NotFoundError("Availability enquiry not found.");
    }
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError("Cannot respond to another pharmacy organisation\u2019s enquiry.");
    }
    if (!canTransitionEnquiry(row.status, input.status)) {
      throw new ConflictError(`Cannot transition enquiry from ${row.status} to ${input.status}.`);
    }
    const confidence = input.status === "CONFIRMED_AVAILABLE" ? "PROVIDER_CONFIRMED" : input.status === "UNAVAILABLE" ? "UNAVAILABLE" : "AWAITING_CONFIRMATION";
    const quotedPriceKobo = typeof input.quotedPriceNaira === "number" ? Math.round(input.quotedPriceNaira * 100) : null;
    await tx.execute(
      `UPDATE availability_enquiries
       SET status = $1, responded_at = $2, updated_at = $3
       WHERE id = $4`,
      [input.status, nowIso, nowIso, enquiryId]
    );
    await tx.execute(
      `INSERT INTO enquiry_responses (
        id, enquiry_id, responder_user_id, responder_name, status_set,
        availability_confidence, quoted_price_kobo, collection_ready_text,
        eligible_for_local_delivery, pharmacist_note, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT(enquiry_id) DO UPDATE SET
        responder_user_id = excluded.responder_user_id,
        responder_name = excluded.responder_name,
        status_set = excluded.status_set,
        availability_confidence = excluded.availability_confidence,
        quoted_price_kobo = excluded.quoted_price_kobo,
        collection_ready_text = excluded.collection_ready_text,
        eligible_for_local_delivery = excluded.eligible_for_local_delivery,
        pharmacist_note = excluded.pharmacist_note,
        created_at = excluded.created_at`,
      [
        crypto15.randomUUID(),
        enquiryId,
        merchantUser.id,
        merchantUser.fullName,
        input.status,
        confidence,
        quotedPriceKobo,
        input.collectionReadyText,
        Boolean(input.eligibleForLocalDelivery),
        input.pharmacistNote,
        nowIso
      ]
    );
    if (row.pharmacy_product_id && (input.status === "CONFIRMED_AVAILABLE" || input.status === "UNAVAILABLE")) {
      await tx.execute(
        `UPDATE pharmacy_products
         SET availability_confidence = $1, last_confirmed_at = $2, updated_at = $3
         WHERE id = $4`,
        [confidence, nowIso, nowIso, row.pharmacy_product_id]
      );
    }
    const updatedRow = await tx.queryOne(
      `SELECT e.*, u.full_name AS customer_name, u.phone AS customer_phone,
              b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE e.id = $1`,
      [enquiryId]
    );
    return {
      fullRow: updatedRow,
      notifyCustomerId: row.customer_id,
      referenceCode: row.reference_code,
      businessName: row.business_name
    };
  });
  await createNotificationSafe({
    userId: notifyCustomerId,
    title: `Pharmacy update on ${referenceCode}`,
    message: `${businessName} marked your enquiry as ${input.status.replace("_", " ").toLowerCase()}.`,
    category: "ENQUIRY"
  });
  await trackAnalyticsEvent("enquiry_responded", merchantUser.role, {
    status: input.status
  });
  return (await hydrateEnquiries([fullRow]))[0];
}
async function cancelCustomerEnquiry(customerId, enquiryId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const fullRow = await withTransaction(async (tx) => {
    const existing = await tx.queryOne(
      "SELECT id, customer_id, status FROM availability_enquiries WHERE id = $1 LIMIT 1",
      [enquiryId]
    );
    if (!existing) throw new NotFoundError("Enquiry not found.");
    if (existing.customer_id !== customerId) throw new ForbiddenError("Not authorised to cancel this enquiry.");
    if (!canTransitionEnquiry(existing.status, "CANCELLED")) {
      throw new ConflictError(`Cannot cancel enquiry in ${existing.status} state.`);
    }
    await tx.execute("UPDATE availability_enquiries SET status = 'CANCELLED', updated_at = $1 WHERE id = $2", [
      nowIso,
      enquiryId
    ]);
    return await tx.queryOne(
      `SELECT e.*, u.full_name AS customer_name, u.phone AS customer_phone,
              b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE e.id = $1`,
      [enquiryId]
    );
  });
  return (await hydrateEnquiries([fullRow]))[0];
}

// src/server/routes/enquiryRoutes.ts
var enquiryRouter = Router3();
var enquiryLimiter = rateLimit({ keyPrefix: "enquiry", windowMs: 6e4, maxRequests: 20 });
enquiryRouter.get(
  "/mine",
  requireRole("CUSTOMER"),
  asyncHandler(async (req, res) => {
    const enquiries = await listCustomerEnquiries(req.authUser.id);
    res.json({ enquiries });
  })
);
enquiryRouter.post(
  "/",
  requireRole("CUSTOMER"),
  enquiryLimiter,
  asyncHandler(async (req, res) => {
    const input = createEnquirySchema.parse(req.body);
    const enquiry = await createAvailabilityEnquiry(req.authUser, {
      businessId: input.businessId,
      pharmacyProductId: input.pharmacyProductId,
      requestedQuery: input.requestedQuery,
      quantityRequested: input.quantityRequested,
      customerNote: input.customerNote,
      fulfilmentPreference: input.fulfilmentPreference
    });
    res.status(201).json({ enquiry });
  })
);
enquiryRouter.post(
  "/:id/cancel",
  requireRole("CUSTOMER"),
  asyncHandler(async (req, res) => {
    const enquiry = await cancelCustomerEnquiry(req.authUser.id, String(req.params.id));
    res.json({ enquiry });
  })
);

// src/server/routes/orderRoutes.ts
import { Router as Router4 } from "express";
var orderRouter = Router4();
var orderLimiter = rateLimit({ keyPrefix: "order", windowMs: 6e4, maxRequests: 20 });
orderRouter.get(
  "/mine",
  requireRole("CUSTOMER"),
  asyncHandler(async (req, res) => {
    const orders = await listCustomerOrders(req.authUser.id);
    res.json({ orders });
  })
);
orderRouter.post(
  "/",
  requireRole("CUSTOMER"),
  orderLimiter,
  asyncHandler(async (req, res) => {
    const input = createOrderSchema.parse(req.body);
    const order = await createOrder(
      req.authUser,
      {
        businessId: input.businessId,
        fulfilmentMethod: input.fulfilmentMethod,
        deliveryArea: input.deliveryArea,
        deliveryAddress: input.deliveryAddress,
        deliveryInstructions: input.deliveryInstructions,
        prescriptionReference: input.prescriptionReference,
        customerPhone: input.customerPhone,
        idempotencyKey: input.idempotencyKey,
        intentId: input.intentId,
        paymentProvider: input.paymentProvider,
        items: input.items.map((i) => ({
          menuItemId: i.menuItemId,
          pharmacyProductId: i.pharmacyProductId,
          quantity: i.quantity
        }))
      },
      req.requestId
    );
    res.status(201).json({ order });
  })
);

// src/server/routes/paymentRoutes.ts
import { Router as Router5 } from "express";
import { z as z3 } from "zod";
var paymentRouter = Router5();
var paymentLimiter = rateLimit({ keyPrefix: "payment", windowMs: 6e4, maxRequests: 30 });
function resolveTrustedRequestOrigin(req) {
  const forwardedProto = req.headers["x-forwarded-proto"]?.split(",")[0]?.trim();
  const forwardedHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim();
  const host = forwardedHost || req.get("host") || "";
  if (!host) return void 0;
  const hostname = host.split(":")[0]?.toLowerCase() || "";
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1";
  const isAllowedHost = isLocal || hostname.endsWith(".vercel.app") || hostname.endsWith(".run.app") || hostname === process.env.VERCEL_URL?.trim().toLowerCase() || hostname === process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim().toLowerCase() || (() => {
    try {
      const appUrl = process.env.APP_URL?.trim();
      return appUrl ? new URL(appUrl).hostname.toLowerCase() === hostname : false;
    } catch {
      return false;
    }
  })();
  if (!isAllowedHost) return void 0;
  const proto = forwardedProto === "https" || forwardedProto === "http" ? forwardedProto : isLocal ? req.protocol || "http" : "https";
  return `${proto}://${host}`;
}
var initSchema = z3.object({
  orderId: entityIdSchema,
  paymentProvider: z3.enum(["FLUTTERWAVE", "PAYSTACK"]).optional()
});
paymentRouter.post(
  "/initialize",
  requireAuth,
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const { orderId, paymentProvider } = initSchema.parse(req.body);
    const result = await initializeOrderPayment(req.authUser, orderId, paymentProvider, req.requestId, {
      requestOrigin: resolveTrustedRequestOrigin(req)
    });
    res.json(result);
  })
);
var verifySchema = z3.object({
  reference: z3.string().trim().min(3).max(160),
  orderId: optionalEntityIdSchema,
  provider: z3.enum(["FLUTTERWAVE", "PAYSTACK"]).optional(),
  transactionId: z3.string().trim().max(120).optional(),
  gatewayStatus: z3.string().trim().max(40).optional()
});
paymentRouter.post(
  "/verify",
  requireAuth,
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const body = verifySchema.parse(req.body);
    const result = await verifyOrderPaymentWithGateway(req.authUser, body, req.requestId);
    res.json(result);
  })
);
var normalizedWebhookSchema = z3.object({
  provider: z3.enum(["FLUTTERWAVE", "PAYSTACK"]),
  eventId: z3.string().min(3),
  reference: z3.string().min(3),
  amountKobo: z3.number().int().nonnegative(),
  currency: z3.string().trim().min(3).max(12).optional(),
  gatewayTransactionId: z3.string().min(2),
  status: z3.enum(["successful", "failed"])
});
var nativeGatewayWebhookSchema = z3.object({
  event: z3.string().min(3),
  data: z3.object({
    id: z3.union([z3.string(), z3.number()]),
    reference: z3.string().min(3).optional(),
    tx_ref: z3.string().min(3).optional(),
    amount: z3.number().nonnegative(),
    charged_amount: z3.number().nonnegative().optional(),
    currency: z3.string().optional(),
    status: z3.string().optional()
  })
});
function parseWebhookPayload(req) {
  const normalized = normalizedWebhookSchema.safeParse(req.body);
  if (normalized.success) {
    return normalized.data;
  }
  const native = nativeGatewayWebhookSchema.safeParse(req.body);
  if (!native.success) {
    throw normalized.error;
  }
  const { event, data } = native.data;
  const hasPaystackSig = typeof req.headers["x-paystack-signature"] === "string";
  const hasFlwSig = typeof req.headers["verif-hash"] === "string";
  const isPaystack = hasPaystackSig && !hasFlwSig || !hasFlwSig && Boolean(data.reference) && !data.tx_ref || event === "charge.success" || event === "charge.failed";
  const provider = isPaystack ? "PAYSTACK" : "FLUTTERWAVE";
  const reference = provider === "PAYSTACK" ? data.reference || data.tx_ref : data.tx_ref || data.reference;
  if (!reference) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing transaction reference in webhook payload.");
  }
  const rawStatus = (data.status || "").toLowerCase();
  const status = event === "charge.success" || rawStatus === "success" || rawStatus === "successful" ? "successful" : "failed";
  const amountKobo = provider === "PAYSTACK" ? Math.round(data.amount) : Math.round((data.charged_amount ?? data.amount) * 100);
  return {
    provider,
    eventId: `native:${provider}:${event}:${data.id}:${reference}`,
    reference,
    amountKobo,
    currency: data.currency,
    gatewayTransactionId: String(data.id),
    status
  };
}
paymentRouter.post(
  "/webhook",
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const body = parseWebhookPayload(req);
    const hasLiveSig = typeof req.headers["verif-hash"] === "string" || typeof req.headers["x-paystack-signature"] === "string";
    if (req.headers["x-nitosi-sandbox-sig"] && !hasLiveSig) {
      throw new UnauthorizedError("Sandbox signatures are not accepted on the live webhook endpoint.");
    }
    const signatureHeader = body.provider === "FLUTTERWAVE" ? req.headers["verif-hash"] : req.headers["x-paystack-signature"];
    const rawBody = req.rawBody;
    const result = await verifyAndProcessPaymentWebhook({
      provider: body.provider,
      eventId: body.eventId,
      reference: body.reference,
      amountKobo: body.amountKobo,
      currency: body.currency,
      gatewayTransactionId: body.gatewayTransactionId,
      status: body.status,
      signatureHeader,
      rawBody,
      requestId: req.requestId
    });
    res.json(result);
  })
);
var sandboxCompleteSchema = z3.object({
  provider: z3.enum(["FLUTTERWAVE", "PAYSTACK"]),
  eventId: z3.string().min(3),
  reference: z3.string().min(3),
  amountKobo: z3.number().int().positive(),
  gatewayTransactionId: z3.string().min(2),
  status: z3.enum(["successful", "failed"])
});
paymentRouter.post(
  "/sandbox/complete",
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const body = sandboxCompleteSchema.parse(req.body);
    const sandboxSignatureHeader = req.headers["x-nitosi-sandbox-sig"];
    const result = await completeSandboxPayment({
      provider: body.provider,
      eventId: body.eventId,
      reference: body.reference,
      amountKobo: body.amountKobo,
      gatewayTransactionId: body.gatewayTransactionId,
      status: body.status,
      sandboxSignatureHeader,
      actor: req.authUser ?? void 0,
      requestId: req.requestId
    });
    res.json(result);
  })
);

// src/server/routes/merchantRoutes.ts
import express, { Router as Router6 } from "express";
import { z as z4 } from "zod";

// src/server/services/merchantService.ts
import crypto16 from "node:crypto";
async function getMerchantBusiness(organisationId) {
  const db = getDb();
  const row = await db.queryOne(
    "SELECT id FROM businesses WHERE organisation_id = $1 LIMIT 1",
    [organisationId]
  );
  if (!row) throw new NotFoundError("No business profile found for your organisation.");
  const details = await getBusinessBySlugOrId(row.id, { includeUnverified: true });
  if (!details) throw new NotFoundError("Business profile unavailable.");
  const enqStats = await db.queryOne(
    `SELECT COUNT(*)::int AS total,
            COALESCE(SUM(CASE WHEN status = 'CONFIRMED_AVAILABLE' THEN 1 ELSE 0 END), 0)::int AS confirmed,
            COALESCE(SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END), 0)::int AS pending
     FROM availability_enquiries WHERE business_id = $1`,
    [row.id]
  );
  const ordStats = await db.queryOne(
    `SELECT COUNT(*)::int AS total,
            COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN subtotal_kobo ELSE 0 END), 0)::bigint AS revenue
     FROM orders WHERE business_id = $1`,
    [row.id]
  );
  const verification = await getMerchantVerificationWorkspace(organisationId);
  return {
    business: details.business,
    pharmacyProducts: details.pharmacyProducts,
    menuItems: details.menuItems,
    verification,
    analytics: {
      totalEnquiries: Number(enqStats?.total ?? 0),
      confirmedEnquiries: Number(enqStats?.confirmed ?? 0),
      pendingEnquiries: Number(enqStats?.pending ?? 0),
      totalOrders: Number(ordStats?.total ?? 0),
      revenueKobo: Number(ordStats?.revenue ?? 0)
    }
  };
}
async function updateMerchantBusinessProfile(organisationId, input) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const bizId = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id FROM businesses WHERE organisation_id = $1 LIMIT 1",
      [organisationId]
    );
    if (!biz) throw new NotFoundError("Business not found.");
    await tx.execute(
      `UPDATE businesses
       SET tagline = $1, description = $2, phone = $3, address = $4, landmark = $5, area = $6, updated_at = $7
       WHERE id = $8`,
      [input.tagline, input.description, input.phone, input.address, input.landmark, input.area, nowIso, biz.id]
    );
    return biz.id;
  });
  return (await getBusinessBySlugOrId(bizId, { includeUnverified: true })).business;
}
async function updateMerchantBusinessHours(organisationId, hours) {
  const bizId = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id FROM businesses WHERE organisation_id = $1 LIMIT 1",
      [organisationId]
    );
    if (!biz) throw new NotFoundError("Business not found.");
    for (const h of hours) {
      await tx.execute(
        `INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT(business_id, day_of_week) DO UPDATE SET
           open_time = excluded.open_time,
           close_time = excluded.close_time,
           is_closed = excluded.is_closed`,
        [crypto16.randomUUID(), biz.id, h.dayOfWeek, h.openTime, h.closeTime, Boolean(h.isClosed)]
      );
    }
    await tx.execute("UPDATE businesses SET hours_verified = TRUE, updated_at = $1 WHERE id = $2", [
      (/* @__PURE__ */ new Date()).toISOString(),
      biz.id
    ]);
    return biz.id;
  });
  return (await getBusinessBySlugOrId(bizId, { includeUnverified: true })).business;
}
async function upsertMerchantPharmacyProduct(organisationId, input, actor, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const product = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id, name, slug, area, type, verification_status FROM businesses WHERE organisation_id = $1 LIMIT 1",
      [organisationId]
    );
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.type !== "PHARMACY") {
      throw new ForbiddenError("Only pharmacy accounts may manage pharmaceutical catalogue entries.");
    }
    const id = crypto16.randomUUID();
    const priceKobo = typeof input.indicativePriceNaira === "number" ? Math.round(input.indicativePriceNaira * 100) : null;
    const confirmedAt = input.availabilityConfidence === "PROVIDER_CONFIRMED" || input.availabilityConfidence === "UNAVAILABLE" ? nowIso : null;
    const stockQty = typeof input.stockQuantity === "number" ? Math.max(0, input.stockQuantity) : 10;
    await tx.execute(
      `INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE, 'NOT_APPROVED', 'PENDING_ADMIN_APPROVAL', $11, $12, $13, $14, $15, $16, $17)`,
      [
        id,
        biz.id,
        input.name,
        input.brand || "",
        input.genericName,
        input.description || input.notes || "",
        "/images/pharm_alafia_counter.jpg",
        input.strengthOrPack,
        input.category,
        Boolean(input.requiresPharmacistReview),
        input.availabilityConfidence,
        priceKobo,
        stockQty,
        confirmedAt,
        input.notes,
        nowIso,
        nowIso
      ]
    );
    const row = await tx.queryOne("SELECT * FROM pharmacy_products WHERE id = $1", [id]);
    return mapPharmacyProductRow(row, {
      id: biz.id,
      name: biz.name,
      slug: biz.slug,
      area: biz.area,
      verificationStatus: biz.verification_status
    });
  });
  await recordAuditLogSafe({
    actor: actor ?? null,
    actorId: actor?.id || organisationId,
    actorRole: actor?.role || "MERCHANT_OWNER",
    action: "PRODUCT_CREATED",
    entityType: "PHARMACY_PRODUCT",
    entityId: product.id,
    requestId,
    details: `Created pharmacy product ${product.name}`
  });
  return product;
}
async function updatePharmacyProductConfidence(organisationId, productId, confidence, stockQuantity, actor, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await withTransaction(async (tx) => {
    const row = await tx.queryOne(
      `SELECT p.id, b.organisation_id
       FROM pharmacy_products p
       JOIN businesses b ON b.id = p.business_id
       WHERE p.id = $1 LIMIT 1`,
      [productId]
    );
    if (!row) throw new NotFoundError("Product not found.");
    if (row.organisation_id !== organisationId) throw new ForbiddenError("Tenant access denied.");
    const confirmedAt = confidence === "PROVIDER_CONFIRMED" || confidence === "UNAVAILABLE" ? nowIso : null;
    await tx.execute(
      `UPDATE pharmacy_products
       SET availability_confidence = $1,
           stock_quantity = COALESCE($2, stock_quantity),
           last_confirmed_at = COALESCE($3, last_confirmed_at),
           updated_at = $4
       WHERE id = $5`,
      [confidence, stockQuantity ?? null, confirmedAt, nowIso, productId]
    );
  });
  await recordAuditLogSafe({
    actor: actor ?? null,
    actorId: actor?.id || organisationId,
    actorRole: actor?.role || "MERCHANT_OWNER",
    action: "PRODUCT_MODIFIED",
    entityType: "PHARMACY_PRODUCT",
    entityId: productId,
    requestId,
    details: `Updated product availability confidence to ${confidence}`
  });
}
async function createMerchantMenuItem(organisationId, input, actor, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const item = await withTransaction(async (tx) => {
    const biz = await tx.queryOne(
      "SELECT id, type FROM businesses WHERE organisation_id = $1 LIMIT 1",
      [organisationId]
    );
    if (!biz) throw new NotFoundError("Business not found.");
    if (biz.type === "PHARMACY") {
      throw new ForbiddenError("Pharmacies manage items through the pharmaceutical catalogue rather than food menus.");
    }
    const id = crypto16.randomUUID();
    const priceKobo = Math.round(input.priceNaira * 100);
    await tx.execute(
      `INSERT INTO menu_items (
        id, business_id, menu_category, name, description, price_kobo, prep_time_minutes,
        is_available, dietary_note, image_url, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        biz.id,
        input.menuCategory,
        input.name,
        input.description,
        priceKobo,
        input.prepTimeMinutes,
        Boolean(input.isAvailable),
        input.dietaryNote || null,
        "/images/menu_jollof_goat.jpg",
        nowIso,
        nowIso
      ]
    );
    return {
      id,
      businessId: biz.id,
      menuCategory: input.menuCategory,
      name: input.name,
      description: input.description,
      priceKobo,
      prepTimeMinutes: input.prepTimeMinutes,
      isAvailable: input.isAvailable,
      dietaryNote: input.dietaryNote || null,
      imageUrl: "/images/menu_jollof_goat.jpg"
    };
  });
  await recordAuditLogSafe({
    actor: actor ?? null,
    actorId: actor?.id || organisationId,
    actorRole: actor?.role || "MERCHANT_OWNER",
    action: "PRODUCT_CREATED",
    entityType: "MENU_ITEM",
    entityId: item.id,
    requestId,
    details: `Created menu item ${item.name}`
  });
  return item;
}
async function toggleMenuItemAvailability(organisationId, menuItemId, isAvailable, actor, requestId) {
  await withTransaction(async (tx) => {
    const row = await tx.queryOne(
      `SELECT m.id, b.organisation_id
       FROM menu_items m
       JOIN businesses b ON b.id = m.business_id
       WHERE m.id = $1 LIMIT 1`,
      [menuItemId]
    );
    if (!row) throw new NotFoundError("Menu item not found.");
    if (row.organisation_id !== organisationId) throw new ForbiddenError("Tenant access denied.");
    await tx.execute("UPDATE menu_items SET is_available = $1, updated_at = $2 WHERE id = $3", [
      Boolean(isAvailable),
      (/* @__PURE__ */ new Date()).toISOString(),
      menuItemId
    ]);
  });
  await recordAuditLogSafe({
    actor: actor ?? null,
    actorId: actor?.id || organisationId,
    actorRole: actor?.role || "MERCHANT_OWNER",
    action: "PRODUCT_MODIFIED",
    entityType: "MENU_ITEM",
    entityId: menuItemId,
    requestId,
    details: `Menu item availability set to ${isAvailable}`
  });
}

// src/server/routes/merchantRoutes.ts
var merchantRouter = Router6();
var verificationWriteLimiter = rateLimit({
  keyPrefix: "merchant-verify",
  windowMs: 6e4,
  maxRequests: 25
});
merchantRouter.get(
  "/workspace",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const [workspace, enquiries, orders] = await Promise.all([
      getMerchantBusiness(organisationId),
      listMerchantEnquiries(organisationId),
      listMerchantOrders(organisationId)
    ]);
    res.json({ ...workspace, enquiries, orders });
  })
);
merchantRouter.get(
  "/verification",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    res.json(await getMerchantVerificationWorkspace(organisationId));
  })
);
merchantRouter.post(
  "/verification/photos",
  verificationWriteLimiter,
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp", "application/octet-stream"],
    limit: MAX_VERIFICATION_IMAGE_BYTES + 1024
  }),
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new AppError(
        400,
        "INVALID_IMAGE_UPLOAD",
        "Upload a valid JPEG, PNG, or WebP photograph (up to 5 MB)."
      );
    }
    const rawName = req.headers["x-filename"];
    const filename = typeof rawName === "string" && rawName.trim() ? decodeURIComponent(rawName.trim()) : "premises.jpg";
    const photo = await uploadBusinessVerificationPhoto({
      organisationId,
      userId: user.id,
      buffer: req.body,
      declaredMimeType: typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : void 0,
      originalFilename: filename
    });
    res.status(201).json({ photo });
  })
);
merchantRouter.delete(
  "/verification/photos/:id",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    await removeBusinessVerificationPhoto(organisationId, String(req.params.id));
    res.json({ ok: true });
  })
);
merchantRouter.post(
  "/verification",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = submitBusinessVerificationSchema.parse(req.body);
    const verification = await submitBusinessVerification({
      organisationId,
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      requestId: req.requestId,
      input
    });
    const workspace = await getMerchantBusiness(organisationId);
    res.status(200).json({ verification, business: workspace.business });
  })
);
merchantRouter.patch(
  "/profile",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessProfileSchema.parse(req.body);
    const business = await updateMerchantBusinessProfile(organisationId, {
      tagline: input.tagline,
      description: input.description,
      phone: input.phone,
      address: input.address,
      landmark: input.landmark,
      area: input.area
    });
    res.json({ business });
  })
);
merchantRouter.put(
  "/hours",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessHoursSchema.parse(req.body);
    const business = await updateMerchantBusinessHours(organisationId, input.hours);
    res.json({ business });
  })
);
merchantRouter.post(
  "/pharmacy-products",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = createPharmacyProductSchema.parse(req.body);
    const product = await upsertMerchantPharmacyProduct(
      organisationId,
      {
        name: input.name,
        brand: input.brand,
        genericName: input.genericName,
        description: input.description,
        strengthOrPack: input.strengthOrPack,
        category: input.category,
        requiresPharmacistReview: input.requiresPharmacistReview,
        availabilityConfidence: input.availabilityConfidence,
        indicativePriceNaira: input.indicativePriceNaira,
        stockQuantity: input.stockQuantity,
        notes: input.notes
      },
      user,
      req.requestId
    );
    res.status(201).json({ product });
  })
);
var confidenceSchema = z4.object({
  availabilityConfidence: z4.enum([
    "PROVIDER_CONFIRMED",
    "AWAITING_CONFIRMATION",
    "UNVERIFIED",
    "UNAVAILABLE"
  ]),
  stockQuantity: z4.number().int().min(0).max(5e3).optional()
});
merchantRouter.patch(
  "/pharmacy-products/:id/confidence",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const parsed = confidenceSchema.parse(req.body);
    await updatePharmacyProductConfidence(
      organisationId,
      String(req.params.id),
      parsed.availabilityConfidence,
      parsed.stockQuantity,
      user,
      req.requestId
    );
    res.json({ ok: true });
  })
);
merchantRouter.post(
  "/menu-items",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = createMenuItemSchema.parse(req.body);
    const item = await createMerchantMenuItem(
      organisationId,
      {
        menuCategory: input.menuCategory,
        name: input.name,
        description: input.description,
        priceNaira: input.priceNaira,
        prepTimeMinutes: input.prepTimeMinutes,
        isAvailable: input.isAvailable,
        dietaryNote: input.dietaryNote
      },
      user,
      req.requestId
    );
    res.status(201).json({ item });
  })
);
merchantRouter.patch(
  "/menu-items/:id/availability",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const { isAvailable } = z4.object({ isAvailable: z4.boolean() }).parse(req.body);
    await toggleMenuItemAvailability(organisationId, String(req.params.id), isAvailable, user, req.requestId);
    res.json({ ok: true });
  })
);
merchantRouter.post(
  "/enquiries/:id/respond",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = respondEnquirySchema.parse(req.body);
    const enquiry = await respondToEnquiry(user, organisationId, String(req.params.id), {
      status: input.status,
      quotedPriceNaira: input.quotedPriceNaira,
      collectionReadyText: input.collectionReadyText,
      eligibleForLocalDelivery: input.eligibleForLocalDelivery,
      pharmacistNote: input.pharmacistNote
    });
    res.json({ enquiry });
  })
);
merchantRouter.post(
  "/orders/:id/status",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = updateOrderStatusSchema.parse(req.body);
    const order = await transitionMerchantOrderStatus(
      user,
      organisationId,
      String(req.params.id),
      input.nextStatus,
      input.note,
      { verifyPrescription: input.verifyPrescription, requestId: req.requestId }
    );
    res.json({ order });
  })
);
var deliveryUpdateSchema = z4.object({
  status: z4.enum(["REQUESTED", "ASSIGNED", "PICKED_UP", "IN_TRANSIT", "DELIVERED", "ISSUE_REPORTED"]),
  isApproachingDestination: z4.boolean().optional(),
  proofNote: z4.string().trim().max(240).optional(),
  issueReport: z4.string().trim().max(240).optional()
});
merchantRouter.post(
  "/orders/:id/delivery",
  asyncHandler(async (req, res) => {
    const { user } = requireMerchantTenant(req);
    const input = deliveryUpdateSchema.parse(req.body);
    await updateDeliveryProgress(user, String(req.params.id), input);
    res.json({ ok: true });
  })
);

// src/server/routes/adminRoutes.ts
import { Router as Router7 } from "express";
import { z as z5 } from "zod";
var adminRouter = Router7();
adminRouter.use(requireRole("ADMIN"));
adminRouter.get(
  "/overview",
  asyncHandler(async (_req, res) => {
    res.json(await getAdminDashboardOverview());
  })
);
adminRouter.post(
  "/pharmacy-products/:id/classify",
  asyncHandler(async (req, res) => {
    const input = adminClassifyProductSchema.parse(req.body);
    await classifyPharmacyProduct(
      req.authUser,
      String(req.params.id),
      {
        regulatoryClassification: input.regulatoryClassification,
        listingStatus: input.listingStatus,
        reason: input.reason
      },
      req.requestId
    );
    res.json({ ok: true });
  })
);
adminRouter.post(
  "/businesses/:id/verify",
  asyncHandler(async (req, res) => {
    const input = adminVerifyBusinessSchema.parse(req.body);
    await verifyOrSuspendBusiness(
      req.authUser,
      String(req.params.id),
      {
        verificationStatus: input.verificationStatus,
        hoursVerified: input.hoursVerified,
        reviewNote: input.reviewNote
      },
      req.requestId
    );
    res.json({ ok: true });
  })
);
adminRouter.post(
  "/users/:id/suspend",
  asyncHandler(async (req, res) => {
    const { suspended } = z5.object({ suspended: z5.boolean() }).parse(req.body);
    await toggleUserSuspension(req.authUser, String(req.params.id), suspended, req.requestId);
    res.json({ ok: true });
  })
);
adminRouter.post(
  "/tickets/:id/resolve",
  asyncHandler(async (req, res) => {
    const input = z5.object({
      status: z5.enum(["IN_PROGRESS", "RESOLVED"]),
      resolutionNote: z5.string().trim().min(3).max(400)
    }).parse(req.body);
    await resolveSupportTicket(req.authUser, String(req.params.id), input.status, input.resolutionNote, req.requestId);
    res.json({ ok: true });
  })
);
adminRouter.post(
  "/orders/:id/refund",
  asyncHandler(async (req, res) => {
    const { reason } = z5.object({ reason: z5.string().trim().min(4).max(240) }).parse(req.body);
    const result = await refundOrderPayment(req.authUser, String(req.params.id), reason, req.requestId);
    res.json(result);
  })
);
adminRouter.patch(
  "/config/:key",
  asyncHandler(async (req, res) => {
    const { value } = z5.object({ value: z5.string().trim().min(1).max(120) }).parse(req.body);
    await updateSystemConfiguration(req.authUser, String(req.params.key), value, req.requestId);
    res.json({ ok: true });
  })
);
adminRouter.post(
  "/jobs/run-expiry",
  asyncHandler(async (_req, res) => {
    const result = await runPendingBackgroundJobs();
    res.json(result);
  })
);
adminRouter.get(
  "/payments/inconsistent",
  asyncHandler(async (_req, res) => {
    const report = await findInconsistentPaymentRecords();
    res.json(report);
  })
);
adminRouter.post(
  "/payments/reconcile",
  asyncHandler(async (req, res) => {
    const body = z5.object({ limit: z5.number().int().min(1).max(100).optional() }).optional().parse(req.body);
    const summary = await reconcilePendingPayments(req.authUser, {
      limit: body?.limit,
      requestId: req.requestId
    });
    res.json(summary);
  })
);
adminRouter.get(
  "/payments/gateway-diagnostics",
  asyncHandler(async (req, res) => {
    const probe = req.query.probe === "true";
    const diagnostics = await getGatewayDiagnostics({ probe });
    res.json(diagnostics);
  })
);

// src/server/routes/seoRoutes.ts
import { Router as Router8 } from "express";
var seoRouter = Router8();
seoRouter.get("/robots.txt", (req, res) => {
  const baseUrl = getAppBaseUrl() || `${req.protocol}://${req.get("host")}`;
  res.type("text/plain").send(
    `User-agent: *
Allow: /
Disallow: /api/
Disallow: /merchant
Disallow: /admin
Sitemap: ${baseUrl}/sitemap.xml
`
  );
});
seoRouter.get(
  "/sitemap.xml",
  asyncHandler(async (req, res) => {
    const baseUrl = getAppBaseUrl() || `${req.protocol}://${req.get("host")}`;
    const businesses = await listBusinesses({ verifiedOnly: true });
    const urls = [
      `${baseUrl}/`,
      `${baseUrl}/?view=pharmacies`,
      `${baseUrl}/?view=restaurants`,
      ...businesses.map((b) => `${baseUrl}/?business=${encodeURIComponent(b.slug)}`)
    ];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(
      (u) => `  <url>
    <loc>${u}</loc>
    <changefreq>daily</changefreq>
  </url>`
    ).join("\n")}
</urlset>`;
    res.type("application/xml").send(xml);
  })
);

// src/server/routes/purchaseIntentRoutes.ts
import { Router as Router9 } from "express";

// src/server/services/purchaseIntentService.ts
import crypto17 from "node:crypto";
var INTENT_TTL_MS = 30 * 60 * 1e3;
async function createPurchaseIntent(input, authUser) {
  const db = getDb();
  const biz = await db.queryOne("SELECT id, name, slug, type, verification_status FROM businesses WHERE id = $1 LIMIT 1", [input.businessId]);
  if (!biz) {
    throw new NotFoundError("Referenced business not found.");
  }
  if (biz.verification_status === "SUSPENDED") {
    throw new ConflictError("This business is currently suspended.");
  }
  const safeRoute = normalizeSafeReturnRoute(input.returnRoute);
  const payload = {
    businessId: biz.id,
    businessName: biz.name,
    businessSlug: biz.slug,
    businessType: biz.type,
    fulfilmentMethod: input.fulfilmentMethod,
    deliveryArea: input.deliveryArea,
    deliveryAddress: input.deliveryAddress,
    deliveryInstructions: input.deliveryInstructions,
    prescriptionReference: input.prescriptionReference,
    paymentProvider: input.paymentProvider,
    items: input.items,
    enquiry: input.enquiry
  };
  const id = crypto17.randomUUID();
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + INTENT_TTL_MS).toISOString();
  await db.execute(
    `INSERT INTO purchase_intents (
      id, intent_type, user_id, business_id, business_slug, return_route,
      payload_json, expires_at, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
    [
      id,
      input.intentType,
      authUser?.id ?? null,
      biz.id,
      biz.slug,
      safeRoute,
      JSON.stringify(payload),
      expiresAtIso,
      nowIso,
      nowIso
    ]
  );
  return {
    id,
    intentType: input.intentType,
    businessId: biz.id,
    businessSlug: biz.slug,
    returnRoute: safeRoute,
    payload,
    expiresAt: expiresAtIso,
    consumedOrderId: null,
    createdAt: nowIso
  };
}
async function revalidatePurchaseIntent(intentId, authUser) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const pharmacyCheckoutOn = await isPharmacyCheckoutEnabled();
  return withTransaction(async (tx) => {
    const row = await tx.queryOne("SELECT * FROM purchase_intents WHERE id = $1 LIMIT 1", [intentId]);
    if (!row) {
      throw new NotFoundError("Saved purchase selection not found.");
    }
    if (row.user_id && authUser && row.user_id !== authUser.id) {
      throw new ForbiddenError("This saved selection belongs to another account.");
    }
    if (!row.user_id && authUser) {
      await tx.execute("UPDATE purchase_intents SET user_id = $1, updated_at = $2 WHERE id = $3", [
        authUser.id,
        nowIso,
        row.id
      ]);
    }
    const payload = parseJsonColumn(row.payload_json, {});
    const expiresAtIso = toIso(row.expires_at);
    const intent = {
      id: row.id,
      intentType: row.intent_type,
      businessId: row.business_id,
      businessSlug: row.business_slug,
      returnRoute: normalizeSafeReturnRoute(row.return_route),
      payload,
      expiresAt: expiresAtIso,
      consumedOrderId: row.consumed_order_id,
      createdAt: toIso(row.created_at)
    };
    if (row.consumed_order_id) {
      const ordRow = await tx.queryOne(
        `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
                b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
         FROM orders o
         JOIN users u ON u.id = o.customer_id
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = $1 LIMIT 1`,
        [row.consumed_order_id]
      );
      const completed = ordRow ? (await hydrateOrders([ordRow]))[0] : null;
      return {
        intent,
        validForCheckout: false,
        expired: false,
        alreadyCompletedOrder: completed,
        warnings: ["This saved order has already been submitted."],
        revalidatedItems: [],
        totals: null
      };
    }
    const expired = new Date(expiresAtIso).getTime() <= Date.now();
    const warnings = [];
    if (expired) {
      warnings.push("Your saved selection expired after 30 minutes. Please review live prices and availability below.");
    }
    const biz = await tx.queryOne("SELECT id, name, slug, type, area, verification_status FROM businesses WHERE id = $1 LIMIT 1", [
      row.business_id
    ]);
    if (!biz || biz.verification_status === "SUSPENDED") {
      warnings.push("This provider is no longer available for orders.");
      return {
        intent,
        validForCheckout: false,
        expired,
        alreadyCompletedOrder: null,
        warnings,
        revalidatedItems: [],
        totals: null
      };
    }
    if (row.intent_type === "PHARMACY_ENQUIRY") {
      if (payload.enquiry?.pharmacyProductId) {
        const prod = await tx.queryOne(
          "SELECT name, regulatory_classification FROM pharmacy_products WHERE id = $1 AND business_id = $2 LIMIT 1",
          [payload.enquiry.pharmacyProductId, biz.id]
        );
        if (prod && prod.regulatory_classification === "PROHIBITED_CONTROLLED") {
          warnings.push(`${prod.name} is restricted under Nigerian regulations and cannot be requested online.`);
          return {
            intent,
            validForCheckout: false,
            expired,
            alreadyCompletedOrder: null,
            warnings,
            revalidatedItems: [],
            totals: null
          };
        }
      }
      return {
        intent,
        validForCheckout: !expired,
        expired,
        alreadyCompletedOrder: null,
        warnings,
        revalidatedItems: [],
        totals: null
      };
    }
    const revalidatedItems = [];
    const inputItems = payload.items ?? [];
    for (const item of inputItems) {
      if (item.kind === "PHARMACY_PRODUCT") {
        const p = await tx.queryOne(
          `SELECT id, name, brand, strength_or_pack, image_url, indicative_price_kobo,
                  stock_quantity, availability_confidence, requires_pharmacist_review,
                  requires_prescription, regulatory_classification, listing_status
           FROM pharmacy_products
           WHERE id = $1 AND business_id = $2 LIMIT 1`,
          [item.id, biz.id]
        );
        if (!p) {
          warnings.push(`${item.name} is no longer listed at ${biz.name}.`);
          revalidatedItems.push({
            kind: "PHARMACY_PRODUCT",
            id: item.id,
            name: item.name,
            subtitle: item.subtitle || "",
            imageUrl: item.imageUrl ?? null,
            requestedQuantity: item.quantity,
            validatedQuantity: 0,
            previousUnitPriceKobo: item.unitPriceKobo,
            liveUnitPriceKobo: item.unitPriceKobo,
            available: false,
            maxStock: 0,
            requiresPharmacistReview: false,
            requiresPrescription: false,
            warning: "Item removed from catalogue"
          });
          continue;
        }
        const isControlled = p.regulatory_classification === "PROHIBITED_CONTROLLED";
        const isNotApproved = p.regulatory_classification === "NOT_APPROVED" || p.listing_status !== "ACTIVE";
        const isPharmacyAllowed = pharmacyCheckoutOn && biz.verification_status === "VERIFIED";
        let itemWarning = null;
        let available = true;
        let validatedQty = item.quantity;
        const livePrice = p.indicative_price_kobo !== null ? toInt(p.indicative_price_kobo) : 0;
        const stockQty = toInt(p.stock_quantity);
        if (isControlled) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} is a controlled substance and cannot be purchased online.`;
        } else if (!isPharmacyAllowed || isNotApproved || livePrice <= 0) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} is currently only eligible for a pharmacist availability enquiry.`;
        } else if (p.availability_confidence === "UNAVAILABLE" || stockQty <= 0) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} just went out of stock at ${biz.name}.`;
        } else if (stockQty < item.quantity) {
          validatedQty = stockQty;
          itemWarning = `Stock adjusted for ${p.name}: only ${stockQty} remaining on shelf.`;
        }
        if (available && livePrice !== item.unitPriceKobo) {
          const priceNote = `Price updated for ${p.name} from \u20A6${(item.unitPriceKobo / 100).toLocaleString()} to \u20A6${(livePrice / 100).toLocaleString()}.`;
          itemWarning = itemWarning ? `${itemWarning} ${priceNote}` : priceNote;
        }
        if (itemWarning) warnings.push(itemWarning);
        revalidatedItems.push({
          kind: "PHARMACY_PRODUCT",
          id: p.id,
          name: p.name,
          subtitle: `${p.strength_or_pack}${p.brand ? ` \xB7 ${p.brand}` : ""}`,
          imageUrl: p.image_url,
          requestedQuantity: item.quantity,
          validatedQuantity: validatedQty,
          previousUnitPriceKobo: item.unitPriceKobo,
          liveUnitPriceKobo: livePrice,
          available,
          maxStock: Math.max(0, stockQty),
          requiresPharmacistReview: toBool(p.requires_pharmacist_review) || p.regulatory_classification === "REQUIRES_PHARMACIST_REVIEW" || p.regulatory_classification === "REQUIRES_PRESCRIPTION",
          requiresPrescription: toBool(p.requires_prescription) || p.regulatory_classification === "REQUIRES_PRESCRIPTION",
          warning: itemWarning
        });
      } else {
        const m = await tx.queryOne(
          "SELECT id, name, menu_category, price_kobo, is_available, image_url FROM menu_items WHERE id = $1 AND business_id = $2 LIMIT 1",
          [item.id, biz.id]
        );
        if (!m) {
          warnings.push(`${item.name} is no longer on the menu at ${biz.name}.`);
          revalidatedItems.push({
            kind: "MENU_ITEM",
            id: item.id,
            name: item.name,
            subtitle: item.subtitle || "",
            imageUrl: item.imageUrl ?? null,
            requestedQuantity: item.quantity,
            validatedQuantity: 0,
            previousUnitPriceKobo: item.unitPriceKobo,
            liveUnitPriceKobo: item.unitPriceKobo,
            available: false,
            maxStock: 0,
            requiresPharmacistReview: false,
            requiresPrescription: false,
            warning: "Dish removed from menu"
          });
          continue;
        }
        let itemWarning = null;
        const available = toBool(m.is_available);
        const validatedQty = available ? item.quantity : 0;
        const livePrice = toInt(m.price_kobo);
        if (!available) {
          itemWarning = `${m.name} is currently sold out at ${biz.name}.`;
        } else if (livePrice !== item.unitPriceKobo) {
          itemWarning = `Price updated for ${m.name} from \u20A6${(item.unitPriceKobo / 100).toLocaleString()} to \u20A6${(livePrice / 100).toLocaleString()}.`;
        }
        if (itemWarning) warnings.push(itemWarning);
        revalidatedItems.push({
          kind: "MENU_ITEM",
          id: m.id,
          name: m.name,
          subtitle: m.menu_category,
          imageUrl: m.image_url,
          requestedQuantity: item.quantity,
          validatedQuantity: validatedQty,
          previousUnitPriceKobo: item.unitPriceKobo,
          liveUnitPriceKobo: livePrice,
          available,
          maxStock: available ? 25 : 0,
          requiresPharmacistReview: false,
          requiresPrescription: false,
          warning: itemWarning
        });
      }
    }
    const availableItems = revalidatedItems.filter((i) => i.available && i.validatedQuantity > 0);
    const deliveryArea = payload.deliveryArea || authUser?.defaultArea || biz.area || "Oke-Fia";
    const totals = availableItems.length > 0 ? calculateOrderTotalsKobo({
      lineItems: availableItems.map((i) => ({
        unitPriceKobo: i.liveUnitPriceKobo,
        quantity: i.validatedQuantity
      })),
      fulfilmentMethod: payload.fulfilmentMethod,
      deliveryArea
    }) : null;
    return {
      intent,
      validForCheckout: !expired && availableItems.length > 0,
      expired,
      alreadyCompletedOrder: null,
      warnings,
      revalidatedItems,
      totals
    };
  });
}
async function refreshExpiredPurchaseIntent(intentId, authUser) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const newExpires = new Date(Date.now() + INTENT_TTL_MS).toISOString();
  await withTransaction(async (tx) => {
    const row = await tx.queryOne(
      "SELECT id, user_id FROM purchase_intents WHERE id = $1 LIMIT 1",
      [intentId]
    );
    if (!row) throw new NotFoundError("Saved purchase selection not found.");
    if (row.user_id && authUser && row.user_id !== authUser.id) {
      throw new ForbiddenError("This saved selection belongs to another account.");
    }
    await tx.execute("UPDATE purchase_intents SET expires_at = $1, updated_at = $2 WHERE id = $3", [
      newExpires,
      nowIso,
      row.id
    ]);
  });
  return revalidatePurchaseIntent(intentId, authUser);
}

// src/server/routes/purchaseIntentRoutes.ts
var purchaseIntentRouter = Router9();
var intentLimiter = rateLimit({ keyPrefix: "intent", windowMs: 6e4, maxRequests: 60 });
purchaseIntentRouter.post(
  "/",
  intentLimiter,
  asyncHandler(async (req, res) => {
    const input = createPurchaseIntentSchema.parse(req.body);
    const intent = await createPurchaseIntent(
      {
        intentType: input.intentType,
        returnRoute: input.returnRoute,
        businessId: input.businessId,
        businessSlug: input.businessSlug,
        fulfilmentMethod: input.fulfilmentMethod,
        deliveryArea: input.deliveryArea,
        deliveryAddress: input.deliveryAddress,
        deliveryInstructions: input.deliveryInstructions,
        prescriptionReference: input.prescriptionReference,
        paymentProvider: input.paymentProvider,
        items: input.items?.map((i) => ({
          kind: i.kind,
          id: i.id,
          name: i.name,
          subtitle: i.subtitle,
          unitPriceKobo: i.unitPriceKobo,
          quantity: i.quantity,
          imageUrl: i.imageUrl
        })),
        enquiry: input.enquiry ? {
          pharmacyProductId: input.enquiry.pharmacyProductId,
          requestedQuery: input.enquiry.requestedQuery,
          quantityRequested: input.enquiry.quantityRequested,
          customerNote: input.enquiry.customerNote,
          fulfilmentPreference: input.enquiry.fulfilmentPreference
        } : void 0
      },
      req.authUser
    );
    res.status(201).json({ intent });
  })
);
purchaseIntentRouter.get(
  "/:id/revalidate",
  intentLimiter,
  asyncHandler(async (req, res) => {
    const result = await revalidatePurchaseIntent(String(req.params.id), req.authUser);
    res.json(result);
  })
);
purchaseIntentRouter.post(
  "/:id/refresh",
  intentLimiter,
  asyncHandler(async (req, res) => {
    const result = await refreshExpiredPurchaseIntent(String(req.params.id), req.authUser);
    res.json(result);
  })
);

// src/server/routes/ussdRoutes.ts
import express2, { Router as Router10 } from "express";

// src/server/services/ussd/africasTalkingAdapter.ts
import crypto18 from "node:crypto";
function normalizeNigerianPhone(raw) {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits || digits.length < 10 || digits.length > 15) {
    throw new AppError(400, "VALIDATION_ERROR", "Invalid Nigerian phone number format.");
  }
  if (digits.startsWith("234") && digits.length === 13) {
    return `+${digits}`;
  }
  if (digits.startsWith("0") && digits.length === 11) {
    return `+234${digits.slice(1)}`;
  }
  if (digits.length === 10 && /^[789]/.test(digits)) {
    return `+234${digits}`;
  }
  return `+${digits}`;
}
function maskPhoneForLog(normalizedPhone) {
  if (normalizedPhone.length <= 6) return "***";
  return `${normalizedPhone.slice(0, 5)}***${normalizedPhone.slice(-4)}`;
}
function timingSafeMatch(expected, actual) {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return crypto18.timingSafeEqual(a, b);
}
function verifyAfricasTalkingRequest(req, serviceCode) {
  const allowedServiceCode = process.env.USSD_SERVICE_CODE?.trim();
  if (allowedServiceCode && serviceCode.trim() !== allowedServiceCode) {
    throw new ForbiddenError("Unrecognized USSD service code.");
  }
  const configuredSecret = process.env.USSD_CALLBACK_SECRET?.trim();
  const configuredAtApiKey = process.env.AT_API_KEY?.trim();
  const headerSecret = req.headers["x-ussd-callback-secret"]?.trim() || req.headers["x-callback-secret"]?.trim() || (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : "");
  const atApiKeyHeader = req.headers["apikey"]?.trim() || req.headers["x-at-apikey"]?.trim() || "";
  if (configuredSecret) {
    if (!headerSecret || !timingSafeMatch(configuredSecret, headerSecret)) {
      throw new UnauthorizedError("Invalid or missing USSD callback secret.");
    }
    return;
  }
  if (process.env.NODE_ENV === "production") {
    if (!configuredAtApiKey || !atApiKeyHeader || !timingSafeMatch(configuredAtApiKey, atApiKeyHeader)) {
      throw new UnauthorizedError("Production USSD callbacks require configured callback authentication.");
    }
  }
}
function parseAfricasTalkingCallback(body) {
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
  const serviceCode = typeof body.serviceCode === "string" ? body.serviceCode.trim() : "";
  const phoneNumberRaw = typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "";
  const networkCode = typeof body.networkCode === "string" ? body.networkCode.trim() : "";
  const rawText = typeof body.text === "string" ? body.text : "";
  if (!sessionId || sessionId.length < 2 || sessionId.length > 128) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing or invalid USSD sessionId.");
  }
  if (!serviceCode || !serviceCode.startsWith("*") || !serviceCode.endsWith("#")) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing or invalid USSD serviceCode.");
  }
  if (!phoneNumberRaw) {
    throw new AppError(400, "VALIDATION_ERROR", "Missing USSD phoneNumber.");
  }
  const phoneNumberNormalized = normalizeNigerianPhone(phoneNumberRaw);
  const tokens = rawText === "" ? [] : rawText.split("*").map((t) => t.trim());
  const inputSeq = tokens.length;
  const latestInput = tokens.length > 0 ? tokens[tokens.length - 1] : "";
  return {
    provider: "AFRICAS_TALKING",
    sessionId,
    serviceCode,
    phoneNumberRaw,
    phoneNumberNormalized,
    networkCode,
    rawText,
    tokens,
    inputSeq,
    latestInput
  };
}
function formatAfricasTalkingResponse(action, message) {
  const cleaned = message.trim().slice(0, 480);
  return `${action} ${cleaned}`;
}

// src/server/services/ussd/ussdSessionManager.ts
import crypto19 from "node:crypto";
var USSD_SESSION_TTL_MS = 5 * 60 * 1e3;
function parseSessionContext(rawJson) {
  const parsed = parseJsonColumn(rawJson, {});
  return parsed && typeof parsed === "object" ? parsed : {};
}
async function getCachedUssdCallbackResponse(db, provider, providerSessionId, inputSeq, rawText) {
  const row = await db.queryOne(
    `SELECT response_text FROM ussd_callback_events
     WHERE provider = $1 AND provider_session_id = $2 AND input_seq = $3 AND raw_text = $4
     LIMIT 1`,
    [provider, providerSessionId, inputSeq, rawText]
  );
  return row ? row.response_text : null;
}
async function recordUssdCallbackResponse(db, provider, providerSessionId, inputSeq, rawText, responseText) {
  await db.execute(
    `INSERT INTO ussd_callback_events (
      id, provider, provider_session_id, input_seq, raw_text, response_text, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    ON CONFLICT (provider, provider_session_id, input_seq, raw_text) DO NOTHING`,
    [
      crypto19.randomUUID(),
      provider,
      providerSessionId,
      inputSeq,
      rawText,
      responseText,
      (/* @__PURE__ */ new Date()).toISOString()
    ]
  );
}
async function getUssdSession(db, provider, providerSessionId) {
  return db.queryOne(
    "SELECT * FROM ussd_sessions WHERE provider = $1 AND provider_session_id = $2 LIMIT 1",
    [provider, providerSessionId]
  );
}
async function createUssdSession(db, params) {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + USSD_SESSION_TTL_MS).toISOString();
  const id = crypto19.randomUUID();
  await db.execute(
    `INSERT INTO ussd_sessions (
      id, provider, provider_session_id, phone_number, service_code,
      menu_state, context_json, last_input_seq, order_id, created_at, updated_at, expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, NULL, $9, $10, $11)`,
    [
      id,
      params.provider,
      params.providerSessionId,
      params.phoneNumber,
      params.serviceCode,
      params.menuState,
      JSON.stringify(params.context),
      params.lastInputSeq,
      nowIso,
      nowIso,
      expiresAtIso
    ]
  );
  return await getUssdSession(db, params.provider, params.providerSessionId);
}
async function updateUssdSession(db, sessionId, params) {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + USSD_SESSION_TTL_MS).toISOString();
  if (params.orderId !== void 0) {
    await db.execute(
      `UPDATE ussd_sessions
       SET menu_state = $1, context_json = $2::jsonb, last_input_seq = $3, order_id = $4, updated_at = $5, expires_at = $6
       WHERE id = $7`,
      [
        params.menuState,
        JSON.stringify(params.context),
        params.lastInputSeq,
        params.orderId,
        nowIso,
        expiresAtIso,
        sessionId
      ]
    );
  } else {
    await db.execute(
      `UPDATE ussd_sessions
       SET menu_state = $1, context_json = $2::jsonb, last_input_seq = $3, updated_at = $4, expires_at = $5
       WHERE id = $6`,
      [
        params.menuState,
        JSON.stringify(params.context),
        params.lastInputSeq,
        nowIso,
        expiresAtIso,
        sessionId
      ]
    );
  }
}
async function findCustomerIdsByNormalizedPhone(db, normalizedPhone) {
  const res = await db.query(
    "SELECT id, phone, phone_normalized FROM users WHERE role = 'CUSTOMER'"
  );
  const matchedIds = [];
  for (const row of res.rows) {
    const candidate = row.phone_normalized || row.phone;
    if (!candidate) continue;
    try {
      if (normalizeNigerianPhone(candidate) === normalizedPhone) {
        matchedIds.push(row.id);
      }
    } catch {
    }
  }
  return matchedIds;
}
async function findOrCreateUssdCustomer(db, normalizedPhone, preferredArea = "Oke-Fia") {
  const existingCustomerIds = await findCustomerIdsByNormalizedPhone(db, normalizedPhone);
  if (existingCustomerIds.length > 0) {
    const existing = await db.queryOne(
      "SELECT * FROM users WHERE id = $1 LIMIT 1",
      [existingCustomerIds[0]]
    );
    if (existing) {
      if (!existing.phone_normalized) {
        await db.execute("UPDATE users SET phone_normalized = $1, updated_at = $2 WHERE id = $3", [
          normalizedPhone,
          (/* @__PURE__ */ new Date()).toISOString(),
          String(existing.id)
        ]);
      }
      return {
        id: String(existing.id),
        email: existing.email ? String(existing.email) : "",
        fullName: String(existing.full_name),
        phone: String(existing.phone || normalizedPhone),
        role: "CUSTOMER",
        organisationId: null,
        organisationName: null,
        defaultArea: String(existing.default_area || preferredArea),
        savedAddress: String(existing.saved_address || ""),
        notifySms: toBool(existing.notify_sms ?? true),
        notifyEmail: toBool(existing.notify_email ?? false)
      };
    }
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const userId = crypto19.randomUUID();
  const displayName = `USSD Customer ${normalizedPhone.slice(-4)}`;
  await db.execute(
    `INSERT INTO users (
      id, email, password_hash, full_name, phone, phone_normalized, is_ussd_guest,
      role, default_area, saved_address, notify_sms, notify_email, is_suspended,
      created_at, updated_at
    ) VALUES ($1, NULL, NULL, $2, $3, $4, TRUE, 'CUSTOMER', $5, '', TRUE, FALSE, FALSE, $6, $7)`,
    [userId, displayName, normalizedPhone, normalizedPhone, preferredArea, nowIso, nowIso]
  );
  return {
    id: userId,
    email: "",
    fullName: displayName,
    phone: normalizedPhone,
    role: "CUSTOMER",
    organisationId: null,
    organisationName: null,
    defaultArea: preferredArea,
    savedAddress: "",
    notifySms: true,
    notifyEmail: false
  };
}

// src/server/services/ussd/ussdCommerceService.ts
var USSD_DELIVERY_AREAS = OSOGBO_AREAS.filter((a) => a !== "All Osogbo");
function formatNairaShort(kobo) {
  if (kobo === null || kobo === void 0) return "Quote";
  return `N${Math.round(kobo / 100).toLocaleString("en-NG")}`;
}
function mainMenuPrompt() {
  return {
    action: "CON",
    menuState: "MAIN_MENU",
    message: "Welcome to Nitosi Osogbo\n1. Order Food\n2. Pharmacy & Medicines\n3. Check an order"
  };
}
function bankSelectionPrompt(orderNumber, totalKobo) {
  const bankLines = NIGERIAN_USSD_BANKS.map((b, i) => `${i + 1}. ${b.label} (${b.dialHint})`).join("\n");
  return `Order ${orderNumber} saved (Total ${formatNairaShort(totalKobo)}).
Choose bank for USSD payment:
${bankLines}
0. Pay later (Main menu)`;
}
function areaSelectionPrompt() {
  const lines = USSD_DELIVERY_AREAS.map((area, idx) => `${idx + 1}. ${area}`).join("\n");
  return `Select Osogbo delivery area:
${lines}`;
}
async function listCallerOrders(normalizedPhone) {
  const db = getDb();
  const customerIds = await findCustomerIdsByNormalizedPhone(db, normalizedPhone);
  if (customerIds.length === 0) return [];
  const res = await db.query(
    `SELECT o.id, o.order_number, o.status, o.payment_status, o.total_kobo,
            o.fulfilment_method, o.delivery_area, o.delivery_address,
            b.name AS business_name
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     WHERE o.customer_id = ANY($1::text[])
     ORDER BY o.created_at DESC
     LIMIT 5`,
    [customerIds]
  );
  return res.rows.map((r) => ({
    id: String(r.id),
    orderNumber: String(r.order_number),
    businessName: String(r.business_name),
    status: String(r.status),
    paymentStatus: String(r.payment_status),
    totalKobo: toInt(r.total_kobo),
    fulfilmentMethod: String(r.fulfilment_method),
    deliveryArea: String(r.delivery_area),
    deliveryAddress: String(r.delivery_address)
  }));
}
function buildFoodConfirmationMessage(ctx) {
  const item = ctx.selectedFood;
  const qty = ctx.quantity || 1;
  const fulfilment = ctx.fulfilmentMethod || "COLLECTION";
  const area = ctx.deliveryArea || "Oke-Fia";
  const totals = calculateOrderTotalsKobo({
    lineItems: [{ unitPriceKobo: item.priceKobo, quantity: qty }],
    fulfilmentMethod: fulfilment,
    deliveryArea: area
  });
  const placeLine = fulfilment === "COLLECTION" ? `Pickup at ${item.businessName}` : `Deliver to ${ctx.deliveryAddress}, ${area}`;
  return `${qty}x ${item.itemName}
${placeLine}
Subtotal: ${formatNairaShort(totals.subtotalKobo)}
Delivery: ${formatNairaShort(totals.deliveryFeeKobo)} | Fee: ${formatNairaShort(totals.serviceFeeKobo)}
Total: ${formatNairaShort(totals.totalKobo)}
1. Confirm order
2. Cancel`;
}
function buildPharmacyConfirmationMessage(ctx) {
  const item = ctx.selectedPharmacy;
  const qty = ctx.quantity || 1;
  const unitPrice = item.indicativePriceKobo || 0;
  const fulfilment = ctx.fulfilmentMethod || "COLLECTION";
  const area = ctx.deliveryArea || "Oke-Fia";
  const totals = calculateOrderTotalsKobo({
    lineItems: [{ unitPriceKobo: unitPrice, quantity: qty }],
    fulfilmentMethod: fulfilment,
    deliveryArea: area
  });
  const placeLine = fulfilment === "COLLECTION" ? `Pickup at ${item.businessName}` : `Deliver to ${ctx.deliveryAddress}, ${area}`;
  const rxLine = ctx.prescriptionReference ? `
Rx: ${ctx.prescriptionReference}` : "";
  return `${qty}x ${item.name} (${item.strengthOrPack})${rxLine}
${placeLine}
Subtotal: ${formatNairaShort(totals.subtotalKobo)}
Delivery: ${formatNairaShort(totals.deliveryFeeKobo)} | Fee: ${formatNairaShort(totals.serviceFeeKobo)}
Total: ${formatNairaShort(totals.totalKobo)}
1. Confirm order
2. Cancel`;
}
async function handleUssdCallback(reqData, options) {
  const cached = await getCachedUssdCallbackResponse(
    getDb(),
    reqData.provider,
    reqData.sessionId,
    reqData.inputSeq,
    reqData.rawText
  );
  if (cached) {
    const action = cached.startsWith("CON ") ? "CON" : "END";
    return {
      action,
      message: cached.slice(4),
      formattedBody: cached,
      sessionId: reqData.sessionId,
      orderId: null
    };
  }
  const db = getDb();
  const existingSession = await getUssdSession(db, reqData.provider, reqData.sessionId);
  const finalize = async (action, message, nextState, nextContext, sessionDbId, orderId) => {
    const formattedBody = formatAfricasTalkingResponse(action, message);
    await withTransaction(async (txDb) => {
      if (sessionDbId) {
        await updateUssdSession(txDb, sessionDbId, {
          menuState: nextState,
          context: nextContext,
          lastInputSeq: reqData.inputSeq,
          orderId
        });
      }
      await recordUssdCallbackResponse(
        txDb,
        reqData.provider,
        reqData.sessionId,
        reqData.inputSeq,
        reqData.rawText,
        formattedBody
      );
    });
    return {
      action,
      message,
      formattedBody,
      sessionId: reqData.sessionId,
      orderId: orderId ?? null
    };
  };
  if (!existingSession) {
    if (reqData.inputSeq > 1) {
      const msg = "Session could not be resumed. Please dial again to start a fresh Nitosi request.";
      const formattedBody = formatAfricasTalkingResponse("END", msg);
      await withTransaction(
        (txDb) => recordUssdCallbackResponse(
          txDb,
          reqData.provider,
          reqData.sessionId,
          reqData.inputSeq,
          reqData.rawText,
          formattedBody
        )
      );
      return { action: "END", message: msg, formattedBody, sessionId: reqData.sessionId };
    }
    const created = await withTransaction(
      (txDb) => createUssdSession(txDb, {
        provider: reqData.provider,
        providerSessionId: reqData.sessionId,
        phoneNumber: reqData.phoneNumberNormalized,
        serviceCode: reqData.serviceCode,
        menuState: "MAIN_MENU",
        context: {},
        lastInputSeq: 0
      })
    );
    if (reqData.inputSeq === 0) {
      const menu = mainMenuPrompt();
      return finalize("CON", menu.message, "MAIN_MENU", {}, created.id);
    }
    return processSessionStep(created, reqData, finalize, options);
  }
  if (new Date(existingSession.expires_at).getTime() <= Date.now()) {
    const msg = "Your USSD session has expired. Please dial again to continue.";
    return finalize("END", msg, "COMPLETED_END", parseSessionContext(existingSession.context_json), existingSession.id);
  }
  if (existingSession.menu_state === "COMPLETED_END") {
    const msg = "This Nitosi session has ended. Please dial again to start a new request.";
    return finalize("END", msg, "COMPLETED_END", parseSessionContext(existingSession.context_json), existingSession.id);
  }
  if (toInt(reqData.inputSeq) < toInt(existingSession.last_input_seq)) {
    const msg = "Outdated menu step received. Please dial again to continue cleanly.";
    return finalize("END", msg, "COMPLETED_END", parseSessionContext(existingSession.context_json), existingSession.id);
  }
  return processSessionStep(existingSession, reqData, finalize, options);
}
async function processSessionStep(session, reqData, finalize, options) {
  const db = getDb();
  const ctx = parseSessionContext(session.context_json);
  const input = reqData.latestInput;
  const maskedPhone = maskPhoneForLog(reqData.phoneNumberNormalized);
  try {
    switch (session.menu_state) {
      case "MAIN_MENU": {
        if (input === "1") {
          return finalize("CON", "Enter food or kitchen name (e.g. Jollof, Iyan, Suya):\n0. Main menu", "FOOD_SEARCH", {}, session.id);
        }
        if (input === "2") {
          const checkoutOn = await isPharmacyCheckoutEnabled();
          const notice = checkoutOn ? "Enter medicine or pharmacy name (e.g. Paracetamol, Coartem):\n0. Main menu" : "Notice: Online medicine checkout is paused. Search to send a free shelf enquiry (0. Back):";
          return finalize("CON", notice, "PHARMACY_SEARCH", {}, session.id);
        }
        if (input === "3") {
          const orders = await listCallerOrders(reqData.phoneNumberNormalized);
          if (orders.length === 0) {
            return finalize("END", "No recent Nitosi orders found for your phone number.", "COMPLETED_END", ctx, session.id);
          }
          const lines = orders.map((o, i) => `${i + 1}. ${o.orderNumber} (${o.status.replace(/_/g, " ")}) ${formatNairaShort(o.totalKobo)}`).join("\n");
          return finalize(
            "CON",
            `Your recent orders:
${lines}
Reply 1-${orders.length} for details, 0. Menu`,
            "CHECK_ORDER_LIST",
            { recentOrders: orders },
            session.id
          );
        }
        return finalize(
          "CON",
          "Invalid choice.\nWelcome to Nitosi Osogbo\n1. Order Food\n2. Pharmacy & Medicines\n3. Check an order",
          "MAIN_MENU",
          ctx,
          session.id
        );
      }
      case "FOOD_SEARCH": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input.length < 2) {
          return finalize("CON", "Enter at least 2 letters for food or kitchen name (0. Menu):", "FOOD_SEARCH", ctx, session.id);
        }
        const results = await universalSearch({
          query: input,
          category: "RESTAURANT",
          verifiedOnly: true,
          actorRole: "CUSTOMER"
        });
        const matches = results.menuItems.filter((m) => m.isAvailable).slice(0, 5).map((m) => ({
          itemId: m.id,
          businessId: m.businessId,
          businessName: m.businessName,
          itemName: m.name,
          priceKobo: m.priceKobo,
          isAvailable: m.isAvailable
        }));
        if (matches.length === 0) {
          return finalize(
            "CON",
            `No available food matches for "${input}".
Try another search (e.g. Jollof, Iyan, Suya) or 0. Menu:`,
            "FOOD_SEARCH",
            ctx,
            session.id
          );
        }
        const lines = matches.map((m, idx) => `${idx + 1}. ${m.itemName} - ${m.businessName} (${formatNairaShort(m.priceKobo)})`).join("\n");
        return finalize(
          "CON",
          `Select dish:
${lines}
0. Search again`,
          "FOOD_RESULTS",
          { searchQuery: input, foodMatches: matches },
          session.id
        );
      }
      case "FOOD_RESULTS": {
        if (input === "0") {
          return finalize("CON", "Enter food or kitchen name (0. Menu):", "FOOD_SEARCH", {}, session.id);
        }
        const idx = Number.parseInt(input, 10) - 1;
        const matches = ctx.foodMatches || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= matches.length) {
          return finalize(
            "CON",
            `Invalid choice. Pick 1-${matches.length} or 0 to search again:`,
            "FOOD_RESULTS",
            ctx,
            session.id
          );
        }
        const selected = matches[idx];
        return finalize(
          "CON",
          `${selected.itemName} (${formatNairaShort(selected.priceKobo)})
Enter quantity (1-20):`,
          "FOOD_QTY",
          { ...ctx, selectedFood: selected },
          session.id
        );
      }
      case "FOOD_QTY": {
        const qty = Number.parseInt(input, 10);
        if (!/^\d+$/.test(input) || qty < 1 || qty > 20) {
          return finalize("CON", "Please enter a valid quantity between 1 and 20:", "FOOD_QTY", ctx, session.id);
        }
        return finalize(
          "CON",
          `${qty}x ${ctx.selectedFood?.itemName}
1. Deliver in Osogbo
2. Self-pickup at store
0. Cancel`,
          "FOOD_FULFILMENT",
          { ...ctx, quantity: qty },
          session.id
        );
      }
      case "FOOD_FULFILMENT": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "2") {
          const nextCtx = {
            ...ctx,
            fulfilmentMethod: "COLLECTION",
            deliveryArea: "Oke-Fia",
            deliveryAddress: "In-store pickup"
          };
          return finalize("CON", buildFoodConfirmationMessage(nextCtx), "FOOD_CONFIRM", nextCtx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", "Reply 1 for Delivery, 2 for Self-pickup, or 0 for Menu:", "FOOD_FULFILMENT", ctx, session.id);
        }
        const existingIds = await findCustomerIdsByNormalizedPhone(db, reqData.phoneNumberNormalized);
        if (existingIds.length > 0) {
          const userRow = await db.queryOne(
            "SELECT saved_address, default_area FROM users WHERE id = $1 LIMIT 1",
            [existingIds[0]]
          );
          if (userRow?.saved_address && userRow.saved_address.trim().length >= 4) {
            const area = userRow.default_area || "Oke-Fia";
            const addr = userRow.saved_address.trim();
            return finalize(
              "CON",
              `Use saved address?
${addr}, ${area}
1. Yes, use saved
2. Enter new address`,
              "FOOD_SAVED_ADDR",
              { ...ctx, fulfilmentMethod: "DELIVERY", deliveryArea: area, deliveryAddress: addr },
              session.id
            );
          }
        }
        return finalize(
          "CON",
          areaSelectionPrompt(),
          "FOOD_AREA",
          { ...ctx, fulfilmentMethod: "DELIVERY" },
          session.id
        );
      }
      case "FOOD_SAVED_ADDR": {
        if (input === "1") {
          return finalize("CON", buildFoodConfirmationMessage(ctx), "FOOD_CONFIRM", ctx, session.id);
        }
        if (input === "2") {
          return finalize("CON", areaSelectionPrompt(), "FOOD_AREA", ctx, session.id);
        }
        return finalize("CON", "Reply 1 to use saved address or 2 to enter a new address:", "FOOD_SAVED_ADDR", ctx, session.id);
      }
      case "FOOD_AREA": {
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= USSD_DELIVERY_AREAS.length) {
          return finalize(
            "CON",
            `Invalid area choice.
${areaSelectionPrompt()}`,
            "FOOD_AREA",
            ctx,
            session.id
          );
        }
        const area = USSD_DELIVERY_AREAS[idx];
        return finalize(
          "CON",
          `Area: ${area}
Enter street & landmark in Osogbo:`,
          "FOOD_STREET",
          { ...ctx, deliveryArea: area },
          session.id
        );
      }
      case "FOOD_STREET": {
        if (input.length < 4) {
          return finalize("CON", "Enter a clear street & landmark (min 4 characters):", "FOOD_STREET", ctx, session.id);
        }
        const nextCtx = { ...ctx, deliveryAddress: input };
        return finalize("CON", buildFoodConfirmationMessage(nextCtx), "FOOD_CONFIRM", nextCtx, session.id);
      }
      case "FOOD_CONFIRM": {
        if (input === "2" || input === "0") {
          return finalize("END", "Order cancelled. Dial again anytime to use Nitosi Osogbo.", "COMPLETED_END", ctx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", `Invalid choice.
${buildFoodConfirmationMessage(ctx)}`, "FOOD_CONFIRM", ctx, session.id);
        }
        const selected = ctx.selectedFood;
        if (!selected) {
          return finalize("END", "Session item missing. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        try {
          const customer = await withTransaction(
            (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized, ctx.deliveryArea || "Oke-Fia")
          );
          const order = await createOrder(customer, {
            businessId: selected.businessId,
            fulfilmentMethod: ctx.fulfilmentMethod || "COLLECTION",
            deliveryArea: ctx.deliveryArea || "Oke-Fia",
            deliveryAddress: ctx.deliveryAddress || "In-store pickup",
            deliveryInstructions: "Ordered via Nitosi USSD",
            customerPhone: reqData.phoneNumberNormalized,
            idempotencyKey: `ussd:${reqData.sessionId}`,
            orderChannel: "USSD",
            ussdSessionId: session.id,
            paymentProvider: "FLUTTERWAVE",
            items: [{ menuItemId: selected.itemId, quantity: ctx.quantity || 1 }]
          });
          const nextCtx = {
            ...ctx,
            pendingOrderId: order.id,
            pendingOrderNumber: order.orderNumber,
            pendingOrderTotalKobo: order.totalKobo
          };
          return finalize(
            "CON",
            bankSelectionPrompt(order.orderNumber, order.totalKobo),
            "PAYMENT_BANK_SELECT",
            nextCtx,
            session.id,
            order.id
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unable to place order.";
          return finalize("END", `Sorry (${maskedPhone}), ${msg}`, "COMPLETED_END", ctx, session.id);
        }
      }
      case "PHARMACY_SEARCH": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input.length < 2) {
          return finalize("CON", "Enter at least 2 letters for medicine or pharmacy name (0. Menu):", "PHARMACY_SEARCH", ctx, session.id);
        }
        const results = await universalSearch({
          query: input,
          category: "PHARMACY",
          verifiedOnly: true,
          actorRole: "CUSTOMER"
        });
        const matches = results.pharmacyProducts.slice(0, 5).map((p) => ({
          productId: p.id,
          businessId: p.businessId,
          businessName: p.businessName,
          name: p.name,
          strengthOrPack: p.strengthOrPack,
          indicativePriceKobo: p.indicativePriceKobo,
          stockQuantity: p.stockQuantity,
          regulatoryClassification: p.regulatoryClassification,
          listingStatus: p.listingStatus,
          availabilityConfidence: p.availabilityConfidence
        }));
        if (matches.length === 0) {
          return finalize(
            "CON",
            `No pharmacy product found for "${input}".
Enter another medicine name or 0. Menu:`,
            "PHARMACY_SEARCH",
            ctx,
            session.id
          );
        }
        const lines = matches.map((p, idx) => {
          const tag = p.regulatoryClassification === "PROHIBITED_CONTROLLED" ? "Controlled" : p.regulatoryClassification === "REQUIRES_PRESCRIPTION" ? `Rx ${formatNairaShort(p.indicativePriceKobo)}` : p.availabilityConfidence === "UNAVAILABLE" || p.stockQuantity < 1 ? "Enquiry" : formatNairaShort(p.indicativePriceKobo);
          return `${idx + 1}. ${p.name} - ${p.businessName} (${tag})`;
        }).join("\n");
        return finalize(
          "CON",
          `Select medicine:
${lines}
0. Search again`,
          "PHARMACY_RESULTS",
          { searchQuery: input, pharmacyMatches: matches },
          session.id
        );
      }
      case "PHARMACY_RESULTS": {
        if (input === "0") {
          return finalize("CON", "Enter medicine or pharmacy name (0. Menu):", "PHARMACY_SEARCH", {}, session.id);
        }
        const idx = Number.parseInt(input, 10) - 1;
        const matches = ctx.pharmacyMatches || [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= matches.length) {
          return finalize(
            "CON",
            `Invalid choice. Pick 1-${matches.length} or 0 to search again:`,
            "PHARMACY_RESULTS",
            ctx,
            session.id
          );
        }
        const p = matches[idx];
        const liveRow = await db.queryOne(
          "SELECT regulatory_classification, listing_status, availability_confidence, stock_quantity, indicative_price_kobo FROM pharmacy_products WHERE id = $1 LIMIT 1",
          [p.productId]
        );
        const liveReg = liveRow?.regulatory_classification || p.regulatoryClassification;
        const liveListing = liveRow?.listing_status || p.listingStatus;
        const liveConf = liveRow?.availability_confidence || p.availabilityConfidence;
        const liveStock = liveRow ? toInt(liveRow.stock_quantity) : p.stockQuantity;
        const livePrice = liveRow ? liveRow.indicative_price_kobo !== null ? toInt(liveRow.indicative_price_kobo) : null : p.indicativePriceKobo;
        if (liveReg === "PROHIBITED_CONTROLLED") {
          return finalize(
            "CON",
            `Blocked: ${p.name} is a controlled medicine and cannot be ordered via Nitosi.
1. Search another item
0. Main menu`,
            "PHARMACY_SEARCH",
            {},
            session.id
          );
        }
        const updatedProduct = {
          ...p,
          regulatoryClassification: liveReg,
          listingStatus: liveListing,
          availabilityConfidence: liveConf,
          stockQuantity: liveStock,
          indicativePriceKobo: livePrice
        };
        const checkoutEnabled = await isPharmacyCheckoutEnabled();
        if (!checkoutEnabled || liveReg === "NOT_APPROVED" || liveListing !== "ACTIVE" || liveConf === "UNAVAILABLE" || liveStock < 1 || livePrice === null || livePrice <= 0) {
          return finalize(
            "CON",
            `${p.name} at ${p.businessName} requires a free pharmacist availability enquiry.
1. Send free enquiry
0. Main menu`,
            "PHARMACY_ENQUIRY_CONFIRM",
            { ...ctx, selectedPharmacy: updatedProduct, quantity: 1 },
            session.id
          );
        }
        if (liveReg === "REQUIRES_PRESCRIPTION") {
          return finalize(
            "CON",
            `${p.name} requires a doctor's prescription ref (min 4 chars).
Enter Rx ref, or 1 for free pharmacist enquiry:`,
            "PHARMACY_RX_REF",
            { ...ctx, selectedPharmacy: updatedProduct },
            session.id
          );
        }
        return finalize(
          "CON",
          `${p.name} (${formatNairaShort(livePrice)} each, ${liveStock} in stock)
Enter quantity (1-20):`,
          "PHARMACY_QTY",
          { ...ctx, selectedPharmacy: updatedProduct },
          session.id
        );
      }
      case "PHARMACY_ENQUIRY_CONFIRM": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input !== "1" || !ctx.selectedPharmacy) {
          return finalize("CON", "Reply 1 to send free enquiry or 0 for Main menu:", "PHARMACY_ENQUIRY_CONFIRM", ctx, session.id);
        }
        const customer = await withTransaction(
          (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized)
        );
        const enq = await createAvailabilityEnquiry(customer, {
          businessId: ctx.selectedPharmacy.businessId,
          pharmacyProductId: ctx.selectedPharmacy.productId,
          requestedQuery: `${ctx.selectedPharmacy.name} (${ctx.selectedPharmacy.strengthOrPack})`,
          quantityRequested: ctx.quantity || 1,
          customerNote: "Submitted via Nitosi USSD",
          fulfilmentPreference: "COLLECTION"
        });
        return finalize(
          "END",
          `Enquiry ${enq.referenceCode} sent to ${ctx.selectedPharmacy.businessName}. No payment taken. Pharmacist will respond via SMS.`,
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
      case "PHARMACY_RX_REF": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "1" && ctx.selectedPharmacy) {
          const customer = await withTransaction(
            (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized)
          );
          const enq = await createAvailabilityEnquiry(customer, {
            businessId: ctx.selectedPharmacy.businessId,
            pharmacyProductId: ctx.selectedPharmacy.productId,
            requestedQuery: `${ctx.selectedPharmacy.name} (Rx enquiry)`,
            quantityRequested: 1,
            customerNote: "Rx enquiry via Nitosi USSD",
            fulfilmentPreference: "COLLECTION"
          });
          return finalize(
            "END",
            `Pharmacist enquiry ${enq.referenceCode} sent to ${ctx.selectedPharmacy.businessName}.`,
            "COMPLETED_END",
            ctx,
            session.id
          );
        }
        if (input.length < 4) {
          return finalize(
            "CON",
            "Rx reference too short (min 4 chars).\nEnter clinician Rx ref, or 1 to send free enquiry:",
            "PHARMACY_RX_REF",
            ctx,
            session.id
          );
        }
        return finalize(
          "CON",
          `Rx ${input} noted for pharmacist check.
Enter quantity (1-20):`,
          "PHARMACY_QTY",
          { ...ctx, prescriptionReference: input },
          session.id
        );
      }
      case "PHARMACY_QTY": {
        const qty = Number.parseInt(input, 10);
        if (!/^\d+$/.test(input) || qty < 1 || qty > 20) {
          return finalize("CON", "Please enter a valid quantity between 1 and 20:", "PHARMACY_QTY", ctx, session.id);
        }
        return finalize(
          "CON",
          `${qty}x ${ctx.selectedPharmacy?.name}
1. Deliver in Osogbo
2. Self-pickup at pharmacy
0. Cancel`,
          "PHARMACY_FULFILMENT",
          { ...ctx, quantity: qty },
          session.id
        );
      }
      case "PHARMACY_FULFILMENT": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "2") {
          const nextCtx = {
            ...ctx,
            fulfilmentMethod: "COLLECTION",
            deliveryArea: "Oke-Fia",
            deliveryAddress: "Pharmacy counter pickup"
          };
          return finalize("CON", buildPharmacyConfirmationMessage(nextCtx), "PHARMACY_CONFIRM", nextCtx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", "Reply 1 for Delivery, 2 for Pickup, or 0 for Menu:", "PHARMACY_FULFILMENT", ctx, session.id);
        }
        const existingIds = await findCustomerIdsByNormalizedPhone(db, reqData.phoneNumberNormalized);
        if (existingIds.length > 0) {
          const userRow = await db.queryOne(
            "SELECT saved_address, default_area FROM users WHERE id = $1 LIMIT 1",
            [existingIds[0]]
          );
          if (userRow?.saved_address && userRow.saved_address.trim().length >= 4) {
            const area = userRow.default_area || "Oke-Fia";
            const addr = userRow.saved_address.trim();
            return finalize(
              "CON",
              `Use saved address?
${addr}, ${area}
1. Yes, use saved
2. Enter new address`,
              "PHARMACY_SAVED_ADDR",
              { ...ctx, fulfilmentMethod: "DELIVERY", deliveryArea: area, deliveryAddress: addr },
              session.id
            );
          }
        }
        return finalize(
          "CON",
          areaSelectionPrompt(),
          "PHARMACY_AREA",
          { ...ctx, fulfilmentMethod: "DELIVERY" },
          session.id
        );
      }
      case "PHARMACY_SAVED_ADDR": {
        if (input === "1") {
          return finalize("CON", buildPharmacyConfirmationMessage(ctx), "PHARMACY_CONFIRM", ctx, session.id);
        }
        if (input === "2") {
          return finalize("CON", areaSelectionPrompt(), "PHARMACY_AREA", ctx, session.id);
        }
        return finalize("CON", "Reply 1 for saved address or 2 for new address:", "PHARMACY_SAVED_ADDR", ctx, session.id);
      }
      case "PHARMACY_AREA": {
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= USSD_DELIVERY_AREAS.length) {
          return finalize("CON", `Invalid area.
${areaSelectionPrompt()}`, "PHARMACY_AREA", ctx, session.id);
        }
        const area = USSD_DELIVERY_AREAS[idx];
        return finalize(
          "CON",
          `Area: ${area}
Enter street & landmark in Osogbo:`,
          "PHARMACY_STREET",
          { ...ctx, deliveryArea: area },
          session.id
        );
      }
      case "PHARMACY_STREET": {
        if (input.length < 4) {
          return finalize("CON", "Enter a clear street & landmark (min 4 characters):", "PHARMACY_STREET", ctx, session.id);
        }
        const nextCtx = { ...ctx, deliveryAddress: input };
        return finalize("CON", buildPharmacyConfirmationMessage(nextCtx), "PHARMACY_CONFIRM", nextCtx, session.id);
      }
      case "PHARMACY_CONFIRM": {
        if (input === "2" || input === "0") {
          return finalize("END", "Pharmacy order cancelled. Dial again anytime.", "COMPLETED_END", ctx, session.id);
        }
        if (input !== "1") {
          return finalize("CON", `Invalid choice.
${buildPharmacyConfirmationMessage(ctx)}`, "PHARMACY_CONFIRM", ctx, session.id);
        }
        const selected = ctx.selectedPharmacy;
        if (!selected) {
          return finalize("END", "Session product missing. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        try {
          const customer = await withTransaction(
            (txDb) => findOrCreateUssdCustomer(txDb, reqData.phoneNumberNormalized, ctx.deliveryArea || "Oke-Fia")
          );
          const order = await createOrder(customer, {
            businessId: selected.businessId,
            fulfilmentMethod: ctx.fulfilmentMethod || "COLLECTION",
            deliveryArea: ctx.deliveryArea || "Oke-Fia",
            deliveryAddress: ctx.deliveryAddress || "Pharmacy counter pickup",
            deliveryInstructions: "Ordered via Nitosi USSD",
            prescriptionReference: ctx.prescriptionReference,
            customerPhone: reqData.phoneNumberNormalized,
            idempotencyKey: `ussd:${reqData.sessionId}`,
            orderChannel: "USSD",
            ussdSessionId: session.id,
            paymentProvider: "FLUTTERWAVE",
            items: [{ pharmacyProductId: selected.productId, quantity: ctx.quantity || 1 }]
          });
          const nextCtx = {
            ...ctx,
            pendingOrderId: order.id,
            pendingOrderNumber: order.orderNumber,
            pendingOrderTotalKobo: order.totalKobo
          };
          return finalize(
            "CON",
            bankSelectionPrompt(order.orderNumber, order.totalKobo),
            "PAYMENT_BANK_SELECT",
            nextCtx,
            session.id,
            order.id
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unable to place pharmacy order.";
          return finalize("END", `Order could not be placed: ${msg}`, "COMPLETED_END", ctx, session.id);
        }
      }
      case "PAYMENT_BANK_SELECT": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= NIGERIAN_USSD_BANKS.length || !ctx.pendingOrderId) {
          return finalize(
            "CON",
            `Invalid bank choice.
${bankSelectionPrompt(ctx.pendingOrderNumber || "", ctx.pendingOrderTotalKobo || 0)}`,
            "PAYMENT_BANK_SELECT",
            ctx,
            session.id
          );
        }
        const bank = NIGERIAN_USSD_BANKS[idx];
        const orderRow = await db.queryOne(
          "SELECT customer_id FROM orders WHERE id = $1 LIMIT 1",
          [ctx.pendingOrderId]
        );
        if (!orderRow) {
          return finalize("END", "Order not found. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        const userRow = await db.queryOne(
          "SELECT email, full_name FROM users WHERE id = $1 LIMIT 1",
          [orderRow.customer_id]
        );
        const isLiveGateway = inspectGatewayCredential("FLUTTERWAVE").configured;
        const hasEmail = Boolean(userRow?.email && userRow.email.includes("@"));
        if (isLiveGateway && !hasEmail) {
          return finalize(
            "CON",
            `Enter your email address for ${bank.label} USSD receipt (0. Menu):`,
            "PAYMENT_EMAIL",
            { ...ctx, pendingBankCode: bank.code },
            session.id
          );
        }
        const charge = await initializeUssdBankCharge({
          orderId: ctx.pendingOrderId,
          customerId: orderRow.customer_id,
          bankCode: bank.code,
          customerPhone: reqData.phoneNumberNormalized,
          customerEmail: userRow?.email,
          customerName: userRow?.full_name,
          fetchFn: options?.fetchFn
        });
        if (charge.failed) {
          return finalize(
            "END",
            `Order ${charge.orderNumber} saved (pending payment). Bank prompt failed: ${charge.bankInstruction}`,
            "COMPLETED_END",
            ctx,
            session.id
          );
        }
        return finalize(
          "END",
          `Order ${charge.orderNumber} (${formatNairaShort(charge.amountKobo)})
${charge.bankInstruction}
Ref: ${charge.reference}`,
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
      case "PAYMENT_EMAIL": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input)) {
          return finalize("CON", "Invalid email format. Enter a valid email address (or 0 for Menu):", "PAYMENT_EMAIL", ctx, session.id);
        }
        if (!ctx.pendingOrderId || !ctx.pendingBankCode) {
          return finalize("END", "Session payment data missing. Please dial again.", "COMPLETED_END", ctx, session.id);
        }
        const orderRow = await db.queryOne(
          "SELECT customer_id FROM orders WHERE id = $1 LIMIT 1",
          [ctx.pendingOrderId]
        );
        if (!orderRow) {
          return finalize("END", "Order not found.", "COMPLETED_END", ctx, session.id);
        }
        const userRow = await db.queryOne(
          "SELECT full_name FROM users WHERE id = $1 LIMIT 1",
          [orderRow.customer_id]
        );
        const charge = await initializeUssdBankCharge({
          orderId: ctx.pendingOrderId,
          customerId: orderRow.customer_id,
          bankCode: ctx.pendingBankCode,
          customerPhone: reqData.phoneNumberNormalized,
          customerEmail: input,
          customerName: userRow?.full_name,
          fetchFn: options?.fetchFn
        });
        if (charge.failed) {
          return finalize(
            "END",
            `Order ${charge.orderNumber} saved (pending payment). ${charge.bankInstruction}`,
            "COMPLETED_END",
            ctx,
            session.id
          );
        }
        return finalize(
          "END",
          `Order ${charge.orderNumber} (${formatNairaShort(charge.amountKobo)})
${charge.bankInstruction}
Ref: ${charge.reference}`,
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
      case "CHECK_ORDER_LIST": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        const orders = ctx.recentOrders || [];
        const idx = Number.parseInt(input, 10) - 1;
        if (!Number.isInteger(idx) || idx < 0 || idx >= orders.length) {
          return finalize(
            "CON",
            `Invalid selection. Reply 1-${orders.length} or 0 for Main menu:`,
            "CHECK_ORDER_LIST",
            ctx,
            session.id
          );
        }
        const ord = orders[idx];
        const canPay = ord.paymentStatus !== "PAID" && ord.paymentStatus !== "REFUNDED" && ord.status !== "CANCELLED" && ord.status !== "REJECTED" && ord.status !== "DELIVERED";
        const summary = `${ord.orderNumber} - ${ord.businessName}
Status: ${ord.status.replace(/_/g, " ")}
Payment: ${ord.paymentStatus}
Total: ${formatNairaShort(ord.totalKobo)}`;
        if (canPay) {
          return finalize(
            "CON",
            `${summary}
1. Pay now via Bank USSD
0. Main menu`,
            "CHECK_ORDER_DETAIL",
            {
              ...ctx,
              selectedOrder: ord,
              pendingOrderId: ord.id,
              pendingOrderNumber: ord.orderNumber,
              pendingOrderTotalKobo: ord.totalKobo
            },
            session.id
          );
        }
        return finalize("END", summary, "COMPLETED_END", ctx, session.id);
      }
      case "CHECK_ORDER_DETAIL": {
        if (input === "0") {
          const menu = mainMenuPrompt();
          return finalize("CON", menu.message, "MAIN_MENU", {}, session.id);
        }
        if (input === "1" && ctx.pendingOrderId) {
          return finalize(
            "CON",
            bankSelectionPrompt(ctx.pendingOrderNumber || "", ctx.pendingOrderTotalKobo || 0),
            "PAYMENT_BANK_SELECT",
            ctx,
            session.id,
            ctx.pendingOrderId
          );
        }
        return finalize("CON", "Reply 1 to pay via Bank USSD or 0 for Main menu:", "CHECK_ORDER_DETAIL", ctx, session.id);
      }
      default: {
        return finalize(
          "END",
          "Session reset due to unrecognized menu state. Please dial again to continue.",
          "COMPLETED_END",
          ctx,
          session.id
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unexpected error.";
    return finalize("END", `Nitosi error (${maskedPhone}): ${msg}`, "COMPLETED_END", ctx, session.id);
  }
}

// src/server/routes/ussdRoutes.ts
var ussdRouter = Router10();
var ussdLimiter = rateLimit({ keyPrefix: "ussd", windowMs: 6e4, maxRequests: 120 });
ussdRouter.use(express2.urlencoded({ extended: false, limit: "64kb" }));
ussdRouter.post("/callback", ussdLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const rawServiceCode = typeof body.serviceCode === "string" ? body.serviceCode.trim() : "";
    verifyAfricasTalkingRequest(req, rawServiceCode);
    const parsed = parseAfricasTalkingCallback(body);
    const result = await handleUssdCallback(parsed);
    res.status(200).type("text/plain; charset=utf-8").send(result.formattedBody);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      res.status(401).type("text/plain; charset=utf-8").send(formatAfricasTalkingResponse("END", err.message));
      return;
    }
    if (err instanceof ForbiddenError) {
      res.status(403).type("text/plain; charset=utf-8").send(formatAfricasTalkingResponse("END", err.message));
      return;
    }
    const msg = err instanceof Error ? err.message : "Invalid USSD request.";
    res.status(400).type("text/plain; charset=utf-8").send(formatAfricasTalkingResponse("END", msg));
  }
});
if (getAppEnvironment() !== "production") {
  ussdRouter.post(
    "/sandbox-simulate",
    ussdLimiter,
    asyncHandler(async (req, res) => {
      const parsed = parseAfricasTalkingCallback(req.body || {});
      const result = await handleUssdCallback(parsed);
      res.json({
        action: result.action,
        message: result.message,
        formattedBody: result.formattedBody,
        sessionId: result.sessionId,
        orderId: result.orderId || null
      });
    })
  );
}

// src/server/app.ts
function isAllowedOrigin(origin, req, configuredOrigins) {
  try {
    const parsedOrigin = new URL(origin);
    if (configuredOrigins.has(parsedOrigin.origin)) {
      return true;
    }
    const requestHost = ((typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"].split(",")[0]?.trim() : null) || req.get("host") || "").toLowerCase();
    if (requestHost && parsedOrigin.host.toLowerCase() === requestHost) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
function createApiApp() {
  const app = express3();
  app.set("trust proxy", 1);
  const allowedOrigins = new Set(getAllowedCorsOrigins());
  app.use(requestLogger);
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (origin) {
      res.setHeader("Vary", "Origin");
      if (isAllowedOrigin(origin, req, allowedOrigins)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-Requested-With, X-Request-Id, X-Correlation-Id, X-Admin-Passcode, X-Filename"
        );
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
      } else if (req.method === "OPTIONS") {
        res.status(403).end();
        return;
      }
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(
    express3.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      }
    })
  );
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app.use(attachOptionalAuth);
  app.use("/", seoRouter);
  app.use("/api/auth", authRouter);
  app.use("/api", publicRouter);
  app.use("/api/enquiries", enquiryRouter);
  app.use("/api/orders", orderRouter);
  app.use("/api/payments", paymentRouter);
  app.use("/api/merchant", merchantRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/purchase-intents", purchaseIntentRouter);
  app.use("/api/ussd", ussdRouter);
  app.get(
    "/api/verification-photos/:id",
    requireAuth,
    asyncHandler(async (req, res) => {
      const file = await getAuthorizedVerificationPhoto(req.authUser, String(req.params.id));
      res.setHeader("Content-Type", file.mimeType);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", `inline; filename="${file.filename.replace(/"/g, "")}"`);
      res.send(file.buffer);
    })
  );
  app.get("/manifest.webmanifest", (_req, res) => {
    res.sendFile(path2.resolve(process.cwd(), "public/manifest.webmanifest"));
  });
  app.use(errorHandler);
  return app;
}

// src/server/vercelHandler.ts
var appPromise = null;
async function initializeServerlessApp() {
  validateServerEnv({
    requireDatabase: isProductionLikeRuntime() || Boolean(process.env.DATABASE_URL?.trim())
  });
  await runMigrations();
  await seedInitialData();
  logGoogleOAuthStartupDiagnostics();
  return createApiApp();
}
function resetVercelAppCacheForTest() {
  appPromise = null;
}
async function getInitializedApp() {
  if (!appPromise) {
    appPromise = initializeServerlessApp().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}
async function handler(req, res) {
  const requestId = getRequestId(req);
  if (!res.headersSent) {
    res.setHeader("X-Request-Id", requestId);
  }
  try {
    const app = await getInitializedApp();
    return app(req, res);
  } catch (err) {
    const isConfigErr = err instanceof EnvConfigurationError;
    const isDbErr = isDatabaseConnectivityError(err);
    const statusCode = isDbErr ? 503 : 500;
    const errorCode = isConfigErr ? err.code : isDbErr ? "DATABASE_UNAVAILABLE" : "INTERNAL_SERVER_ERROR";
    emitStructuredLog("error", "vercel_handler_init_failed", {
      requestId,
      route: req.url,
      errorCategory: errorCode,
      message: err instanceof Error ? err.message : String(err)
    });
    if (!res.headersSent) {
      res.status(statusCode).json({
        error: {
          code: errorCode,
          message: isConfigErr ? err.message : isDbErr ? "Database temporarily unavailable. Please try again shortly." : "Service temporarily unavailable. Please try again.",
          requestId
        }
      });
    }
  }
}
export {
  handler as default,
  resetVercelAppCacheForTest
};

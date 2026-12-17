var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/server/middleware/requestLogger.ts
import crypto from "node:crypto";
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
var SENSITIVE_KEY_PATTERN;
var init_requestLogger = __esm({
  "src/server/middleware/requestLogger.ts"() {
    init_env();
    SENSITIVE_KEY_PATTERN = /^(password|passwordhash|password_hash|token|session|secret|code|code_verifier|codeverifier|authorization|cookie|set-cookie|flw_secret_key|paystack_secret_key|google_client_secret|database_url|direct_database_url|apikey|api_key)$/i;
  }
});

// src/server/middleware/errorHandler.ts
import { ZodError } from "zod";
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
        requestId,
        ...err.meta ? err.meta : {}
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
var AppError, UnauthorizedError, ForbiddenError, NotFoundError, ConflictError, ServiceUnavailableError;
var init_errorHandler = __esm({
  "src/server/middleware/errorHandler.ts"() {
    init_requestLogger();
    AppError = class extends Error {
      constructor(statusCode, code, message, meta) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
        this.meta = meta;
      }
    };
    UnauthorizedError = class extends AppError {
      constructor(message = "Authentication required.") {
        super(401, "UNAUTHORIZED", message);
      }
    };
    ForbiddenError = class extends AppError {
      constructor(message = "Forbidden.") {
        super(403, "FORBIDDEN", message);
      }
    };
    NotFoundError = class extends AppError {
      constructor(message = "Resource not found.") {
        super(404, "NOT_FOUND", message);
      }
    };
    ConflictError = class extends AppError {
      constructor(message = "Action violates current workflow state.") {
        super(409, "CONFLICT", message);
      }
    };
    ServiceUnavailableError = class extends AppError {
      constructor(code = "SERVICE_UNAVAILABLE", message = "Service temporarily unavailable. Please try again.") {
        super(503, code, message);
      }
    };
  }
});

// src/server/config/env.ts
import crypto2 from "node:crypto";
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
function isStrictProductionRuntime() {
  return getAppEnvironment() === "production";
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
function resolveBetterAuthBaseUrl() {
  const explicit = sanitizeEnvScalar(process.env.BETTER_AUTH_URL);
  if (explicit && !isPlaceholder(explicit)) {
    return explicit.replace(/\/+$/, "");
  }
  return getAppBaseUrl() || "http://localhost:3000";
}
function getOtpPepper() {
  const configured = sanitizeEnvScalar(process.env.OTP_PEPPER);
  if (configured && !isPlaceholder(configured)) {
    return configured;
  }
  return crypto2.createHmac("sha256", getRequiredSessionSecret()).update("nitosi-email-otp-pepper-v1").digest("hex");
}
function getResendConfig() {
  const apiKey = sanitizeGatewaySecret(process.env.RESEND_API_KEY);
  const fromEmail = sanitizeEnvScalar(process.env.RESEND_FROM_EMAIL) || "N\xEDt\xF2s\xED <no-reply@nitosi.ng>";
  return {
    apiKey: apiKey && !isPlaceholder(apiKey) ? apiKey : null,
    fromEmail,
    configured: Boolean(apiKey && !isPlaceholder(apiKey))
  };
}
function getSupabaseRealtimeConfig() {
  const url = sanitizeEnvScalar(process.env.SUPABASE_URL) || null;
  const anonKey = sanitizeEnvScalar(process.env.SUPABASE_ANON_KEY) || null;
  const serviceRoleKey = sanitizeGatewaySecret(process.env.SUPABASE_SERVICE_ROLE_KEY) || null;
  const jwtSecret = sanitizeEnvScalar(process.env.SUPABASE_JWT_SECRET) || null;
  return {
    url,
    anonKey,
    serviceRoleKey,
    jwtSecret,
    broadcastConfigured: Boolean(url && (serviceRoleKey || anonKey)),
    clientTokenConfigured: Boolean(url && anonKey && jwtSecret)
  };
}
function getVapidConfig() {
  const publicKey = sanitizeEnvScalar(process.env.VAPID_PUBLIC_KEY) || null;
  const privateKey = sanitizeEnvScalar(process.env.VAPID_PRIVATE_KEY) || null;
  const subject = sanitizeEnvScalar(process.env.VAPID_SUBJECT) || "mailto:ops@nitosi.ng";
  return {
    publicKey,
    privateKey,
    subject,
    configured: Boolean(publicKey && privateKey)
  };
}
function getCanonicalSiteUrl(requestFallbackOrigin) {
  const explicitCanonical = sanitizeEnvScalar(process.env.CANONICAL_SITE_URL);
  if (explicitCanonical && !isPlaceholder(explicitCanonical)) {
    try {
      const parsed = new URL(
        /^https?:\/\//i.test(explicitCanonical) ? explicitCanonical : `https://${explicitCanonical}`
      );
      return parsed.origin.replace(/\/+$/, "");
    } catch {
    }
  }
  const appUrl = getAppBaseUrl();
  if (appUrl) {
    return appUrl.replace(/\/+$/, "");
  }
  if (requestFallbackOrigin) {
    return requestFallbackOrigin.replace(/\/+$/, "");
  }
  return isStrictProductionRuntime() ? "https://nitosi.ng" : "http://localhost:3000";
}
function shouldEnforceCanonicalHost() {
  const flag = sanitizeEnvScalar(process.env.ENFORCE_CANONICAL_HOST).toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return isStrictProductionRuntime() && Boolean(sanitizeEnvScalar(process.env.CANONICAL_SITE_URL));
}
function getSeoIntegrationConfig() {
  const googleRaw = sanitizeEnvScalar(process.env.GOOGLE_SITE_VERIFICATION);
  const bingRaw = sanitizeEnvScalar(process.env.BING_SITE_VERIFICATION);
  const gaRaw = sanitizeEnvScalar(process.env.GA4_MEASUREMENT_ID) || sanitizeEnvScalar(process.env.VITE_GA4_MEASUREMENT_ID);
  return {
    googleSiteVerification: googleRaw && !isPlaceholder(googleRaw) ? googleRaw : null,
    bingSiteVerification: bingRaw && !isPlaceholder(bingRaw) ? bingRaw : null,
    ga4MeasurementId: gaRaw && /^G-[A-Z0-9]+$/i.test(gaRaw) ? gaRaw : null
  };
}
function getPayVesselConfig() {
  const rawEnv = sanitizeEnvScalar(process.env.PAYVESSEL_ENV).toLowerCase();
  const environment = rawEnv === "production" || rawEnv === "prod" || rawEnv === "live" ? "production" : "sandbox";
  const explicitBaseUrl = sanitizeEnvScalar(process.env.PAYVESSEL_BASE_URL);
  const defaultBaseUrl = environment === "production" ? "https://api.payvessel.com" : "https://sandbox.payvessel.com";
  const baseUrl = (explicitBaseUrl && !isPlaceholder(explicitBaseUrl) ? explicitBaseUrl : defaultBaseUrl).replace(
    /\/+$/,
    ""
  );
  const rawKey = sanitizeGatewaySecret(process.env.PAYVESSEL_API_KEY);
  const rawSecret = sanitizeGatewaySecret(process.env.PAYVESSEL_API_SECRET);
  const rawBusinessId = sanitizeEnvScalar(process.env.PAYVESSEL_BUSINESS_ID);
  const apiKey = rawKey && !isPlaceholder(rawKey) ? rawKey : null;
  const apiSecret = rawSecret && !isPlaceholder(rawSecret) ? rawSecret : null;
  const businessId = rawBusinessId && !isPlaceholder(rawBusinessId) ? rawBusinessId : null;
  const rawIps = sanitizeEnvScalar(process.env.PAYVESSEL_TRUSTED_IPS);
  const trustedWebhookIps = rawIps ? rawIps.split(",").map((ip) => ip.trim()).filter(Boolean) : [...DEFAULT_PAYVESSEL_TRUSTED_IPS];
  return {
    environment,
    baseUrl,
    apiKey,
    apiSecret,
    businessId,
    trustedWebhookIps,
    configured: Boolean(apiKey && apiSecret && businessId),
    webhookConfigured: Boolean(apiSecret)
  };
}
function getWalletEncryptionKey() {
  const configured = sanitizeEnvScalar(process.env.WALLET_ENCRYPTION_KEY);
  const strict = isProductionLikeRuntime();
  if (configured && !isPlaceholder(configured)) {
    if (/^[0-9a-f]{64}$/i.test(configured)) {
      return Buffer.from(configured, "hex");
    }
    return crypto2.createHash("sha256").update(configured).digest();
  }
  if (strict && !configured) {
    return crypto2.createHmac("sha256", getRequiredSessionSecret()).update("nitosi-wallet-encryption-aes-256-v1").digest();
  }
  return crypto2.createHmac("sha256", getRequiredSessionSecret()).update("nitosi-wallet-encryption-aes-256-v1").digest();
}
function getWalletIdentityHmacKey() {
  const configured = sanitizeEnvScalar(process.env.WALLET_ENCRYPTION_KEY);
  const secretBase = configured && !isPlaceholder(configured) ? configured : getRequiredSessionSecret();
  return crypto2.createHmac("sha256", secretBase).update("nitosi-wallet-identity-hash-v1").digest();
}
function getWalletSettlementDefaults() {
  const rawCommission = Number(sanitizeEnvScalar(process.env.MERCHANT_COMMISSION_BPS));
  const rawFee = Number(sanitizeEnvScalar(process.env.MERCHANT_WITHDRAWAL_FEE_KOBO));
  const rawTopupLimit = Number(sanitizeEnvScalar(process.env.CUSTOMER_DAILY_WALLET_TOPUP_LIMIT_KOBO));
  return {
    commissionBps: Number.isFinite(rawCommission) && rawCommission >= 0 && rawCommission <= 3e3 ? Math.round(rawCommission) : 1e3,
    withdrawalFeeKobo: Number.isFinite(rawFee) && rawFee >= 0 && rawFee <= 5e5 ? Math.round(rawFee) : 5e3,
    dailyTopupLimitKobo: Number.isFinite(rawTopupLimit) && rawTopupLimit >= 1e5 ? Math.round(rawTopupLimit) : 5e7
  };
}
var DEV_TEST_FALLBACK_SESSION_SECRET, KNOWN_PLACEHOLDERS, EnvConfigurationError, DEFAULT_PAYVESSEL_TRUSTED_IPS;
var init_env = __esm({
  "src/server/config/env.ts"() {
    init_errorHandler();
    DEV_TEST_FALLBACK_SESSION_SECRET = crypto2.createHash("sha256").update("nitosi-local-dev-and-test-session-secret-v1").digest("hex");
    KNOWN_PLACEHOLDERS = /* @__PURE__ */ new Set([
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
    EnvConfigurationError = class extends AppError {
      constructor(message, keys = []) {
        super(500, "SERVER_CONFIGURATION_ERROR", message);
        this.missingOrInvalidKeys = keys;
      }
    };
    DEFAULT_PAYVESSEL_TRUSTED_IPS = ["3.255.23.38", "162.246.254.36"];
  }
});

// src/server/db/client.ts
import { Pool, types } from "pg";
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
var dbInstance, directDbInstance, isTestDbActive;
var init_client = __esm({
  "src/server/db/client.ts"() {
    init_env();
    init_requestLogger();
    types.setTypeParser(1184, (val) => new Date(val).toISOString());
    types.setTypeParser(1114, (val) => (/* @__PURE__ */ new Date(val + "Z")).toISOString());
    types.setTypeParser(20, (val) => {
      const parsed = Number(val);
      return Number.isSafeInteger(parsed) ? parsed : val;
    });
    dbInstance = null;
    directDbInstance = null;
    isTestDbActive = false;
  }
});

// src/server/middleware/auth.ts
import crypto3 from "node:crypto";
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
            u.notify_sms, u.notify_email, u.email_verified, u.is_suspended, u.is_ussd_guest,
            m.organisation_id, o.name AS organisation_name
     FROM users u
     LEFT JOIN organisation_memberships m ON m.user_id = u.id
     LEFT JOIN organisations o ON o.id = m.organisation_id
     WHERE u.id = $1
     LIMIT 1`,
    [userId]
  );
  if (!row || toBool(row.is_suspended) || toBool(row.is_ussd_guest) || !toBool(row.email_verified)) {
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
    notifyEmail: toBool(row.notify_email),
    emailVerified: toBool(row.email_verified)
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
var SESSION_COOKIE_NAME, SESSION_TTL_MS, CLOCK_SKEW_TOLERANCE_MS, ALLOWED_ROLES;
var init_auth = __esm({
  "src/server/middleware/auth.ts"() {
    init_env();
    init_client();
    init_errorHandler();
    init_requestLogger();
    SESSION_COOKIE_NAME = "nitosi_session";
    SESSION_TTL_MS = 1e3 * 60 * 60 * 24 * 7;
    CLOCK_SKEW_TOLERANCE_MS = 3e4;
    ALLOWED_ROLES = /* @__PURE__ */ new Set(["CUSTOMER", "MERCHANT_OWNER", "MERCHANT_STAFF", "ADMIN"]);
  }
});

// src/server/services/jobScheduler.ts
import crypto6 from "node:crypto";
async function createNotificationSafe(params) {
  try {
    const db = getDb();
    await db.execute(
      "INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES ($1, $2, $3, $4, $5, FALSE, $6)",
      [crypto6.randomUUID(), params.userId, params.title, params.message, params.category, (/* @__PURE__ */ new Date()).toISOString()]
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
var init_jobScheduler = __esm({
  "src/server/services/jobScheduler.ts"() {
    init_client();
    init_errorHandler();
  }
});

// src/server/services/analyticsService.ts
import crypto7 from "node:crypto";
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
      [crypto7.randomUUID(), eventName, actorRole, JSON.stringify(sanitized), (/* @__PURE__ */ new Date()).toISOString()]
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
var FORBIDDEN_HEALTH_KEYS;
var init_analyticsService = __esm({
  "src/server/services/analyticsService.ts"() {
    init_client();
    FORBIDDEN_HEALTH_KEYS = /* @__PURE__ */ new Set([
      "requestedQuery",
      "medicineName",
      "diagnosis",
      "prescription",
      "pharmacistNote",
      "customerNote",
      "productName"
    ]);
  }
});

// src/server/services/searchService.ts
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
var DEFAULT_DISCOVERY_LIMIT, MAX_DISCOVERY_LIMIT;
var init_searchService = __esm({
  "src/server/services/searchService.ts"() {
    init_client();
    init_errorHandler();
    init_analyticsService();
    DEFAULT_DISCOVERY_LIMIT = 5;
    MAX_DISCOVERY_LIMIT = 20;
  }
});

// src/shared/stateMachines.ts
function canTransitionEnquiry(from, to) {
  return ENQUIRY_TRANSITIONS[from]?.includes(to) ?? false;
}
function canTransitionOrder(from, to) {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}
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
var ENQUIRY_TRANSITIONS, ORDER_TRANSITIONS, AREA_DELIVERY_FEE_KOBO;
var init_stateMachines = __esm({
  "src/shared/stateMachines.ts"() {
    ENQUIRY_TRANSITIONS = {
      PENDING: ["RESPONDED", "CONFIRMED_AVAILABLE", "UNAVAILABLE", "EXPIRED", "CANCELLED"],
      RESPONDED: ["CONFIRMED_AVAILABLE", "UNAVAILABLE", "EXPIRED", "CANCELLED"],
      CONFIRMED_AVAILABLE: ["CANCELLED"],
      UNAVAILABLE: [],
      EXPIRED: [],
      CANCELLED: []
    };
    ORDER_TRANSITIONS = {
      PENDING: [
        "AWAITING_PHARMACY_CONFIRMATION",
        "AWAITING_PRESCRIPTION_VERIFICATION",
        "ACCEPTED",
        "READY_FOR_DISPATCH",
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
        "ACCEPTED",
        "READY_FOR_DISPATCH",
        "CANCELLED"
      ],
      ACCEPTED: ["PREPARING", "READY", "READY_FOR_COLLECTION", "READY_FOR_DISPATCH", "CANCELLED", "REFUND_PENDING"],
      PREPARING: ["READY", "READY_FOR_COLLECTION", "READY_FOR_DISPATCH", "CANCELLED", "REFUND_PENDING"],
      READY: ["OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED", "REFUND_PENDING"],
      READY_FOR_COLLECTION: ["DELIVERED", "CANCELLED", "REFUND_PENDING"],
      READY_FOR_DISPATCH: ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED", "REFUND_PENDING"],
      OUT_FOR_DELIVERY: ["DELIVERED", "REFUND_PENDING"],
      DELIVERED: ["REFUND_PENDING"],
      REJECTED: ["REFUND_PENDING", "REFUNDED"],
      CANCELLED: ["REFUND_PENDING", "REFUNDED"],
      REFUND_PENDING: ["REFUNDED"],
      REFUNDED: []
    };
    AREA_DELIVERY_FEE_KOBO = {
      "Oke-Fia": 7e4,
      Olaiya: 7e4,
      "Oja Oba": 8e4,
      Alekuwodo: 75e3,
      "Dada Estate": 85e3,
      "Ring Road / Lameco": 95e3,
      Osunjela: 11e4
    };
  }
});

// src/server/services/realtimeService.ts
import crypto8 from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
function parseRealtimeTopic(channel) {
  const trimmed = channel.trim();
  if (trimmed.startsWith("order:") && trimmed.length > 6) {
    const orderId = trimmed.slice("order:".length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(orderId)) {
      return { kind: "order", orderId, topic: `order:${orderId}` };
    }
  }
  if (trimmed.startsWith("org:") && trimmed.length > 4) {
    const organisationId = trimmed.slice("org:".length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(organisationId)) {
      return { kind: "org", organisationId, topic: `org:${organisationId}` };
    }
  }
  if (trimmed.startsWith("rider:") && trimmed.length > 6) {
    const riderId = trimmed.slice("rider:".length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(riderId)) {
      return { kind: "rider", riderId, topic: `rider:${riderId}` };
    }
  }
  if (trimmed.startsWith("user:") && trimmed.length > 5) {
    const userId = trimmed.slice("user:".length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(userId)) {
      return { kind: "user", userId, topic: `user:${userId}` };
    }
  }
  return null;
}
async function canSubscribeToChannel(user, channel) {
  const parsed = parseRealtimeTopic(channel);
  if (!parsed) return false;
  const db = getDb();
  if (parsed.kind === "order") {
    if (user.role === "ADMIN") return true;
    const row = await db.queryOne(
      `SELECT o.customer_id, b.organisation_id
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1`,
      [parsed.orderId]
    );
    if (!row) return false;
    if (user.role === "CUSTOMER") {
      return row.customer_id === user.id;
    }
    if (user.role === "MERCHANT_OWNER" || user.role === "MERCHANT_STAFF") {
      return Boolean(user.organisationId && row.organisation_id === user.organisationId);
    }
    return false;
  }
  if (parsed.kind === "org") {
    if (user.role === "ADMIN") return true;
    if (user.role === "MERCHANT_OWNER" || user.role === "MERCHANT_STAFF") {
      return Boolean(user.organisationId && user.organisationId === parsed.organisationId);
    }
    return false;
  }
  if (parsed.kind === "user") {
    return user.role === "ADMIN" || user.id === parsed.userId;
  }
  return false;
}
function signHs256Jwt(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const claims = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto8.createHmac("sha256", secret).update(`${header}.${claims}`).digest("base64url");
  return `${header}.${claims}.${sig}`;
}
async function issueRealtimeChannelToken(user, channel) {
  if (!user) {
    throw new UnauthorizedError("Sign in to connect to live updates.");
  }
  const parsed = parseRealtimeTopic(channel);
  if (!parsed) {
    throw new ForbiddenError("Invalid realtime channel target.");
  }
  const authorized = await canSubscribeToChannel(user, parsed.topic);
  if (!authorized) {
    throw new ForbiddenError("You are not authorized to subscribe to this realtime channel.");
  }
  const expiresInSeconds = 900;
  const supa = getSupabaseRealtimeConfig();
  if (supa.clientTokenConfigured && supa.url && supa.anonKey && supa.jwtSecret) {
    const nowSec = Math.floor(Date.now() / 1e3);
    const claims = {
      aud: "authenticated",
      role: "authenticated",
      sub: user.id,
      nitosi_role: user.role,
      iat: nowSec,
      exp: nowSec + expiresInSeconds
    };
    if (parsed.kind === "order") {
      claims.order_id = parsed.orderId;
    } else if (parsed.kind === "org") {
      claims.organisation_id = parsed.organisationId;
    } else if (parsed.kind === "user") {
      claims.user_id = parsed.userId;
    }
    return {
      mode: "supabase",
      channel: parsed.topic,
      supabaseUrl: supa.url,
      supabaseAnonKey: supa.anonKey,
      accessToken: signHs256Jwt(claims, supa.jwtSecret),
      expiresInSeconds
    };
  }
  if (attachedWss) {
    const nowSec = Math.floor(Date.now() / 1e3);
    const ticket = signHs256Jwt(
      {
        typ: "nitosi-ws-v1",
        sub: user.id,
        channel: parsed.topic,
        iat: nowSec,
        exp: nowSec + expiresInSeconds
      },
      getRequiredSessionSecret()
    );
    return {
      mode: "ws",
      channel: parsed.topic,
      wsPath: "/ws/realtime",
      accessToken: ticket,
      expiresInSeconds
    };
  }
  return {
    mode: "polling",
    channel: parsed.topic,
    expiresInSeconds
  };
}
function publishRealtimeEvent(channel, event, payload) {
  const envelope = {
    channel,
    event,
    payload: {
      ...payload,
      publishedAt: (/* @__PURE__ */ new Date()).toISOString()
    }
  };
  const localClients = localWsSubscribers.get(channel);
  if (localClients && localClients.size > 0) {
    const serialized = JSON.stringify(envelope);
    for (const client of localClients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(serialized);
        } catch {
        }
      }
    }
  }
  const supa = getSupabaseRealtimeConfig();
  const apiKey = supa.serviceRoleKey || supa.anonKey;
  if (!supa.url || !apiKey) {
    return;
  }
  const endpoint = `${supa.url.replace(/\/+$/, "")}/realtime/v1/api/broadcast`;
  const job = (async () => {
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          messages: [
            {
              topic: channel,
              event,
              payload: envelope.payload,
              private: true
            }
          ]
        })
      });
      if (!resp.ok) {
        emitStructuredLog("warn", "realtime_broadcast_rejected", {
          channel,
          event,
          httpStatus: resp.status
        });
      }
    } catch (err) {
      emitStructuredLog("warn", "realtime_broadcast_failed", {
        channel,
        event,
        message: err instanceof Error ? err.message : String(err)
      });
    }
  })();
  pendingBroadcasts.add(job);
  job.finally(() => {
    pendingBroadcasts.delete(job);
  });
}
async function flushRealtimeBroadcasts() {
  if (pendingBroadcasts.size === 0) return;
  await Promise.allSettled(Array.from(pendingBroadcasts));
}
var localWsSubscribers, attachedWss, pendingBroadcasts;
var init_realtimeService = __esm({
  "src/server/services/realtimeService.ts"() {
    init_env();
    init_client();
    init_errorHandler();
    init_requestLogger();
    localWsSubscribers = /* @__PURE__ */ new Map();
    attachedWss = null;
    pendingBroadcasts = /* @__PURE__ */ new Set();
  }
});

// src/server/services/ledgerService.ts
import crypto9 from "node:crypto";
function assertPositiveIntKobo(value, label) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConflictError(`${label} must be a positive integer kobo amount.`);
  }
  return value;
}
function mapWalletRow(row) {
  return {
    id: String(row.id),
    ownerType: row.owner_type,
    ownerId: String(row.owner_id),
    currency: "NGN",
    availableBalanceKobo: toInt(row.available_balance_kobo),
    pendingBalanceKobo: toInt(row.pending_balance_kobo),
    reservedBalanceKobo: toInt(row.reserved_balance_kobo),
    status: row.status || "ACTIVE",
    freezeReason: row.freeze_reason ? String(row.freeze_reason) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}
function mapWalletTransactionRow(row) {
  let parsedMeta = {};
  if (row.metadata_json && typeof row.metadata_json === "object") {
    parsedMeta = row.metadata_json;
  } else if (typeof row.metadata_json === "string" && row.metadata_json.trim()) {
    try {
      parsedMeta = JSON.parse(row.metadata_json);
    } catch {
      parsedMeta = {};
    }
  }
  return {
    id: String(row.id),
    walletId: String(row.wallet_id || ""),
    transactionType: row.transaction_type,
    status: row.status,
    reference: String(row.reference),
    externalReference: row.external_reference ? String(row.external_reference) : null,
    amountKobo: toInt(row.amount_kobo),
    feeKobo: toInt(row.fee_kobo),
    netAmountKobo: toInt(row.net_amount_kobo),
    direction: row.direction,
    balanceAfterAvailableKobo: toInt(row.balance_after_available_kobo),
    balanceAfterPendingKobo: toInt(row.balance_after_pending_kobo),
    balanceAfterReservedKobo: toInt(row.balance_after_reserved_kobo),
    orderId: row.order_id ? String(row.order_id) : null,
    orderNumber: row.order_number ? String(row.order_number) : null,
    withdrawalId: row.withdrawal_id ? String(row.withdrawal_id) : null,
    fundingIntentId: row.funding_intent_id ? String(row.funding_intent_id) : null,
    narration: String(row.narration),
    metadata: parsedMeta,
    createdAt: toIso(row.created_at)
  };
}
async function ensureSystemLedgerAccountsTx(tx) {
  const defs = [
    {
      key: "PAYVESSEL_COLLECTION_CLEARING",
      code: SYSTEM_LEDGER_CODES.PAYVESSEL_COLLECTION_CLEARING,
      name: "PayVessel Inbound Collection Clearing",
      category: "ASSET"
    },
    {
      key: "PAYVESSEL_PAYOUT_CLEARING",
      code: SYSTEM_LEDGER_CODES.PAYVESSEL_PAYOUT_CLEARING,
      name: "PayVessel Outbound Payout Clearing",
      category: "CLEARING"
    },
    {
      key: "PLATFORM_REVENUE",
      code: SYSTEM_LEDGER_CODES.PLATFORM_REVENUE,
      name: "N\xEDt\xF2s\xED Platform Commission & Fee Revenue",
      category: "REVENUE"
    },
    {
      key: "EXTERNAL_GATEWAY_ESCROW",
      code: SYSTEM_LEDGER_CODES.EXTERNAL_GATEWAY_ESCROW,
      name: "External Gateway Settlement Asset",
      category: "ASSET"
    },
    {
      key: "ADMIN_ADJUSTMENT_OFFSET",
      code: SYSTEM_LEDGER_CODES.ADMIN_ADJUSTMENT_OFFSET,
      name: "Platform Manual Adjustment Offset",
      category: "EXPENSE"
    }
  ];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const result = {};
  for (const def of defs) {
    await tx.execute(
      `INSERT INTO ledger_accounts (id, code, name, account_category, wallet_id, currency, created_at)
       VALUES ($1, $2, $3, $4, NULL, 'NGN', $5)
       ON CONFLICT (code) DO NOTHING`,
      [`acct-${def.key.toLowerCase()}`, def.code, def.name, def.category, nowIso]
    );
    const row = await tx.queryOne(
      "SELECT id FROM ledger_accounts WHERE code = $1 LIMIT 1",
      [def.code]
    );
    result[def.key] = row.id;
  }
  return result;
}
async function ensureWalletWithLedgerAccountsTx(tx, ownerType, ownerId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const newWalletId = `wal-${crypto9.randomUUID()}`;
  await tx.execute(
    `INSERT INTO wallets (
       id, owner_type, owner_id, currency,
       available_balance_kobo, pending_balance_kobo, reserved_balance_kobo,
       status, created_at, updated_at
     )
     VALUES ($1, $2, $3, 'NGN', 0, 0, 0, 'ACTIVE', $4, $4)
     ON CONFLICT (owner_type, owner_id) DO NOTHING`,
    [newWalletId, ownerType, ownerId, nowIso]
  );
  const walletRow = await tx.queryOne(
    "SELECT * FROM wallets WHERE owner_type = $1 AND owner_id = $2 LIMIT 1",
    [ownerType, ownerId]
  );
  const wallet = mapWalletRow(walletRow);
  const buckets2 = [
    { suffix: "AVAILABLE", label: "Available Liability" },
    { suffix: "PENDING", label: "Pending Escrow Liability" },
    { suffix: "RESERVED", label: "Reserved Payout Liability" }
  ];
  const accountIds = {
    AVAILABLE: "",
    PENDING: "",
    RESERVED: ""
  };
  for (const b of buckets2) {
    const code = `WALLET:${wallet.id}:${b.suffix}`;
    await tx.execute(
      `INSERT INTO ledger_accounts (id, code, name, account_category, wallet_id, currency, created_at)
       VALUES ($1, $2, $3, 'LIABILITY', $4, 'NGN', $5)
       ON CONFLICT (code) DO NOTHING`,
      [
        `acct-${wallet.id}-${b.suffix.toLowerCase()}`,
        code,
        `${ownerType} ${ownerId} ${b.label}`,
        wallet.id,
        nowIso
      ]
    );
    const row = await tx.queryOne(
      "SELECT id FROM ledger_accounts WHERE code = $1 LIMIT 1",
      [code]
    );
    accountIds[b.suffix] = row.id;
  }
  return {
    wallet,
    ledgerAccounts: {
      availableId: accountIds.AVAILABLE,
      pendingId: accountIds.PENDING,
      reservedId: accountIds.RESERVED
    }
  };
}
async function postBalancedLedgerTransactionTx(tx, params) {
  const existing = await tx.queryOne(
    "SELECT * FROM wallet_transactions WHERE reference = $1 LIMIT 1",
    [params.reference]
  );
  if (existing) {
    const walletRow = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1", [
      params.primaryWalletId
    ]);
    const updatedWallets2 = /* @__PURE__ */ new Map();
    if (walletRow) {
      updatedWallets2.set(params.primaryWalletId, mapWalletRow(walletRow));
    }
    return {
      idempotentDuplicate: true,
      transaction: mapWalletTransactionRow(existing),
      updatedWallets: updatedWallets2
    };
  }
  const amountKobo = assertPositiveIntKobo(params.amountKobo, "Transaction amount");
  const feeKobo = params.feeKobo ?? 0;
  if (!Number.isInteger(feeKobo) || feeKobo < 0) {
    throw new ConflictError("Fee amount must be a non-negative integer kobo value.");
  }
  const netAmountKobo = params.netAmountKobo ?? amountKobo;
  if (!Number.isInteger(netAmountKobo) || netAmountKobo < 0) {
    throw new ConflictError("Net amount must be a non-negative integer kobo value.");
  }
  if (params.lines.length < 2) {
    throw new ConflictError("Double-entry ledger transaction requires at least two posting lines.");
  }
  let debitTotal = 0;
  let creditTotal = 0;
  for (const line of params.lines) {
    assertPositiveIntKobo(line.amountKobo, "Ledger entry amount");
    if (line.entryType === "DEBIT") {
      debitTotal += line.amountKobo;
    } else {
      creditTotal += line.amountKobo;
    }
  }
  if (debitTotal !== creditTotal) {
    throw new ConflictError(
      `Unbalanced double-entry ledger transaction (${params.reference}): DEBIT=${debitTotal} vs CREDIT=${creditTotal}.`
    );
  }
  const touchedWalletIds = Array.from(
    /* @__PURE__ */ new Set([params.primaryWalletId, ...params.lines.map((l) => l.walletId).filter((id) => Boolean(id))])
  ).sort();
  const lockedWallets = /* @__PURE__ */ new Map();
  for (const walletId of touchedWalletIds) {
    const row = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE", [walletId]);
    if (!row) {
      throw new ConflictError(`Referenced wallet (${walletId}) does not exist.`);
    }
    lockedWallets.set(walletId, {
      row: mapWalletRow(row),
      deltaAvailable: 0,
      deltaPending: 0,
      deltaReserved: 0
    });
  }
  for (const line of params.lines) {
    if (!line.walletId || line.bucket === "PLATFORM") continue;
    const entry = lockedWallets.get(line.walletId);
    if (!entry) continue;
    const sign = line.entryType === "CREDIT" ? 1 : -1;
    const delta = sign * line.amountKobo;
    if (entry.row.status === "CLOSED") {
      throw new ConflictError("Cannot post ledger transaction to a closed wallet.");
    }
    if (entry.row.status === "FROZEN") {
      const isAllowedInboundFrozen = Boolean(params.allowFrozenCredit && sign > 0);
      if (!isAllowedInboundFrozen) {
        throw new ConflictError(
          `Wallet is currently frozen${entry.row.freezeReason ? `: ${entry.row.freezeReason}` : "."}`
        );
      }
    }
    if (line.bucket === "AVAILABLE") entry.deltaAvailable += delta;
    else if (line.bucket === "PENDING") entry.deltaPending += delta;
    else if (line.bucket === "RESERVED") entry.deltaReserved += delta;
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const updatedWallets = /* @__PURE__ */ new Map();
  for (const [walletId, item] of lockedWallets.entries()) {
    const nextAvailable = item.row.availableBalanceKobo + item.deltaAvailable;
    const nextPending = item.row.pendingBalanceKobo + item.deltaPending;
    const nextReserved = item.row.reservedBalanceKobo + item.deltaReserved;
    if (nextAvailable < 0 || nextPending < 0 || nextReserved < 0) {
      throw new ConflictError("Insufficient wallet balance for this transaction.");
    }
    if (item.deltaAvailable !== 0 || item.deltaPending !== 0 || item.deltaReserved !== 0) {
      await tx.execute(
        `UPDATE wallets
         SET available_balance_kobo = $1,
             pending_balance_kobo = $2,
             reserved_balance_kobo = $3,
             updated_at = $4
         WHERE id = $5`,
        [nextAvailable, nextPending, nextReserved, nowIso, walletId]
      );
    }
    updatedWallets.set(walletId, {
      ...item.row,
      availableBalanceKobo: nextAvailable,
      pendingBalanceKobo: nextPending,
      reservedBalanceKobo: nextReserved,
      updatedAt: nowIso
    });
  }
  const primaryUpdated = updatedWallets.get(params.primaryWalletId);
  const txId = `wtx-${crypto9.randomUUID()}`;
  await tx.execute(
    `INSERT INTO wallet_transactions (
       id, wallet_id, transaction_type, status, reference, external_reference,
       amount_kobo, fee_kobo, net_amount_kobo, direction,
       balance_after_available_kobo, balance_after_pending_kobo, balance_after_reserved_kobo,
       order_id, withdrawal_id, funding_intent_id, narration, metadata_json, created_at
     )
     VALUES ($1, $2, $3, 'POSTED', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18)`,
    [
      txId,
      params.primaryWalletId,
      params.transactionType,
      params.reference,
      params.externalReference ?? null,
      amountKobo,
      feeKobo,
      netAmountKobo,
      params.direction,
      primaryUpdated.availableBalanceKobo,
      primaryUpdated.pendingBalanceKobo,
      primaryUpdated.reservedBalanceKobo,
      params.orderId ?? null,
      params.withdrawalId ?? null,
      params.fundingIntentId ?? null,
      params.narration.slice(0, 300),
      JSON.stringify(params.metadata ?? {}),
      nowIso
    ]
  );
  for (const line of params.lines) {
    await tx.execute(
      `INSERT INTO ledger_entries (id, transaction_id, ledger_account_id, entry_type, amount_kobo, bucket, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        `le-${crypto9.randomUUID()}`,
        txId,
        line.ledgerAccountId,
        line.entryType,
        line.amountKobo,
        line.bucket,
        nowIso
      ]
    );
  }
  const inserted = await tx.queryOne("SELECT * FROM wallet_transactions WHERE id = $1 LIMIT 1", [txId]);
  return {
    idempotentDuplicate: false,
    transaction: mapWalletTransactionRow(inserted),
    updatedWallets
  };
}
var SYSTEM_LEDGER_CODES;
var init_ledgerService = __esm({
  "src/server/services/ledgerService.ts"() {
    init_client();
    init_errorHandler();
    SYSTEM_LEDGER_CODES = {
      PAYVESSEL_COLLECTION_CLEARING: "SYS:PAYVESSEL_COLLECTION_CLEARING",
      PAYVESSEL_PAYOUT_CLEARING: "SYS:PAYVESSEL_PAYOUT_CLEARING",
      PLATFORM_REVENUE: "SYS:PLATFORM_REVENUE",
      EXTERNAL_GATEWAY_ESCROW: "SYS:EXTERNAL_GATEWAY_ESCROW",
      ADMIN_ADJUSTMENT_OFFSET: "SYS:ADMIN_ADJUSTMENT_OFFSET"
    };
  }
});

// src/server/services/pushNotificationService.ts
import crypto10 from "node:crypto";
import * as webpushNamespace from "web-push";
function ensureVapidConfigured() {
  const cfg = getVapidConfig();
  if (!cfg.configured || !cfg.publicKey || !cfg.privateKey) {
    return false;
  }
  if (!vapidInitialized) {
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
    vapidInitialized = true;
  }
  return true;
}
function getPublicVapidStatus() {
  const cfg = getVapidConfig();
  return {
    enabled: cfg.configured,
    publicKey: cfg.publicKey
  };
}
async function savePushSubscription(params) {
  const db = getDb();
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await db.execute(
    `INSERT INTO push_subscriptions (
      id, user_id, organisation_id, endpoint, p256dh, auth, user_agent, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
    ON CONFLICT (endpoint) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        organisation_id = EXCLUDED.organisation_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        updated_at = EXCLUDED.updated_at`,
    [
      crypto10.randomUUID(),
      params.userId,
      params.organisationId,
      params.endpoint,
      params.p256dh,
      params.auth,
      (params.userAgent || "").slice(0, 240),
      nowIso
    ]
  );
}
async function removePushSubscription(userId, endpoint) {
  const db = getDb();
  await db.execute("DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2", [userId, endpoint]);
}
async function sendWebPushToOrganisation(organisationId, payload) {
  if (!ensureVapidConfigured()) {
    return { sent: 0, removed: 0 };
  }
  const db = getDb();
  const subsRes = await db.query(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE organisation_id = $1",
    [organisationId]
  );
  if (subsRes.rows.length === 0) {
    return { sent: 0, removed: 0 };
  }
  let sent = 0;
  let removed = 0;
  const serializedPayload = JSON.stringify(payload);
  for (const sub of subsRes.rows) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth
          }
        },
        serializedPayload,
        { TTL: 300 }
      );
      sent += 1;
      await db.execute("UPDATE push_subscriptions SET last_success_at = NOW(), updated_at = NOW() WHERE id = $1", [
        sub.id
      ]);
    } catch (err) {
      const statusCode = err?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await db.execute("DELETE FROM push_subscriptions WHERE id = $1", [sub.id]);
        removed += 1;
      } else {
        emitStructuredLog("warn", "web_push_delivery_failed", {
          organisationId,
          subscriptionId: sub.id,
          statusCode: statusCode ?? null,
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }
  return { sent, removed };
}
var webpush, vapidInitialized;
var init_pushNotificationService = __esm({
  "src/server/services/pushNotificationService.ts"() {
    init_env();
    init_client();
    init_requestLogger();
    webpush = webpushNamespace.default ?? webpushNamespace;
    vapidInitialized = false;
  }
});

// src/server/services/businessAlertService.ts
import crypto11 from "node:crypto";
async function emitBusinessNewOrderAlert(orderId, options) {
  try {
    const db = getDb();
    const orderRow = await db.queryOne(
      `SELECT o.id, o.order_number, o.business_id, b.organisation_id,
              o.total_kobo, o.fulfilment_method, o.delivery_area
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1`,
      [orderId]
    );
    if (!orderRow) return null;
    const itemsRes = await db.query(
      "SELECT item_name, quantity FROM order_items WHERE order_id = $1 ORDER BY item_name ASC LIMIT 3",
      [orderId]
    );
    const itemSummary = itemsRes.rows.length > 0 ? itemsRes.rows.map((i) => `${toInt(i.quantity, 1)}\xD7 ${i.item_name}`).join(", ") : "New customer order";
    const summaryText = `${itemSummary} \xB7 ${orderRow.fulfilment_method === "DELIVERY" ? orderRow.delivery_area : "Collection"}`;
    const alertId = crypto11.randomUUID();
    const eventId = `new-order:${orderRow.id}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const inserted = await db.queryOne(
      `INSERT INTO business_order_alerts (
        id, event_id, organisation_id, business_id, order_id, order_number,
        alert_type, summary_text, total_kobo, fulfilment_method, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'NEW_ORDER', $7, $8, $9, $10)
      ON CONFLICT (order_id, alert_type) DO NOTHING
      RETURNING *`,
      [
        alertId,
        eventId,
        orderRow.organisation_id,
        orderRow.business_id,
        orderRow.id,
        orderRow.order_number,
        summaryText.slice(0, 260),
        toInt(orderRow.total_kobo),
        orderRow.fulfilment_method,
        nowIso
      ]
    );
    if (!inserted) {
      return null;
    }
    const record = {
      id: inserted.id,
      eventId: inserted.event_id,
      organisationId: inserted.organisation_id,
      businessId: inserted.business_id,
      orderId: inserted.order_id,
      orderNumber: inserted.order_number,
      alertType: inserted.alert_type,
      summaryText: inserted.summary_text,
      totalKobo: toInt(inserted.total_kobo),
      fulfilmentMethod: inserted.fulfilment_method,
      acknowledgedAt: toIsoOrNull(inserted.acknowledged_at),
      createdAt: toIso(inserted.created_at)
    };
    publishRealtimeEvent(`org:${record.organisationId}`, "business:new_order", {
      alert: record
    });
    if (!options?.skipWebPush) {
      const nairaFormatted = `\u20A6${Math.round(record.totalKobo / 100).toLocaleString("en-NG")}`;
      await sendWebPushToOrganisation(record.organisationId, {
        title: `New order ${record.orderNumber}`,
        body: `${record.summaryText} \xB7 ${nairaFormatted}`,
        orderId: record.orderId,
        orderNumber: record.orderNumber,
        url: `/?view=merchant&orderId=${encodeURIComponent(record.orderId)}`,
        tag: `nitosi-order-${record.orderId}`
      });
    }
    emitStructuredLog("info", "business_order_alert_emitted", {
      requestId: options?.requestId,
      organisationId: record.organisationId,
      orderId: record.orderId,
      eventId: record.eventId
    });
    return record;
  } catch (err) {
    emitStructuredLog("error", "business_order_alert_failed", {
      requestId: options?.requestId,
      orderId,
      message: err instanceof Error ? err.message : String(err)
    });
    return null;
  }
}
async function listBusinessOrderAlerts(organisationId, options) {
  const db = getDb();
  const limit = Math.min(50, Math.max(1, options?.limit ?? 25));
  const conditions = ["organisation_id = $1"];
  const params = [organisationId];
  if (options?.unacknowledgedOnly) {
    conditions.push("acknowledged_at IS NULL");
  }
  if (options?.since) {
    params.push(options.since);
    conditions.push(`created_at > $${params.length}`);
  }
  params.push(limit);
  const res = await db.query(
    `SELECT id, event_id, organisation_id, business_id, order_id, order_number,
            alert_type, summary_text, total_kobo, fulfilment_method, acknowledged_at, created_at
     FROM business_order_alerts
     WHERE ${conditions.join(" AND ")}
     ORDER BY created_at DESC
     LIMIT $${params.length}`,
    params
  );
  return res.rows.map((r) => ({
    id: r.id,
    eventId: r.event_id,
    organisationId: r.organisation_id,
    businessId: r.business_id,
    orderId: r.order_id,
    orderNumber: r.order_number,
    alertType: r.alert_type,
    summaryText: r.summary_text,
    totalKobo: toInt(r.total_kobo),
    fulfilmentMethod: r.fulfilment_method,
    acknowledgedAt: toIsoOrNull(r.acknowledged_at),
    createdAt: toIso(r.created_at)
  }));
}
async function acknowledgeBusinessOrderAlert(organisationId, alertId, userId) {
  const db = getDb();
  const res = await db.execute(
    `UPDATE business_order_alerts
     SET acknowledged_at = COALESCE(acknowledged_at, NOW()),
         acknowledged_by = COALESCE(acknowledged_by, $1)
     WHERE id = $2 AND organisation_id = $3`,
    [userId, alertId, organisationId]
  );
  if (res.rowCount === 0) {
    throw new NotFoundError("Order alert not found.");
  }
}
var init_businessAlertService = __esm({
  "src/server/services/businessAlertService.ts"() {
    init_client();
    init_errorHandler();
    init_requestLogger();
    init_pushNotificationService();
    init_realtimeService();
  }
});

// src/server/services/routingService.ts
function resolveOsogboDestinationCoordinates(area, address) {
  const base = OSOGBO_AREA_COORDINATES[area] || Object.entries(OSOGBO_AREA_COORDINATES).find(([k]) => area.toLowerCase().includes(k.toLowerCase()))?.[1] || { latitude: 7.771, longitude: 4.556 };
  let lat = base.latitude;
  let lng = base.longitude;
  if (address) {
    for (const rule of ADDRESS_KEYWORDS) {
      if (rule.pattern.test(address)) {
        lat += rule.offsetLat;
        lng += rule.offsetLng;
        break;
      }
    }
    let hash = 0;
    for (let i = 0; i < address.length; i++) {
      hash = (hash * 31 + address.charCodeAt(i)) % 997;
    }
    lat += (hash % 17 - 8) * 45e-5;
    lng += (Math.floor(hash / 17) % 17 - 8) * 45e-5;
  }
  return {
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lng.toFixed(6))
  };
}
function resolveAuthoritativeDropoffCoordinates(params) {
  const lat = params.deliveryLatitude;
  const lng = params.deliveryLongitude;
  if (typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01)) {
    return {
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      precision: "EXACT"
    };
  }
  const estimated = resolveOsogboDestinationCoordinates(params.area, params.address);
  return {
    ...estimated,
    precision: "ESTIMATED"
  };
}
function haversineDistanceMeters(aLat, aLng, bLat, bLng) {
  const R = 6371e3;
  const toRad = (deg) => deg * Math.PI / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}
function decodePolyline(encoded, precision = 6) {
  const factor = 10 ** precision;
  const coords = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && index < encoded.length);
    const dLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dLat;
    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32 && index < encoded.length);
    const dLng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dLng;
    coords.push([lng / factor, lat / factor]);
  }
  return coords;
}
function buildOsogboArterialFallback(fromLat, fromLng, toLat, toLng) {
  const straightMeters = haversineDistanceMeters(fromLat, fromLng, toLat, toLng);
  const distanceMeters = Math.max(120, Math.round(straightMeters * 1.28));
  const durationSeconds = Math.max(60, Math.round(distanceMeters / 1e3 / 25 * 3600));
  const midLat1 = fromLat + (toLat - fromLat) * 0.34;
  const midLng1 = fromLng + (toLng - fromLng) * 0.24;
  const midLat2 = fromLat + (toLat - fromLat) * 0.68;
  const midLng2 = fromLng + (toLng - fromLng) * 0.78;
  const geometry = straightMeters < 150 ? [
    [fromLng, fromLat],
    [toLng, toLat]
  ] : [
    [fromLng, fromLat],
    [Number(midLng1.toFixed(6)), Number(midLat1.toFixed(6))],
    [Number(midLng2.toFixed(6)), Number(midLat2.toFixed(6))],
    [toLng, toLat]
  ];
  return {
    provider: "OSOGBO_FALLBACK",
    distanceMeters,
    durationSeconds,
    geometry
  };
}
async function estimateMotorcycleRoute(params) {
  const key = `${params.fromLat.toFixed(4)},${params.fromLng.toFixed(4)}->${params.toLat.toFixed(4)},${params.toLng.toFixed(4)}`;
  const cached = routeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.route;
  }
  const valhallaUrl = process.env.VALHALLA_URL?.trim().replace(/\/+$/, "");
  if (valhallaUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(`${valhallaUrl}/route`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locations: [
            { lat: params.fromLat, lon: params.fromLng },
            { lat: params.toLat, lon: params.toLng }
          ],
          costing: "motor_scooter",
          directions_options: { units: "kilometers" }
        }),
        signal: controller.signal
      }).finally(() => clearTimeout(timer));
      if (resp.ok) {
        const json = await resp.json();
        const shape = json.trip?.legs?.[0]?.shape;
        const summary = json.trip?.summary;
        if (shape && summary) {
          const geometry = decodePolyline(shape, 6);
          if (geometry.length >= 2) {
            const route = {
              provider: "VALHALLA",
              distanceMeters: Math.max(100, Math.round((summary.length ?? 1) * 1e3)),
              durationSeconds: Math.max(60, Math.round(summary.time ?? 180)),
              geometry
            };
            routeCache.set(key, { route, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
            return route;
          }
        }
      }
    } catch (err) {
      emitStructuredLog("warn", "routing_valhalla_fallback", {
        message: err instanceof Error ? err.message : "Valhalla routing failed"
      });
    }
  }
  const osrmUrl = process.env.OSRM_URL?.trim().replace(/\/+$/, "");
  if (osrmUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(
        `${osrmUrl}/route/v1/driving/${params.fromLng},${params.fromLat};${params.toLng},${params.toLat}?overview=full&geometries=geojson`,
        { signal: controller.signal }
      ).finally(() => clearTimeout(timer));
      if (resp.ok) {
        const json = await resp.json();
        const top = json.routes?.[0];
        if (json.code === "Ok" && top?.geometry?.coordinates && top.geometry.coordinates.length >= 2) {
          const route = {
            provider: "OSRM",
            distanceMeters: Math.max(100, Math.round(top.distance ?? 1e3)),
            durationSeconds: Math.max(60, Math.round(top.duration ?? 180)),
            geometry: top.geometry.coordinates
          };
          routeCache.set(key, { route, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
          return route;
        }
      }
    } catch (err) {
      emitStructuredLog("warn", "routing_osrm_fallback", {
        message: err instanceof Error ? err.message : "OSRM routing failed"
      });
    }
  }
  if (routeCache.size > 250) {
    const oldest = routeCache.keys().next().value;
    if (oldest) routeCache.delete(oldest);
  }
  const fallback = buildOsogboArterialFallback(params.fromLat, params.fromLng, params.toLat, params.toLng);
  routeCache.set(key, { route: fallback, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
  return fallback;
}
var OSOGBO_AREA_COORDINATES, ADDRESS_KEYWORDS, routeCache, ROUTE_CACHE_TTL_MS;
var init_routingService = __esm({
  "src/server/services/routingService.ts"() {
    init_requestLogger();
    OSOGBO_AREA_COORDINATES = {
      "Oke-Fia": { latitude: 7.7758, longitude: 4.5452 },
      Olaiya: { latitude: 7.7689, longitude: 4.5571 },
      "Oja Oba": { latitude: 7.7621, longitude: 4.5635 },
      Alekuwodo: { latitude: 7.7724, longitude: 4.5498 },
      "Dada Estate": { latitude: 7.7845, longitude: 4.5712 },
      "Ring Road / Lameco": { latitude: 7.7892, longitude: 4.5398 },
      Osunjela: { latitude: 7.7512, longitude: 4.5815 }
    };
    ADDRESS_KEYWORDS = [
      { pattern: /gbongan/i, offsetLat: 22e-4, offsetLng: -31e-4 },
      { pattern: /secretariat|government house/i, offsetLat: 35e-4, offsetLng: -18e-4 },
      { pattern: /station road/i, offsetLat: -14e-4, offsetLng: 19e-4 },
      { pattern: /flyover/i, offsetLat: 9e-4, offsetLng: 12e-4 },
      { pattern: /lameco/i, offsetLat: 18e-4, offsetLng: -25e-4 },
      { pattern: /ataoja|palace/i, offsetLat: -16e-4, offsetLng: 21e-4 },
      { pattern: /uniosun|teaching hospital/i, offsetLat: -42e-4, offsetLng: 48e-4 }
    ];
    routeCache = /* @__PURE__ */ new Map();
    ROUTE_CACHE_TTL_MS = 45e3;
  }
});

// src/server/services/dispatchService.ts
import crypto12 from "node:crypto";
async function cancelOpenDispatchForOrder(tx, orderId, reason) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await tx.execute(
    `UPDATE delivery_offers
     SET status = 'CANCELLED', responded_at = COALESCE(responded_at, $1)
     WHERE order_id = $2 AND status = 'PENDING'`,
    [nowIso, orderId]
  );
  await tx.execute(
    `UPDATE dispatch_cycles
     SET status = 'CANCELLED', escalation_reason = $1, updated_at = $2
     WHERE order_id = $3 AND status IN ('SEARCHING', 'NO_RIDERS_AVAILABLE', 'ESCALATED_TO_OPS')`,
    [reason, nowIso, orderId]
  );
  await tx.execute(
    `UPDATE orders
     SET dispatch_status = 'CANCELLED', updated_at = $1
     WHERE id = $2`,
    [nowIso, orderId]
  );
}
async function dispatchOrderWave(orderId, options) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const offerExpiresIso = new Date(Date.now() + 9e4).toISOString();
  const nextWaveIso = new Date(Date.now() + 95e3).toISOString();
  const txResult = await withTransaction(async (tx) => {
    const order = await tx.queryOne(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.fulfilment_method,
              o.delivery_area, o.delivery_address, o.delivery_fee_kobo,
              o.requires_pharmacist_confirmation, o.requires_prescription_validation,
              o.is_demo, b.latitude AS business_lat, b.longitude AS business_lng
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1
       FOR UPDATE OF o`,
      [orderId]
    );
    if (!order) {
      return { dispatched: false, outcome: "ORDER_NOT_FOUND", orderId, offeredRiderIds: [] };
    }
    if (order.payment_status !== "PAID") {
      return { dispatched: false, outcome: "SKIPPED_UNPAID", orderId, offeredRiderIds: [] };
    }
    if (order.fulfilment_method !== "DELIVERY") {
      return { dispatched: false, outcome: "SKIPPED_COLLECTION", orderId, offeredRiderIds: [] };
    }
    if (order.status === "AWAITING_PHARMACY_CONFIRMATION" || order.status === "AWAITING_PRESCRIPTION_VERIFICATION") {
      return { dispatched: false, outcome: "SKIPPED_AWAITING_PHARMACY", orderId, offeredRiderIds: [] };
    }
    if (["CANCELLED", "REJECTED", "DELIVERED", "REFUND_PENDING", "REFUNDED"].includes(order.status)) {
      return { dispatched: false, outcome: "SKIPPED_INACTIVE_ORDER", orderId, offeredRiderIds: [] };
    }
    if (!["READY", "READY_FOR_DISPATCH", "ACCEPTED", "PREPARING"].includes(order.status)) {
      return { dispatched: false, outcome: "SKIPPED_NOT_READY", orderId, offeredRiderIds: [] };
    }
    const existingDelivery = await tx.queryOne(
      "SELECT id, rider_id, status FROM delivery_requests WHERE order_id = $1 LIMIT 1",
      [orderId]
    );
    if (existingDelivery && (existingDelivery.rider_id !== null || ["PICKED_UP", "IN_TRANSIT", "DELIVERED"].includes(existingDelivery.status))) {
      return { dispatched: false, outcome: "SKIPPED_ALREADY_ASSIGNED", orderId, offeredRiderIds: [] };
    }
    await tx.execute(
      `UPDATE delivery_offers
       SET status = 'EXPIRED', responded_at = COALESCE(responded_at, $1)
       WHERE order_id = $2 AND status = 'PENDING' AND expires_at <= $1`,
      [nowIso, orderId]
    );
    const activeOffer = await tx.queryOne(
      `SELECT id FROM delivery_offers
       WHERE order_id = $1 AND status = 'PENDING' AND expires_at > $2
       LIMIT 1`,
      [orderId, nowIso]
    );
    if (activeOffer) {
      return { dispatched: false, outcome: "DUPLICATE_SKIPPED_EXISTING_OFFER", orderId, offeredRiderIds: [] };
    }
    let cycle = await tx.queryOne("SELECT id, current_wave, current_radius_meters, status FROM dispatch_cycles WHERE order_id = $1 LIMIT 1", [
      orderId
    ]);
    if (cycle?.status === "ASSIGNED") {
      return { dispatched: false, outcome: "SKIPPED_ALREADY_ASSIGNED", orderId, offeredRiderIds: [] };
    }
    if (cycle && cycle.status === "SEARCHING" && !options?.forceRetry) {
      return {
        dispatched: false,
        outcome: "DUPLICATE_SKIPPED_EXISTING_OFFER",
        orderId,
        dispatchCycleId: cycle.id,
        wave: toInt(cycle.current_wave, 1),
        offeredRiderIds: []
      };
    }
    const nextWave = cycle ? Math.min(3, toInt(cycle.current_wave, 0) + 1) : 1;
    const nextRadius = nextWave === 1 ? 2500 : nextWave === 2 ? 5e3 : 1e4;
    const cycleId = cycle?.id || crypto12.randomUUID();
    const isDemo = toBool(order.is_demo);
    const pickupCoords = order.business_lat != null && order.business_lng != null ? { latitude: toNum(order.business_lat), longitude: toNum(order.business_lng) } : resolveOsogboDestinationCoordinates(order.delivery_area);
    const ridersRes = await tx.query(
      `SELECT rp.id, rp.operating_area, rp.declined_offers_count, rp.expired_offers_count,
              rll.latitude, rll.longitude
       FROM rider_profiles rp
       LEFT JOIN rider_latest_location rll ON rll.rider_id = rp.id
       WHERE rp.verification_status = 'APPROVED'
         AND rp.availability_status = 'ONLINE'
         AND rp.suspended_at IS NULL
         AND rp.is_demo = $1
         AND NOT EXISTS (
           SELECT 1 FROM delivery_requests dr
           WHERE dr.rider_id = rp.id
             AND dr.status IN ('ASSIGNED', 'PICKED_UP', 'IN_TRANSIT')
         )
         AND NOT EXISTS (
           SELECT 1 FROM delivery_offers dof
           WHERE dof.order_id = $2
             AND dof.rider_id = rp.id
             AND dof.status IN ('PENDING', 'DECLINED', 'ACCEPTED')
         )`,
      [isDemo, orderId]
    );
    const ranked = ridersRes.rows.map((r) => {
      const riderCoords = r.latitude != null && r.longitude != null ? { latitude: toNum(r.latitude), longitude: toNum(r.longitude) } : resolveOsogboDestinationCoordinates(r.operating_area || "Oke-Fia");
      const distanceMeters = Math.round(
        haversineDistanceMeters(pickupCoords.latitude, pickupCoords.longitude, riderCoords.latitude, riderCoords.longitude)
      );
      const areaMatchBonus = r.operating_area && r.operating_area.toLowerCase() === order.delivery_area.toLowerCase() ? -400 : 0;
      const penalty = (toInt(r.declined_offers_count) + toInt(r.expired_offers_count)) * 250;
      return {
        riderId: r.id,
        distanceMeters: Math.max(150, distanceMeters),
        score: distanceMeters + areaMatchBonus + penalty
      };
    }).sort((a, b) => a.score - b.score).slice(0, 3);
    const snapshotJson = JSON.stringify(ranked);
    const hasCandidates = ranked.length > 0;
    const cycleStatus = hasCandidates ? "SEARCHING" : "NO_RIDERS_AVAILABLE";
    const orderDispatchStatus = hasCandidates ? "WAVE_DISPATCHED" : "NO_RIDERS_AVAILABLE";
    if (!cycle) {
      await tx.execute(
        `INSERT INTO dispatch_cycles (
          id, order_id, current_wave, current_radius_meters, status, is_demo,
          started_at, next_wave_at, candidates_snapshot_json, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
        [cycleId, orderId, nextWave, nextRadius, cycleStatus, isDemo, nowIso, nextWaveIso, snapshotJson, nowIso]
      );
    } else {
      await tx.execute(
        `UPDATE dispatch_cycles
         SET current_wave = $1, current_radius_meters = $2, status = $3,
             next_wave_at = $4, candidates_snapshot_json = $5::jsonb,
             escalation_reason = $6, updated_at = $7
         WHERE id = $8`,
        [
          nextWave,
          nextRadius,
          cycleStatus,
          nextWaveIso,
          snapshotJson,
          hasCandidates ? null : "No approved online riders matched in current wave",
          nowIso,
          cycleId
        ]
      );
    }
    const offeredRiderIds = [];
    const estimatedEarningsKobo = Math.max(5e4, Math.round(toInt(order.delivery_fee_kobo, 7e4) * 0.85));
    for (const cand of ranked) {
      const idempotencyKey = `wave:${cycleId}:${nextWave}:${cand.riderId}`;
      const estimatedSeconds = Math.max(120, Math.round(cand.distanceMeters / 1e3 / 25 * 3600));
      await tx.execute(
        `INSERT INTO delivery_offers (
          id, dispatch_cycle_id, order_id, rider_id, dispatch_wave, dispatch_source,
          status, estimated_pickup_seconds, estimated_pickup_distance_meters,
          estimated_earnings_kobo, ranking_summary, idempotency_key,
          created_at, expires_at
        ) VALUES ($1, $2, $3, $4, $5, 'AUTO_WAVE', 'PENDING', $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          crypto12.randomUUID(),
          cycleId,
          orderId,
          cand.riderId,
          nextWave,
          estimatedSeconds,
          cand.distanceMeters,
          estimatedEarningsKobo,
          `Score ${cand.score} (${cand.distanceMeters}m to pickup)`,
          idempotencyKey,
          nowIso,
          offerExpiresIso
        ]
      );
      offeredRiderIds.push(cand.riderId);
    }
    await tx.execute(
      `UPDATE orders
       SET dispatch_status = $1,
           dispatched_at = COALESCE(dispatched_at, $2),
           updated_at = $2
       WHERE id = $3`,
      [orderDispatchStatus, nowIso, orderId]
    );
    await tx.execute(
      `INSERT INTO dispatch_audit_events (
        id, dispatch_cycle_id, order_id, event_type, dispatch_wave, details_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        crypto12.randomUUID(),
        cycleId,
        orderId,
        hasCandidates ? "WAVE_DISPATCHED" : "NO_RIDERS_AVAILABLE",
        nextWave,
        JSON.stringify({
          offeredCount: offeredRiderIds.length,
          radiusMeters: nextRadius,
          orderNumber: order.order_number
        }),
        nowIso
      ]
    );
    return {
      dispatched: hasCandidates,
      outcome: hasCandidates ? "WAVE_DISPATCHED" : "NO_RIDERS_AVAILABLE",
      orderId,
      dispatchCycleId: cycleId,
      wave: nextWave,
      offeredRiderIds,
      orderNumber: order.order_number,
      deliveryArea: order.delivery_area
    };
  });
  if (txResult.outcome === "WAVE_DISPATCHED") {
    for (const riderId of txResult.offeredRiderIds) {
      publishRealtimeEvent(`rider:${riderId}`, "offer:created", {
        orderId,
        orderNumber: txResult.orderNumber,
        dispatchCycleId: txResult.dispatchCycleId,
        wave: txResult.wave,
        deliveryArea: txResult.deliveryArea
      });
    }
    publishRealtimeEvent(`order:${orderId}`, "dispatch:wave_started", {
      orderId,
      dispatchCycleId: txResult.dispatchCycleId,
      wave: txResult.wave,
      status: "SEARCHING"
    });
  } else if (txResult.outcome === "NO_RIDERS_AVAILABLE") {
    publishRealtimeEvent(`order:${orderId}`, "dispatch:searching", {
      orderId,
      dispatchCycleId: txResult.dispatchCycleId,
      status: "NO_RIDERS_AVAILABLE"
    });
    emitStructuredLog("warn", "dispatch_no_riders_available", {
      requestId: options?.requestId,
      orderId,
      dispatchCycleId: txResult.dispatchCycleId,
      wave: txResult.wave
    });
  }
  return {
    dispatched: txResult.dispatched,
    outcome: txResult.outcome,
    orderId: txResult.orderId,
    dispatchCycleId: txResult.dispatchCycleId,
    wave: txResult.wave,
    offeredRiderIds: txResult.offeredRiderIds
  };
}
async function retryOrderDispatch(orderId, requestId) {
  return dispatchOrderWave(orderId, { requestId, forceRetry: true });
}
async function markOrderDispatchFailed(orderId, reason, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  try {
    const db = getDb();
    await db.execute(
      `UPDATE orders SET dispatch_status = 'DISPATCH_FAILED', updated_at = $1 WHERE id = $2`,
      [nowIso, orderId]
    );
    await db.execute(
      `INSERT INTO dispatch_audit_events (id, dispatch_cycle_id, order_id, event_type, details_json, created_at)
       VALUES ($1, NULL, $2, 'DISPATCH_FAILED', $3::jsonb, $4)`,
      [crypto12.randomUUID(), orderId, JSON.stringify({ reason: reason.slice(0, 300) }), nowIso]
    );
  } catch (err) {
    emitStructuredLog("error", "dispatch_failure_record_error", {
      requestId,
      orderId,
      message: err instanceof Error ? err.message : String(err)
    });
  }
}
var init_dispatchService = __esm({
  "src/server/services/dispatchService.ts"() {
    init_client();
    init_requestLogger();
    init_realtimeService();
    init_routingService();
  }
});

// src/server/services/walletCheckoutService.ts
import crypto13 from "node:crypto";
async function getSettlementPolicy(executor) {
  const db = executor ?? getDb();
  const defaults = getWalletSettlementDefaults();
  const rows = await db.query(
    `SELECT key, value FROM system_configurations
     WHERE key IN ('merchant_commission_bps', 'merchant_withdrawal_fee_kobo', 'settlement_release_trigger')`
  );
  const map = new Map(rows.rows.map((r) => [r.key, r.value]));
  const commissionRaw = Number(map.get("merchant_commission_bps"));
  const feeRaw = Number(map.get("merchant_withdrawal_fee_kobo"));
  return {
    commissionBps: Number.isFinite(commissionRaw) && commissionRaw >= 0 && commissionRaw <= 3e3 ? Math.round(commissionRaw) : defaults.commissionBps,
    withdrawalFeeKobo: Number.isFinite(feeRaw) && feeRaw >= 0 && feeRaw <= 5e5 ? Math.round(feeRaw) : defaults.withdrawalFeeKobo,
    releaseTrigger: map.get("settlement_release_trigger")?.trim() || "DELIVERED"
  };
}
function calculateMerchantEarningsSplit(subtotalKobo, commissionBps) {
  const grossSubtotalKobo = Math.max(0, Math.round(subtotalKobo));
  const platformCommissionKobo = Math.round(grossSubtotalKobo * commissionBps / 1e4);
  const netMerchantKobo = Math.max(0, grossSubtotalKobo - platformCommissionKobo);
  return {
    grossSubtotalKobo,
    platformCommissionKobo,
    netMerchantKobo
  };
}
async function settleOrderWithCustomerWalletTx(tx, params) {
  const order = await tx.queryOne(
    `SELECT o.*, b.organisation_id, b.name AS business_name
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     WHERE o.id = $1
     LIMIT 1
     FOR UPDATE OF o`,
    [params.orderId]
  );
  if (!order) {
    throw new NotFoundError("Order not found.");
  }
  if (order.customer_id !== params.customerId) {
    throw new ForbiddenError("Cannot pay for another customer\u2019s order.");
  }
  if (order.payment_status === "PAID") {
    throw new ConflictError("Order is already paid.");
  }
  if (order.payment_status === "REFUNDED" || order.status === "CANCELLED" || order.status === "REJECTED") {
    throw new ConflictError("This order can no longer be paid.");
  }
  const totalKobo = toInt(order.total_kobo);
  const subtotalKobo = toInt(order.subtotal_kobo);
  const deliveryFeeKobo = toInt(order.delivery_fee_kobo);
  const serviceFeeKobo = toInt(order.service_fee_kobo);
  if (totalKobo <= 0) {
    throw new ConflictError("Order total must be positive to pay from wallet.");
  }
  const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
  const customerEnsured = await ensureWalletWithLedgerAccountsTx(tx, "CUSTOMER", order.customer_id);
  const merchantEnsured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", order.business_id);
  const lockedCustomerWallet = await tx.queryOne("SELECT status, freeze_reason, available_balance_kobo FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE", [
    customerEnsured.wallet.id
  ]);
  if (lockedCustomerWallet?.status === "FROZEN") {
    throw new ConflictError(
      `Your N\xEDt\xF2s\xED Wallet is currently frozen${lockedCustomerWallet.freeze_reason ? `: ${lockedCustomerWallet.freeze_reason}` : "."}`
    );
  }
  const availableKobo = toInt(lockedCustomerWallet?.available_balance_kobo ?? 0);
  if (availableKobo < totalKobo) {
    const shortfallNaira = ((totalKobo - availableKobo) / 100).toLocaleString("en-NG", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    const availNaira = (availableKobo / 100).toLocaleString("en-NG", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    throw new ConflictError(
      `Insufficient wallet balance (available: \u20A6${availNaira}). Fund your wallet with at least \u20A6${shortfallNaira} to complete this order.`
    );
  }
  const policy = await getSettlementPolicy(tx);
  const split = calculateMerchantEarningsSplit(subtotalKobo, policy.commissionBps);
  const platformRevenueKobo = split.platformCommissionKobo + deliveryFeeKobo + serviceFeeKobo;
  const paymentRef = order.payment_reference.startsWith("WAL-") ? order.payment_reference : `WAL-NIT-${Date.now().toString(36).toUpperCase().slice(-5)}${crypto13.randomBytes(3).toString("hex").toUpperCase()}`;
  const lines = [
    {
      ledgerAccountId: customerEnsured.ledgerAccounts.availableId,
      entryType: "DEBIT",
      amountKobo: totalKobo,
      bucket: "AVAILABLE",
      walletId: customerEnsured.wallet.id
    }
  ];
  if (split.netMerchantKobo > 0) {
    lines.push({
      ledgerAccountId: merchantEnsured.ledgerAccounts.pendingId,
      entryType: "CREDIT",
      amountKobo: split.netMerchantKobo,
      bucket: "PENDING",
      walletId: merchantEnsured.wallet.id
    });
  }
  if (platformRevenueKobo > 0) {
    lines.push({
      ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
      entryType: "CREDIT",
      amountKobo: platformRevenueKobo,
      bucket: "PLATFORM"
    });
  }
  const txResult = await postBalancedLedgerTransactionTx(tx, {
    primaryWalletId: customerEnsured.wallet.id,
    transactionType: "ORDER_DEBIT",
    reference: `ORD-PAY-${order.id}`,
    externalReference: paymentRef,
    amountKobo: totalKobo,
    feeKobo: 0,
    netAmountKobo: totalKobo,
    direction: "DEBIT",
    orderId: order.id,
    narration: `Wallet checkout for order ${order.order_number} (${order.business_name})`,
    metadata: {
      orderNumber: order.order_number,
      businessId: order.business_id,
      netMerchantKobo: split.netMerchantKobo,
      platformCommissionKobo: split.platformCommissionKobo,
      deliveryFeeKobo,
      serviceFeeKobo
    },
    lines
  });
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await tx.execute(
    `INSERT INTO merchant_order_earnings (
       id, order_id, business_id, organisation_id, wallet_id,
       gross_subtotal_kobo, platform_commission_kobo, net_merchant_kobo,
       settlement_status, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $9)
     ON CONFLICT (order_id) DO NOTHING`,
    [
      `earn-${crypto13.randomUUID()}`,
      order.id,
      order.business_id,
      order.organisation_id,
      merchantEnsured.wallet.id,
      split.grossSubtotalKobo,
      split.platformCommissionKobo,
      split.netMerchantKobo,
      nowIso
    ]
  );
  await tx.execute(
    `UPDATE payments
     SET provider = 'WALLET',
         reference = $1,
         status = 'PAID',
         gateway_transaction_id = $2,
         paid_at = $3,
         reconciliation_status = 'RECONCILED',
         last_error_code = NULL,
         last_error_message = NULL,
         updated_at = $3
     WHERE order_id = $4`,
    [paymentRef, txResult.transaction.id, nowIso, order.id]
  );
  const requiresPharm = toBool(order.requires_pharmacist_confirmation);
  const requiresRx = toBool(order.requires_prescription_validation);
  let nextStatus = order.status === "PAYMENT_FAILED" ? "PENDING" : order.status;
  let shouldAutoDispatch = false;
  if (nextStatus === "PENDING") {
    if (requiresRx) {
      nextStatus = "AWAITING_PRESCRIPTION_VERIFICATION";
    } else if (requiresPharm) {
      nextStatus = "AWAITING_PHARMACY_CONFIRMATION";
    } else if (order.fulfilment_method === "DELIVERY") {
      nextStatus = "ACCEPTED";
      shouldAutoDispatch = true;
    }
  }
  await tx.execute(
    `UPDATE orders
     SET payment_provider = 'WALLET',
         payment_reference = $1,
         payment_status = 'PAID',
         status = $2,
         updated_at = $3
     WHERE id = $4`,
    [paymentRef, nextStatus, nowIso, order.id]
  );
  await tx.execute(
    "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [
      crypto13.randomUUID(),
      order.id,
      nextStatus,
      `Paid instantly from N\xEDt\xF2s\xED Wallet (${txResult.transaction.reference}).`,
      params.actorName,
      nowIso
    ]
  );
  const staffRes = await tx.query(
    "SELECT user_id FROM organisation_memberships WHERE organisation_id = $1",
    [order.organisation_id]
  );
  return {
    walletTxId: txResult.transaction.id,
    customerWalletId: customerEnsured.wallet.id,
    merchantWalletId: merchantEnsured.wallet.id,
    organisationId: order.organisation_id,
    businessName: order.business_name,
    orderNumber: order.order_number,
    totalKobo,
    shouldAutoDispatch,
    nextStatus,
    staffIds: staffRes.rows.map((r) => r.user_id)
  };
}
async function payExistingOrderWithWallet(customer, orderId, requestId) {
  const result = await withTransaction(
    (tx) => settleOrderWithCustomerWalletTx(tx, {
      customerId: customer.id,
      orderId,
      requestId,
      actorName: customer.fullName
    })
  );
  await notifyPostWalletOrderPayment({
    orderId,
    customerId: customer.id,
    result,
    requestId
  });
  const { hydrateOrders: hydrateOrders2 } = await Promise.resolve().then(() => (init_orderService(), orderService_exports));
  const row = await getDb().queryOne(
    `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
            b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
     FROM orders o
     JOIN users u ON u.id = o.customer_id
     JOIN businesses b ON b.id = o.business_id
     WHERE o.id = $1`,
    [orderId]
  );
  return (await hydrateOrders2([row]))[0];
}
async function notifyPostWalletOrderPayment(params) {
  const { orderId, customerId, result, requestId } = params;
  for (const userId of result.staffIds) {
    await createNotificationSafe({
      userId,
      title: `Paid order ${result.orderNumber}`,
      message: "Verified N\xEDt\xF2s\xED Wallet payment received. Ready for team review and fulfillment.",
      category: "ORDER"
    });
  }
  await createNotificationSafe({
    userId: customerId,
    title: `Wallet payment confirmed for ${result.orderNumber}`,
    message: `Your order w\xE0 n\xEDt\xF2s\xED! ${result.businessName} has received it.`,
    category: "ORDER"
  });
  await emitBusinessNewOrderAlert(orderId, { requestId });
  publishRealtimeEvent(`order:${orderId}`, "order:payment_confirmed", {
    orderId,
    orderStatus: result.nextStatus,
    paymentStatus: "PAID"
  });
  publishRealtimeEvent(`user:${customerId}`, "wallet:updated", {
    walletId: result.customerWalletId,
    reason: "order_paid"
  });
  publishRealtimeEvent(`org:${result.organisationId}`, "merchant_wallet:updated", {
    walletId: result.merchantWalletId,
    reason: "pending_earning_added"
  });
  if (result.shouldAutoDispatch) {
    try {
      await dispatchOrderWave(orderId, { requestId });
    } catch (err) {
      await markOrderDispatchFailed(
        orderId,
        err instanceof Error ? err.message : "Auto-dispatch failed after wallet payment",
        requestId
      );
    }
  }
  await flushRealtimeBroadcasts();
  await recordAuditLogSafe({
    actorId: customerId,
    actorRole: "CUSTOMER",
    action: "WALLET_ORDER_PAID",
    entityType: "ORDER",
    entityId: orderId,
    requestId,
    details: `Order ${result.orderNumber} paid with N\xEDt\xF2s\xED Wallet (${result.totalKobo} kobo)`,
    metadata: { walletTxId: result.walletTxId, totalKobo: result.totalKobo }
  });
}
async function recordMerchantPendingEarningsForPaidOrderTx(tx, orderId, nowIso) {
  const existing = await tx.queryOne(
    "SELECT id FROM merchant_order_earnings WHERE order_id = $1 LIMIT 1",
    [orderId]
  );
  if (existing) return;
  const order = await tx.queryOne(
    `SELECT o.id, o.order_number, o.business_id, b.organisation_id,
            o.subtotal_kobo, o.delivery_fee_kobo, o.service_fee_kobo, o.total_kobo,
            o.payment_provider, o.payment_reference
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     WHERE o.id = $1 LIMIT 1`,
    [orderId]
  );
  if (!order) return;
  const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
  const merchantEnsured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", order.business_id);
  const policy = await getSettlementPolicy(tx);
  const subtotalKobo = toInt(order.subtotal_kobo);
  const deliveryFeeKobo = toInt(order.delivery_fee_kobo);
  const serviceFeeKobo = toInt(order.service_fee_kobo);
  const totalKobo = toInt(order.total_kobo);
  if (totalKobo <= 0) return;
  const split = calculateMerchantEarningsSplit(subtotalKobo, policy.commissionBps);
  const platformRevenueKobo = totalKobo - split.netMerchantKobo;
  const lines = [
    {
      ledgerAccountId: sysAccounts.EXTERNAL_GATEWAY_ESCROW,
      entryType: "DEBIT",
      amountKobo: totalKobo,
      bucket: "PLATFORM"
    }
  ];
  if (split.netMerchantKobo > 0) {
    lines.push({
      ledgerAccountId: merchantEnsured.ledgerAccounts.pendingId,
      entryType: "CREDIT",
      amountKobo: split.netMerchantKobo,
      bucket: "PENDING",
      walletId: merchantEnsured.wallet.id
    });
  }
  if (platformRevenueKobo > 0) {
    lines.push({
      ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
      entryType: "CREDIT",
      amountKobo: platformRevenueKobo,
      bucket: "PLATFORM"
    });
  }
  await postBalancedLedgerTransactionTx(tx, {
    primaryWalletId: merchantEnsured.wallet.id,
    transactionType: "MERCHANT_EARNING_PENDING",
    reference: `ERN-PND-${order.id}`,
    externalReference: order.payment_reference,
    amountKobo: Math.max(1, split.netMerchantKobo || totalKobo),
    feeKobo: split.platformCommissionKobo,
    netAmountKobo: split.netMerchantKobo,
    direction: "CREDIT",
    orderId: order.id,
    narration: `Pending order earnings from ${order.order_number} (${order.payment_provider})`,
    metadata: {
      commissionBps: policy.commissionBps,
      grossSubtotalKobo: split.grossSubtotalKobo,
      platformCommissionKobo: split.platformCommissionKobo,
      netMerchantKobo: split.netMerchantKobo
    },
    allowFrozenCredit: true,
    lines
  });
  await tx.execute(
    `INSERT INTO merchant_order_earnings (
       id, order_id, business_id, organisation_id, wallet_id,
       gross_subtotal_kobo, platform_commission_kobo, net_merchant_kobo,
       settlement_status, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $9)
     ON CONFLICT (order_id) DO NOTHING`,
    [
      `earn-${crypto13.randomUUID()}`,
      order.id,
      order.business_id,
      order.organisation_id,
      merchantEnsured.wallet.id,
      split.grossSubtotalKobo,
      split.platformCommissionKobo,
      split.netMerchantKobo,
      nowIso
    ]
  );
}
async function releaseMerchantOrderEarningsTx(tx, orderId, nowIso) {
  const earning = await tx.queryOne("SELECT * FROM merchant_order_earnings WHERE order_id = $1 LIMIT 1 FOR UPDATE", [orderId]);
  if (!earning || earning.settlement_status !== "PENDING") {
    return { released: false };
  }
  const order = await tx.queryOne(
    "SELECT order_number, payment_status FROM orders WHERE id = $1 LIMIT 1",
    [orderId]
  );
  if (!order || order.payment_status !== "PAID" && order.payment_status !== "PARTIALLY_REFUNDED") {
    return { released: false };
  }
  const releasableKobo = Math.max(
    0,
    toInt(earning.net_merchant_kobo) - toInt(earning.refunded_merchant_kobo)
  );
  if (releasableKobo > 0) {
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", earning.business_id);
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: earning.wallet_id,
      transactionType: "MERCHANT_SETTLEMENT_RELEASE",
      reference: `ERN-REL-${orderId}`,
      amountKobo: releasableKobo,
      feeKobo: 0,
      netAmountKobo: releasableKobo,
      direction: "INTERNAL",
      orderId,
      narration: `Settlement released for delivered order ${order.order_number}`,
      allowFrozenCredit: true,
      lines: [
        {
          ledgerAccountId: ensured.ledgerAccounts.pendingId,
          entryType: "DEBIT",
          amountKobo: releasableKobo,
          bucket: "PENDING",
          walletId: earning.wallet_id
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "CREDIT",
          amountKobo: releasableKobo,
          bucket: "AVAILABLE",
          walletId: earning.wallet_id
        }
      ]
    });
  }
  await tx.execute(
    `UPDATE merchant_order_earnings
     SET settlement_status = 'RELEASED',
         released_at = $1,
         updated_at = $1
     WHERE id = $2`,
    [nowIso, earning.id]
  );
  return {
    released: true,
    organisationId: earning.organisation_id,
    netReleasedKobo: releasableKobo
  };
}
async function processOrderRefundWithLedger(actor, orderId, params, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const outcome = await withTransaction(async (tx) => {
    const order = await tx.queryOne(
      `SELECT o.id, o.order_number, o.customer_id, o.business_id, o.total_kobo,
              COALESCE(o.refunded_kobo, 0) AS refunded_kobo,
              o.payment_status, o.payment_provider, o.status, b.organisation_id
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1
       FOR UPDATE OF o`,
      [orderId]
    );
    if (!order) throw new NotFoundError("Order not found.");
    if (order.payment_status !== "PAID" && order.payment_status !== "PARTIALLY_REFUNDED") {
      throw new ConflictError("Only paid or partially refunded orders can be refunded.");
    }
    const totalKobo = toInt(order.total_kobo);
    const alreadyRefunded = toInt(order.refunded_kobo);
    const remainingRefundable = totalKobo - alreadyRefunded;
    if (remainingRefundable <= 0) {
      throw new ConflictError("This order has already been fully refunded.");
    }
    const targetRefundKobo = params.amountKobo !== void 0 ? Math.round(params.amountKobo) : remainingRefundable;
    if (!Number.isInteger(targetRefundKobo) || targetRefundKobo <= 0) {
      throw new ConflictError("Refund amount must be a positive integer kobo value.");
    }
    if (targetRefundKobo > remainingRefundable) {
      throw new ConflictError(
        `Refund amount exceeds remaining refundable balance (\u20A6${(remainingRefundable / 100).toFixed(2)}).`
      );
    }
    const newTotalRefunded = alreadyRefunded + targetRefundKobo;
    const isFullRefund = newTotalRefunded >= totalKobo;
    const nextPaymentStatus = isFullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED";
    const creditWallet = order.payment_provider === "WALLET" || params.refundDestination === "WALLET";
    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const customerEnsured = await ensureWalletWithLedgerAccountsTx(tx, "CUSTOMER", order.customer_id);
    const merchantEnsured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", order.business_id);
    const earning = await tx.queryOne("SELECT * FROM merchant_order_earnings WHERE order_id = $1 LIMIT 1 FOR UPDATE", [orderId]);
    let debitFromPendingKobo = 0;
    let debitFromAvailableKobo = 0;
    let merchantClawbackShortfallKobo = 0;
    let merchantTargetReversal = 0;
    if (earning) {
      const remainingMerchantShare = Math.max(
        0,
        toInt(earning.net_merchant_kobo) - toInt(earning.refunded_merchant_kobo)
      );
      if (isFullRefund) {
        merchantTargetReversal = remainingMerchantShare;
      } else {
        merchantTargetReversal = Math.min(
          remainingMerchantShare,
          Math.round(remainingMerchantShare * targetRefundKobo / remainingRefundable)
        );
      }
      if (merchantTargetReversal > 0) {
        const merchantWalletRow = await tx.queryOne(
          "SELECT available_balance_kobo, pending_balance_kobo FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE",
          [merchantEnsured.wallet.id]
        );
        const avail = toInt(merchantWalletRow.available_balance_kobo);
        const pend = toInt(merchantWalletRow.pending_balance_kobo);
        if (earning.settlement_status === "PENDING" && pend > 0) {
          debitFromPendingKobo = Math.min(pend, merchantTargetReversal);
        }
        const stillNeeded = merchantTargetReversal - debitFromPendingKobo;
        if (stillNeeded > 0 && avail > 0) {
          debitFromAvailableKobo = Math.min(avail, stillNeeded);
        }
        merchantClawbackShortfallKobo = merchantTargetReversal - debitFromPendingKobo - debitFromAvailableKobo;
      }
    }
    const platformReversalKobo = targetRefundKobo - debitFromPendingKobo - debitFromAvailableKobo;
    const debitLines = [];
    if (debitFromPendingKobo > 0) {
      debitLines.push({
        ledgerAccountId: merchantEnsured.ledgerAccounts.pendingId,
        entryType: "DEBIT",
        amountKobo: debitFromPendingKobo,
        bucket: "PENDING",
        walletId: merchantEnsured.wallet.id
      });
    }
    if (debitFromAvailableKobo > 0) {
      debitLines.push({
        ledgerAccountId: merchantEnsured.ledgerAccounts.availableId,
        entryType: "DEBIT",
        amountKobo: debitFromAvailableKobo,
        bucket: "AVAILABLE",
        walletId: merchantEnsured.wallet.id
      });
    }
    if (platformReversalKobo > 0) {
      debitLines.push({
        ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
        entryType: "DEBIT",
        amountKobo: platformReversalKobo,
        bucket: "PLATFORM"
      });
    }
    const refundTxRef = `RFD-${orderId}-${newTotalRefunded}`;
    if (creditWallet) {
      await postBalancedLedgerTransactionTx(tx, {
        primaryWalletId: customerEnsured.wallet.id,
        transactionType: "REFUND_CREDIT",
        reference: refundTxRef,
        amountKobo: targetRefundKobo,
        feeKobo: 0,
        netAmountKobo: targetRefundKobo,
        direction: "CREDIT",
        orderId,
        narration: `${isFullRefund ? "Full" : "Partial"} refund for order ${order.order_number}: ${params.reason}`,
        allowFrozenCredit: true,
        metadata: {
          reason: params.reason,
          merchantClawbackShortfallKobo,
          refundedBy: actor.id
        },
        lines: [
          ...debitLines,
          {
            ledgerAccountId: customerEnsured.ledgerAccounts.availableId,
            entryType: "CREDIT",
            amountKobo: targetRefundKobo,
            bucket: "AVAILABLE",
            walletId: customerEnsured.wallet.id
          }
        ]
      });
    } else if (debitFromPendingKobo + debitFromAvailableKobo > 0) {
      const merchantDebitTotal = debitFromPendingKobo + debitFromAvailableKobo;
      await postBalancedLedgerTransactionTx(tx, {
        primaryWalletId: merchantEnsured.wallet.id,
        transactionType: "MERCHANT_REFUND_REVERSAL",
        reference: `RFD-EXT-${orderId}-${newTotalRefunded}`,
        amountKobo: merchantDebitTotal,
        feeKobo: 0,
        netAmountKobo: merchantDebitTotal,
        direction: "DEBIT",
        orderId,
        narration: `Merchant share reversed for refunded order ${order.order_number}`,
        allowFrozenCredit: true,
        lines: [
          ...debitLines.filter((l) => Boolean(l.walletId)),
          {
            ledgerAccountId: sysAccounts.EXTERNAL_GATEWAY_ESCROW,
            entryType: "CREDIT",
            amountKobo: merchantDebitTotal,
            bucket: "PLATFORM"
          }
        ]
      });
    }
    if (earning) {
      const nextRefundedMerchant = toInt(earning.refunded_merchant_kobo) + debitFromPendingKobo + debitFromAvailableKobo;
      const nextEarningStatus = isFullRefund || nextRefundedMerchant >= toInt(earning.net_merchant_kobo) ? "REVERSED" : "PARTIALLY_REVERSED";
      await tx.execute(
        `UPDATE merchant_order_earnings
         SET refunded_merchant_kobo = $1,
             settlement_status = $2,
             updated_at = $3
         WHERE id = $4`,
        [nextRefundedMerchant, nextEarningStatus, nowIso, earning.id]
      );
    }
    await tx.execute(
      `UPDATE payments
       SET status = $1, refunded_kobo = $2, updated_at = $3
       WHERE order_id = $4`,
      [nextPaymentStatus, newTotalRefunded, nowIso, orderId]
    );
    const nextOrderStatus = isFullRefund ? "CANCELLED" : order.status;
    await tx.execute(
      `UPDATE orders
       SET payment_status = $1,
           refunded_kobo = $2,
           status = $3,
           updated_at = $4
       WHERE id = $5`,
      [nextPaymentStatus, newTotalRefunded, nextOrderStatus, nowIso, orderId]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        crypto13.randomUUID(),
        orderId,
        nextOrderStatus,
        `${isFullRefund ? "Full" : "Partial"} refund of \u20A6${(targetRefundKobo / 100).toFixed(2)} ${creditWallet ? "credited to wallet" : "processed"}: ${params.reason}`,
        actor.fullName,
        nowIso
      ]
    );
    await recordAuditLogSafe(
      {
        actor,
        action: "PAYMENT_REFUNDED",
        entityType: "ORDER",
        entityId: orderId,
        requestId,
        details: `${isFullRefund ? "Full" : "Partial"} refund \u20A6${(targetRefundKobo / 100).toFixed(2)} (${creditWallet ? "WALLET" : order.payment_provider}): ${params.reason}`,
        metadata: {
          refundedThisCallKobo: targetRefundKobo,
          totalRefundedKobo: newTotalRefunded,
          creditedToWallet: creditWallet,
          merchantClawbackShortfallKobo
        }
      },
      tx
    );
    return {
      customerId: order.customer_id,
      orderNumber: order.order_number,
      organisationId: order.organisation_id,
      customerWalletId: customerEnsured.wallet.id,
      merchantWalletId: merchantEnsured.wallet.id,
      status: nextPaymentStatus,
      refundedThisCallKobo: targetRefundKobo,
      totalRefundedKobo: newTotalRefunded,
      creditedToWallet: creditWallet
    };
  });
  await createNotificationSafe({
    userId: outcome.customerId,
    title: `Refund processed for ${outcome.orderNumber}`,
    message: outcome.creditedToWallet ? `\u20A6${(outcome.refundedThisCallKobo / 100).toFixed(2)} has been credited to your N\xEDt\xF2s\xED Wallet. Reason: ${params.reason}` : params.reason,
    category: "ORDER"
  });
  if (outcome.creditedToWallet) {
    publishRealtimeEvent(`user:${outcome.customerId}`, "wallet:updated", {
      walletId: outcome.customerWalletId,
      reason: "refund_credited"
    });
  }
  publishRealtimeEvent(`org:${outcome.organisationId}`, "merchant_wallet:updated", {
    walletId: outcome.merchantWalletId,
    reason: "order_refunded"
  });
  publishRealtimeEvent(`order:${orderId}`, "order:status_updated", {
    orderId,
    paymentStatus: outcome.status
  });
  await flushRealtimeBroadcasts();
  return {
    status: outcome.status,
    refundedThisCallKobo: outcome.refundedThisCallKobo,
    totalRefundedKobo: outcome.totalRefundedKobo,
    creditedToWallet: outcome.creditedToWallet
  };
}
var init_walletCheckoutService = __esm({
  "src/server/services/walletCheckoutService.ts"() {
    init_client();
    init_env();
    init_errorHandler();
    init_ledgerService();
    init_adminService();
    init_jobScheduler();
    init_businessAlertService();
    init_dispatchService();
    init_realtimeService();
  }
});

// src/server/services/deliveryService.ts
import crypto14 from "node:crypto";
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
    [crypto14.randomUUID(), orderId, matched.id, nowIso, nowIso]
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
    let settlementReleased = false;
    if (input.status === "DELIVERED") {
      await tx.execute("UPDATE orders SET status = 'DELIVERED', updated_at = $1 WHERE id = $2", [nowIso, orderId]);
      const releaseRes = await releaseMerchantOrderEarningsTx(tx, orderId, nowIso);
      settlementReleased = releaseRes.released;
    }
    return {
      organisationId: reqRow.organisation_id,
      settlementReleased,
      userId: reqRow.customer_id,
      title: `Delivery update for ${reqRow.order_number}`,
      message: input.issueReport ? `Delivery issue noted: ${input.issueReport}` : approaching ? `Your order ${reqRow.order_number} w\xE0 n\xEDt\xF2s\xED! Rider is nearly at your drop-off point.` : input.status === "IN_TRANSIT" ? "Your order is on its way!" : `Partner delivery status: ${input.status.replace(/_/g, " ").toLowerCase()}.`
    };
  });
  await createNotificationSafe({
    userId: notification.userId,
    title: notification.title,
    message: notification.message,
    category: "ORDER"
  });
  publishRealtimeEvent(`order:${orderId}`, "delivery:updated", {
    orderId,
    status: input.status,
    isApproachingDestination: input.status === "IN_TRANSIT" && Boolean(input.isApproachingDestination)
  });
  if (notification.settlementReleased) {
    publishRealtimeEvent(`org:${notification.organisationId}`, "merchant_wallet:updated", {
      orderId,
      reason: "settlement_released"
    });
  }
  await flushRealtimeBroadcasts();
}
var init_deliveryService = __esm({
  "src/server/services/deliveryService.ts"() {
    init_client();
    init_errorHandler();
    init_jobScheduler();
    init_realtimeService();
    init_walletCheckoutService();
  }
});

// src/server/services/paymentService.ts
import crypto15 from "node:crypto";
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
  const prefix = provider === "FLUTTERWAVE" ? "FLW" : provider === "PAYSTACK" ? "PSK" : "WAL";
  const timePart = Date.now().toString(36).toUpperCase().slice(-5);
  const randPart = crypto15.randomBytes(3).toString("hex").toUpperCase();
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
  return crypto15.timingSafeEqual(aBuf, bBuf);
}
function getDeterministicSandboxWebhookSecret() {
  return crypto15.createHmac("sha256", getRequiredSessionSecret()).update("nitosi-sandbox-webhook-v1").digest("hex");
}
function getSandboxWebhookSecret() {
  if (!canUseSandboxPaymentFallback()) {
    throw new ForbiddenError("Sandbox payment verification is disabled in this environment.");
  }
  return getDeterministicSandboxWebhookSecret();
}
function signSandboxWebhookPayload(_provider, reference, amountKobo) {
  return crypto15.createHmac("sha256", getSandboxWebhookSecret()).update(`${reference}:${amountKobo}`).digest("hex");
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
    const resolvedProvider = overrideProvider || order.payment_provider;
    if (resolvedProvider === "WALLET") {
      throw new ConflictError("Use /api/wallet/pay-order to settle an order with your N\xEDt\xF2s\xED Wallet, or select Paystack/Flutterwave.");
    }
    const provider = resolvedProvider;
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
            `${providerLabel} took too long to respond. Your order is saved safely - please retry payment.`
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
              o.payment_provider, o.payment_reference, o.fulfilment_method,
              o.requires_pharmacist_confirmation, o.requires_prescription_validation,
              b.organisation_id, b.name AS business_name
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
        shouldAutoDispatch: false,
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
        crypto15.randomUUID(),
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
          crypto15.randomUUID(),
          order.id,
          order.status,
          `Payment verified via ${params.provider} (${params.gatewayTransactionId.trim()}).`,
          params.verificationSource === "SANDBOX_COMPLETE" ? "Sandbox Payment Gateway" : "Payment Gateway",
          nowIso
        ]
      );
      const progression = await advanceEligibleOrderPostPayment(tx, order, nowIso);
      await recordMerchantPendingEarningsForPaidOrderTx(tx, order.id, nowIso);
      const staffRes = await tx.query(
        "SELECT user_id FROM organisation_memberships WHERE organisation_id = $1",
        [order.organisation_id]
      );
      return {
        idempotentDuplicate: false,
        orderStatus: progression.nextStatus,
        paymentStatus: "PAID",
        staffIds: staffRes.rows.map((s) => s.user_id),
        shouldAutoDispatch: progression.shouldAutoDispatch,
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
      shouldAutoDispatch: false,
      order
    };
  });
  if (!outcome.idempotentDuplicate && outcome.paymentStatus === "PAID") {
    for (const userId of outcome.staffIds) {
      await createNotificationSafe({
        userId,
        title: `Paid order ${outcome.order.order_number}`,
        message: "Verified payment received. Ready for team review and fulfillment.",
        category: "ORDER"
      });
    }
    await createNotificationSafe({
      userId: outcome.order.customer_id,
      title: `Payment confirmed for ${outcome.order.order_number}`,
      message: `Your order w\xE0 n\xEDt\xF2s\xED! ${outcome.order.business_name} has received it.`,
      category: "ORDER"
    });
    await emitBusinessNewOrderAlert(outcome.order.id, { requestId: params.requestId });
    publishRealtimeEvent(`order:${outcome.order.id}`, "order:payment_confirmed", {
      orderId: outcome.order.id,
      orderStatus: outcome.orderStatus,
      paymentStatus: "PAID"
    });
    publishRealtimeEvent(`org:${outcome.order.organisation_id}`, "merchant_wallet:updated", {
      orderId: outcome.order.id,
      reason: "pending_earning_added"
    });
    if (outcome.shouldAutoDispatch) {
      try {
        await dispatchOrderWave(outcome.order.id, { requestId: params.requestId });
      } catch (err) {
        await markOrderDispatchFailed(
          outcome.order.id,
          err instanceof Error ? err.message : "Auto-dispatch failed after payment confirmation",
          params.requestId
        );
      }
    }
    await flushRealtimeBroadcasts();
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
      metadata: {
        provider: params.provider,
        reference: params.reference,
        source: params.verificationSource,
        orderStatus: outcome.orderStatus
      }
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
    const expectedHmac = crypto15.createHmac("sha512", paystackCred.key).update(params.rawBody).digest("hex");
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
  if (order.payment_provider === "WALLET") {
    throw new ConflictError("Wallet-paid orders are settled atomically without external gateway verification.");
  }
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
         AND o.payment_provider <> 'WALLET'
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
async function refundOrderPayment(actor, orderId, reason, requestId, options) {
  return processOrderRefundWithLedger(
    actor,
    orderId,
    {
      reason,
      amountKobo: options?.amountKobo,
      refundDestination: options?.refundDestination
    },
    requestId
  );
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
var DEFAULT_GATEWAY_TIMEOUT_MS, GatewayTimeoutError, orderPaymentLocks, NIGERIAN_USSD_BANKS;
var init_paymentService = __esm({
  "src/server/services/paymentService.ts"() {
    init_env();
    init_client();
    init_errorHandler();
    init_requestLogger();
    init_jobScheduler();
    init_analyticsService();
    init_adminService();
    init_orderService();
    init_dispatchService();
    init_businessAlertService();
    init_realtimeService();
    init_walletCheckoutService();
    DEFAULT_GATEWAY_TIMEOUT_MS = 12e3;
    GatewayTimeoutError = class extends Error {
      constructor(message = "Gateway request timed out.") {
        super(message);
        this.name = "GatewayTimeoutError";
      }
    };
    orderPaymentLocks = /* @__PURE__ */ new Map();
    NIGERIAN_USSD_BANKS = [
      { code: "058", label: "GTBank", dialHint: "*737#" },
      { code: "044", label: "Access Bank", dialHint: "*901#" },
      { code: "011", label: "First Bank", dialHint: "*894#" },
      { code: "033", label: "UBA", dialHint: "*919#" },
      { code: "057", label: "Zenith Bank", dialHint: "*966#" },
      { code: "050", label: "Ecobank", dialHint: "*326#" }
    ];
  }
});

// src/server/services/orderService.ts
var orderService_exports = {};
__export(orderService_exports, {
  advanceEligibleOrderPostPayment: () => advanceEligibleOrderPostPayment,
  createOrder: () => createOrder,
  createRestaurantOrder: () => createRestaurantOrder,
  hydrateOrders: () => hydrateOrders,
  listCustomerOrders: () => listCustomerOrders,
  listMerchantOrders: () => listMerchantOrders,
  transitionMerchantOrderStatus: () => transitionMerchantOrderStatus
});
import crypto16 from "node:crypto";
async function hydrateOrders(orderRows) {
  if (orderRows.length === 0) return [];
  const db = getDb();
  const orderIds = orderRows.map((o) => String(o.id));
  const [itemsRes, historyRes, deliveryRes] = await Promise.all([
    db.query("SELECT * FROM order_items WHERE order_id = ANY($1::text[])", [orderIds]),
    db.query("SELECT * FROM order_status_history WHERE order_id = ANY($1::text[]) ORDER BY created_at ASC", [orderIds]),
    db.query(
      `SELECT d.*,
              COALESCE(rp.full_name, p.name, 'N\xEDt\xF2s\xED Dispatch Rider') AS partner_name,
              COALESCE(rp.phone, p.phone, '') AS partner_phone
       FROM delivery_requests d
       LEFT JOIN delivery_partners p ON p.id = d.partner_id
       LEFT JOIN rider_profiles rp ON rp.id = d.rider_id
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
      riderId: dRow.rider_id ? String(dRow.rider_id) : null,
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
      deliveryLatitude: o.delivery_latitude != null ? toNum(o.delivery_latitude) : null,
      deliveryLongitude: o.delivery_longitude != null ? toNum(o.delivery_longitude) : null,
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
      refundedKobo: toInt(o.refunded_kobo ?? 0),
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
  const orderId = crypto16.randomUUID();
  const orderNumber = `ORD-OSG-${crypto16.randomBytes(3).toString("hex").toUpperCase()}`;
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
  const { row, wasExisting, walletSettlement } = await withTransaction(async (tx) => {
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
        return { row: existingByKey, wasExisting: true, walletSettlement: null };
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
            return { row: consumedOrder, wasExisting: true, walletSettlement: null };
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
        delivery_area, delivery_address, delivery_latitude, delivery_longitude, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        prescription_reference, prescription_verified,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference, idempotency_key,
        created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, FALSE, $17, $18, $19, $20, $21, 'PENDING', $22, $23, $24, $25, $26)`,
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
        input.deliveryLatitude ?? null,
        input.deliveryLongitude ?? null,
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
          crypto16.randomUUID(),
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
    const initialNote = isPharmacy ? requiresPrescriptionValidation ? "Pharmacy order submitted - awaiting payment & pharmacist prescription verification." : requiresPharmacistConfirmation ? "Pharmacy order submitted - awaiting payment & pharmacist shelf confirmation." : "Pharmacy order submitted - awaiting payment verification." : "Order placed - awaiting payment verification.";
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto16.randomUUID(), orderId, initialStatus, initialNote, customer.fullName, nowIso]
    );
    const initialPaymentMode = input.paymentProvider === "WALLET" ? "LIVE" : (() => {
      const initialCred = inspectGatewayCredential(input.paymentProvider);
      return canUseSandboxPaymentFallback() && !initialCred.configured ? "SANDBOX" : "LIVE";
    })();
    await tx.execute(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, payment_mode, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'NGN', 'PENDING', $6, $7, $8)`,
      [
        crypto16.randomUUID(),
        orderId,
        input.paymentProvider,
        paymentReference,
        totals.totalKobo,
        initialPaymentMode,
        nowIso,
        nowIso
      ]
    );
    let walletSettlement2 = null;
    if (input.paymentProvider === "WALLET") {
      walletSettlement2 = await settleOrderWithCustomerWalletTx(tx, {
        customerId: customer.id,
        orderId,
        requestId,
        actorName: customer.fullName
      });
    }
    const fullRow = await tx.queryOne(
      `SELECT o.*, u.full_name AS customer_name, u.phone AS customer_phone,
              b.name AS business_name, b.slug AS business_slug, b.phone AS business_phone, b.area AS business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1`,
      [orderId]
    );
    return { row: fullRow, wasExisting: false, walletSettlement: walletSettlement2 };
  });
  const order = (await hydrateOrders([row]))[0];
  if (!wasExisting) {
    if (walletSettlement) {
      await notifyPostWalletOrderPayment({
        orderId: order.id,
        customerId: customer.id,
        result: walletSettlement,
        requestId
      });
    }
    await trackAnalyticsEvent("order_created", customer.role, {
      orderCategory: order.orderCategory,
      fulfilmentMethod: input.fulfilmentMethod,
      totalKobo: order.totalKobo,
      paymentProvider: order.paymentProvider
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
  const { fullRow, prevStatus, customerId, orderNumber, businessName, settlementReleased } = await withTransaction(async (tx) => {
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
        crypto16.randomUUID(),
        orderId,
        nextStatus,
        note || `Status updated to ${nextStatus.replace(/_/g, " ").toLowerCase()}`,
        merchantUser.fullName,
        nowIso
      ]
    );
    if (nextStatus === "CANCELLED" || nextStatus === "REJECTED" || nextStatus === "REFUND_PENDING") {
      await cancelOpenDispatchForOrder(tx, orderId, `Order transitioned to ${nextStatus}`);
    }
    if ((nextStatus === "READY" || nextStatus === "READY_FOR_DISPATCH") && row.fulfilment_method === "DELIVERY") {
      await assignPartnerDeliveryForOrder(tx, orderId, row.delivery_area);
    }
    if (nextStatus === "OUT_FOR_DELIVERY") {
      await tx.execute("UPDATE delivery_requests SET status = 'IN_TRANSIT', updated_at = $1 WHERE order_id = $2", [
        nowIso,
        orderId
      ]);
    }
    let settlementReleased2 = false;
    if (nextStatus === "DELIVERED") {
      await tx.execute(
        "UPDATE delivery_requests SET status = 'DELIVERED', is_approaching_destination = FALSE, completed_at = COALESCE(completed_at, $1), proof_note = COALESCE(proof_note, 'Delivered! Handed to recipient.'), updated_at = $1 WHERE order_id = $2",
        [nowIso, orderId]
      );
      const releaseRes = await releaseMerchantOrderEarningsTx(tx, orderId, nowIso);
      settlementReleased2 = releaseRes.released;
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
      businessName: row.business_name,
      settlementReleased: settlementReleased2
    };
  });
  if ((nextStatus === "READY" || nextStatus === "READY_FOR_DISPATCH") && String(fullRow.fulfilment_method) === "DELIVERY" && String(fullRow.payment_status) === "PAID") {
    try {
      await dispatchOrderWave(orderId, { requestId: options?.requestId });
    } catch (err) {
      await markOrderDispatchFailed(
        orderId,
        err instanceof Error ? err.message : "Wave dispatch error on status transition",
        options?.requestId
      );
    }
  }
  publishRealtimeEvent(`order:${orderId}`, "order:status_updated", {
    orderId,
    status: nextStatus,
    note
  });
  if (settlementReleased) {
    publishRealtimeEvent(`org:${organisationId}`, "merchant_wallet:updated", {
      orderId,
      reason: "settlement_released"
    });
  }
  await flushRealtimeBroadcasts();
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
async function advanceEligibleOrderPostPayment(tx, order, nowIso) {
  const needsRx = toBool(order.requires_prescription_validation);
  const needsPharm = toBool(order.requires_pharmacist_confirmation);
  if (needsRx || needsPharm || order.status === "AWAITING_PRESCRIPTION_VERIFICATION" || order.status === "AWAITING_PHARMACY_CONFIRMATION") {
    return {
      nextStatus: order.status,
      dispatchStatus: "AWAITING_PHARMACY_GATE",
      dispatchedAt: null,
      shouldAutoDispatch: false
    };
  }
  if (order.status !== "PENDING" && order.status !== "PAYMENT_FAILED") {
    const isDeliveryEligible = order.fulfilment_method === "DELIVERY" && (order.status === "READY" || order.status === "READY_FOR_DISPATCH");
    return {
      nextStatus: order.status,
      dispatchStatus: isDeliveryEligible ? "PENDING_DISPATCH" : "NOT_REQUIRED",
      dispatchedAt: isDeliveryEligible ? nowIso : null,
      shouldAutoDispatch: isDeliveryEligible
    };
  }
  if (order.fulfilment_method === "DELIVERY") {
    const nextStatus = "READY_FOR_DISPATCH";
    if (canTransitionOrder(order.status, nextStatus)) {
      await tx.execute(
        `UPDATE orders
         SET status = $1,
             dispatch_status = 'PENDING_DISPATCH',
             dispatched_at = COALESCE(dispatched_at, $2),
             updated_at = $2
         WHERE id = $3`,
        [nextStatus, nowIso, order.id]
      );
      await tx.execute(
        "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [
          crypto16.randomUUID(),
          order.id,
          nextStatus,
          `Your order w\xE0 n\xEDt\xF2s\xED! Payment confirmed - order entered dispatch queue for ${order.business_name}.`,
          "N\xEDt\xF2s\xED Dispatch Automation",
          nowIso
        ]
      );
      return {
        nextStatus,
        dispatchStatus: "PENDING_DISPATCH",
        dispatchedAt: nowIso,
        shouldAutoDispatch: true
      };
    }
  }
  const collectionStatus = "ACCEPTED";
  if (canTransitionOrder(order.status, collectionStatus)) {
    await tx.execute(
      `UPDATE orders
       SET status = $1,
           dispatch_status = 'NOT_REQUIRED',
           updated_at = $2
       WHERE id = $3`,
      [collectionStatus, nowIso, order.id]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        crypto16.randomUUID(),
        order.id,
        collectionStatus,
        `Your order w\xE0 n\xEDt\xF2s\xED! Payment confirmed - ${order.business_name} is preparing your collection order.`,
        "N\xEDt\xF2s\xED Order Automation",
        nowIso
      ]
    );
    return {
      nextStatus: collectionStatus,
      dispatchStatus: "NOT_REQUIRED",
      dispatchedAt: null,
      shouldAutoDispatch: false
    };
  }
  return {
    nextStatus: order.status,
    dispatchStatus: "NOT_REQUIRED",
    dispatchedAt: null,
    shouldAutoDispatch: false
  };
}
var createRestaurantOrder;
var init_orderService = __esm({
  "src/server/services/orderService.ts"() {
    init_client();
    init_stateMachines();
    init_errorHandler();
    init_jobScheduler();
    init_deliveryService();
    init_dispatchService();
    init_realtimeService();
    init_analyticsService();
    init_searchService();
    init_env();
    init_paymentService();
    init_adminService();
    init_walletCheckoutService();
    createRestaurantOrder = createOrder;
  }
});

// src/server/services/storageService.ts
import crypto17 from "node:crypto";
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
  const storageKey = `${crypto17.randomUUID()}.${ext}`;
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
var MAX_VERIFICATION_IMAGE_BYTES, ALLOWED_MIME_TYPES, EXT_BY_MIME;
var init_storageService = __esm({
  "src/server/services/storageService.ts"() {
    init_client();
    init_errorHandler();
    MAX_VERIFICATION_IMAGE_BYTES = 5 * 1024 * 1024;
    ALLOWED_MIME_TYPES = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp"]);
    EXT_BY_MIME = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp"
    };
  }
});

// src/server/services/verificationService.ts
import crypto18 from "node:crypto";
import path from "node:path";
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
  const id = crypto18.randomUUID();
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
    const verificationId = crypto18.randomUUID();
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
            crypto18.randomUUID(),
            biz.id,
            verificationId,
            String(pRow.original_filename),
            String(pRow.mime_type),
            toInt(pRow.size_bytes),
            `${crypto18.randomUUID()}-ref-${baseStorageKey}`,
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
var CATEGORY_MAP;
var init_verificationService = __esm({
  "src/server/services/verificationService.ts"() {
    init_client();
    init_errorHandler();
    init_storageService();
    init_jobScheduler();
    init_adminService();
    CATEGORY_MAP = {
      PHARMACY: { businessType: "PHARMACY", categoryLabel: "Community Pharmacy" },
      RESTAURANT: { businessType: "RESTAURANT", categoryLabel: "Independent Kitchen" },
      RETAIL: { businessType: "LOCAL_BUSINESS", categoryLabel: "Retail Store" },
      OTHER_LOCAL_BUSINESS: { businessType: "LOCAL_BUSINESS", categoryLabel: "Other Local Business" }
    };
  }
});

// src/server/services/adminService.ts
import crypto19 from "node:crypto";
async function recordAuditLog(params, executor) {
  const db = executor ?? getDb();
  const id = crypto19.randomUUID();
  const eventId = crypto19.randomUUID();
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
          crypto19.randomUUID(),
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
var init_adminService = __esm({
  "src/server/services/adminService.ts"() {
    init_client();
    init_errorHandler();
    init_requestLogger();
    init_searchService();
    init_orderService();
    init_analyticsService();
    init_jobScheduler();
    init_auth();
    init_verificationService();
  }
});

// src/server/vercelHandler.ts
init_env();
import "dotenv/config";

// src/server/db/migrations.ts
init_client();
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
var TRACKING_OTP_ALERTS_PUSH_MIGRATION_SQL = `
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS dispatch_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS auth_otp_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('EMAIL_VERIFY', 'PASSWORD_RESET')),
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  requested_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_otp_lookup
  ON auth_otp_codes (LOWER(email), purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_otp_user
  ON auth_otp_codes (user_id, purpose, created_at DESC);

CREATE TABLE IF NOT EXISTS business_order_alerts (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_number TEXT NOT NULL,
  alert_type TEXT NOT NULL CHECK (alert_type IN ('NEW_ORDER', 'STATUS_UPDATE')),
  summary_text TEXT NOT NULL,
  total_kobo INTEGER NOT NULL,
  fulfilment_method TEXT NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, alert_type)
);

CREATE INDEX IF NOT EXISTS idx_business_order_alerts_org
  ON business_order_alerts (organisation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  last_success_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_org
  ON push_subscriptions (organisation_id, user_id);

CREATE TABLE IF NOT EXISTS rider_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  residential_address TEXT NOT NULL DEFAULT '',
  operating_area TEXT NOT NULL DEFAULT 'Oke-Fia',
  vehicle_type TEXT NOT NULL DEFAULT 'MOTORCYCLE',
  plate_number TEXT NOT NULL DEFAULT '',
  vehicle_model TEXT NOT NULL DEFAULT 'Bajaj Boxer BM150',
  emergency_contact_name TEXT NOT NULL DEFAULT '',
  emergency_contact_phone TEXT NOT NULL DEFAULT '',
  verification_status TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
  availability_status TEXT NOT NULL DEFAULT 'OFFLINE',
  operational_state TEXT NOT NULL DEFAULT 'OFFLINE',
  location_permission_granted BOOLEAN NOT NULL DEFAULT FALSE,
  approved_at TIMESTAMPTZ,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  suspended_at TIMESTAMPTZ,
  suspension_reason TEXT,
  last_active_at TIMESTAMPTZ,
  idle_since_at TIMESTAMPTZ,
  completed_deliveries_count INTEGER NOT NULL DEFAULT 0,
  declined_offers_count INTEGER NOT NULL DEFAULT 0,
  expired_offers_count INTEGER NOT NULL DEFAULT 0,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS completed_deliveries_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS declined_offers_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rider_profiles ADD COLUMN IF NOT EXISTS expired_offers_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS rider_latest_location (
  rider_id TEXT PRIMARY KEY REFERENCES rider_profiles(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  accuracy_meters DOUBLE PRECISION NOT NULL DEFAULT 15,
  heading_degrees DOUBLE PRECISION,
  speed_mps DOUBLE PRECISION,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  active_delivery_id TEXT
);

CREATE TABLE IF NOT EXISTS rider_location_history (
  id TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES rider_profiles(id) ON DELETE CASCADE,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  accuracy_meters DOUBLE PRECISION NOT NULL DEFAULT 15,
  heading_degrees DOUBLE PRECISION,
  speed_mps DOUBLE PRECISION,
  active_delivery_id TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS rider_id TEXT REFERENCES rider_profiles(id) ON DELETE SET NULL;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS arrived_pickup_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS picked_up_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS arrived_dropoff_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS estimated_earnings_kobo INTEGER NOT NULL DEFAULT 60000;
ALTER TABLE delivery_requests ADD COLUMN IF NOT EXISTS emergency_status TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'delivery_requests'
      AND column_name = 'partner_id'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE delivery_requests ALTER COLUMN partner_id DROP NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_delivery_requests_rider ON delivery_requests (rider_id, status);

CREATE TABLE IF NOT EXISTS dispatch_cycles (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  current_wave INTEGER NOT NULL DEFAULT 1,
  current_radius_meters INTEGER NOT NULL DEFAULT 2000,
  status TEXT NOT NULL DEFAULT 'SEARCHING',
  is_emergency_rescue BOOLEAN NOT NULL DEFAULT FALSE,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_wave_at TIMESTAMPTZ,
  assigned_rider_id TEXT REFERENCES rider_profiles(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ,
  escalation_reason TEXT,
  candidates_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE dispatch_cycles ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dispatch_cycles ADD COLUMN IF NOT EXISTS candidates_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS delivery_offers (
  id TEXT PRIMARY KEY,
  dispatch_cycle_id TEXT NOT NULL REFERENCES dispatch_cycles(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rider_id TEXT NOT NULL REFERENCES rider_profiles(id) ON DELETE CASCADE,
  dispatch_wave INTEGER NOT NULL DEFAULT 1,
  dispatch_source TEXT NOT NULL DEFAULT 'AUTO_WAVE',
  dispatched_by_admin_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  estimated_pickup_seconds INTEGER NOT NULL DEFAULT 300,
  estimated_pickup_distance_meters INTEGER NOT NULL DEFAULT 1000,
  estimated_earnings_kobo INTEGER NOT NULL DEFAULT 60000,
  is_emergency_rescue BOOLEAN NOT NULL DEFAULT FALSE,
  ranking_summary TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  declined_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_delivery_offers_rider_status ON delivery_offers (rider_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_delivery_offers_order_status ON delivery_offers (order_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_offers_unique_active_rider_order
  ON delivery_offers (order_id, rider_id)
  WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS dispatch_audit_events (
  id TEXT PRIMARY KEY,
  dispatch_cycle_id TEXT REFERENCES dispatch_cycles(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  dispatch_wave INTEGER,
  rider_id TEXT REFERENCES rider_profiles(id) ON DELETE SET NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dispatch_audit_order ON dispatch_audit_events (order_id, created_at DESC);

ALTER TABLE auth_otp_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE business_order_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_latest_location ENABLE ROW LEVEL SECURITY;
ALTER TABLE rider_location_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_cycles ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dispatch_audit_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'realtime'
      AND table_name = 'messages'
  ) THEN
    BEGIN
      DROP POLICY IF EXISTS nitosi_order_private_realtime_read ON realtime.messages;
      CREATE POLICY nitosi_order_private_realtime_read
        ON realtime.messages
        FOR SELECT
        TO authenticated
        USING (
          realtime.topic() = ('order:' || COALESCE(auth.jwt() ->> 'order_id', ''))
          OR realtime.topic() = ('org:' || COALESCE(auth.jwt() ->> 'organisation_id', ''))
        );
    EXCEPTION
      WHEN insufficient_privilege OR undefined_function OR undefined_object THEN
        RAISE NOTICE 'Skipped realtime.messages RLS policy creation due to role privileges.';
    END;
  END IF;
END $$;
`;
var EDITORIAL_SEO_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS editorial_articles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  meta_description TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'Food delivery',
      'Local restaurants',
      'Pharmacy and medicine delivery',
      'Customer guides',
      'Local guides'
    )
  ),
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sections_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  faq_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_slugs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  featured_image_url TEXT NOT NULL,
  featured_image_alt TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL,
  reading_time_minutes INTEGER NOT NULL DEFAULT 4 CHECK (reading_time_minutes >= 1 AND reading_time_minutes <= 60),
  status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('DRAFT', 'PUBLISHED')),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_editorial_articles_status_pub
  ON editorial_articles (status, published_at DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_editorial_articles_category
  ON editorial_articles (category, status);

ALTER TABLE editorial_articles ENABLE ROW LEVEL SECURITY;
`;
var WALLET_LEDGER_PAYVESSEL_MIGRATION_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'orders'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%payment_provider%'
        OR pg_get_constraintdef(oid) ILIKE '%payment_status%'
      )
  ) LOOP
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  FOR r IN (
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'payments'::regclass
      AND contype = 'c'
      AND (
        pg_get_constraintdef(oid) ILIKE '%provider%'
        OR pg_get_constraintdef(oid) ILIKE '%status%'
      )
  ) LOOP
    EXECUTE format('ALTER TABLE payments DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_kobo INTEGER NOT NULL DEFAULT 0 CHECK (refunded_kobo >= 0);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kobo INTEGER NOT NULL DEFAULT 0 CHECK (refunded_kobo >= 0);

ALTER TABLE orders
  ADD CONSTRAINT orders_payment_provider_check
    CHECK (payment_provider IN ('FLUTTERWAVE', 'PAYSTACK', 'WALLET')),
  ADD CONSTRAINT orders_payment_status_check
    CHECK (payment_status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'));

ALTER TABLE payments
  ADD CONSTRAINT payments_provider_check
    CHECK (provider IN ('FLUTTERWAVE', 'PAYSTACK', 'WALLET')),
  ADD CONSTRAINT payments_status_check
    CHECK (status IN ('PENDING', 'INITIALIZED', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED'));

INSERT INTO system_configurations (key, value, description, updated_at) VALUES
  ('merchant_commission_bps', '1000', 'Platform commission in basis points (1000 = 10%) retained from merchant item subtotal', NOW()),
  ('merchant_withdrawal_fee_kobo', '5000', 'Transfer fee in kobo deducted when merchants withdraw funds to Nigerian bank accounts', NOW()),
  ('customer_daily_wallet_topup_limit_kobo', '50000000', 'Maximum daily wallet top-up volume per customer in kobo', NOW()),
  ('settlement_release_trigger', 'DELIVERED', 'Order milestone that releases merchant pending earnings to available balance', NOW())
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('CUSTOMER', 'BUSINESS', 'PLATFORM')),
  owner_id TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  available_balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (available_balance_kobo >= 0),
  pending_balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (pending_balance_kobo >= 0),
  reserved_balance_kobo BIGINT NOT NULL DEFAULT 0 CHECK (reserved_balance_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
  freeze_reason TEXT,
  frozen_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  frozen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_type, owner_id)
);

CREATE INDEX IF NOT EXISTS idx_wallets_owner ON wallets (owner_type, owner_id);
CREATE INDEX IF NOT EXISTS idx_wallets_status ON wallets (status);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  account_category TEXT NOT NULL CHECK (account_category IN ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'CLEARING')),
  wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_accounts_wallet ON ledger_accounts (wallet_id) WHERE wallet_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT REFERENCES wallets(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL CHECK (
    transaction_type IN (
      'FUNDING_CREDIT',
      'ORDER_DEBIT',
      'REFUND_CREDIT',
      'MERCHANT_EARNING_PENDING',
      'MERCHANT_SETTLEMENT_RELEASE',
      'MERCHANT_REFUND_REVERSAL',
      'WITHDRAWAL_RESERVE',
      'WITHDRAWAL_FINALIZE',
      'WITHDRAWAL_RELEASE',
      'ADMIN_ADJUSTMENT_CREDIT',
      'ADMIN_ADJUSTMENT_DEBIT'
    )
  ),
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('PENDING', 'POSTED', 'REVERSED', 'FAILED')),
  reference TEXT NOT NULL UNIQUE,
  external_reference TEXT,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (fee_kobo >= 0),
  net_amount_kobo BIGINT NOT NULL CHECK (net_amount_kobo >= 0),
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT', 'INTERNAL')),
  balance_after_available_kobo BIGINT NOT NULL DEFAULT 0,
  balance_after_pending_kobo BIGINT NOT NULL DEFAULT 0,
  balance_after_reserved_kobo BIGINT NOT NULL DEFAULT 0,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  withdrawal_id TEXT,
  funding_intent_id TEXT,
  narration TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_wallet ON wallet_transactions (wallet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_order ON wallet_transactions (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_transactions_external_ref ON wallet_transactions (external_reference) WHERE external_reference IS NOT NULL;

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES wallet_transactions(id) ON DELETE RESTRICT,
  ledger_account_id TEXT NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  bucket TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (bucket IN ('AVAILABLE', 'PENDING', 'RESERVED', 'PLATFORM')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_tx ON ledger_entries (transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_acct ON ledger_entries (ledger_account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS virtual_accounts (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'PAYVESSEL' CHECK (provider IN ('PAYVESSEL')),
  account_type TEXT NOT NULL CHECK (account_type IN ('STATIC', 'DYNAMIC')),
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_number TEXT NOT NULL UNIQUE,
  account_name TEXT NOT NULL,
  tracking_reference TEXT NOT NULL UNIQUE,
  business_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'USED', 'EXPIRED', 'CLOSED')),
  kyc_level TEXT NOT NULL DEFAULT 'UNVERIFIED',
  daily_limit_kobo BIGINT,
  expected_amount_kobo BIGINT,
  expires_at TIMESTAMPTZ,
  provider_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_virtual_accounts_wallet ON virtual_accounts (wallet_id, account_type, status);
CREATE INDEX IF NOT EXISTS idx_virtual_accounts_user ON virtual_accounts (user_id, account_type);

CREATE TABLE IF NOT EXISTS identity_verifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verification_type TEXT NOT NULL CHECK (verification_type IN ('BVN', 'NIN')),
  identifier_hash TEXT NOT NULL,
  masked_identifier TEXT NOT NULL,
  encrypted_token TEXT,
  status TEXT NOT NULL CHECK (status IN ('VERIFIED', 'FAILED', 'PENDING_REVIEW')),
  provider TEXT NOT NULL DEFAULT 'PAYVESSEL',
  provider_reference TEXT,
  provider_name_match BOOLEAN,
  verified_first_name TEXT,
  verified_last_name TEXT,
  consent_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  consent_recorded_at TIMESTAMPTZ,
  raw_metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, verification_type)
);

CREATE INDEX IF NOT EXISTS idx_identity_verifications_hash ON identity_verifications (verification_type, identifier_hash);

CREATE TABLE IF NOT EXISTS wallet_funding_intents (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  virtual_account_id TEXT REFERENCES virtual_accounts(id) ON DELETE SET NULL,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT,
  expected_amount_kobo BIGINT NOT NULL CHECK (expected_amount_kobo >= 0),
  received_amount_kobo BIGINT NOT NULL DEFAULT 0 CHECK (received_amount_kobo >= 0),
  settlement_amount_kobo BIGINT NOT NULL DEFAULT 0 CHECK (settlement_amount_kobo >= 0),
  fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (fee_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'SETTLED', 'PARTIAL_PAID', 'OVERPAID', 'EXPIRED', 'FAILED', 'UNMATCHED')
  ),
  payment_channel TEXT NOT NULL DEFAULT 'PAYVESSEL_DYNAMIC',
  provider_tracking_ref TEXT,
  expires_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_funding_intents_user ON wallet_funding_intents (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_funding_intents_va ON wallet_funding_intents (virtual_account_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_funding_idempotency
  ON wallet_funding_intents (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS merchant_bank_accounts (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  encrypted_account_number TEXT NOT NULL,
  account_number_hash TEXT NOT NULL,
  masked_account_number TEXT NOT NULL,
  account_number_last4 TEXT NOT NULL,
  account_name TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (verification_status IN ('VERIFIED', 'PENDING')),
  verified_at TIMESTAMPTZ,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, bank_code, account_number_hash)
);

CREATE INDEX IF NOT EXISTS idx_merchant_bank_accounts_org ON merchant_bank_accounts (organisation_id, is_default);

CREATE TABLE IF NOT EXISTS merchant_order_earnings (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  gross_subtotal_kobo BIGINT NOT NULL CHECK (gross_subtotal_kobo >= 0),
  platform_commission_kobo BIGINT NOT NULL CHECK (platform_commission_kobo >= 0),
  net_merchant_kobo BIGINT NOT NULL CHECK (net_merchant_kobo >= 0),
  refunded_commission_kobo BIGINT NOT NULL DEFAULT 0 CHECK (refunded_commission_kobo >= 0),
  refunded_merchant_kobo BIGINT NOT NULL DEFAULT 0 CHECK (refunded_merchant_kobo >= 0),
  settlement_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    settlement_status IN ('PENDING', 'RELEASED', 'REVERSED', 'PARTIALLY_REVERSED')
  ),
  released_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merchant_order_earnings_org ON merchant_order_earnings (organisation_id, settlement_status, created_at DESC);

CREATE TABLE IF NOT EXISTS merchant_withdrawals (
  id TEXT PRIMARY KEY,
  organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  bank_account_id TEXT NOT NULL REFERENCES merchant_bank_accounts(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT,
  provider TEXT NOT NULL DEFAULT 'PAYVESSEL' CHECK (provider IN ('PAYVESSEL')),
  provider_session_id TEXT,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  fee_kobo BIGINT NOT NULL DEFAULT 0 CHECK (fee_kobo >= 0),
  total_debited_kobo BIGINT NOT NULL CHECK (total_debited_kobo > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SUCCESS', 'FAILED')),
  failure_reason TEXT,
  narration TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merchant_withdrawals_org ON merchant_withdrawals (organisation_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_merchant_withdrawals_status ON merchant_withdrawals (status, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_withdrawals_idempotency
  ON merchant_withdrawals (organisation_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallet_adjustments (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  reason TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approval_note TEXT,
  wallet_transaction_id TEXT REFERENCES wallet_transactions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_wallet_adjustments_status ON wallet_adjustments (status, created_at DESC);

CREATE TABLE IF NOT EXISTS payvessel_webhook_events (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  reference TEXT NOT NULL,
  tracking_reference TEXT,
  account_number TEXT,
  amount_kobo BIGINT NOT NULL DEFAULT 0,
  settlement_amount_kobo BIGINT NOT NULL DEFAULT 0,
  fee_kobo BIGINT NOT NULL DEFAULT 0,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  source_ip TEXT,
  processing_status TEXT NOT NULL DEFAULT 'PROCESSED' CHECK (
    processing_status IN ('PROCESSED', 'DUPLICATE', 'UNMATCHED', 'REJECTED', 'FAILED', 'RESOLVED')
  ),
  processing_note TEXT,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  payload_json JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payvessel_webhooks_ref ON payvessel_webhook_events (reference);
CREATE INDEX IF NOT EXISTS idx_payvessel_webhooks_status ON payvessel_webhook_events (processing_status, processed_at DESC);

CREATE TABLE IF NOT EXISTS payvessel_reconciliation_snapshots (
  id TEXT PRIMARY KEY,
  checked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  healthy BOOLEAN NOT NULL,
  payvessel_available_kobo BIGINT,
  payvessel_ledger_kobo BIGINT,
  platform_liability_kobo BIGINT NOT NULL,
  variance_kobo BIGINT,
  summary_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE virtual_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_funding_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_order_earnings ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payvessel_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payvessel_reconciliation_snapshots ENABLE ROW LEVEL SECURITY;
`;
var TRACKING_PRECISION_AND_GPS_INTEGRITY_SQL = `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_latitude DOUBLE PRECISION;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_longitude DOUBLE PRECISION;

CREATE INDEX IF NOT EXISTS idx_rider_loc_history_delivery_recorded
  ON rider_location_history (active_delivery_id, recorded_at DESC);
`;
var MIGRATIONS = [
  {
    id: "001_initial_nitosi_postgres",
    sql: INITIAL_POSTGRES_MIGRATION_SQL
  },
  {
    id: "002_payment_integrity_and_reconciliation",
    sql: PAYMENT_INTEGRITY_MIGRATION_SQL
  },
  {
    id: "010_tracking_otp_alerts_and_push",
    sql: TRACKING_OTP_ALERTS_PUSH_MIGRATION_SQL
  },
  {
    id: "011_editorial_seo_articles",
    sql: EDITORIAL_SEO_MIGRATION_SQL
  },
  {
    id: "012_wallets_ledger_payvessel",
    sql: WALLET_LEDGER_PAYVESSEL_MIGRATION_SQL
  },
  {
    id: "013_tracking_precision_and_gps_integrity",
    sql: TRACKING_PRECISION_AND_GPS_INTEGRITY_SQL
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
init_client();
init_auth();
import crypto5 from "node:crypto";

// src/server/db/editorialSeed.ts
import crypto4 from "node:crypto";
var SEED_ARTICLES = [
  {
    slug: "how-to-order-food-online-in-osogbo",
    title: "How to Order Food Online in Osogbo Safely and Without Delay",
    metaDescription: "Step-by-step guide to ordering freshly cooked Jollof, swallow, suya, and drinks from verified Osogbo kitchens on N\xEDt\xF2s\xED across Oke-Fia, Olaiya, Dada Estate, and Lameco.",
    excerpt: "Learn how to browse verified Osogbo restaurants, specify gate landmarks for faster rider arrival, and pay via Paystack, Flutterwave, or USSD.",
    category: "Food delivery",
    tags: ["Osogbo Food Delivery", "Paystack", "Live Tracking", "Oke-Fia"],
    keywords: [
      "food delivery in Osogbo",
      "order food online Osogbo",
      "Osogbo restaurants delivery",
      "N\xEDt\xF2s\xED food ordering"
    ],
    featuredImageUrl: "/images/menu_jollof_goat.jpg",
    featuredImageAlt: "Smoky firewood Jollof rice with peppered goat meat prepared by a verified Osogbo kitchen",
    authorName: "Chef Biodun Adebisi",
    authorRole: "Osogbo Culinary Partner Advisor",
    readingTimeMinutes: 4,
    relatedSlugs: [
      "where-to-order-local-swallow-and-jollof-in-osogbo",
      "how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo",
      "osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate"
    ],
    sections: [
      {
        heading: "1. Choose a verified Osogbo kitchen that is open now",
        paragraphs: [
          "Every restaurant on N\xEDt\xF2s\xED goes through physical premises checks and publishes verified opening hours in West Africa Time (WAT). Before building a basket, check the live Open Now indicator and average kitchen prep time listed on the restaurant page.",
          "Whether you are ordering lunch near Oke-Fia Roundabout or dinner toward Dada Estate and Ring Road / Lameco, filtering by neighbourhood helps you spot kitchens with shorter courier transit times."
        ],
        bullets: [
          "Check live kitchen status and menu item availability before paying.",
          "Review estimated prep time (typically 15 to 30 minutes for fresh dishes).",
          "Add clear dietary or spice notes if a dish lists allergen information."
        ]
      },
      {
        heading: "2. Add clear street landmarks for Osogbo riders",
        paragraphs: [
          "Street numbering varies across Osogbo neighbourhoods such as Alekuwodo, Oja Oba, and Osunjela. Including a nearby junction, bus stop, or gate colour cuts out extra back-and-forth phone calls when the dispatch rider nears your street."
        ],
        bullets: [
          "Select your Osogbo delivery area accurately from the checkout dropdown.",
          "Include a helpful drop-off landmark such as \u201CCall at the cream gate opposite the pharmacy\u201D.",
          "Switch to Collection if you are already passing Station Road, Olaiya, or Oke-Fia."
        ]
      },
      {
        heading: "3. Track your meal from kitchen acceptance to your gate",
        paragraphs: [
          "Once payment clears via Paystack or Flutterwave, the kitchen receives an instant order alert. You can watch every milestone-Accepted, Preparing, Ready for Dispatch, and Out for Delivery-right inside your N\xEDt\xF2s\xED customer account."
        ]
      }
    ],
    faqs: [
      {
        question: "Which areas in Osogbo are covered for food delivery on N\xEDt\xF2s\xED?",
        answer: "Active delivery coverage spans Oke-Fia, Olaiya, Oja Oba, Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela."
      },
      {
        question: "Can I pick up my restaurant meal myself instead of using a rider?",
        answer: "Yes. Select Collection at checkout to pick up directly from the kitchen counter once the order status switches to Ready for Collection."
      }
    ]
  },
  {
    slug: "verified-pharmacies-in-osogbo-guide",
    title: "How to Find Verified Pharmacies in Osogbo and Check Authentic Stock",
    metaDescription: "Discover how N\xEDt\xF2s\xED screens Osogbo pharmacies with PCN premises checks, superintendent pharmacist details, and verified opening hours for safer neighbourhood healthcare.",
    excerpt: "What goes into pharmacy verification in Osogbo-from PCN premises references and physical photographs to responsible over-the-counter availability checks.",
    category: "Pharmacy and medicine delivery",
    tags: ["Verified Pharmacy", "PCN Safety", "Osogbo Healthcare", "NAFDAC Checks"],
    keywords: [
      "verified pharmacies in Osogbo",
      "pharmacy delivery Osogbo",
      "PCN verified pharmacy Osogbo",
      "Oke-Fia pharmacy"
    ],
    featuredImageUrl: "/images/pharm_oluyole_store.jpg",
    featuredImageAlt: "Interior dispensing counter of a verified neighbourhood pharmacy in Osogbo",
    authorName: "Pharm. Folake Oyekanmi",
    authorRole: "Superintendent Pharmacist Contributor",
    readingTimeMinutes: 5,
    relatedSlugs: [
      "pharmacy-stock-enquiry-and-prescription-check-osogbo",
      "osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate"
    ],
    sections: [
      {
        heading: "Why verification matters for neighbourhood pharmacy access",
        paragraphs: [
          "Finding trusted healthcare essentials in Osogbo should not mean guessing whether a storefront is licensed or whether a cold-chain item is actually on the shelf. N\xEDt\xF2s\xED restricts public pharmacy discovery to dispensaries that submit premises photographs, a verifiable Pharmacy Council of Nigeria (PCN) license reference, and named superintendent pharmacist oversight."
        ],
        bullets: [
          "PCN premises license reference checked before public verified status is granted.",
          "Real street address, landmark, and verified daily opening hours displayed transparently.",
          "Controlled narcotics and unapproved listings remain strictly excluded from online commerce."
        ]
      },
      {
        heading: "Over-the-counter essentials vs pharmacist-reviewed medicines",
        paragraphs: [
          "Everyday eligible items such as oral rehydration salts (ORS), zinc packs, or household paracetamol are clearly separated from medicines requiring pharmacist confirmation or a clinician prescription reference. This protects patients and aligns with Nigerian dispensary standards."
        ]
      },
      {
        heading: "Checking packaging and safety once your order arrives",
        paragraphs: [
          "Always verify that sealed foil packs, tamper-evident bags, batch numbers, and expiry dates are intact upon collection or delivery. N\xEDt\xF2s\xED does not provide medical diagnoses; consult your doctor or the dispensing pharmacist whenever you need dosing or symptom advice."
        ]
      }
    ],
    faqs: [
      {
        question: "Does N\xEDt\xF2s\xED sell controlled substances online?",
        answer: "No. Controlled substances are strictly blocked from online ordering and local delivery on N\xEDt\xF2s\xED in compliance with Nigerian regulations."
      },
      {
        question: "Can N\xEDt\xF2s\xED replace visiting a doctor or pharmacist?",
        answer: "No. N\xEDt\xF2s\xED connects you with verified Osogbo pharmacies to confirm stock and arrange eligible collection or delivery-clinical advice always comes from qualified professionals."
      }
    ]
  },
  {
    slug: "pharmacy-stock-enquiry-and-prescription-check-osogbo",
    title: "How Pharmacy Availability Enquiries Work Before You Leave Home in Osogbo",
    metaDescription: "Avoid driving across Osogbo looking for specific medicines. Learn how N\xEDt\xF2s\xED availability enquiries confirm shelf stock and collection readiness first.",
    excerpt: "Use N\xEDt\xF2s\xED availability enquiries to verify exact formulations, cold-chain pens, or prescription items with verified Osogbo dispensaries before visiting.",
    category: "Pharmacy and medicine delivery",
    tags: ["Stock Check", "Prescriptions", "Cold Chain", "Olaiya"],
    keywords: [
      "check medicine availability Osogbo",
      "pharmacy stock enquiry Osogbo",
      "prescription pharmacy Osogbo",
      "Olaiya pharmacy Osogbo"
    ],
    featuredImageUrl: "/images/prod_insulin_pen.jpg",
    featuredImageAlt: "Temperature-monitored insulin pen handled through a verified Osogbo pharmacy stock check",
    authorName: "Pharm. Folake Oyekanmi",
    authorRole: "Superintendent Pharmacist Contributor",
    readingTimeMinutes: 4,
    relatedSlugs: [
      "verified-pharmacies-in-osogbo-guide",
      "how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo"
    ],
    sections: [
      {
        heading: "Stop guessing whether a formulation is in stock",
        paragraphs: [
          "When a clinic prescription specifies a particular strength, inhaler, or cold-chain pen, calling multiple numbers across Oke-Fia and Olaiya wastes valuable time. On N\xEDt\xF2s\xED, you can send a structured availability enquiry referencing the medicine name, strength, and preferred fulfilment method (Collection or Delivery)."
        ]
      },
      {
        heading: "What happens after you send an enquiry (ENQ)",
        paragraphs: [
          "Your enquiry routes directly to the selected verified pharmacy\u2019s merchant workspace with an automatic 120-minute response window. A dispensary staff member reviews shelf stock and replies with confirmed availability, indicative Naira pricing, and counter readiness timing."
        ],
        bullets: [
          "Receive an email or in-app notification as soon as the pharmacy replies.",
          "Present your physical or verifiable clinician prescription reference at counter pickup or checkout verification.",
          "If one branch is out of stock, submit an enquiry with another verified Osogbo pharmacy in seconds."
        ]
      }
    ],
    faqs: [
      {
        question: "How long do Osogbo pharmacies have to reply to a stock check?",
        answer: "Availability enquiries remain active for 120 minutes by default so you always receive timely, actionable shelf confirmation."
      }
    ]
  },
  {
    slug: "where-to-order-local-swallow-and-jollof-in-osogbo",
    title: "Ordering Authentic Firewood Jollof, Pounded Yam & Suya in Osogbo",
    metaDescription: "Explore freshly prepared firewood Jollof, pounded yam with egusi, Ofada rice, and charred beef suya from verified kitchens across Osogbo.",
    excerpt: "From heritage swallow kitchens near Oke-Fia to evening suya grills along Lameco Roundabout, see what is freshly prepared across Osogbo on N\xEDt\xF2s\xED.",
    category: "Local restaurants",
    tags: ["Jollof Osogbo", "Pounded Yam", "Suya Lameco", "Ofada Rice"],
    keywords: [
      "best restaurants in Osogbo",
      "pounded yam delivery Osogbo",
      "suya Ring Road Lameco Osogbo",
      "Jollof rice Osogbo"
    ],
    featuredImageUrl: "/images/rest_oriolokun_dining.jpg",
    featuredImageAlt: "Freshly prepared Nigerian rice and local swallow meal ready for dispatch in Osogbo",
    authorName: "Chef Biodun Adebisi",
    authorRole: "Osogbo Culinary Partner Advisor",
    readingTimeMinutes: 4,
    relatedSlugs: [
      "how-to-order-food-online-in-osogbo",
      "osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate"
    ],
    sections: [
      {
        heading: "Heritage swallows and smoky pot cooking in central Osogbo",
        paragraphs: [
          "Osogbo\u2019s food culture blends rich Yoruba home kitchens with fast evening grill spots. Verified kitchens list real dish descriptions, Naira prices, dietary notes, and kitchen prep windows so families and workers know exactly what arrives."
        ],
        bullets: [
          "Firewood Jollof rice with slow-braised peppered goat and sweet plantain.",
          "Hand-pounded yam paired with egusi Ijebu and fresh ugu greens.",
          "Unpolished Ofada rice served with smoky green pepper ayamase sauce.",
          "Charred beef suya with toasted yaji spice and chilled tigernut or spiced zobo drinks."
        ]
      },
      {
        heading: "Timing family orders and group lunches",
        paragraphs: [
          "Freshly pounded swallow and firewood dishes typically require 20 to 30 minutes of active kitchen preparation. Placing lunch orders 35 minutes ahead of your break ensures food moves straight from the pot into insulated courier dispatch bags."
        ]
      }
    ],
    faqs: [
      {
        question: "Are restaurant menu prices on N\xEDt\xF2s\xED identical to Naira shelf pricing?",
        answer: "Menus show itemized Naira pricing alongside clear delivery and capped platform service fees before you authorize payment."
      }
    ]
  },
  {
    slug: "how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo",
    title: "How Live Rider Dispatch & Real-Time Tracking Works Across Osogbo",
    metaDescription: "See how N\xEDt\xF2s\xED matches verified Osogbo orders to nearby dispatch riders, calculates delivery ETAs, and updates your live map until drop-off.",
    excerpt: "Inside N\xEDt\xF2s\xED\u2019s wave-based Osogbo rider dispatch system-from merchant readiness to real-time arrival updates.",
    category: "Customer guides",
    tags: ["Rider Dispatch", "Live Map", "Delivery ETA", "Osogbo Riders"],
    keywords: [
      "live rider tracking Osogbo",
      "delivery service in Osogbo",
      "same day delivery Osogbo",
      "Nitosi dispatch"
    ],
    featuredImageUrl: "/images/rest_asawa_grill.jpg",
    featuredImageAlt: "N\xEDt\xF2s\xED dispatch courier prepared for local neighbourhood delivery in Osogbo",
    authorName: "N\xEDt\xF2s\xED Operations Team",
    authorRole: "Oke-Fia Dispatch Operations",
    readingTimeMinutes: 4,
    relatedSlugs: [
      "how-to-order-food-online-in-osogbo",
      "osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate"
    ],
    sections: [
      {
        heading: "Merchant confirmation comes before courier pickup",
        paragraphs: [
          "To keep riders from waiting idle at busy kitchens or pharmacy counters, N\xEDt\xF2s\xED coordinates dispatch once an order is accepted and nearing readiness. Nearby verified Osogbo riders receive distance-aware dispatch offers so pickup happens smoothly."
        ]
      },
      {
        heading: "Live tracking inside your customer account",
        paragraphs: [
          "Once a rider accepts your delivery, your Account page displays live route geometry, rider vehicle details, estimated arrival minutes, and approaching alerts as the rider nears your street."
        ],
        bullets: [
          "Keep your registered phone number active in case the rider needs gate confirmation.",
          "Review your order number (ORD-OSG-...) upon delivery handoff.",
          "Contact customer support directly from your account if a rider reports an access delay."
        ]
      }
    ],
    faqs: [
      {
        question: "What if no rider is nearby when I place a late order?",
        answer: "Dispatch automatically expands search radius waves across Osogbo and flags operations support if escalation is needed, or you can switch eligible orders to direct counter collection."
      }
    ]
  },
  {
    slug: "ussd-ordering-and-payment-safety-on-nitosi-osogbo",
    title: "USSD Ordering & Payment Protection on N\xEDt\xF2s\xED in Osogbo",
    metaDescription: "Order essentials in Osogbo even on low-data connections via USSD, and learn how N\xEDt\xF2s\xED verifies Paystack and Flutterwave payments securely.",
    excerpt: "Discover how N\xEDt\xF2s\xED combines web checkout, USSD ordering convenience, and webhook-verified Naira payments for Osogbo customers.",
    category: "Customer guides",
    tags: ["USSD Ordering", "Paystack", "Flutterwave", "Payment Security"],
    keywords: [
      "USSD food ordering Osogbo",
      "Paystack delivery Osogbo",
      "Flutterwave Osogbo ordering",
      "Nitosi support"
    ],
    featuredImageUrl: "/images/local_odua_botanical.jpg",
    featuredImageAlt: "Local Osogbo merchant packaging orders neatly for neighbourhood delivery or collection",
    authorName: "N\xEDt\xF2s\xED Operations Team",
    authorRole: "Trust & Payments Engineering",
    readingTimeMinutes: 4,
    relatedSlugs: [
      "how-to-order-food-online-in-osogbo",
      "how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo"
    ],
    sections: [
      {
        heading: "Resilient ordering for smartphones and USSD",
        paragraphs: [
          "Unstable mobile data should not stop households in Osogbo from ordering essentials. Alongside full web and installable PWA discovery, N\xEDt\xF2s\xED supports structured USSD callbacks for eligible merchant orders."
        ]
      },
      {
        heading: "Webhook-verified payments and refund accountability",
        paragraphs: [
          "All online web payments run through Paystack or Flutterwave using server-verified webhooks before an order progresses to fulfilment. Your order history permanently stores payment reference IDs and itemized Naira receipts."
        ]
      }
    ],
    faqs: [
      {
        question: "Which payment gateways does N\xEDt\xF2s\xED accept?",
        answer: "Customers can pay in Nigerian Naira (NGN) via Flutterwave or Paystack, with server-verified confirmation before kitchen or pharmacy fulfilment begins."
      }
    ]
  },
  {
    slug: "osogbo-neighbourhood-delivery-guide-oke-fia-olaiya-dada-estate",
    title: "Osogbo Neighbourhood Guide: Oke-Fia, Olaiya, Dada Estate, Alekuwodo & Lameco",
    metaDescription: "Explore N\xEDt\xF2s\xED\u2019s active delivery zones in Osogbo-from Oke-Fia and Olaiya Flyover to Oja Oba, Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela.",
    excerpt: "A practical local guide to how N\xEDt\xF2s\xED serves each Osogbo corridor, typical courier handoff speeds, and verified merchants nearby.",
    category: "Local guides",
    tags: ["Oke-Fia", "Olaiya", "Dada Estate", "Ring Road Lameco", "Osunjela"],
    keywords: [
      "Osogbo delivery zones",
      "Oke-Fia Osogbo delivery",
      "Dada Estate Osogbo food delivery",
      "Ring Road Lameco restaurants"
    ],
    featuredImageUrl: "/images/hero_osogbo_market.jpg",
    featuredImageAlt: "Vibrant local commerce and fresh market produce in Osogbo, Osun State",
    authorName: "N\xEDt\xF2s\xED Local Directory Team",
    authorRole: "Osogbo Market Operations",
    readingTimeMinutes: 5,
    relatedSlugs: [
      "how-to-order-food-online-in-osogbo",
      "verified-pharmacies-in-osogbo-guide",
      "how-live-dispatch-and-neighbourhood-delivery-works-in-osogbo"
    ],
    sections: [
      {
        heading: "Central Osogbo Hubs: Oke-Fia, Olaiya & Oja Oba",
        paragraphs: [
          "Oke-Fia, Olaiya, and Oja Oba anchor Osogbo\u2019s daytime offices, hospitals, and commercial streets. Because several verified pharmacies and heritage kitchens sit within this central ring, collection and same-corridor delivery turnaround times are among the fastest in town."
        ]
      },
      {
        heading: "Residential & Ring Corridors: Alekuwodo, Dada Estate, Lameco & Osunjela",
        paragraphs: [
          "Evening food and family healthcare deliveries flow heavily toward Alekuwodo, Dada Estate, Ring Road / Lameco, and the Osunjela axis. Selecting the right neighbourhood filter in N\xEDt\xF2s\xED automatically narrows results to nearby open merchants and sets accurate dispatch expectations."
        ],
        bullets: [
          "Oke-Fia & Gbongan Road: Healthcare dispensaries and heritage dining.",
          "Olaiya & Station Road: Community pharmacies and quick counter pickups.",
          "Oja Oba & Palace Road: Local wellness retail and central trade.",
          "Ring Road / Lameco & Dada Estate: Evening suya, Ofada bowls, and household delivery.",
          "Alekuwodo & Osunjela: Direct doorstep dispatch with clear landmark notes."
        ]
      }
    ],
    faqs: [
      {
        question: "Does N\xEDt\xF2s\xED operate outside Osogbo right now?",
        answer: "N\xEDt\xF2s\xED currently operates actively across Osogbo, Osun State so merchant verification, stock reliability, and local courier quality remain consistently high."
      }
    ]
  }
];
async function ensureEditorialArticlesSeeded(db) {
  const existing = await db.queryOne(
    "SELECT COUNT(*)::int AS count FROM editorial_articles"
  );
  if (Number(existing?.count ?? 0) > 0) {
    await db.execute(
      `UPDATE editorial_articles
       SET featured_image_url = CASE featured_image_url
         WHEN '/images/pharm_oluyole_care.jpg' THEN '/images/pharm_oluyole_store.jpg'
         WHEN '/images/rest_iye_amala.jpg' THEN '/images/rest_oriolokun_dining.jpg'
         WHEN '/images/rider_osogbo_dispatch.jpg' THEN '/images/rest_asawa_grill.jpg'
         ELSE featured_image_url
       END
       WHERE featured_image_url IN (
         '/images/pharm_oluyole_care.jpg',
         '/images/rest_iye_amala.jpg',
         '/images/rider_osogbo_dispatch.jpg'
       )`
    );
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  for (let i = 0; i < SEED_ARTICLES.length; i++) {
    const art = SEED_ARTICLES[i];
    const publishedAt = new Date(Date.now() - i * 864e5).toISOString();
    await db.execute(
      `INSERT INTO editorial_articles (
        id, slug, title, meta_description, excerpt, category,
        tags_json, keywords_json, sections_json, faq_json, related_slugs_json,
        featured_image_url, featured_image_alt, author_name, author_role,
        reading_time_minutes, status, published_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb,
        $12, $13, $14, $15,
        $16, 'PUBLISHED', $17, $18, $19
      )
      ON CONFLICT (slug) DO NOTHING`,
      [
        crypto4.randomUUID(),
        art.slug,
        art.title,
        art.metaDescription,
        art.excerpt,
        art.category,
        JSON.stringify(art.tags),
        JSON.stringify(art.keywords),
        JSON.stringify(art.sections),
        JSON.stringify(art.faqs),
        JSON.stringify(art.relatedSlugs),
        art.featuredImageUrl,
        art.featuredImageAlt,
        art.authorName,
        art.authorRole,
        art.readingTimeMinutes,
        publishedAt,
        now,
        now
      ]
    );
  }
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
  const partner1Id = crypto5.randomUUID();
  const partner2Id = crypto5.randomUUID();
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
  if (process.env.NITOSI_SEED_EDITORIAL?.trim().toLowerCase() !== "false") {
    await ensureEditorialArticlesSeeded(db);
  }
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
    const customerId = crypto5.randomUUID();
    const pharmOwner1Id = crypto5.randomUUID();
    const pharmOwner2Id = crypto5.randomUUID();
    const restOwner1Id = crypto5.randomUUID();
    const restOwner2Id = crypto5.randomUUID();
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
    const orgPharm1 = crypto5.randomUUID();
    const orgPharm2 = crypto5.randomUUID();
    const orgPharm3 = crypto5.randomUUID();
    const orgRest1 = crypto5.randomUUID();
    const orgRest2 = crypto5.randomUUID();
    const orgLocal1 = crypto5.randomUUID();
    const insertOrgSql = "INSERT INTO organisations (id, name, slug, created_at) VALUES ($1, $2, $3, $4)";
    await tx.execute(insertOrgSql, [orgPharm1, "Oluyole Care Apothecary Ltd", "oluyole-care-org", now]);
    await tx.execute(insertOrgSql, [orgPharm2, "Alafia Communal Pharmacy", "alafia-communal-org", now]);
    await tx.execute(insertOrgSql, [orgPharm3, "Ibukun Oluwa Pharmacy", "ibukun-oluwa-org", now]);
    await tx.execute(insertOrgSql, [orgRest1, "Ori-Olokun Heritage Kitchen", "ori-olokun-org", now]);
    await tx.execute(insertOrgSql, [orgRest2, "Asawa Contemporary Bistro", "asawa-bistro-org", now]);
    await tx.execute(insertOrgSql, [orgLocal1, "Odua Botanical & Home Goods", "odua-botanical-org", now]);
    const insertMemberSql = "INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES ($1, $2, $3, $4, $5)";
    await tx.execute(insertMemberSql, [crypto5.randomUUID(), orgPharm1, pharmOwner1Id, "MERCHANT_OWNER", now]);
    await tx.execute(insertMemberSql, [crypto5.randomUUID(), orgPharm2, pharmOwner2Id, "MERCHANT_OWNER", now]);
    await tx.execute(insertMemberSql, [crypto5.randomUUID(), orgRest1, restOwner1Id, "MERCHANT_OWNER", now]);
    await tx.execute(insertMemberSql, [crypto5.randomUUID(), orgRest2, restOwner2Id, "MERCHANT_OWNER", now]);
    const bizPharm1 = crypto5.randomUUID();
    const bizPharm2 = crypto5.randomUUID();
    const bizPharm3 = crypto5.randomUUID();
    const bizRest1 = crypto5.randomUUID();
    const bizRest2 = crypto5.randomUUID();
    const bizLocal1 = crypto5.randomUUID();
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
          crypto5.randomUUID(),
          bizId,
          day,
          isSunday ? "12:00" : "08:00",
          isSunday ? "19:30" : "21:30",
          isLocalClosed
        ]);
      }
    }
    const prod1 = crypto5.randomUUID();
    const prod2 = crypto5.randomUUID();
    const prod3 = crypto5.randomUUID();
    const prod4 = crypto5.randomUUID();
    const prod5 = crypto5.randomUUID();
    const prod6 = crypto5.randomUUID();
    const prod7 = crypto5.randomUUID();
    const prod8 = crypto5.randomUUID();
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
      "Controlled opioid analgesic - strictly excluded from online commerce under Nigerian regulations.",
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
    const enq1 = crypto5.randomUUID();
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
    const menu1 = crypto5.randomUUID();
    const menu2 = crypto5.randomUUID();
    const menu3 = crypto5.randomUUID();
    const menu4 = crypto5.randomUUID();
    const menu5 = crypto5.randomUUID();
    const menu6 = crypto5.randomUUID();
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
    const ord1 = crypto5.randomUUID();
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
      [crypto5.randomUUID(), ord1, menu1, "Smoky Firewood Jollof & Peppered Goat", 65e4, 1, 65e4]
    );
    await tx.execute(
      "INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7)",
      [crypto5.randomUUID(), ord1, menu3, "Chilled Spiced Zobo Carafe (500ml)", 14e4, 1, 14e4]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ord1, "PENDING", "Order placed and awaiting verified payment", "Adesewa Ogunleye", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ord1, "ACCEPTED", "Payment verified via Flutterwave webhook; kitchen accepted", "Chef Biodun Adebisi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ord1, "PREPARING", "Kitchen is preparing your firewood Jollof", "Chef Biodun Adebisi", now]
    );
    await tx.execute(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
       VALUES ($1, $2, 'FLUTTERWAVE', 'FLW-NIT-2081-DEMO', 879750, 'NGN', 'PAID', '99182746', $3, $4)`,
      [crypto5.randomUUID(), ord1, now, now]
    );
    await tx.execute(
      `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
       VALUES ($1, $2, $3, 'ASSIGNED', 28, FALSE, $4, $5)`,
      [crypto5.randomUUID(), ord1, partner1Id, now, now]
    );
    const ordPharm = crypto5.randomUUID();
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
      [crypto5.randomUUID(), ordPharm, prod2, "Emzor Paracetamol 500mg (Pack of 24 Caplets)", 95e3, 2, 19e4]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ordPharm, "PENDING", "Pharmacy order submitted", "Adesewa Ogunleye", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ordPharm, "ACCEPTED", "Dispensary team verified eligibility & accepted order", "Pharm. Folake Oyekanmi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ordPharm, "PREPARING", "Sealed in tamper-evident N\xEDt\xF2s\xED pharmacy bag", "Pharm. Folake Oyekanmi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ordPharm, "READY_FOR_DISPATCH", "Ready for Osun Swift Dispatch rider handoff", "Pharm. Folake Oyekanmi", now]
    );
    await tx.execute(
      "INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [crypto5.randomUUID(), ordPharm, "OUT_FOR_DELIVERY", "Rider collected parcel and is approaching Oke-Fia Roundabout", "Osun Swift Dispatch", now]
    );
    await tx.execute(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, gateway_transaction_id, created_at, updated_at)
       VALUES ($1, $2, 'PAYSTACK', 'PSK-NIT-3014-DEMO', 264750, 'NGN', 'PAID', 'PSK-910283', $3, $4)`,
      [crypto5.randomUUID(), ordPharm, now, now]
    );
    await tx.execute(
      `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
       VALUES ($1, $2, $3, 'IN_TRANSIT', 4, TRUE, $4, $5)`,
      [crypto5.randomUUID(), ordPharm, partner1Id, now, now]
    );
    await tx.execute(
      "INSERT INTO notifications (id, user_id, title, message, category, is_read, created_at) VALUES ($1, $2, $3, $4, $5, FALSE, $6)",
      [
        crypto5.randomUUID(),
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
        'Controlled opioid analgesic - strictly excluded from online commerce under Nigerian regulations.',
        '/images/prod_tramadol_restricted.jpg',
        'Blister of 10 Capsules', 'Controlled Substances', TRUE, TRUE,
        'PROHIBITED_CONTROLLED', 'PAUSED', 'UNAVAILABLE', NULL, 0, $3,
        'Controlled drug: cannot be purchased or delivered online.', $4, $5
      )`,
      [crypto5.randomUUID(), oluyole.id, now, now, now]
    );
  }
}

// src/server/vercelHandler.ts
init_errorHandler();
init_requestLogger();

// src/server/services/googleAuthService.ts
init_client();
init_auth();
init_errorHandler();
init_jobScheduler();
init_analyticsService();
init_adminService();
import crypto20 from "node:crypto";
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
  return crypto20.createHash("sha256").update(code).digest("hex");
}
function getGoogleOAuthDiagnostics() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || "";
  const missing = [];
  const warnings = [];
  if (!clientId || clientId === "MY_GOOGLE_CLIENT_ID") {
    missing.push("GOOGLE_CLIENT_ID");
  } else if (!clientId.endsWith(".apps.googleusercontent.com")) {
    warnings.push("GOOGLE_CLIENT_ID does not end with .apps.googleusercontent.com - verify Web application client ID.");
  }
  if (!clientSecret || clientSecret === "MY_GOOGLE_CLIENT_SECRET") {
    missing.push("GOOGLE_CLIENT_SECRET");
  }
  if (process.env.VITE_GOOGLE_CLIENT_SECRET) {
    warnings.push("Remove VITE_GOOGLE_CLIENT_SECRET immediately - OAuth secrets must remain strictly server-side.");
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
    const publicKey = crypto20.createPublicKey({ key: jwk, format: "jwk" });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const signature = Buffer.from(signatureB64, "base64url");
    signatureValid = crypto20.verify("RSA-SHA256", signingInput, publicKey, signature);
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
  const state = crypto20.randomBytes(24).toString("base64url");
  const nonce = crypto20.randomBytes(24).toString("base64url");
  const codeVerifier = crypto20.randomBytes(32).toString("base64url");
  const codeChallenge = crypto20.createHash("sha256").update(codeVerifier).digest("base64url");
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
          await tx.execute(
            "UPDATE users SET email_verified = TRUE, email_verified_at = COALESCE(email_verified_at, $1), updated_at = $1 WHERE id = $2",
            [txNow, existingUser.id]
          );
          if (!boundGoogle) {
            await tx.execute(
              `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
               VALUES ($1, $2, 'GOOGLE', $3, $4, TRUE, $5, $6, $7)`,
              [
                crypto20.randomUUID(),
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
          userId = crypto20.randomUUID();
          isNewAccount = true;
          await tx.execute(
            `INSERT INTO users (
              id, email, password_hash, full_name, phone, role, default_area, saved_address,
              email_verified, email_verified_at, created_at, updated_at
            ) VALUES ($1, $2, '!OAUTH_GOOGLE_ONLY!', $3, '', 'CUSTOMER', 'Oke-Fia', '', TRUE, $4, $4, $5)`,
            [userId, identity.email, identity.name, txNow, txNow]
          );
          await tx.execute(
            `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
             VALUES ($1, $2, 'GOOGLE', $3, $4, TRUE, $5, $6, $7)`,
            [crypto20.randomUUID(), userId, identity.sub, identity.email, identity.picture || null, txNow, txNow]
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
      const handoffCode = crypto20.randomBytes(32).toString("base64url");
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
init_env();
init_auth();
init_errorHandler();
init_requestLogger();
init_verificationService();
import express3 from "express";
import path3 from "node:path";

// src/server/routes/authRoutes.ts
init_client();
init_auth();
import crypto22 from "node:crypto";
import { Router } from "express";
import { z as z2 } from "zod";

// src/server/middleware/rateLimit.ts
init_errorHandler();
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
    const effectiveMax = process.env.VITEST ? options.maxRequests * 10 : options.maxRequests;
    if (existing.count >= effectiveMax) {
      const retryAfterSec = Math.ceil((existing.resetAt - now) / 1e3);
      res.setHeader("Retry-After", String(retryAfterSec));
      next(new AppError(429, "RATE_LIMITED", "Too many requests. Please pause briefly and try again."));
      return;
    }
    existing.count += 1;
    next();
  };
}

// src/server/routes/authRoutes.ts
init_errorHandler();
init_requestLogger();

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
  deliveryLatitude: z.number().finite().min(-90).max(90).nullable().optional(),
  deliveryLongitude: z.number().finite().min(-180).max(180).nullable().optional(),
  deliveryInstructions: z.string().trim().max(240).optional().default(""),
  prescriptionReference: z.string().trim().max(160).optional().default(""),
  customerPhone: z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20).optional(),
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
  intentId: optionalEntityIdSchema,
  paymentProvider: z.enum(["FLUTTERWAVE", "PAYSTACK", "WALLET"]).default("FLUTTERWAVE"),
  items: z.array(
    z.object({
      menuItemId: optionalEntityIdSchema,
      pharmacyProductId: optionalEntityIdSchema,
      quantity: z.number().int().min(1).max(25)
    }).refine((item) => Boolean(item.menuItemId || item.pharmacyProductId), {
      message: "Each order item must reference a menu item or pharmacy product"
    })
  ).min(1, "Add at least one item to your order")
}).superRefine((val, ctx) => {
  const hasLat = typeof val.deliveryLatitude === "number";
  const hasLng = typeof val.deliveryLongitude === "number";
  if (hasLat !== hasLng) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: hasLat ? ["deliveryLongitude"] : ["deliveryLatitude"],
      message: "Both deliveryLatitude and deliveryLongitude must be provided together"
    });
    return;
  }
  if (hasLat && hasLng) {
    const lat = val.deliveryLatitude;
    const lng = val.deliveryLongitude;
    if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["deliveryLatitude"],
        message: "Delivery coordinates cannot be Null Island (0, 0)"
      });
    }
  }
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
  returnRoute: z.enum(["home", "search", "pharmacies", "restaurants", "business-detail", "account", "wallet"]).default("business-detail"),
  businessId: entityIdSchema,
  businessSlug: z.string().trim().min(2).max(160),
  fulfilmentMethod: z.enum(["DELIVERY", "COLLECTION"]).default("DELIVERY"),
  deliveryArea: z.string().trim().max(60).optional(),
  deliveryAddress: z.string().trim().max(240).optional(),
  deliveryInstructions: z.string().trim().max(240).optional(),
  prescriptionReference: z.string().trim().max(160).optional(),
  paymentProvider: z.enum(["FLUTTERWAVE", "PAYSTACK", "WALLET"]).optional(),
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
var otpCodeSchema = z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit verification code sent to your email");
var verifyEmailOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  code: otpCodeSchema
});
var resendVerificationOtpSchema = z.object({
  email: z.string().trim().email("Enter a valid email address")
});
var forgotPasswordRequestSchema = z.object({
  email: z.string().trim().email("Enter a valid email address")
});
var forgotPasswordVerifySchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  code: otpCodeSchema
});
var forgotPasswordResetSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  code: otpCodeSchema,
  newPassword: z.string().min(8, "New password must be at least 8 characters").max(128)
});
var pushSubscriptionSchema = z.object({
  endpoint: z.string().url("Invalid Web Push endpoint URL").max(2e3),
  keys: z.object({
    p256dh: z.string().trim().min(10).max(500),
    auth: z.string().trim().min(8).max(500)
  })
});
var EDITORIAL_ARTICLE_CATEGORIES = [
  "Food delivery",
  "Local restaurants",
  "Pharmacy and medicine delivery",
  "Customer guides",
  "Local guides"
];
var editorialArticleSectionSchema = z.object({
  heading: z.string().trim().min(3).max(160),
  paragraphs: z.array(z.string().trim().min(10).max(2e3)).min(1).max(12),
  bullets: z.array(z.string().trim().min(3).max(400)).max(15).optional()
});
var seoFaqItemSchema = z.object({
  question: z.string().trim().min(8).max(220),
  answer: z.string().trim().min(10).max(1e3)
});
var upsertEditorialArticleSchema = z.object({
  slug: z.string().trim().min(4).max(140).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase kebab-case"),
  title: z.string().trim().min(10).max(160),
  metaDescription: z.string().trim().min(50).max(180),
  excerpt: z.string().trim().min(20).max(320),
  category: z.enum(EDITORIAL_ARTICLE_CATEGORIES),
  tags: z.array(z.string().trim().min(2).max(50)).max(10).default([]),
  keywords: z.array(z.string().trim().min(2).max(80)).max(12).default([]),
  sections: z.array(editorialArticleSectionSchema).min(2).max(12),
  faqs: z.array(seoFaqItemSchema).max(8).default([]),
  relatedSlugs: z.array(z.string().trim().min(4).max(140)).max(6).default([]),
  featuredImageUrl: z.string().trim().min(1).max(300),
  featuredImageAlt: z.string().trim().min(8).max(220),
  authorName: z.string().trim().min(2).max(80),
  authorRole: z.string().trim().min(2).max(100),
  readingTimeMinutes: z.number().int().min(1).max(45).default(4),
  status: z.enum(["DRAFT", "PUBLISHED"]).default("DRAFT")
});
var verifyKycSchema = z.object({
  verificationType: z.enum(["BVN", "NIN"]),
  identifier: z.string().trim().regex(/^\d{11}$/, "Enter a valid 11-digit BVN or NIN"),
  firstName: z.string().trim().min(2, "Enter your legal first name").max(80),
  middleName: z.string().trim().max(80).optional().default(""),
  lastName: z.string().trim().min(2, "Enter your legal last name").max(80),
  gender: z.enum(["MALE", "FEMALE"]),
  birthday: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date of birth format"),
  phoneNumber: z.string().trim().min(10, "Enter a valid Nigerian phone number").max(20),
  consentAccepted: z.boolean().refine((val) => val === true, {
    message: "Confirm your consent to verify your identity with N\xEDt\xF2s\xED and PayVessel"
  })
});
var createPermanentVirtualAccountSchema = z.object({
  bankCode: z.enum(["120001", "999991"]).default("120001")
});
var createDisposableFundingIntentSchema = z.object({
  amountNaira: z.number().min(100, "Minimum wallet funding amount is \u20A6100").max(5e5, "Maximum single transfer funding amount is \u20A6500,000"),
  bankCode: z.enum(["120001", "999991"]).optional().default("120001"),
  idempotencyKey: z.string().trim().min(8).max(100).optional()
});
var validateMerchantBankAccountSchema = z.object({
  bankCode: z.string().trim().min(3).max(20),
  accountNumber: z.string().trim().regex(/^\d{10}$/, "Enter a valid 10-digit Nigerian NUBAN account number")
});
var saveMerchantBankAccountSchema = z.object({
  bankCode: z.string().trim().min(3).max(20),
  bankName: z.string().trim().min(2).max(120),
  accountNumber: z.string().trim().regex(/^\d{10}$/, "Enter a valid 10-digit Nigerian NUBAN account number"),
  setAsDefault: z.boolean().optional().default(true)
});
var requestMerchantWithdrawalSchema = z.object({
  bankAccountId: entityIdSchema,
  amountNaira: z.number().min(500, "Minimum payout withdrawal is \u20A6500").max(5e6, "Maximum single withdrawal is \u20A65,000,000"),
  password: z.string().min(1, "Enter your account password to confirm payout"),
  narration: z.string().trim().max(120).optional().default(""),
  idempotencyKey: z.string().trim().min(8).max(100).optional()
});
var walletOrderRefundSchema = z.object({
  reason: z.string().trim().min(4, "Provide a refund reason").max(240),
  amountNaira: z.number().min(1).max(5e6).optional(),
  refundDestination: z.enum(["ORIGINAL", "WALLET"]).optional()
});
var adminWalletFreezeSchema = z.object({
  frozen: z.boolean(),
  reason: z.string().trim().min(4, "Provide a clear reason").max(240)
});
var adminCreateWalletAdjustmentSchema = z.object({
  walletId: entityIdSchema,
  direction: z.enum(["CREDIT", "DEBIT"]),
  amountNaira: z.number().min(1).max(5e6),
  reason: z.string().trim().min(6, "Provide a detailed audit justification").max(300)
});
var adminResolveWalletAdjustmentSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  note: z.string().trim().min(4).max(240)
});
var adminResolveUnmatchedWebhookSchema = z.object({
  targetUserId: entityIdSchema,
  note: z.string().trim().min(4).max(240)
});

// src/server/routes/authRoutes.ts
init_jobScheduler();
init_adminService();

// src/server/services/otpAuthService.ts
init_env();
init_client();
init_errorHandler();
init_requestLogger();
import crypto21 from "node:crypto";
var OTP_TTL_SECONDS = 600;
var OTP_TTL_MINUTES = 10;
var OTP_RESEND_COOLDOWN_SECONDS = 45;
var OTP_MAX_ATTEMPTS = 5;
var IP_WINDOW_MINUTES = 15;
var IP_MAX_REQUESTS = 30;
function formatRoleAccountLabel(role) {
  switch (role) {
    case "MERCHANT_OWNER":
    case "MERCHANT_STAFF":
      return "N\xEDt\xF2s\xED Business account";
    case "ADMIN":
      return "N\xEDt\xF2s\xED Operations Admin account";
    default:
      return "N\xEDt\xF2s\xED Customer account";
  }
}
function generateSixDigitOtp() {
  return crypto21.randomInt(1e5, 1e6).toString();
}
function computeOtpHmac(params) {
  return crypto21.createHmac("sha256", getOtpPepper()).update(`${params.purpose}:${params.email.trim().toLowerCase()}:${params.userId}:${params.otpId}:${params.code.trim()}`).digest("hex");
}
function timingSafeHexMatch(hexA, hexB) {
  try {
    const bufA = Buffer.from(hexA, "hex");
    const bufB = Buffer.from(hexB, "hex");
    if (bufA.length === 0 || bufA.length !== bufB.length) return false;
    return crypto21.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}
async function assertOtpRequestAllowed(db, params) {
  if (params.ip) {
    const windowStartIso = new Date(Date.now() - IP_WINDOW_MINUTES * 60 * 1e3).toISOString();
    const ipRow = await db.queryOne(
      `SELECT COUNT(*)::int AS c FROM auth_otp_codes WHERE requested_ip = $1 AND created_at > $2`,
      [params.ip, windowStartIso]
    );
    if (toInt(ipRow?.c ?? 0) >= IP_MAX_REQUESTS) {
      throw new AppError(
        429,
        "OTP_RATE_LIMITED",
        "Too many verification code requests from this connection. Please wait a few minutes."
      );
    }
  }
  if (!params.skipCooldown && params.userId) {
    const latest = await db.queryOne(
      `SELECT created_at FROM auth_otp_codes
       WHERE user_id = $1 AND purpose = $2
       ORDER BY created_at DESC LIMIT 1`,
      [params.userId, params.purpose]
    );
    if (latest) {
      const elapsedSec = Math.floor((Date.now() - new Date(latest.created_at).getTime()) / 1e3);
      if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
        const retryAfterSeconds = Math.max(1, OTP_RESEND_COOLDOWN_SECONDS - elapsedSec);
        throw new AppError(
          429,
          "OTP_RESEND_COOLDOWN",
          `Please wait ${retryAfterSeconds}s before requesting another code.`,
          { retryAfterSeconds }
        );
      }
    }
  }
}
async function issueOtpCodeRecord(tx, params) {
  const normalizedEmail = params.email.trim().toLowerCase();
  await assertOtpRequestAllowed(tx, {
    userId: params.userId,
    email: normalizedEmail,
    purpose: params.purpose,
    ip: params.ip,
    skipCooldown: params.skipCooldown
  });
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1e3).toISOString();
  await tx.execute(
    `UPDATE auth_otp_codes
     SET consumed_at = COALESCE(consumed_at, $1)
     WHERE user_id = $2 AND purpose = $3 AND consumed_at IS NULL`,
    [nowIso, params.userId, params.purpose]
  );
  const otpId = crypto21.randomUUID();
  const code = generateSixDigitOtp();
  const codeHash = computeOtpHmac({
    purpose: params.purpose,
    email: normalizedEmail,
    userId: params.userId,
    otpId,
    code
  });
  await tx.execute(
    `INSERT INTO auth_otp_codes (
      id, user_id, email, purpose, code_hash, expires_at, consumed_at,
      attempts, max_attempts, requested_ip, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, NULL, 0, $7, $8, $9)`,
    [otpId, params.userId, normalizedEmail, params.purpose, codeHash, expiresAt, OTP_MAX_ATTEMPTS, params.ip || null, nowIso]
  );
  emitStructuredLog("info", "otp_code_issued", {
    requestId: params.requestId,
    userId: params.userId,
    purpose: params.purpose,
    otpId
  });
  return { otpId, code, expiresAt };
}
async function verifyOtpCode(params) {
  const normalizedEmail = params.email.trim().toLowerCase();
  const trimmedCode = params.code.trim();
  const outcome = await withTransaction(async (tx) => {
    const record = await tx.queryOne(
      `SELECT id, user_id, email, purpose, code_hash, expires_at, consumed_at, attempts, max_attempts
       FROM auth_otp_codes
       WHERE LOWER(email) = LOWER($1) AND purpose = $2 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [normalizedEmail, params.purpose]
    );
    if (!record) {
      return {
        ok: false,
        statusCode: 400,
        code: "OTP_INVALID_OR_EXPIRED",
        message: "This verification code is invalid, already used, or has expired. Request a new code."
      };
    }
    const expiresMs = new Date(record.expires_at).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      await tx.execute("UPDATE auth_otp_codes SET consumed_at = COALESCE(consumed_at, NOW()) WHERE id = $1", [
        record.id
      ]);
      return {
        ok: false,
        statusCode: 400,
        code: "OTP_EXPIRED",
        message: "This verification code has expired. Please request a fresh 6-digit code."
      };
    }
    const attempts = toInt(record.attempts);
    const maxAttempts = toInt(record.max_attempts, OTP_MAX_ATTEMPTS);
    if (attempts >= maxAttempts) {
      return {
        ok: false,
        statusCode: 429,
        code: "OTP_ATTEMPTS_EXCEEDED",
        message: "Too many incorrect attempts for this code. Please request a new verification code."
      };
    }
    const expectedHex = computeOtpHmac({
      purpose: params.purpose,
      email: normalizedEmail,
      userId: record.user_id,
      otpId: record.id,
      code: trimmedCode
    });
    const matches = timingSafeHexMatch(expectedHex, record.code_hash);
    if (!matches) {
      const nextAttempts = attempts + 1;
      await tx.execute("UPDATE auth_otp_codes SET attempts = $1 WHERE id = $2", [nextAttempts, record.id]);
      if (nextAttempts >= maxAttempts) {
        await tx.execute("UPDATE auth_otp_codes SET consumed_at = COALESCE(consumed_at, NOW()) WHERE id = $1", [
          record.id
        ]);
        return {
          ok: false,
          statusCode: 429,
          code: "OTP_ATTEMPTS_EXCEEDED",
          message: "Too many incorrect attempts. Please request a fresh verification code."
        };
      }
      const remaining = maxAttempts - nextAttempts;
      return {
        ok: false,
        statusCode: 400,
        code: "OTP_INCORRECT",
        message: `Incorrect 6-digit code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
      };
    }
    if (params.consumeOnSuccess) {
      const consumed = await tx.execute(
        "UPDATE auth_otp_codes SET consumed_at = NOW() WHERE id = $1 AND consumed_at IS NULL",
        [record.id]
      );
      if (consumed.rowCount === 0) {
        return {
          ok: false,
          statusCode: 409,
          code: "OTP_ALREADY_USED",
          message: "This verification code has already been used. Please request a new code."
        };
      }
    }
    return { ok: true, userId: record.user_id, otpId: record.id };
  });
  if (!outcome.ok) {
    emitStructuredLog("warn", "otp_verification_failed", {
      requestId: params.requestId,
      purpose: params.purpose,
      errorCategory: outcome.code
    });
    if (outcome.statusCode === 409) {
      throw new ConflictError(outcome.message);
    }
    if (outcome.statusCode === 401) {
      throw new UnauthorizedError(outcome.message);
    }
    throw new AppError(outcome.statusCode, outcome.code, outcome.message);
  }
  return { userId: outcome.userId, otpId: outcome.otpId };
}

// src/server/services/emailService.ts
init_env();
init_errorHandler();
init_requestLogger();
import { Resend } from "resend";
var testEmailTransportOverride = null;
function escapeHtml(raw) {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function renderBrandedOtpEmailHtml(params) {
  const safeName = escapeHtml(params.recipientName || "there");
  const safeHeading = escapeHtml(params.heading);
  const safeIntro = escapeHtml(params.intro);
  const safeSecurity = escapeHtml(params.securityNote);
  const safeFooter = escapeHtml(params.footerNote);
  const spacedCode = params.code.split("").join(" ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeHeading}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#EDE9DF;color:#22221F;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#EDE9DF;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#F5F2EA;border:1px solid rgba(34,34,31,0.16);">
            <tr>
              <td style="background-color:#22221F;padding:20px 28px;color:#EDE9DF;">
                <span style="font-size:18px;font-weight:700;letter-spacing:0.06em;">N\xCDT\xD2S\xCD</span>
                <span style="display:block;font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#B86B49;margin-top:4px;">Osogbo Local Commerce &amp; Delivery</span>
              </td>
            </tr>
            <tr>
              <td style="padding:28px;">
                <h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.25;font-weight:600;color:#22221F;">${safeHeading}</h1>
                <p style="margin:0 0 16px 0;font-size:15px;line-height:1.55;color:#45443F;">Hello ${safeName},</p>
                <p style="margin:0 0 22px 0;font-size:15px;line-height:1.55;color:#45443F;">${safeIntro}</p>
                <div style="background-color:#EDE9DF;border:1px solid #22221F;padding:18px 20px;text-align:center;margin:0 0 22px 0;">
                  <span style="display:block;font-size:11px;text-transform:uppercase;letter-spacing:0.12em;color:#45443F;margin-bottom:6px;">One-Time Security Code</span>
                  <span style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:0.18em;color:#22221F;">${spacedCode}</span>
                </div>
                <p style="margin:0 0 12px 0;font-size:13px;line-height:1.5;color:#22221F;"><strong>Valid for ${params.expiresMinutes} minutes.</strong> ${safeSecurity}</p>
                <p style="margin:0;font-size:13px;line-height:1.5;color:#6E6D66;">${safeFooter}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 28px;border-top:1px solid rgba(34,34,31,0.12);font-size:11px;color:#6E6D66;">
                N\xEDt\xF2s\xED Osogbo \xB7 Verified local pharmacies, kitchens &amp; riders \xB7 <a href="https://nitosi.ng" style="color:#B86B49;text-decoration:none;">nitosi.ng</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
async function dispatchOutboundEmail(msg, requestId) {
  if ((process.env.VITEST || process.env.NODE_ENV === "test") && testEmailTransportOverride) {
    try {
      const res = await testEmailTransportOverride(msg);
      emitStructuredLog("info", "email_otp_dispatched", {
        requestId,
        purpose: msg.purpose,
        provider: "test_transport",
        messageId: res?.id || null
      });
      return;
    } catch (err) {
      emitStructuredLog("error", "email_provider_error", {
        requestId,
        purpose: msg.purpose,
        provider: "test_transport",
        message: err instanceof Error ? err.message : "Test email transport error"
      });
      throw new ServiceUnavailableError(
        "EMAIL_DELIVERY_FAILED",
        "We could not deliver your verification email right now. Please try again shortly."
      );
    }
  }
  const cfg = getResendConfig();
  if (!cfg.configured || !cfg.apiKey) {
    emitStructuredLog("error", "email_service_not_configured", {
      requestId,
      purpose: msg.purpose
    });
    throw new ServiceUnavailableError(
      "EMAIL_SERVICE_NOT_CONFIGURED",
      "Email delivery service is not configured on the server (RESEND_API_KEY missing). Please contact support."
    );
  }
  try {
    const resend = new Resend(cfg.apiKey);
    const { data, error } = await resend.emails.send({
      from: cfg.fromEmail,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text
    });
    if (error) {
      emitStructuredLog("error", "resend_api_error", {
        requestId,
        purpose: msg.purpose,
        errorName: error.name,
        message: error.message
      });
      throw new ServiceUnavailableError(
        "EMAIL_DELIVERY_FAILED",
        "We could not send your verification email right now. Please try again in a moment."
      );
    }
    emitStructuredLog("info", "email_otp_dispatched", {
      requestId,
      purpose: msg.purpose,
      provider: "resend",
      messageId: data?.id || null
    });
  } catch (err) {
    if (err instanceof ServiceUnavailableError) throw err;
    emitStructuredLog("error", "resend_network_exception", {
      requestId,
      purpose: msg.purpose,
      message: err instanceof Error ? err.message : String(err)
    });
    throw new ServiceUnavailableError(
      "EMAIL_DELIVERY_FAILED",
      "Unable to reach the email delivery service right now. Please try again shortly."
    );
  }
}
async function sendEmailVerificationOtp(params) {
  const html = renderBrandedOtpEmailHtml({
    heading: "Verify your N\xEDt\xF2s\xED email address",
    recipientName: params.fullName,
    intro: `Enter the 6-digit code below to finish setting up your ${params.accountTypeLabel} on N\xEDt\xF2s\xED Osogbo.`,
    code: params.code,
    expiresMinutes: params.expiresMinutes,
    securityNote: "Never share this code with anyone - N\xEDt\xF2s\xED staff or riders will never ask for it.",
    footerNote: "If you did not create a N\xEDt\xF2s\xED account, you can safely ignore this message."
  });
  const text = `Hello ${params.fullName},

Your N\xEDt\xF2s\xED email verification code is: ${params.code}
Valid for ${params.expiresMinutes} minutes. Never share this code with anyone.
If you did not sign up for N\xEDt\xF2s\xED, you can ignore this message.`;
  await dispatchOutboundEmail(
    {
      to: params.to,
      subject: `${params.code} is your N\xEDt\xF2s\xED verification code`,
      html,
      text,
      purpose: "EMAIL_VERIFY",
      otpCodeForTestOnly: process.env.VITEST ? params.code : void 0
    },
    params.requestId
  );
}
async function sendPasswordResetOtp(params) {
  const html = renderBrandedOtpEmailHtml({
    heading: "Reset your N\xEDt\xF2s\xED password",
    recipientName: params.fullName,
    intro: `We received a request to reset the password for your ${params.accountTypeLabel}. Use the 6-digit code below to verify your identity.`,
    code: params.code,
    expiresMinutes: params.expiresMinutes,
    securityNote: "Completing this reset will sign out all previously active sessions for this account.",
    footerNote: "If you did not request a password reset, no changes have been made and you can safely ignore this email."
  });
  const text = `Hello ${params.fullName},

Your N\xEDt\xF2s\xED password reset code is: ${params.code}
Valid for ${params.expiresMinutes} minutes.
If you did not request a password reset, ignore this email.`;
  await dispatchOutboundEmail(
    {
      to: params.to,
      subject: `Reset your N\xEDt\xF2s\xED password - ${params.code}`,
      html,
      text,
      purpose: "PASSWORD_RESET",
      otpCodeForTestOnly: process.env.VITEST ? params.code : void 0
    },
    params.requestId
  );
}
async function sendGoogleOAuthResetNotice(params) {
  const safeName = escapeHtml(params.fullName || "there");
  const html = `<!doctype html><html lang="en"><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#EDE9DF;color:#22221F;padding:24px;"><div style="max-width:520px;margin:0 auto;background:#F5F2EA;border:1px solid rgba(34,34,31,0.16);padding:24px;"><h2 style="margin:0 0 12px 0;">Sign in to N\xEDt\xF2s\xED with Google</h2><p style="color:#45443F;font-size:15px;line-height:1.55;">Hello ${safeName},</p><p style="color:#45443F;font-size:15px;line-height:1.55;">A password reset was requested for this email address, but your N\xEDt\xF2s\xED account signs in using Google OAuth without a separate password.</p><p style="color:#6E6D66;font-size:13px;">Return to N\xEDt\xF2s\xED and choose <strong>Continue with Google</strong> to access your account.</p></div></body></html>`;
  const text = `Hello ${params.fullName},

Your N\xEDt\xF2s\xED account uses Google Sign-In and does not have a password configured. Return to N\xEDt\xF2s\xED and choose "Continue with Google".`;
  await dispatchOutboundEmail(
    {
      to: params.to,
      subject: "Your N\xEDt\xF2s\xED account uses Google Sign-In",
      html,
      text,
      purpose: "OAUTH_NOTICE"
    },
    params.requestId
  );
}

// src/server/services/betterAuthBridge.ts
init_env();
init_client();
init_requestLogger();
import { betterAuth } from "better-auth";
import { toNodeHandler } from "better-auth/node";
import { Pool as Pool2 } from "pg";
function createBetterAuthInstance(pool) {
  return betterAuth({
    appName: "N\xEDt\xF2s\xED",
    baseURL: resolveBetterAuthBaseUrl(),
    basePath: "/api/better-auth",
    secret: getRequiredSessionSecret(),
    database: pool,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true
    },
    user: {
      modelName: "users",
      fields: {
        name: "full_name",
        emailVerified: "email_verified",
        createdAt: "created_at",
        updatedAt: "updated_at"
      }
    }
  });
}
var betterAuthInstance = null;
var betterAuthPool = null;
function getBetterAuthInstance() {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    return null;
  }
  if (betterAuthInstance) {
    return betterAuthInstance;
  }
  try {
    const dbCfg = getDatabaseConnectionConfig(dbUrl);
    betterAuthPool = new Pool2({
      connectionString: dbCfg.connectionString,
      ssl: dbCfg.ssl,
      max: 2,
      idleTimeoutMillis: dbCfg.idleTimeoutMillis,
      connectionTimeoutMillis: dbCfg.connectionTimeoutMillis,
      allowExitOnIdle: true
    });
    betterAuthInstance = createBetterAuthInstance(betterAuthPool);
    return betterAuthInstance;
  } catch (err) {
    emitStructuredLog("warn", "better_auth_init_skipped", {
      message: err instanceof Error ? err.message : String(err)
    });
    return null;
  }
}
function getBetterAuthStatus() {
  return {
    configured: Boolean(process.env.DATABASE_URL?.trim()),
    basePath: "/api/better-auth",
    baseUrl: resolveBetterAuthBaseUrl()
  };
}
async function invalidateBetterAuthSessionsForUser(userId) {
  try {
    const db = getDb();
    await db.execute("UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1", [userId]);
    const baSessionExists = await db.queryOne(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = 'session'
       ) AS exists`
    );
    if (baSessionExists?.exists) {
      await db.execute('DELETE FROM "session" WHERE "userId" = $1', [userId]);
    }
  } catch (err) {
    emitStructuredLog("warn", "better_auth_session_invalidation_warning", {
      userId,
      message: err instanceof Error ? err.message : String(err)
    });
  }
}
function mountBetterAuthRoutes(app) {
  app.get("/api/better-auth/session-bridge", (req, res) => {
    res.json({
      authenticated: Boolean(req.authUser),
      user: req.authUser ?? null,
      betterAuth: getBetterAuthStatus()
    });
  });
  app.all(["/api/better-auth", "/api/better-auth/*"], (req, res) => {
    const instance = getBetterAuthInstance();
    if (!instance) {
      res.status(503).json({
        error: {
          code: "BETTER_AUTH_POSTGRES_REQUIRED",
          message: "Better Auth endpoints require a PostgreSQL DATABASE_URL connection."
        }
      });
      return;
    }
    const handler2 = toNodeHandler(instance);
    return handler2(req, res);
  });
}

// src/server/routes/authRoutes.ts
var authRouter = Router();
var authLimiter = rateLimit({ keyPrefix: "auth", windowMs: 6e4, maxRequests: 30 });
authRouter.post(
  "/register",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "register a new customer account");
    const input = registerCustomerSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const requestIp = req.ip || req.socket.remoteAddress || null;
    const userId = await withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [normalizedEmail]
      );
      if (existing) {
        throw new ConflictError("An account with this email already exists.");
      }
      const id = crypto22.randomUUID();
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      await tx.execute(
        `INSERT INTO users (
          id, email, password_hash, full_name, phone, role, default_area, saved_address,
          email_verified, email_verified_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, 'CUSTOMER', $6, $7, FALSE, NULL, $8, $9)`,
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
      const { code } = await issueOtpCodeRecord(tx, {
        userId: id,
        email: normalizedEmail,
        purpose: "EMAIL_VERIFY",
        ip: requestIp,
        requestId: req.requestId,
        skipCooldown: true
      });
      await sendEmailVerificationOtp({
        to: normalizedEmail,
        fullName: input.fullName,
        code,
        accountTypeLabel: formatRoleAccountLabel("CUSTOMER"),
        expiresMinutes: OTP_TTL_MINUTES,
        requestId: req.requestId
      });
      return id;
    });
    await recordAuditLogSafe({
      actorId: userId,
      actorEmail: normalizedEmail,
      actorRole: "CUSTOMER",
      action: "USER_SIGNUP_OTP_SENT",
      entityType: "USER",
      entityId: userId,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "Customer signup created unverified account and sent email OTP",
      metadata: { area: input.defaultArea }
    });
    const payload = {
      requiresEmailVerification: true,
      email: normalizedEmail,
      role: "CUSTOMER",
      expiresInSeconds: OTP_TTL_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: `We sent a 6-digit verification code to ${normalizedEmail}. Enter it below to activate your account.`
    };
    res.status(201).json(payload);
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
    const requestIp = req.ip || req.socket.remoteAddress || null;
    const { userId, bizId } = await withTransaction(async (tx) => {
      const existing = await tx.queryOne(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [normalizedEmail]
      );
      if (existing) {
        throw new ConflictError("An account with this email already exists.");
      }
      const newUserId = crypto22.randomUUID();
      const orgId = crypto22.randomUUID();
      const newBizId = crypto22.randomUUID();
      const baseSlug = input.businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
      const slug = `${baseSlug || "business"}-${crypto22.randomInt(100, 999)}`;
      await tx.execute(
        `INSERT INTO users (
          id, email, password_hash, full_name, phone, role, default_area, saved_address,
          email_verified, email_verified_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, 'MERCHANT_OWNER', $6, '', FALSE, NULL, $7, $8)`,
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
        [crypto22.randomUUID(), orgId, newUserId, nowIso]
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
          [crypto22.randomUUID(), newBizId, day, "08:30", "20:30"]
        );
      }
      const { code } = await issueOtpCodeRecord(tx, {
        userId: newUserId,
        email: normalizedEmail,
        purpose: "EMAIL_VERIFY",
        ip: requestIp,
        requestId: req.requestId,
        skipCooldown: true
      });
      await sendEmailVerificationOtp({
        to: normalizedEmail,
        fullName: input.fullName,
        code,
        accountTypeLabel: formatRoleAccountLabel("MERCHANT_OWNER"),
        expiresMinutes: OTP_TTL_MINUTES,
        requestId: req.requestId
      });
      return { userId: newUserId, bizId: newBizId };
    });
    await recordAuditLogSafe({
      actorId: userId,
      actorEmail: normalizedEmail,
      actorRole: "MERCHANT_OWNER",
      action: "MERCHANT_SIGNUP_OTP_SENT",
      entityType: "BUSINESS",
      entityId: bizId,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: `Registered ${input.businessName} pending email OTP verification`,
      metadata: { businessType: input.businessType, area: input.area }
    });
    const payload = {
      requiresEmailVerification: true,
      email: normalizedEmail,
      role: "MERCHANT_OWNER",
      expiresInSeconds: OTP_TTL_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: `We sent a 6-digit verification code to ${normalizedEmail}. Verify your email to access your business portal.`
    };
    res.status(201).json(payload);
  })
);
authRouter.post(
  "/verify-email-otp",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "verify a different account");
    const input = verifyEmailOtpSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const { userId } = await verifyOtpCode({
      email: normalizedEmail,
      code: input.code,
      purpose: "EMAIL_VERIFY",
      consumeOnSuccess: true,
      requestId: req.requestId
    });
    const db = getDb();
    await db.execute(
      `UPDATE users
       SET email_verified = TRUE,
           email_verified_at = COALESCE(email_verified_at, NOW()),
           updated_at = NOW()
       WHERE id = $1`,
      [userId]
    );
    const user = await loadAuthUserById(userId);
    if (!user) {
      throw new ForbiddenError("Unable to activate account. Please contact N\xEDt\xF2s\xED support.");
    }
    if (user.role === "CUSTOMER") {
      await createNotificationSafe({
        userId: user.id,
        title: "Welcome to N\xEDt\xF2s\xED Osogbo",
        message: "Your email is verified. You can now track pharmacy orders, availability enquiries, and neighbourhood kitchen deliveries.",
        category: "SYSTEM"
      });
    }
    const token = await signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    await recordAuditLogSafe({
      actor: user,
      action: "EMAIL_VERIFIED",
      entityType: "USER",
      entityId: user.id,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: `Email verified via 6-digit OTP (${user.role})`
    });
    res.json({ token, user });
  })
);
authRouter.post(
  "/resend-verification-otp",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = resendVerificationOtpSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const requestIp = req.ip || req.socket.remoteAddress || null;
    const db = getDb();
    const userRow = await db.queryOne(
      "SELECT id, full_name, role, email_verified, is_suspended FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
      [normalizedEmail]
    );
    if (userRow && !toBool(userRow.email_verified) && !toBool(userRow.is_suspended)) {
      await withTransaction(async (tx) => {
        const { code } = await issueOtpCodeRecord(tx, {
          userId: userRow.id,
          email: normalizedEmail,
          purpose: "EMAIL_VERIFY",
          ip: requestIp,
          requestId: req.requestId
        });
        await sendEmailVerificationOtp({
          to: normalizedEmail,
          fullName: userRow.full_name,
          code,
          accountTypeLabel: formatRoleAccountLabel(userRow.role),
          expiresMinutes: OTP_TTL_MINUTES,
          requestId: req.requestId
        });
      });
    }
    res.json({
      ok: true,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      message: "If your account is awaiting verification, a new 6-digit code has been sent."
    });
  })
);
authRouter.post(
  "/forgot-password/request",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = forgotPasswordRequestSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const requestIp = req.ip || req.socket.remoteAddress || null;
    const db = getDb();
    const genericMessage = "If an account matches that email address, we sent a 6-digit verification code to reset your password.";
    const userRow = await db.queryOne(
      `SELECT id, full_name, role, password_hash, is_suspended, is_ussd_guest
       FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [normalizedEmail]
    );
    if (userRow && !toBool(userRow.is_suspended) && !toBool(userRow.is_ussd_guest)) {
      if (userRow.password_hash === "!OAUTH_GOOGLE_ONLY!" || !userRow.password_hash) {
        try {
          await sendGoogleOAuthResetNotice({
            to: normalizedEmail,
            fullName: userRow.full_name,
            requestId: req.requestId
          });
        } catch (err) {
          emitStructuredLog("warn", "oauth_reset_notice_failed", {
            requestId: req.requestId,
            message: err instanceof Error ? err.message : String(err)
          });
        }
      } else {
        await withTransaction(async (tx) => {
          const { code } = await issueOtpCodeRecord(tx, {
            userId: userRow.id,
            email: normalizedEmail,
            purpose: "PASSWORD_RESET",
            ip: requestIp,
            requestId: req.requestId
          });
          await sendPasswordResetOtp({
            to: normalizedEmail,
            fullName: userRow.full_name,
            code,
            accountTypeLabel: formatRoleAccountLabel(userRow.role),
            expiresMinutes: OTP_TTL_MINUTES,
            requestId: req.requestId
          });
        });
        await recordAuditLogSafe({
          actorId: userRow.id,
          actorEmail: normalizedEmail,
          actorRole: userRow.role,
          action: "PASSWORD_RESET_OTP_SENT",
          entityType: "USER",
          entityId: userRow.id,
          outcome: "SUCCESS",
          requestId: req.requestId,
          details: "Password reset OTP requested and dispatched"
        });
      }
    }
    res.json({
      ok: true,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      expiresInSeconds: OTP_TTL_SECONDS,
      message: genericMessage
    });
  })
);
authRouter.post(
  "/forgot-password/verify",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = forgotPasswordVerifySchema.parse(req.body);
    await verifyOtpCode({
      email: input.email.toLowerCase(),
      code: input.code,
      purpose: "PASSWORD_RESET",
      consumeOnSuccess: false,
      requestId: req.requestId
    });
    res.json({
      valid: true,
      message: "Code verified. Choose a strong new password."
    });
  })
);
authRouter.post(
  "/forgot-password/reset",
  authLimiter,
  asyncHandler(async (req, res) => {
    const input = forgotPasswordResetSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const { userId } = await verifyOtpCode({
      email: normalizedEmail,
      code: input.code,
      purpose: "PASSWORD_RESET",
      consumeOnSuccess: true,
      requestId: req.requestId
    });
    const db = getDb();
    const userRow = await db.queryOne(
      "SELECT id, role, is_suspended FROM users WHERE id = $1 LIMIT 1",
      [userId]
    );
    if (!userRow || toBool(userRow.is_suspended)) {
      throw new ForbiddenError("This account cannot be reset right now.");
    }
    await db.execute("UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2", [
      hashPassword(input.newPassword),
      userRow.id
    ]);
    await invalidateBetterAuthSessionsForUser(userRow.id);
    clearSessionCookie(req, res);
    await createNotificationSafe({
      userId: userRow.id,
      title: "Password updated",
      message: "Your N\xEDt\xF2s\xED password was reset and previous sessions were signed out.",
      category: "SYSTEM"
    });
    await recordAuditLogSafe({
      actorId: userRow.id,
      actorEmail: normalizedEmail,
      actorRole: userRow.role,
      action: "PASSWORD_RESET_COMPLETED",
      entityType: "USER",
      entityId: userRow.id,
      outcome: "SUCCESS",
      requestId: req.requestId,
      details: "Password reset verified by email OTP; all prior sessions revoked"
    });
    res.json({
      ok: true,
      message: "Your password has been updated. All previous sessions have been signed out - sign in with your new password."
    });
  })
);
authRouter.post(
  "/login",
  authLimiter,
  asyncHandler(async (req, res) => {
    rejectIfAuthenticated(req, "sign into a different account");
    const input = loginSchema.parse(req.body);
    const normalizedEmail = input.email.toLowerCase();
    const requestIp = req.ip || req.socket.remoteAddress || null;
    const db = getDb();
    const row = await db.queryOne(
      "SELECT id, full_name, role, password_hash, email_verified, is_suspended FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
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
    if (!toBool(row.email_verified)) {
      try {
        await withTransaction(async (tx) => {
          const { code } = await issueOtpCodeRecord(tx, {
            userId: row.id,
            email: normalizedEmail,
            purpose: "EMAIL_VERIFY",
            ip: requestIp,
            requestId: req.requestId
          });
          await sendEmailVerificationOtp({
            to: normalizedEmail,
            fullName: row.full_name,
            code,
            accountTypeLabel: formatRoleAccountLabel(row.role),
            expiresMinutes: OTP_TTL_MINUTES,
            requestId: req.requestId
          });
        });
      } catch {
      }
      throw new AppError(
        403,
        "EMAIL_NOT_VERIFIED",
        "Please verify your email address with the 6-digit code sent to your inbox before signing in.",
        { email: normalizedEmail, requiresEmailVerification: true, resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS }
      );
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
      if (passBuf.length !== envBuf.length || !crypto22.timingSafeEqual(passBuf, envBuf)) {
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
        const id = crypto22.randomUUID();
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
      const id = crypto22.randomUUID();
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
    const id = crypto22.randomUUID();
    const ref = `TKT-OSG-${crypto22.randomInt(1e3, 9999)}`;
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
init_client();
init_searchService();

// src/server/services/editorialService.ts
init_client();
init_errorHandler();
init_adminService();
import crypto23 from "node:crypto";
function parseJsonArray(raw, fallback = []) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}
function mapEditorialRow(row) {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    metaDescription: String(row.meta_description),
    excerpt: String(row.excerpt),
    category: row.category,
    tags: parseJsonArray(row.tags_json),
    keywords: parseJsonArray(row.keywords_json),
    sections: parseJsonArray(row.sections_json),
    faqs: parseJsonArray(row.faq_json),
    relatedSlugs: parseJsonArray(row.related_slugs_json),
    featuredImageUrl: String(row.featured_image_url),
    featuredImageAlt: String(row.featured_image_alt),
    authorName: String(row.author_name),
    authorRole: String(row.author_role),
    readingTimeMinutes: toInt(row.reading_time_minutes, 4),
    status: row.status,
    publishedAt: toIsoOrNull(row.published_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}
async function listEditorialArticles(options) {
  const db = getDb();
  const params = [];
  const clauses = [];
  if (!options?.includeDrafts) {
    clauses.push("status = 'PUBLISHED'");
  }
  if (options?.category && options.category !== "ALL") {
    params.push(options.category);
    clauses.push(`category = $${params.length}`);
  }
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
  params.push(limit);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const res = await db.query(
    `SELECT *
     FROM editorial_articles
     ${whereSql}
     ORDER BY COALESCE(published_at, created_at) DESC, updated_at DESC
     LIMIT $${params.length}`,
    params
  );
  return res.rows.map((r) => mapEditorialRow(r));
}
async function getEditorialArticleBySlug(slug, options) {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;
  const db = getDb();
  const row = await db.queryOne(
    `SELECT * FROM editorial_articles WHERE LOWER(slug) = $1 LIMIT 1`,
    [cleanSlug]
  );
  if (!row) return null;
  const article = mapEditorialRow(row);
  if (!options?.includeDrafts && article.status !== "PUBLISHED") {
    return null;
  }
  return article;
}
async function getRelatedEditorialArticles(article, limit = 3) {
  const allPublished = await listEditorialArticles({ includeDrafts: false, limit: 40 });
  const others = allPublished.filter((a) => a.slug !== article.slug);
  const bySlug = new Map(others.map((a) => [a.slug, a]));
  const picked = [];
  for (const rel of article.relatedSlugs) {
    const match = bySlug.get(rel);
    if (match && !picked.some((p) => p.slug === match.slug)) {
      picked.push(match);
    }
  }
  for (const candidate of others) {
    if (picked.length >= limit) break;
    if (candidate.category === article.category && !picked.some((p) => p.slug === candidate.slug)) {
      picked.push(candidate);
    }
  }
  for (const candidate of others) {
    if (picked.length >= limit) break;
    if (!picked.some((p) => p.slug === candidate.slug)) {
      picked.push(candidate);
    }
  }
  return picked.slice(0, limit);
}
async function upsertEditorialArticle(actor, input, existingId, requestId) {
  const db = getDb();
  const cleanSlug = input.slug.trim().toLowerCase();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const conflictRow = await db.queryOne(
    "SELECT id FROM editorial_articles WHERE LOWER(slug) = $1 LIMIT 1",
    [cleanSlug]
  );
  if (conflictRow && conflictRow.id !== existingId) {
    throw new ConflictError(`An article with slug "${cleanSlug}" already exists.`);
  }
  const targetId = existingId || crypto23.randomUUID();
  const existingRow = existingId ? await db.queryOne("SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1", [existingId]) : null;
  if (existingId && !existingRow) {
    throw new NotFoundError("Editorial article not found.");
  }
  const existingPublishedAt = existingRow ? toIsoOrNull(existingRow.published_at) : null;
  const publishedAt = input.status === "PUBLISHED" ? existingPublishedAt || now : existingPublishedAt;
  if (existingRow) {
    await db.execute(
      `UPDATE editorial_articles
       SET slug = $1,
           title = $2,
           meta_description = $3,
           excerpt = $4,
           category = $5,
           tags_json = $6::jsonb,
           keywords_json = $7::jsonb,
           sections_json = $8::jsonb,
           faq_json = $9::jsonb,
           related_slugs_json = $10::jsonb,
           featured_image_url = $11,
           featured_image_alt = $12,
           author_name = $13,
           author_role = $14,
           reading_time_minutes = $15,
           status = $16,
           published_at = $17,
           updated_at = $18
       WHERE id = $19`,
      [
        cleanSlug,
        input.title,
        input.metaDescription,
        input.excerpt,
        input.category,
        JSON.stringify(input.tags),
        JSON.stringify(input.keywords),
        JSON.stringify(input.sections),
        JSON.stringify(input.faqs),
        JSON.stringify(input.relatedSlugs),
        input.featuredImageUrl,
        input.featuredImageAlt,
        input.authorName,
        input.authorRole,
        input.readingTimeMinutes,
        input.status,
        publishedAt,
        now,
        targetId
      ]
    );
  } else {
    await db.execute(
      `INSERT INTO editorial_articles (
        id, slug, title, meta_description, excerpt, category,
        tags_json, keywords_json, sections_json, faq_json, related_slugs_json,
        featured_image_url, featured_image_alt, author_name, author_role,
        reading_time_minutes, status, published_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb,
        $12, $13, $14, $15,
        $16, $17, $18, $19, $20
      )`,
      [
        targetId,
        cleanSlug,
        input.title,
        input.metaDescription,
        input.excerpt,
        input.category,
        JSON.stringify(input.tags),
        JSON.stringify(input.keywords),
        JSON.stringify(input.sections),
        JSON.stringify(input.faqs),
        JSON.stringify(input.relatedSlugs),
        input.featuredImageUrl,
        input.featuredImageAlt,
        input.authorName,
        input.authorRole,
        input.readingTimeMinutes,
        input.status,
        publishedAt,
        now,
        now
      ]
    );
  }
  await recordAuditLog({
    actor,
    action: existingRow ? "ADMIN_EDITORIAL_UPDATED" : "ADMIN_EDITORIAL_CREATED",
    entityType: "EDITORIAL_ARTICLE",
    entityId: targetId,
    requestId,
    details: `${existingRow ? "Updated" : "Created"} guide "${cleanSlug}" (${input.status}).`
  });
  const saved = await db.queryOne("SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1", [targetId]);
  return mapEditorialRow(saved);
}
async function updateEditorialArticleStatus(actor, id, status, requestId) {
  const db = getDb();
  const existing = await db.queryOne("SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1", [id]);
  if (!existing) {
    throw new NotFoundError("Editorial article not found.");
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const publishedAt = status === "PUBLISHED" ? toIsoOrNull(existing.published_at) || now : toIsoOrNull(existing.published_at);
  await db.execute(
    `UPDATE editorial_articles
     SET status = $1, published_at = $2, updated_at = $3
     WHERE id = $4`,
    [status, publishedAt, now, id]
  );
  await recordAuditLog({
    actor,
    action: "ADMIN_EDITORIAL_STATUS_CHANGED",
    entityType: "EDITORIAL_ARTICLE",
    entityId: id,
    requestId,
    details: `Set guide "${String(existing.slug)}" status to ${status}.`
  });
  const updated = await db.queryOne("SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1", [id]);
  return mapEditorialRow(updated);
}

// src/server/routes/publicRoutes.ts
init_errorHandler();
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
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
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
    res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=120");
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
    res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=120");
    res.json(details);
  })
);
var VALID_EDITORIAL_CATEGORIES = new Set(EDITORIAL_ARTICLE_CATEGORIES);
publicRouter.get(
  "/guides",
  asyncHandler(async (req, res) => {
    const rawCategory = typeof req.query.category === "string" ? req.query.category.trim() : void 0;
    const category = rawCategory && VALID_EDITORIAL_CATEGORIES.has(rawCategory) ? rawCategory : "ALL";
    const articles = await listEditorialArticles({ category, includeDrafts: false, limit: 50 });
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    res.json({ articles });
  })
);
publicRouter.get(
  "/guides/:slug",
  asyncHandler(async (req, res) => {
    const article = await getEditorialArticleBySlug(String(req.params.slug), { includeDrafts: false });
    if (!article) {
      throw new NotFoundError("Editorial guide not found.");
    }
    const relatedArticles = await getRelatedEditorialArticles(article, 3);
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
    res.json({ article, relatedArticles });
  })
);

// src/server/routes/enquiryRoutes.ts
init_auth();
init_errorHandler();
import { Router as Router3 } from "express";

// src/server/services/pharmacyService.ts
init_client();
init_stateMachines();
init_errorHandler();
init_jobScheduler();
init_analyticsService();
import crypto24 from "node:crypto";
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
  const id = crypto24.randomUUID();
  const referenceCode = `ENQ-OSG-${crypto24.randomInt(1e3, 9999)}`;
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
        crypto24.randomUUID(),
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
init_auth();
init_errorHandler();
import { Router as Router4 } from "express";
init_orderService();

// src/server/services/orderTrackingService.ts
init_client();
init_errorHandler();
init_routingService();
var LIVE_LOCATION_THRESHOLD_SECONDS = 20;
var STALE_LOCATION_THRESHOLD_SECONDS = 90;
function computeLocationFreshness(hasLocation, staleSeconds) {
  if (!hasLocation || staleSeconds === null || !Number.isFinite(staleSeconds)) {
    return "UNAVAILABLE";
  }
  if (staleSeconds <= LIVE_LOCATION_THRESHOLD_SECONDS) {
    return "LIVE";
  }
  if (staleSeconds <= STALE_LOCATION_THRESHOLD_SECONDS) {
    return "DELAYED";
  }
  return "STALE";
}
async function getAuthorizedOrderTracking(actor, orderId) {
  const db = getDb();
  const row = await db.queryOne(
    `SELECT o.id, o.order_number, o.order_category, o.customer_id, o.business_id,
            b.organisation_id, b.name AS business_name, b.phone AS business_phone,
            b.address AS business_address, b.area AS business_area,
            b.latitude AS business_lat, b.longitude AS business_lng,
            o.fulfilment_method, o.delivery_area, o.delivery_address,
            o.delivery_latitude, o.delivery_longitude,
            o.status, o.payment_status, o.updated_at,
            d.status AS delivery_status, d.updated_at AS delivery_updated_at,
            d.estimated_minutes, d.is_approaching_destination, d.rider_id,
            d.arrived_pickup_at, d.picked_up_at, d.arrived_dropoff_at, d.completed_at,
            rp.full_name AS rider_full_name, rp.phone AS rider_phone,
            rp.vehicle_type AS rider_vehicle_type, rp.vehicle_model AS rider_vehicle_model,
            rp.plate_number AS rider_plate_number,
            p.name AS partner_name, p.phone AS partner_phone,
            rll.latitude AS rider_lat, rll.longitude AS rider_lng,
            rll.accuracy_meters AS rider_accuracy_meters,
            rll.heading_degrees AS rider_heading, rll.speed_mps AS rider_speed_mps,
            rll.recorded_at AS rider_recorded_at,
            dc.status AS dispatch_cycle_status
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     LEFT JOIN delivery_requests d ON d.order_id = o.id
     LEFT JOIN rider_profiles rp ON rp.id = d.rider_id
     LEFT JOIN delivery_partners p ON p.id = d.partner_id
     LEFT JOIN rider_latest_location rll ON rll.rider_id = d.rider_id
     LEFT JOIN dispatch_cycles dc ON dc.order_id = o.id
     WHERE o.id = $1
     LIMIT 1`,
    [orderId]
  );
  if (!row) {
    throw new NotFoundError("Order not found.");
  }
  if (actor.role !== "ADMIN") {
    if (actor.role === "CUSTOMER" && row.customer_id !== actor.id) {
      throw new ForbiddenError("You can only track your own orders.");
    }
    if ((actor.role === "MERCHANT_OWNER" || actor.role === "MERCHANT_STAFF") && row.organisation_id !== actor.organisationId) {
      throw new ForbiddenError("You can only track orders belonging to your business.");
    }
  }
  const pickupLat = row.business_lat != null ? toNum(row.business_lat) : 7.771;
  const pickupLng = row.business_lng != null ? toNum(row.business_lng) : 4.556;
  const dropoffPoint = resolveAuthoritativeDropoffCoordinates({
    deliveryLatitude: row.delivery_latitude != null ? toNum(row.delivery_latitude) : null,
    deliveryLongitude: row.delivery_longitude != null ? toNum(row.delivery_longitude) : null,
    area: row.delivery_area,
    address: row.delivery_address
  });
  const isCompletedOrTerminal = row.status === "DELIVERED" || row.delivery_status === "DELIVERED" || Boolean(row.completed_at);
  const isCancelled = ["CANCELLED", "REJECTED", "REFUND_PENDING", "REFUNDED"].includes(row.status);
  let operationalStage;
  let operationalLabel;
  let operationalSubtitle;
  if (isCancelled) {
    operationalStage = "CANCELLED";
    operationalLabel = row.status === "REJECTED" ? "Order declined" : "Order cancelled";
    operationalSubtitle = "Delivery tracking is closed for this order.";
  } else if (isCompletedOrTerminal) {
    operationalStage = "COMPLETED";
    operationalLabel = "Delivery completed";
    operationalSubtitle = `Order handed over at ${row.delivery_area}. Live rider GPS sharing has ended.`;
  } else if (row.delivery_status === "ISSUE_REPORTED") {
    operationalStage = "ISSUE_REPORTED";
    operationalLabel = "Delivery issue reported";
    operationalSubtitle = "Operations team and dispatch are reviewing this trip.";
  } else if (row.payment_status !== "PAID") {
    operationalStage = "AWAITING_PAYMENT";
    operationalLabel = row.payment_status === "FAILED" ? "Payment failed" : "Awaiting payment verification";
    operationalSubtitle = "Rider dispatch starts automatically once payment clears.";
  } else if (row.status === "AWAITING_PHARMACY_CONFIRMATION" || row.status === "AWAITING_PRESCRIPTION_VERIFICATION") {
    operationalStage = "AWAITING_VERIFICATION";
    operationalLabel = row.status === "AWAITING_PRESCRIPTION_VERIFICATION" ? "Awaiting prescription verification" : "Awaiting pharmacist confirmation";
    operationalSubtitle = `${row.business_name} pharmacist must approve before rider dispatch.`;
  } else if (row.arrived_dropoff_at) {
    operationalStage = "ARRIVED_AT_DROPOFF";
    operationalLabel = "Rider has arrived at destination";
    operationalSubtitle = `${row.rider_full_name || row.partner_name || "Your rider"} is outside your drop-off point.`;
  } else if (row.delivery_status === "IN_TRANSIT" || row.status === "OUT_FOR_DELIVERY") {
    operationalStage = "HEADING_TO_DROPOFF";
    operationalLabel = "Rider heading to destination";
    operationalSubtitle = `En route from ${row.business_name} toward ${row.delivery_area}.`;
  } else if (row.picked_up_at || row.delivery_status === "PICKED_UP") {
    operationalStage = "PICKED_UP";
    operationalLabel = "Order picked up";
    operationalSubtitle = "Rider has collected your package and is setting off.";
  } else if (row.arrived_pickup_at) {
    operationalStage = "RIDER_AT_PICKUP";
    operationalLabel = "Rider has arrived at pickup";
    operationalSubtitle = `Waiting at ${row.business_name} for handoff.`;
  } else if (row.rider_id || row.delivery_status === "ASSIGNED" && row.partner_name) {
    operationalStage = "RIDER_ASSIGNED";
    operationalLabel = "Rider heading to pickup";
    operationalSubtitle = `${row.rider_full_name || row.partner_name || "Assigned rider"} is heading to ${row.business_name}.`;
  } else {
    operationalStage = "WAITING_FOR_RIDER";
    operationalLabel = "Waiting for a rider";
    operationalSubtitle = row.dispatch_cycle_status === "NO_RIDERS_AVAILABLE" ? "Searching for an available N\xEDt\xF2s\xED rider near pickup." : "Broadcasting delivery offer to nearby Osogbo riders.";
  }
  const canShareRiderCoords = !isCompletedOrTerminal && !isCancelled && Boolean(row.rider_id) && row.rider_lat != null && row.rider_lng != null;
  const recordedAtIso = toIsoOrNull(row.rider_recorded_at);
  const staleSeconds = recordedAtIso ? Math.max(0, Math.floor((Date.now() - new Date(recordedAtIso).getTime()) / 1e3)) : null;
  const locationFreshness = computeLocationFreshness(
    canShareRiderCoords,
    canShareRiderCoords ? staleSeconds : null
  );
  const riderLocationIsStale = locationFreshness === "STALE";
  const hasRiderIdentity = Boolean(row.rider_id || row.delivery_status && row.partner_name);
  const assignedRider = hasRiderIdentity ? {
    riderId: row.rider_id || "partner-dispatch",
    fullName: row.rider_full_name || row.partner_name || "N\xEDt\xF2s\xED Dispatch Rider",
    phone: row.rider_phone || row.partner_phone || row.business_phone || "",
    vehicleType: row.rider_vehicle_type || "MOTORCYCLE",
    vehicleModel: row.rider_vehicle_model || "Dispatch Motorcycle",
    plateNumber: row.rider_plate_number || "OSG-DISPATCH",
    avatarUrl: null,
    location: canShareRiderCoords ? {
      latitude: toNum(row.rider_lat),
      longitude: toNum(row.rider_lng),
      accuracyMeters: row.rider_accuracy_meters != null ? toNum(row.rider_accuracy_meters) : null,
      headingDegrees: row.rider_heading != null ? toNum(row.rider_heading) : null,
      speedMps: row.rider_speed_mps != null ? toNum(row.rider_speed_mps) : null,
      recordedAt: recordedAtIso
    } : null
  } : null;
  let route = null;
  let estimatedMinutes = isCompletedOrTerminal || isCancelled ? null : row.estimated_minutes != null ? toInt(row.estimated_minutes) : null;
  if (row.fulfilment_method === "DELIVERY" && !isCancelled && !isCompletedOrTerminal) {
    const headingToPickup = (operationalStage === "RIDER_ASSIGNED" || operationalStage === "RIDER_AT_PICKUP") && assignedRider?.location;
    if (headingToPickup && assignedRider?.location) {
      route = await estimateMotorcycleRoute({
        fromLat: assignedRider.location.latitude,
        fromLng: assignedRider.location.longitude,
        toLat: pickupLat,
        toLng: pickupLng
      });
      estimatedMinutes = Math.max(2, Math.round(route.durationSeconds / 60) + 5);
    } else if ((operationalStage === "PICKED_UP" || operationalStage === "HEADING_TO_DROPOFF" || operationalStage === "ARRIVED_AT_DROPOFF") && assignedRider?.location) {
      route = await estimateMotorcycleRoute({
        fromLat: assignedRider.location.latitude,
        fromLng: assignedRider.location.longitude,
        toLat: dropoffPoint.latitude,
        toLng: dropoffPoint.longitude
      });
      estimatedMinutes = Math.max(1, Math.round(route.durationSeconds / 60));
    } else {
      route = await estimateMotorcycleRoute({
        fromLat: pickupLat,
        fromLng: pickupLng,
        toLat: dropoffPoint.latitude,
        toLng: dropoffPoint.longitude
      });
      if (estimatedMinutes === null) {
        estimatedMinutes = Math.max(8, Math.round(route.durationSeconds / 60) + 8);
      }
    }
  }
  const latestTimestamps = [toIso(row.updated_at), toIsoOrNull(row.delivery_updated_at), recordedAtIso].filter((v) => Boolean(v)).sort();
  return {
    orderId: row.id,
    orderNumber: row.order_number,
    orderCategory: row.order_category,
    fulfilmentMethod: row.fulfilment_method,
    orderStatus: row.status,
    paymentStatus: row.payment_status,
    deliveryStatus: row.delivery_status,
    dispatchCycleStatus: row.dispatch_cycle_status,
    operationalStage,
    operationalLabel,
    operationalSubtitle,
    estimatedMinutes,
    lastUpdatedAt: latestTimestamps[latestTimestamps.length - 1] || toIso(row.updated_at),
    locationFreshness,
    riderLocationIsStale,
    riderLocationStaleSeconds: canShareRiderCoords ? staleSeconds : null,
    pickup: {
      businessName: row.business_name,
      businessPhone: row.business_phone || "",
      address: row.business_address,
      area: row.business_area,
      latitude: pickupLat,
      longitude: pickupLng
    },
    dropoff: {
      area: row.delivery_area,
      address: row.delivery_address,
      latitude: dropoffPoint.latitude,
      longitude: dropoffPoint.longitude,
      precision: dropoffPoint.precision
    },
    assignedRider,
    route
  };
}

// src/server/routes/orderRoutes.ts
init_realtimeService();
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
        deliveryLatitude: input.deliveryLatitude ?? null,
        deliveryLongitude: input.deliveryLongitude ?? null,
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
orderRouter.get(
  "/:id/tracking",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tracking = await getAuthorizedOrderTracking(req.authUser, String(req.params.id));
    res.json({ tracking });
  })
);
orderRouter.post(
  "/:id/realtime-token",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tokenInfo = await issueRealtimeChannelToken(req.authUser, `order:${String(req.params.id)}`);
    res.json(tokenInfo);
  })
);

// src/server/routes/paymentRoutes.ts
import { Router as Router5 } from "express";
import { z as z3 } from "zod";
init_auth();
init_errorHandler();
init_paymentService();

// src/server/services/payvesselClient.ts
init_env();
init_errorHandler();
init_requestLogger();
import crypto25 from "node:crypto";
var DEFAULT_PAYVESSEL_TIMEOUT_MS = 15e3;
function resolveEffectiveConfig(override) {
  const base = getPayVesselConfig();
  if (!override) return base;
  const merged = { ...base, ...override };
  merged.configured = Boolean(merged.apiKey && merged.apiSecret && merged.businessId);
  merged.webhookConfigured = Boolean(merged.apiSecret);
  return merged;
}
function requireConfiguredPayVessel(config) {
  if (!config.apiKey || !config.apiSecret || !config.businessId) {
    throw new ServiceUnavailableError(
      "PAYVESSEL_NOT_CONFIGURED",
      "PayVessel virtual account & payout services are not configured. Set PAYVESSEL_API_KEY, PAYVESSEL_API_SECRET, and PAYVESSEL_BUSINESS_ID on the server."
    );
  }
  return {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    apiSecret: config.apiSecret,
    businessId: config.businessId
  };
}
function toKoboFromMajor(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }
  if (typeof raw === "string" && raw.trim()) {
    const cleaned = raw.replace(/,/g, "").trim();
    const num = Number(cleaned);
    if (Number.isFinite(num)) {
      return Math.round(num * 100);
    }
  }
  return 0;
}
function maskIdentifier(value, visibleEnd = 4) {
  const clean = value.trim();
  if (clean.length <= visibleEnd) return "*".repeat(clean.length);
  return `${"*".repeat(clean.length - visibleEnd)}${clean.slice(-visibleEnd)}`;
}
async function callPayVesselApi(path4, method, body, options) {
  const config = resolveEffectiveConfig(options?.configOverride);
  const creds = requireConfiguredPayVessel(config);
  const fetchImpl = options?.fetchFn || fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PAYVESSEL_TIMEOUT_MS;
  const url = `${creds.baseUrl}${path4.startsWith("/") ? path4 : `/${path4}`}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method,
      headers: {
        "api-key": creds.apiKey,
        "api-secret": creds.apiSecret,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: body ? JSON.stringify(body) : void 0,
      signal: controller.signal
    });
    const rawText = await resp.text().catch(() => "");
    let parsed = {};
    try {
      const candidate = rawText ? JSON.parse(rawText) : {};
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = candidate;
      }
    } catch {
      emitStructuredLog("error", "payvessel_invalid_json", {
        requestId: options?.requestId,
        path: path4,
        httpStatus: resp.status
      });
      throw new AppError(
        502,
        "PAYVESSEL_INVALID_RESPONSE",
        `PayVessel returned a non-JSON response (HTTP ${resp.status}).`
      );
    }
    if (!resp.ok) {
      const providerMsg = typeof parsed.message === "string" && parsed.message.trim() || typeof parsed.error === "string" && parsed.error.trim() || `PayVessel API error (HTTP ${resp.status})`;
      emitStructuredLog("error", "payvessel_api_error", {
        requestId: options?.requestId,
        path: path4,
        httpStatus: resp.status,
        providerMessage: providerMsg.slice(0, 180)
      });
      if (resp.status === 401 || resp.status === 403) {
        throw new AppError(
          502,
          "PAYVESSEL_AUTH_ERROR",
          `PayVessel rejected API credentials: ${providerMsg}`
        );
      }
      throw new AppError(resp.status >= 400 && resp.status < 500 ? 400 : 502, "PAYVESSEL_API_ERROR", providerMsg);
    }
    return { statusCode: resp.status, json: parsed };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (timedOut) {
      throw new AppError(504, "PAYVESSEL_TIMEOUT", "PayVessel request timed out. Please retry shortly.");
    }
    emitStructuredLog("error", "payvessel_network_error", {
      requestId: options?.requestId,
      path: path4,
      message: err instanceof Error ? err.message : String(err)
    });
    throw new AppError(502, "PAYVESSEL_NETWORK_ERROR", "Unable to reach PayVessel service.");
  } finally {
    clearTimeout(timer);
  }
}
function extractVirtualAccountFromResponse(json, fallbackBankCode, businessId) {
  const dataObj = json.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  const banksCandidate = (Array.isArray(json.banks) ? json.banks : null) || (Array.isArray(dataObj.banks) ? dataObj.banks : null);
  const firstBank = banksCandidate && banksCandidate.length > 0 && typeof banksCandidate[0] === "object" && banksCandidate[0] !== null ? banksCandidate[0] : dataObj;
  const nestedVa = firstBank.virtualAccount && typeof firstBank.virtualAccount === "object" ? firstBank.virtualAccount : firstBank.virtual_account && typeof firstBank.virtual_account === "object" ? firstBank.virtual_account : firstBank;
  const accountNumber = String(
    nestedVa.accountNumber ?? nestedVa.account_number ?? nestedVa.virtualAccountNumber ?? firstBank.accountNumber ?? firstBank.account_number ?? ""
  ).trim();
  const bankName = String(
    nestedVa.bankName ?? nestedVa.bank_name ?? firstBank.bankName ?? firstBank.bank_name ?? (fallbackBankCode === "999991" ? "PalmPay" : "9Payment Service Bank (9PSB)")
  ).trim();
  const bankCode = String(
    nestedVa.bankCode ?? nestedVa.bank_code ?? firstBank.bankCode ?? firstBank.bank_code ?? fallbackBankCode
  ).trim();
  const accountName = String(
    nestedVa.accountName ?? nestedVa.account_name ?? firstBank.accountName ?? firstBank.account_name ?? "Nitosi Customer Wallet"
  ).trim();
  const trackingReference = String(
    nestedVa.trackingReference ?? nestedVa.tracking_reference ?? firstBank.trackingReference ?? firstBank.tracking_reference ?? dataObj.trackingReference ?? dataObj.tracking_reference ?? json.trackingReference ?? accountNumber
  ).trim();
  const rawExpiry = nestedVa.expire_date ?? nestedVa.expireDate ?? nestedVa.expires_at ?? firstBank.expire_date ?? dataObj.expire_date ?? json.expire_date ?? null;
  let expiresAt = null;
  if (typeof rawExpiry === "string" && rawExpiry.trim()) {
    const parsed = new Date(rawExpiry.trim());
    if (!Number.isNaN(parsed.getTime())) {
      expiresAt = parsed.toISOString();
    }
  }
  if (!accountNumber || !/^\d{8,14}$/.test(accountNumber)) {
    throw new AppError(
      502,
      "PAYVESSEL_INVALID_RESPONSE",
      "PayVessel did not return a valid virtual account number."
    );
  }
  return {
    bankCode,
    bankName,
    accountNumber,
    accountName,
    trackingReference,
    expiresAt,
    businessId: String(json.business ?? dataObj.business ?? businessId),
    rawPayload: json
  };
}
async function createPayVesselVirtualAccount(params, options) {
  const config = resolveEffectiveConfig(options?.configOverride);
  const creds = requireConfiguredPayVessel(config);
  const payload = {
    email: params.email,
    name: params.name,
    phoneNumber: params.phoneNumber,
    bankcode: [params.bankCode],
    account_type: params.accountType,
    businessid: creds.businessId
  };
  if (params.bvn) payload.bvn = params.bvn;
  if (params.nin) payload.nin = params.nin;
  const { json } = await callPayVesselApi(
    "/pms/api/external/request/customerReservedAccount/",
    "POST",
    payload,
    options
  );
  if (json.status === false) {
    throw new AppError(
      400,
      "PAYVESSEL_VA_CREATE_FAILED",
      typeof json.message === "string" ? json.message : "Unable to provision virtual account with PayVessel."
    );
  }
  return extractVirtualAccountFromResponse(json, params.bankCode, creds.businessId);
}
async function getPayVesselVirtualAccount(idOrTrackingRef, options) {
  const { json } = await callPayVesselApi(
    `/pms/api/external/request/customerReservedAccount/${encodeURIComponent(idOrTrackingRef)}`,
    "GET",
    void 0,
    options
  );
  return json;
}
async function upgradePayVesselVirtualAccountKyc(accountNumber, kyc, options) {
  const body = {};
  if (kyc.bvn) body.bvn = kyc.bvn;
  if (kyc.nin) body.nin = kyc.nin;
  const { json } = await callPayVesselApi(
    `/pms/api/external/request/customerReservedAccount/${encodeURIComponent(accountNumber)}/`,
    "PUT",
    body,
    options
  );
  return json;
}
async function getPayVesselBusinessBalance(options) {
  const { json } = await callPayVesselApi(
    "/pms/api/external/request/wallet/balance/",
    "GET",
    void 0,
    options
  );
  const data = json.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  const availableKobo = toKoboFromMajor(data.available_balance ?? data.availableBalance ?? 0);
  const ledgerKobo = toKoboFromMajor(data.ledger_balance ?? data.ledgerBalance ?? data.available_balance ?? 0);
  const currency = String(data.currency ?? "NGN").toUpperCase();
  return {
    availableKobo,
    ledgerKobo,
    currency,
    rawPayload: json
  };
}
async function listPayVesselBanks(options) {
  const { json } = await callPayVesselApi(
    "/pms/api/external/request/wallet/banks/",
    "GET",
    void 0,
    options
  );
  const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.banks) ? json.banks : [];
  return rawList.filter((entry) => Boolean(entry && typeof entry === "object")).filter((entry) => entry.is_active !== false).map((entry) => ({
    bankCode: String(entry.bank_code ?? entry.bankCode ?? entry.code ?? "").trim(),
    bankName: String(entry.bank_name ?? entry.bankName ?? entry.name ?? "").trim(),
    bankShortName: String(
      entry.bank_short_name ?? entry.bankShortName ?? entry.bank_name ?? entry.bankName ?? ""
    ).trim(),
    bankLogoUrl: typeof entry.bank_logo_url === "string" && entry.bank_logo_url.trim() ? entry.bank_logo_url.trim() : null
  })).filter((item) => Boolean(item.bankCode && item.bankName));
}
async function validatePayVesselBankAccount(params, options) {
  const { json } = await callPayVesselApi(
    "/pms/api/external/request/wallet/validate-account/",
    "POST",
    {
      account_number: params.accountNumber,
      bank_code: params.bankCode
    },
    options
  );
  if (json.status === false) {
    throw new AppError(
      400,
      "PAYVESSEL_ACCOUNT_VALIDATION_FAILED",
      typeof json.message === "string" ? json.message : "Unable to verify bank account details."
    );
  }
  const data = json.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  const accountName = String(data.account_name ?? data.accountName ?? "").trim();
  if (!accountName) {
    throw new AppError(
      400,
      "PAYVESSEL_ACCOUNT_VALIDATION_FAILED",
      "PayVessel did not return an account holder name for those bank details."
    );
  }
  return {
    bankCode: String(data.bank_code ?? data.bankCode ?? params.bankCode).trim(),
    bankName: String(data.bank_name ?? data.bankName ?? "").trim(),
    accountNumber: String(data.account_number ?? data.accountNumber ?? params.accountNumber).trim(),
    accountName
  };
}
async function transferViaPayVessel(params, options) {
  const payload = {
    amount: Number((params.amountKobo / 100).toFixed(2)),
    account_number: params.accountNumber,
    bank_code: params.bankCode,
    account_name: params.accountName,
    narration: params.narration,
    reference: params.reference
  };
  if (params.otp) {
    payload.otp = params.otp;
  }
  const { json } = await callPayVesselApi(
    "/pms/api/external/request/wallet/transfer/",
    "POST",
    payload,
    options
  );
  const data = json.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  const rawStatus = String(data.status ?? json.transfer_status ?? "").trim().toLowerCase();
  const status = rawStatus === "success" || rawStatus === "successful" || rawStatus === "completed" ? "success" : rawStatus === "failed" || rawStatus === "reversed" || json.status === false ? "failed" : "pending";
  return {
    reference: String(data.reference ?? params.reference).trim(),
    sessionId: typeof data.session_id === "string" && data.session_id.trim() ? data.session_id.trim() : typeof data.sessionId === "string" && data.sessionId.trim() ? data.sessionId.trim() : null,
    status,
    feeKobo: toKoboFromMajor(data.fee ?? 0),
    message: typeof json.message === "string" ? json.message : "Transfer submitted to PayVessel.",
    rawPayload: json
  };
}
async function getPayVesselTransferStatus(params, options) {
  const body = {};
  if (params.reference) body.reference = params.reference;
  if (params.sessionId) body.session_id = params.sessionId;
  const { json } = await callPayVesselApi(
    "/pms/api/external/request/wallet/transfer-status/",
    "POST",
    body,
    options
  );
  const data = json.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  const rawStatus = String(data.status ?? "").trim().toLowerCase();
  const status = rawStatus === "success" || rawStatus === "successful" || rawStatus === "completed" ? "success" : rawStatus === "failed" || rawStatus === "reversed" ? "failed" : "pending";
  return {
    reference: String(data.reference ?? params.reference ?? "").trim(),
    sessionId: typeof data.session_id === "string" && data.session_id.trim() ? data.session_id.trim() : null,
    status,
    feeKobo: toKoboFromMajor(data.fee ?? 0),
    message: typeof json.message === "string" ? json.message : `Transfer status: ${status}`,
    rawPayload: json
  };
}
async function verifyPayVesselKyc(params, options) {
  const path4 = params.verificationType === "BVN" ? "/kyc/api/v1/merchant/bvn/basic" : "/kyc/api/v1/merchant/nin/basic";
  const body = params.verificationType === "BVN" ? {
    bvn: params.identifier,
    first_name: params.firstName,
    middle_name: params.middleName || "",
    last_name: params.lastName,
    gender: params.gender,
    birthday: params.birthday,
    phone_number: params.phoneNumber
  } : {
    nin: params.identifier,
    first_name: params.firstName,
    middle_name: params.middleName || "",
    last_name: params.lastName,
    gender: params.gender,
    birthday: params.birthday,
    phone_number: params.phoneNumber
  };
  const { json } = await callPayVesselApi(path4, "POST", body, options);
  const data = json.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  const ok = json.status === true || json.status === "success" || String(data.status ?? "").toLowerCase() === "verified" || String(data.status ?? "").toLowerCase() === "success";
  const firstNameMatch = typeof data.first_name === "string" ? data.first_name.trim().toLowerCase() === params.firstName.trim().toLowerCase() : null;
  const lastNameMatch = typeof data.last_name === "string" ? data.last_name.trim().toLowerCase() === params.lastName.trim().toLowerCase() : null;
  const explicitMatch = typeof data.name_match === "boolean" ? data.name_match : firstNameMatch !== null && lastNameMatch !== null ? firstNameMatch && lastNameMatch : ok;
  return {
    verified: Boolean(ok && explicitMatch !== false),
    nameMatch: explicitMatch,
    firstName: typeof data.first_name === "string" && data.first_name.trim() ? data.first_name.trim() : params.firstName,
    lastName: typeof data.last_name === "string" && data.last_name.trim() ? data.last_name.trim() : params.lastName,
    providerReference: typeof data.reference === "string" ? data.reference : typeof json.reference === "string" ? json.reference : null,
    message: typeof json.message === "string" && json.message.trim() ? json.message.trim() : ok ? `${params.verificationType} verified with PayVessel.` : `${params.verificationType} verification did not match.`,
    rawSafeMetadata: {
      status: json.status ?? null,
      nameMatch: explicitMatch,
      verificationType: params.verificationType,
      maskedIdentifier: maskIdentifier(params.identifier, 4)
    }
  };
}
function verifyPayVesselWebhookSignature(rawBody, signatureHeader, apiSecretOverride) {
  const secret = apiSecretOverride ?? getPayVesselConfig().apiSecret;
  if (!secret || !rawBody || !signatureHeader?.trim()) {
    return false;
  }
  const actual = signatureHeader.trim().toLowerCase();
  const expected = crypto25.createHmac("sha512", secret).update(rawBody).digest("hex").toLowerCase();
  const aBuf = Buffer.from(actual, "utf8");
  const bBuf = Buffer.from(expected, "utf8");
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto25.timingSafeEqual(aBuf, bBuf);
}
function extractWebhookSourceIp(req) {
  const xff = req.headers["x-forwarded-for"];
  const raw = typeof xff === "string" && xff.split(",")[0]?.trim() || Array.isArray(xff) && xff[0]?.split(",")[0]?.trim() || typeof req.headers["x-real-ip"] === "string" && req.headers["x-real-ip"].trim() || req.ip || req.socket?.remoteAddress || "";
  const cleaned = raw.replace(/^::ffff:/i, "").trim();
  return cleaned || null;
}
function isTrustedPayVesselWebhookIp(sourceIp, configOverride) {
  const config = resolveEffectiveConfig(configOverride);
  if (config.trustedWebhookIps.includes("*")) {
    return true;
  }
  if (!sourceIp) {
    return false;
  }
  return config.trustedWebhookIps.includes(sourceIp);
}
function normalizePayVesselWebhookPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError(400, "INVALID_WEBHOOK_PAYLOAD", "PayVessel webhook body must be a JSON object.");
  }
  const obj = body;
  const order = obj.order && typeof obj.order === "object" && !Array.isArray(obj.order) ? obj.order : {};
  const tx = obj.transaction && typeof obj.transaction === "object" && !Array.isArray(obj.transaction) ? obj.transaction : {};
  const va = (obj.virtualAccount && typeof obj.virtualAccount === "object" ? obj.virtualAccount : null) || (obj.virtual_account && typeof obj.virtual_account === "object" ? obj.virtual_account : null) || (obj.customer && typeof obj.customer === "object" ? obj.customer : null) || {};
  const metadata = obj.metadata && typeof obj.metadata === "object" && !Array.isArray(obj.metadata) ? obj.metadata : {};
  const eventType = String(obj.event ?? obj.message ?? "transaction.success").trim();
  const reference = String(
    tx.reference ?? obj.reference ?? order.reference ?? metadata.reference ?? ""
  ).trim();
  const trackingReference = String(
    va.trackingReference ?? va.tracking_reference ?? va.virtualAccountNumber ?? obj.tracking_reference ?? obj.trackingReference ?? tx.tracking_reference ?? ""
  ).trim() || null;
  const accountNumber = String(
    va.virtualAccountNumber ?? va.account_number ?? va.accountNumber ?? obj.virtual_account_number ?? obj.account_number ?? ""
  ).trim() || null;
  const bankCode = String(va.virtualBankCode ?? va.bank_code ?? va.bankCode ?? obj.bank_code ?? "").trim() || null;
  const amountKobo = toKoboFromMajor(order.amount ?? tx.amount ?? obj.amount ?? 0);
  const feeKobo = toKoboFromMajor(order.fee ?? tx.fee ?? obj.fee ?? 0);
  const explicitSettlement = order.settlement_amount ?? order.settlementAmount ?? obj.settlement_amount;
  const settlementAmountKobo = explicitSettlement !== void 0 && explicitSettlement !== null ? toKoboFromMajor(explicitSettlement) : Math.max(0, amountKobo - feeKobo);
  const currency = String(order.currency ?? tx.currency ?? obj.currency ?? "NGN").trim().toUpperCase();
  const rawStatus = String(tx.status ?? order.status ?? obj.status ?? eventType).trim().toLowerCase();
  const status = rawStatus.includes("fail") || rawStatus.includes("revers") ? "failed" : rawStatus.includes("pending") ? "pending" : "successful";
  const eventId = String(obj.event_id ?? obj.eventId ?? "").trim() || `pv:${eventType}:${reference || accountNumber || "unknown"}:${amountKobo}`;
  return {
    eventType,
    eventId,
    reference: reference || eventId,
    trackingReference,
    accountNumber,
    bankCode,
    amountKobo,
    settlementAmountKobo,
    feeKobo,
    currency,
    status,
    customerEmail: typeof tx.customer_email === "string" ? tx.customer_email.trim() : null,
    paidAt: typeof tx.paid_at === "string" ? tx.paid_at.trim() : null,
    description: typeof order.description === "string" ? order.description.trim() : null,
    metadata
  };
}

// src/server/services/walletService.ts
init_env();
init_client();
init_errorHandler();
init_requestLogger();
init_ledgerService();
import crypto26 from "node:crypto";
init_jobScheduler();
init_adminService();
init_realtimeService();
function encryptSensitiveValue(plaintext) {
  const key = getWalletEncryptionKey();
  const iv = crypto26.randomBytes(12);
  const cipher = crypto26.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
function decryptSensitiveValue(ciphertext) {
  const parts = ciphertext.split(".");
  if (parts.length !== 3) {
    throw new ConflictError("Stored encrypted credential format is invalid.");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getWalletEncryptionKey();
  const decipher = crypto26.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}
function hashSensitiveIdentifier(value) {
  return crypto26.createHmac("sha256", getWalletIdentityHmacKey()).update(value.trim()).digest("hex");
}
function mapVirtualAccountRow(row) {
  return {
    id: String(row.id),
    walletId: String(row.wallet_id),
    userId: row.user_id ? String(row.user_id) : null,
    provider: "PAYVESSEL",
    accountType: row.account_type,
    bankCode: String(row.bank_code),
    bankName: String(row.bank_name),
    accountNumber: String(row.account_number),
    accountName: String(row.account_name),
    trackingReference: String(row.tracking_reference),
    status: row.status,
    kycLevel: String(row.kyc_level || "UNVERIFIED"),
    dailyLimitKobo: row.daily_limit_kobo !== null && row.daily_limit_kobo !== void 0 ? toInt(row.daily_limit_kobo) : null,
    expectedAmountKobo: row.expected_amount_kobo !== null && row.expected_amount_kobo !== void 0 ? toInt(row.expected_amount_kobo) : null,
    expiresAt: row.expires_at ? toIso(row.expires_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}
function mapFundingIntentRow(row) {
  return {
    id: String(row.id),
    walletId: String(row.wallet_id),
    userId: String(row.user_id),
    virtualAccountId: row.virtual_account_id ? String(row.virtual_account_id) : null,
    reference: String(row.reference),
    expectedAmountKobo: toInt(row.expected_amount_kobo),
    receivedAmountKobo: toInt(row.received_amount_kobo),
    settlementAmountKobo: toInt(row.settlement_amount_kobo),
    feeKobo: toInt(row.fee_kobo),
    status: row.status,
    paymentChannel: String(row.payment_channel || "PAYVESSEL_DYNAMIC"),
    providerTrackingRef: row.provider_tracking_ref ? String(row.provider_tracking_ref) : null,
    bankCode: row.bank_code ? String(row.bank_code) : null,
    bankName: row.bank_name ? String(row.bank_name) : null,
    accountNumber: row.account_number ? String(row.account_number) : null,
    accountName: row.account_name ? String(row.account_name) : null,
    expiresAt: row.expires_at ? toIso(row.expires_at) : null,
    settledAt: row.settled_at ? toIso(row.settled_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}
function mapIdentityVerificationRow(row) {
  return {
    id: String(row.id),
    verificationType: row.verification_type,
    maskedIdentifier: String(row.masked_identifier),
    status: row.status,
    providerNameMatch: row.provider_name_match === null || row.provider_name_match === void 0 ? null : toBool(row.provider_name_match),
    verifiedFirstName: row.verified_first_name ? String(row.verified_first_name) : null,
    verifiedLastName: row.verified_last_name ? String(row.verified_last_name) : null,
    verifiedAt: row.verified_at ? toIso(row.verified_at) : null,
    createdAt: toIso(row.created_at)
  };
}
function computeKycTier(verifications, permanentAccount) {
  const bvnVerified = verifications.some((v) => v.verificationType === "BVN" && v.status === "VERIFIED");
  const ninVerified = verifications.some((v) => v.verificationType === "NIN" && v.status === "VERIFIED");
  let tier = "UNVERIFIED";
  if (bvnVerified && ninVerified) tier = "VERIFIED_BOTH";
  else if (bvnVerified) tier = "VERIFIED_BVN";
  else if (ninVerified) tier = "VERIFIED_NIN";
  else if (permanentAccount?.bankCode === "120001") tier = "BASIC_9PSB";
  return { tier, bvnVerified, ninVerified };
}
async function ensureCustomerWallet(userId) {
  return withTransaction(async (tx) => {
    await ensureSystemLedgerAccountsTx(tx);
    const { wallet } = await ensureWalletWithLedgerAccountsTx(tx, "CUSTOMER", userId);
    return wallet;
  });
}
async function listCustomerWalletTransactions(userId, limit = 40) {
  const wallet = await ensureCustomerWallet(userId);
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(limit, 100));
  const res = await db.query(
    `SELECT wt.*, o.order_number
     FROM wallet_transactions wt
     LEFT JOIN orders o ON o.id = wt.order_id
     WHERE wt.wallet_id = $1
     ORDER BY wt.created_at DESC
     LIMIT $2`,
    [wallet.id, safeLimit]
  );
  return res.rows.map(mapWalletTransactionRow);
}
async function getCustomerWalletOverview(user) {
  const wallet = await ensureCustomerWallet(user.id);
  const db = getDb();
  const [kycRes, vaRes, activeIntentRes, txRes] = await Promise.all([
    db.query(
      `SELECT id, verification_type, masked_identifier, status, provider_name_match,
              verified_first_name, verified_last_name, verified_at, created_at
       FROM identity_verifications
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [user.id]
    ),
    db.query(
      `SELECT *
       FROM virtual_accounts
       WHERE wallet_id = $1 AND account_type = 'STATIC' AND status = 'ACTIVE'
       ORDER BY created_at DESC
       LIMIT 1`,
      [wallet.id]
    ),
    db.query(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       WHERE wfi.wallet_id = $1
         AND wfi.payment_channel = 'PAYVESSEL_DYNAMIC'
         AND wfi.status = 'PENDING'
         AND (wfi.expires_at IS NULL OR wfi.expires_at > NOW())
       ORDER BY wfi.created_at DESC
       LIMIT 1`,
      [wallet.id]
    ),
    db.query(
      `SELECT wt.*, o.order_number
       FROM wallet_transactions wt
       LEFT JOIN orders o ON o.id = wt.order_id
       WHERE wt.wallet_id = $1
       ORDER BY wt.created_at DESC
       LIMIT 35`,
      [wallet.id]
    )
  ]);
  const verifications = kycRes.rows.map(mapIdentityVerificationRow);
  const permanentAccount = vaRes.rows[0] ? mapVirtualAccountRow(vaRes.rows[0]) : null;
  const activeDynamicIntent = activeIntentRes.rows[0] ? mapFundingIntentRow(activeIntentRes.rows[0]) : null;
  const kyc = computeKycTier(verifications, permanentAccount);
  const pvConfig = getPayVesselConfig();
  return {
    wallet,
    kyc: {
      ...kyc,
      verifications
    },
    permanentAccount,
    activeDynamicIntent,
    payvesselConfigured: pvConfig.configured,
    payvesselEnvironment: pvConfig.environment,
    recentTransactions: txRes.rows.map(mapWalletTransactionRow)
  };
}
async function submitCustomerKycVerification(user, input, options) {
  if (!input.consentAccepted) {
    throw new ConflictError("Explicit customer consent is required before verifying BVN or NIN.");
  }
  const pvResult = await verifyPayVesselKyc(
    {
      verificationType: input.verificationType,
      identifier: input.identifier,
      firstName: input.firstName,
      middleName: input.middleName,
      lastName: input.lastName,
      gender: input.gender,
      birthday: input.birthday,
      phoneNumber: input.phoneNumber
    },
    options
  );
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const identifierHash = hashSensitiveIdentifier(`${input.verificationType}:${input.identifier}`);
  const maskedIdentifier = maskIdentifier(input.identifier, 4);
  const encryptedToken = pvResult.verified ? encryptSensitiveValue(input.identifier) : null;
  const status = pvResult.verified ? "VERIFIED" : "FAILED";
  const verification = await withTransaction(async (tx) => {
    const id = `kyc-${crypto26.randomUUID()}`;
    await tx.execute(
      `INSERT INTO identity_verifications (
         id, user_id, verification_type, identifier_hash, masked_identifier, encrypted_token,
         status, provider, provider_reference, provider_name_match,
         verified_first_name, verified_last_name, consent_accepted, consent_recorded_at,
         raw_metadata_json, verified_at, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PAYVESSEL', $8, $9, $10, $11, TRUE, $12, $13::jsonb, $14, $12, $12)
       ON CONFLICT (user_id, verification_type)
       DO UPDATE SET
         identifier_hash = EXCLUDED.identifier_hash,
         masked_identifier = EXCLUDED.masked_identifier,
         encrypted_token = COALESCE(EXCLUDED.encrypted_token, identity_verifications.encrypted_token),
         status = EXCLUDED.status,
         provider_reference = EXCLUDED.provider_reference,
         provider_name_match = EXCLUDED.provider_name_match,
         verified_first_name = EXCLUDED.verified_first_name,
         verified_last_name = EXCLUDED.verified_last_name,
         consent_accepted = TRUE,
         consent_recorded_at = EXCLUDED.consent_recorded_at,
         raw_metadata_json = EXCLUDED.raw_metadata_json,
         verified_at = EXCLUDED.verified_at,
         updated_at = EXCLUDED.updated_at`,
      [
        id,
        user.id,
        input.verificationType,
        identifierHash,
        maskedIdentifier,
        encryptedToken,
        status,
        pvResult.providerReference,
        pvResult.nameMatch,
        pvResult.firstName,
        pvResult.lastName,
        nowIso,
        JSON.stringify(pvResult.rawSafeMetadata),
        pvResult.verified ? nowIso : null
      ]
    );
    const row = await tx.queryOne(
      `SELECT id, verification_type, masked_identifier, status, provider_name_match,
              verified_first_name, verified_last_name, verified_at, created_at
       FROM identity_verifications
       WHERE user_id = $1 AND verification_type = $2
       LIMIT 1`,
      [user.id, input.verificationType]
    );
    await recordAuditLogSafe(
      {
        actor: user,
        action: pvResult.verified ? "CUSTOMER_KYC_VERIFIED" : "CUSTOMER_KYC_FAILED",
        entityType: "IDENTITY_VERIFICATION",
        entityId: String(row.id),
        requestId: options?.requestId,
        details: `${input.verificationType} (${maskedIdentifier}) ${status} for ${user.email}`,
        metadata: {
          verificationType: input.verificationType,
          maskedIdentifier,
          status
        }
      },
      tx
    );
    return mapIdentityVerificationRow(row);
  });
  if (!pvResult.verified) {
    throw new ConflictError(pvResult.message || "Identity details could not be verified.");
  }
  let upgradedStaticAccount = null;
  const db = getDb();
  const static9psb = await db.queryOne(
    `SELECT * FROM virtual_accounts
     WHERE user_id = $1 AND account_type = 'STATIC' AND status = 'ACTIVE' AND bank_code = '120001'
       AND kyc_level = 'BASIC_9PSB'
     LIMIT 1`,
    [user.id]
  );
  if (static9psb) {
    try {
      await upgradePayVesselVirtualAccountKyc(
        String(static9psb.account_number),
        input.verificationType === "BVN" ? { bvn: input.identifier } : { nin: input.identifier },
        options
      );
      const nextTier = input.verificationType === "BVN" ? "VERIFIED_BVN" : "VERIFIED_NIN";
      await db.execute(
        `UPDATE virtual_accounts
         SET kyc_level = $1, daily_limit_kobo = NULL, updated_at = $2
         WHERE id = $3`,
        [nextTier, (/* @__PURE__ */ new Date()).toISOString(), String(static9psb.id)]
      );
      const refreshed = await db.queryOne("SELECT * FROM virtual_accounts WHERE id = $1 LIMIT 1", [
        String(static9psb.id)
      ]);
      if (refreshed) upgradedStaticAccount = mapVirtualAccountRow(refreshed);
    } catch (err) {
      emitStructuredLog("warn", "payvessel_static_va_upgrade_failed", {
        requestId: options?.requestId,
        userId: user.id,
        accountNumberMask: maskIdentifier(String(static9psb.account_number), 4),
        message: err instanceof Error ? err.message : String(err)
      });
    }
  }
  publishRealtimeEvent(`user:${user.id}`, "wallet:updated", { reason: "kyc_verified" });
  await flushRealtimeBroadcasts();
  return { verification, upgradedStaticAccount };
}
async function provisionCustomerPermanentVirtualAccount(user, bankCode = "120001", options) {
  const wallet = await ensureCustomerWallet(user.id);
  if (wallet.status !== "ACTIVE") {
    throw new ConflictError("Cannot provision a virtual account while wallet is frozen or closed.");
  }
  const db = getDb();
  const existing = await db.queryOne(
    `SELECT * FROM virtual_accounts
     WHERE wallet_id = $1 AND account_type = 'STATIC' AND status = 'ACTIVE'
     ORDER BY CASE WHEN bank_code = $2 THEN 0 ELSE 1 END, created_at DESC
     LIMIT 1`,
    [wallet.id, bankCode]
  );
  if (existing && String(existing.bank_code) === bankCode) {
    return mapVirtualAccountRow(existing);
  }
  const kycRows = await db.query(
    `SELECT verification_type, status, encrypted_token
     FROM identity_verifications
     WHERE user_id = $1 AND status = 'VERIFIED'`,
    [user.id]
  );
  const bvnRow = kycRows.rows.find((r) => r.verification_type === "BVN" && r.encrypted_token);
  const ninRow = kycRows.rows.find((r) => r.verification_type === "NIN" && r.encrypted_token);
  if (bankCode === "999991" && !bvnRow && !ninRow) {
    throw new ConflictError(
      "PalmPay permanent virtual accounts require verified BVN or NIN. Complete BVN/NIN verification or choose 9PSB (basic tier up to \u20A630,000 daily)."
    );
  }
  const bvn = bvnRow?.encrypted_token ? decryptSensitiveValue(bvnRow.encrypted_token) : void 0;
  const nin = ninRow?.encrypted_token ? decryptSensitiveValue(ninRow.encrypted_token) : void 0;
  const phone = user.phone?.trim() || "08000000000";
  const email = user.email?.trim() || `wallet-${user.id.slice(0, 8)}@nitosi.ng`;
  const pvVa = await createPayVesselVirtualAccount(
    {
      email,
      name: user.fullName || "Nitosi Customer",
      phoneNumber: phone,
      bankCode,
      accountType: "STATIC",
      bvn,
      nin
    },
    options
  );
  const kycLevel = bvn && nin ? "VERIFIED_BOTH" : bvn ? "VERIFIED_BVN" : nin ? "VERIFIED_NIN" : "BASIC_9PSB";
  const dailyLimitKobo = kycLevel === "BASIC_9PSB" ? 3e6 : null;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const vaId = `va-${crypto26.randomUUID()}`;
  await db.execute(
    `INSERT INTO virtual_accounts (
       id, wallet_id, user_id, provider, account_type,
       bank_code, bank_name, account_number, account_name, tracking_reference, business_id,
       status, kyc_level, daily_limit_kobo, expected_amount_kobo, expires_at,
       provider_response_json, created_at, updated_at
     )
     VALUES ($1, $2, $3, 'PAYVESSEL', 'STATIC', $4, $5, $6, $7, $8, $9, 'ACTIVE', $10, $11, NULL, NULL, $12::jsonb, $13, $13)
     ON CONFLICT (account_number) DO UPDATE SET
       updated_at = EXCLUDED.updated_at,
       kyc_level = EXCLUDED.kyc_level`,
    [
      vaId,
      wallet.id,
      user.id,
      pvVa.bankCode,
      pvVa.bankName,
      pvVa.accountNumber,
      pvVa.accountName,
      pvVa.trackingReference,
      pvVa.businessId,
      kycLevel,
      dailyLimitKobo,
      JSON.stringify({
        bankCode: pvVa.bankCode,
        bankName: pvVa.bankName,
        trackingReference: pvVa.trackingReference
      }),
      nowIso
    ]
  );
  const saved = await db.queryOne("SELECT * FROM virtual_accounts WHERE account_number = $1 LIMIT 1", [
    pvVa.accountNumber
  ]);
  await recordAuditLogSafe({
    actor: user,
    action: "VIRTUAL_ACCOUNT_PROVISIONED",
    entityType: "VIRTUAL_ACCOUNT",
    entityId: String(saved.id),
    requestId: options?.requestId,
    details: `Provisioned permanent PayVessel ${pvVa.bankName} virtual account (${maskIdentifier(pvVa.accountNumber, 4)})`,
    metadata: { bankCode: pvVa.bankCode, accountType: "STATIC", kycLevel }
  });
  publishRealtimeEvent(`user:${user.id}`, "wallet:updated", { reason: "permanent_va_created" });
  await flushRealtimeBroadcasts();
  return mapVirtualAccountRow(saved);
}
async function createDisposableWalletFundingIntent(user, input, options) {
  const wallet = await ensureCustomerWallet(user.id);
  if (wallet.status !== "ACTIVE") {
    throw new ConflictError(
      `Your wallet is currently ${wallet.status.toLowerCase()}${wallet.freezeReason ? `: ${wallet.freezeReason}` : "."}`
    );
  }
  const amountKobo = Math.round(input.amountNaira * 100);
  if (!Number.isInteger(amountKobo) || amountKobo < 1e4) {
    throw new ConflictError("Minimum disposable funding amount is \u20A6100.");
  }
  const db = getDb();
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await db.queryOne(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       WHERE wfi.user_id = $1 AND wfi.idempotency_key = $2
       LIMIT 1`,
      [user.id, idempotencyKey]
    );
    if (existing) {
      return mapFundingIntentRow(existing);
    }
  }
  const bankCode = input.bankCode || "120001";
  const pvVa = await createPayVesselVirtualAccount(
    {
      email: user.email?.trim() || `wallet-${user.id.slice(0, 8)}@nitosi.ng`,
      name: user.fullName || "Nitosi Customer",
      phoneNumber: user.phone?.trim() || "08000000000",
      bankCode,
      accountType: "DYNAMIC"
    },
    options
  );
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const vaId = `va-${crypto26.randomUUID()}`;
  const intentId = `wfi-${crypto26.randomUUID()}`;
  const reference = `PVF-${Date.now().toString(36).toUpperCase()}-${crypto26.randomBytes(3).toString("hex").toUpperCase()}`;
  await withTransaction(async (tx) => {
    await tx.execute(
      `INSERT INTO virtual_accounts (
         id, wallet_id, user_id, provider, account_type,
         bank_code, bank_name, account_number, account_name, tracking_reference, business_id,
         status, kyc_level, daily_limit_kobo, expected_amount_kobo, expires_at,
         provider_response_json, created_at, updated_at
       )
       VALUES ($1, $2, $3, 'PAYVESSEL', 'DYNAMIC', $4, $5, $6, $7, $8, $9, 'ACTIVE', 'DYNAMIC_SINGLE_USE', NULL, $10, $11, $12::jsonb, $13, $13)`,
      [
        vaId,
        wallet.id,
        user.id,
        pvVa.bankCode,
        pvVa.bankName,
        pvVa.accountNumber,
        pvVa.accountName,
        pvVa.trackingReference,
        pvVa.businessId,
        amountKobo,
        pvVa.expiresAt,
        // Only stored if PayVessel actually returns expire_date
        JSON.stringify({
          bankCode: pvVa.bankCode,
          bankName: pvVa.bankName,
          trackingReference: pvVa.trackingReference,
          expiresAt: pvVa.expiresAt
        }),
        nowIso
      ]
    );
    await tx.execute(
      `INSERT INTO wallet_funding_intents (
         id, wallet_id, user_id, virtual_account_id, reference, idempotency_key,
         expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo,
         status, payment_channel, provider_tracking_ref, expires_at, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, 0, 'PENDING', 'PAYVESSEL_DYNAMIC', $8, $9, $10, $10)`,
      [
        intentId,
        wallet.id,
        user.id,
        vaId,
        reference,
        idempotencyKey,
        amountKobo,
        pvVa.trackingReference,
        pvVa.expiresAt,
        nowIso
      ]
    );
  });
  const created = await db.queryOne(
    `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
     FROM wallet_funding_intents wfi
     LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
     WHERE wfi.id = $1 LIMIT 1`,
    [intentId]
  );
  await recordAuditLogSafe({
    actor: user,
    action: "DISPOSABLE_FUNDING_CREATED",
    entityType: "WALLET_FUNDING_INTENT",
    entityId: intentId,
    requestId: options?.requestId,
    details: `Created single-use PayVessel dynamic transfer account (${pvVa.bankName}) for \u20A6${(amountKobo / 100).toFixed(2)}`,
    metadata: { expectedAmountKobo: amountKobo, bankCode: pvVa.bankCode }
  });
  return mapFundingIntentRow(created);
}
async function getWalletFundingIntentStatus(user, intentId, options) {
  const db = getDb();
  const row = await db.queryOne(
    `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
     FROM wallet_funding_intents wfi
     LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
     WHERE wfi.id = $1 LIMIT 1`,
    [intentId]
  );
  if (!row) throw new NotFoundError("Funding request not found.");
  if (user.role !== "ADMIN" && String(row.user_id) !== user.id) {
    throw new ForbiddenError("Cannot inspect another customer\u2019s funding request.");
  }
  let intent = mapFundingIntentRow(row);
  if (intent.status === "PENDING" && intent.expiresAt && new Date(intent.expiresAt).getTime() <= Date.now()) {
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    await withTransaction(async (tx) => {
      await tx.execute(
        "UPDATE wallet_funding_intents SET status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND status = 'PENDING'",
        [nowIso, intent.id]
      );
      if (intent.virtualAccountId) {
        await tx.execute(
          "UPDATE virtual_accounts SET status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND status = 'ACTIVE'",
          [nowIso, intent.virtualAccountId]
        );
      }
    });
    const refreshed = await db.queryOne(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       WHERE wfi.id = $1 LIMIT 1`,
      [intent.id]
    );
    if (refreshed) intent = mapFundingIntentRow(refreshed);
  }
  let providerSnapshot = null;
  if (intent.status === "PENDING" && intent.providerTrackingRef && getPayVesselConfig().configured) {
    try {
      providerSnapshot = await getPayVesselVirtualAccount(intent.providerTrackingRef, options);
    } catch {
      providerSnapshot = null;
    }
  }
  const wallet = await ensureCustomerWallet(String(row.user_id));
  return { intent, wallet, providerSnapshot };
}
async function processPayVesselWebhookEvent(params) {
  const pvConfig = getPayVesselConfig();
  const trustedIp = isTrustedPayVesselWebhookIp(params.sourceIp, pvConfig);
  const validSig = verifyPayVesselWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    pvConfig.apiSecret ?? void 0
  );
  let normalizedPreview = null;
  try {
    normalizedPreview = normalizePayVesselWebhookPayload(params.payload);
  } catch {
    normalizedPreview = null;
  }
  if (!trustedIp || !validSig) {
    const rejectReason = !validSig ? "Invalid or missing PayVessel HMAC-SHA512 signature" : `Untrusted webhook source IP (${params.sourceIp || "unknown"})`;
    try {
      await getDb().execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10, 'REJECTED', $11, $12::jsonb, $13)
         ON CONFLICT (event_id) DO NOTHING`,
        [
          `pvwh-${crypto26.randomUUID()}`,
          `rejected:${crypto26.randomUUID()}`,
          normalizedPreview?.eventType || "unknown",
          normalizedPreview?.reference || "unknown",
          normalizedPreview?.trackingReference || null,
          normalizedPreview?.accountNumber || null,
          normalizedPreview?.amountKobo || 0,
          normalizedPreview?.settlementAmountKobo || 0,
          normalizedPreview?.feeKobo || 0,
          params.sourceIp,
          rejectReason,
          JSON.stringify(
            params.payload && typeof params.payload === "object" ? params.payload : { raw: "invalid" }
          ),
          (/* @__PURE__ */ new Date()).toISOString()
        ]
      );
    } catch {
    }
    if (!trustedIp) {
      throw new ForbiddenError("Untrusted webhook source IP address.");
    }
    throw new ConflictError("Invalid PayVessel webhook signature.");
  }
  const normalized = normalizedPreview ?? normalizePayVesselWebhookPayload(params.payload);
  if (normalized.currency !== "NGN") {
    throw new ConflictError(`Unsupported PayVessel currency (${normalized.currency}); expected NGN.`);
  }
  if (normalized.amountKobo <= 0 || normalized.settlementAmountKobo <= 0) {
    throw new ConflictError("PayVessel webhook transfer amount must be greater than zero.");
  }
  const payoutOutcome = await withTransaction(async (tx) => {
    const existingEvent = await tx.queryOne(
      "SELECT id, processing_status FROM payvessel_webhook_events WHERE event_id = $1 LIMIT 1",
      [normalized.eventId]
    );
    if (existingEvent) {
      return {
        kind: "DUPLICATE"
      };
    }
    const existingRefWalletTx = await tx.queryOne(
      "SELECT id, wallet_id FROM wallet_transactions WHERE external_reference = $1 LIMIT 1",
      [normalized.reference]
    );
    if (existingRefWalletTx) {
      await tx.execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'DUPLICATE', 'Duplicate transaction reference already credited', $11::jsonb, $12)`,
        [
          `pvwh-${crypto26.randomUUID()}`,
          normalized.eventId,
          normalized.eventType,
          normalized.reference,
          normalized.trackingReference,
          normalized.accountNumber,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          params.sourceIp,
          JSON.stringify(params.payload),
          (/* @__PURE__ */ new Date()).toISOString()
        ]
      );
      return {
        kind: "DUPLICATE"
      };
    }
    const withdrawalRow = await tx.queryOne(
      "SELECT * FROM merchant_withdrawals WHERE reference = $1 LIMIT 1 FOR UPDATE",
      [normalized.reference]
    );
    if (withdrawalRow) {
      const nowIso2 = (/* @__PURE__ */ new Date()).toISOString();
      if (withdrawalRow.status === "PENDING" || withdrawalRow.status === "PROCESSING") {
        const sysAccounts2 = await ensureSystemLedgerAccountsTx(tx);
        const walletRow2 = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1", [
          withdrawalRow.wallet_id
        ]);
        const ensured2 = await ensureWalletWithLedgerAccountsTx(
          tx,
          walletRow2.owner_type,
          String(walletRow2.owner_id)
        );
        if (normalized.status === "successful") {
          const lines = [
            {
              ledgerAccountId: ensured2.ledgerAccounts.reservedId,
              entryType: "DEBIT",
              amountKobo: toInt(withdrawalRow.total_debited_kobo),
              bucket: "RESERVED",
              walletId: withdrawalRow.wallet_id
            },
            {
              ledgerAccountId: sysAccounts2.PAYVESSEL_PAYOUT_CLEARING,
              entryType: "CREDIT",
              amountKobo: toInt(withdrawalRow.amount_kobo),
              bucket: "PLATFORM"
            }
          ];
          if (toInt(withdrawalRow.fee_kobo) > 0) {
            lines.push({
              ledgerAccountId: sysAccounts2.PLATFORM_REVENUE,
              entryType: "CREDIT",
              amountKobo: toInt(withdrawalRow.fee_kobo),
              bucket: "PLATFORM"
            });
          }
          await postBalancedLedgerTransactionTx(tx, {
            primaryWalletId: withdrawalRow.wallet_id,
            transactionType: "WITHDRAWAL_FINALIZE",
            reference: `WDL-FIN-${withdrawalRow.reference}`,
            externalReference: normalized.reference,
            amountKobo: toInt(withdrawalRow.total_debited_kobo),
            feeKobo: toInt(withdrawalRow.fee_kobo),
            netAmountKobo: toInt(withdrawalRow.amount_kobo),
            direction: "DEBIT",
            withdrawalId: withdrawalRow.id,
            narration: `Bank payout completed (${withdrawalRow.reference})`,
            lines,
            allowFrozenCredit: true
          });
          await tx.execute(
            "UPDATE merchant_withdrawals SET status = 'SUCCESS', completed_at = $1, updated_at = $1 WHERE id = $2",
            [nowIso2, withdrawalRow.id]
          );
        } else if (normalized.status === "failed") {
          await postBalancedLedgerTransactionTx(tx, {
            primaryWalletId: withdrawalRow.wallet_id,
            transactionType: "WITHDRAWAL_RELEASE",
            reference: `WDL-REL-${withdrawalRow.reference}`,
            externalReference: normalized.reference,
            amountKobo: toInt(withdrawalRow.total_debited_kobo),
            feeKobo: 0,
            netAmountKobo: toInt(withdrawalRow.total_debited_kobo),
            direction: "CREDIT",
            withdrawalId: withdrawalRow.id,
            narration: `Bank payout failed and funds returned (${withdrawalRow.reference})`,
            lines: [
              {
                ledgerAccountId: ensured2.ledgerAccounts.reservedId,
                entryType: "DEBIT",
                amountKobo: toInt(withdrawalRow.total_debited_kobo),
                bucket: "RESERVED",
                walletId: withdrawalRow.wallet_id
              },
              {
                ledgerAccountId: ensured2.ledgerAccounts.availableId,
                entryType: "CREDIT",
                amountKobo: toInt(withdrawalRow.total_debited_kobo),
                bucket: "AVAILABLE",
                walletId: withdrawalRow.wallet_id
              }
            ],
            allowFrozenCredit: true
          });
          await tx.execute(
            "UPDATE merchant_withdrawals SET status = 'FAILED', failure_reason = 'PayVessel transfer failed via webhook', updated_at = $1 WHERE id = $2",
            [nowIso2, withdrawalRow.id]
          );
        }
      }
      await tx.execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'PROCESSED', 'Merchant withdrawal webhook processed', $11::jsonb, $12)`,
        [
          `pvwh-${crypto26.randomUUID()}`,
          normalized.eventId,
          normalized.eventType,
          normalized.reference,
          normalized.trackingReference,
          normalized.accountNumber,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          params.sourceIp,
          JSON.stringify(params.payload),
          nowIso2
        ]
      );
      return {
        kind: "WITHDRAWAL",
        organisationId: withdrawalRow.organisation_id
      };
    }
    let vaRow = null;
    if (normalized.trackingReference) {
      vaRow = await tx.queryOne(
        "SELECT * FROM virtual_accounts WHERE tracking_reference = $1 LIMIT 1 FOR UPDATE",
        [normalized.trackingReference]
      ) ?? null;
    }
    if (!vaRow && normalized.accountNumber) {
      vaRow = await tx.queryOne(
        "SELECT * FROM virtual_accounts WHERE account_number = $1 LIMIT 1 FOR UPDATE",
        [normalized.accountNumber]
      ) ?? null;
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (!vaRow) {
      await tx.execute(
        `INSERT INTO payvessel_webhook_events (
           id, event_id, event_type, reference, tracking_reference, account_number,
           amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
           processing_status, processing_note, payload_json, processed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'UNMATCHED', 'No matching virtual account found; flagged for admin reconciliation', $11::jsonb, $12)`,
        [
          `pvwh-${crypto26.randomUUID()}`,
          normalized.eventId,
          normalized.eventType,
          normalized.reference,
          normalized.trackingReference,
          normalized.accountNumber,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          params.sourceIp,
          JSON.stringify(params.payload),
          nowIso
        ]
      );
      return { kind: "UNMATCHED" };
    }
    const va = mapVirtualAccountRow(vaRow);
    const ownerUserId = va.userId;
    if (va.accountType === "DYNAMIC") {
      if (va.status === "USED") {
        await tx.execute(
          `INSERT INTO payvessel_webhook_events (
             id, event_id, event_type, reference, tracking_reference, account_number,
             amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
             processing_status, processing_note, payload_json, processed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'UNMATCHED', 'Late/repeat transfer on already-used single-use dynamic virtual account', $11::jsonb, $12)`,
          [
            `pvwh-${crypto26.randomUUID()}`,
            normalized.eventId,
            normalized.eventType,
            normalized.reference,
            normalized.trackingReference,
            normalized.accountNumber,
            normalized.amountKobo,
            normalized.settlementAmountKobo,
            normalized.feeKobo,
            params.sourceIp,
            JSON.stringify(params.payload),
            nowIso
          ]
        );
        return { kind: "UNMATCHED" };
      }
      if (va.expiresAt && new Date(va.expiresAt).getTime() <= Date.now()) {
        await tx.execute(
          "UPDATE virtual_accounts SET status = 'EXPIRED', updated_at = $1 WHERE id = $2",
          [nowIso, va.id]
        );
        await tx.execute(
          "UPDATE wallet_funding_intents SET status = 'EXPIRED', updated_at = $1 WHERE virtual_account_id = $2 AND status = 'PENDING'",
          [nowIso, va.id]
        );
        await tx.execute(
          `INSERT INTO payvessel_webhook_events (
             id, event_id, event_type, reference, tracking_reference, account_number,
             amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
             processing_status, processing_note, payload_json, processed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'UNMATCHED', 'Transfer arrived after dynamic virtual account expired; queued for refund/admin review', $11::jsonb, $12)`,
          [
            `pvwh-${crypto26.randomUUID()}`,
            normalized.eventId,
            normalized.eventType,
            normalized.reference,
            normalized.trackingReference,
            normalized.accountNumber,
            normalized.amountKobo,
            normalized.settlementAmountKobo,
            normalized.feeKobo,
            params.sourceIp,
            JSON.stringify(params.payload),
            nowIso
          ]
        );
        return { kind: "UNMATCHED" };
      }
    }
    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const walletRow = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE", [
      va.walletId
    ]);
    const ensured = await ensureWalletWithLedgerAccountsTx(
      tx,
      walletRow.owner_type,
      String(walletRow.owner_id)
    );
    const wasFrozen = ensured.wallet.status === "FROZEN";
    let fundingIntentId;
    let finalFundingStatus = "SETTLED";
    if (va.accountType === "DYNAMIC") {
      const pendingIntent = await tx.queryOne(
        `SELECT id, expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo
         FROM wallet_funding_intents
         WHERE virtual_account_id = $1 AND status IN ('PENDING', 'PARTIAL_PAID')
         LIMIT 1
         FOR UPDATE`,
        [va.id]
      );
      if (pendingIntent) {
        fundingIntentId = pendingIntent.id;
        const expected = toInt(pendingIntent.expected_amount_kobo);
        const totalReceived = toInt(pendingIntent.received_amount_kobo) + normalized.amountKobo;
        const totalSettlement = toInt(pendingIntent.settlement_amount_kobo) + normalized.settlementAmountKobo;
        const totalFee = toInt(pendingIntent.fee_kobo) + normalized.feeKobo;
        if (totalReceived < expected) finalFundingStatus = "PARTIAL_PAID";
        else if (totalReceived > expected) finalFundingStatus = "OVERPAID";
        else finalFundingStatus = "SETTLED";
        await tx.execute(
          `UPDATE wallet_funding_intents
           SET received_amount_kobo = $1,
               settlement_amount_kobo = $2,
               fee_kobo = $3,
               status = $4,
               settled_at = CASE WHEN $4 = 'PARTIAL_PAID' THEN settled_at ELSE $5 END,
               updated_at = $5
           WHERE id = $6`,
          [
            totalReceived,
            totalSettlement,
            totalFee,
            finalFundingStatus,
            nowIso,
            fundingIntentId
          ]
        );
      } else {
        fundingIntentId = `wfi-${crypto26.randomUUID()}`;
        await tx.execute(
          `INSERT INTO wallet_funding_intents (
             id, wallet_id, user_id, virtual_account_id, reference,
             expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo,
             status, payment_channel, provider_tracking_ref, settled_at, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, 'SETTLED', 'PAYVESSEL_DYNAMIC', $9, $10, $10, $10)`,
          [
            fundingIntentId,
            va.walletId,
            ownerUserId || String(walletRow.owner_id),
            va.id,
            `PVF-${normalized.reference}`,
            normalized.amountKobo,
            normalized.settlementAmountKobo,
            normalized.feeKobo,
            va.trackingReference,
            nowIso
          ]
        );
      }
      if (finalFundingStatus !== "PARTIAL_PAID") {
        await tx.execute(
          "UPDATE virtual_accounts SET status = 'USED', updated_at = $1 WHERE id = $2",
          [nowIso, va.id]
        );
      }
    } else {
      fundingIntentId = `wfi-${crypto26.randomUUID()}`;
      await tx.execute(
        `INSERT INTO wallet_funding_intents (
           id, wallet_id, user_id, virtual_account_id, reference,
           expected_amount_kobo, received_amount_kobo, settlement_amount_kobo, fee_kobo,
           status, payment_channel, provider_tracking_ref, settled_at, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, 'SETTLED', 'PAYVESSEL_STATIC', $9, $10, $10, $10)`,
        [
          fundingIntentId,
          va.walletId,
          ownerUserId || String(walletRow.owner_id),
          va.id,
          `PVS-${normalized.reference}`,
          normalized.amountKobo,
          normalized.settlementAmountKobo,
          normalized.feeKobo,
          va.trackingReference,
          nowIso
        ]
      );
    }
    const creditAmountKobo = normalized.settlementAmountKobo;
    const posting = await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: va.walletId,
      transactionType: "FUNDING_CREDIT",
      reference: `FND-${normalized.reference}`,
      externalReference: normalized.reference,
      amountKobo: creditAmountKobo,
      feeKobo: normalized.feeKobo,
      netAmountKobo: creditAmountKobo,
      direction: "CREDIT",
      fundingIntentId,
      narration: va.accountType === "DYNAMIC" ? `Bank transfer funding via ${va.bankName} (${finalFundingStatus.toLowerCase()})` : `Permanent virtual account credit (${va.bankName})`,
      metadata: {
        provider: "PAYVESSEL",
        grossAmountKobo: normalized.amountKobo,
        settlementAmountKobo: creditAmountKobo,
        feeKobo: normalized.feeKobo,
        accountType: va.accountType,
        fundingStatus: finalFundingStatus,
        receivedWhileFrozen: wasFrozen
      },
      allowFrozenCredit: true,
      lines: [
        {
          ledgerAccountId: sysAccounts.PAYVESSEL_COLLECTION_CLEARING,
          entryType: "DEBIT",
          amountKobo: creditAmountKobo,
          bucket: "PLATFORM"
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "CREDIT",
          amountKobo: creditAmountKobo,
          bucket: "AVAILABLE",
          walletId: va.walletId
        }
      ]
    });
    const limitCfg = await tx.queryOne(
      "SELECT value FROM system_configurations WHERE key = 'customer_daily_wallet_topup_limit_kobo' LIMIT 1"
    );
    const dailyLimit = limitCfg && Number(limitCfg.value) > 0 ? Number(limitCfg.value) : getWalletSettlementDefaults().dailyTopupLimitKobo;
    const todaySumRow = await tx.queryOne(
      `SELECT COALESCE(SUM(net_amount_kobo), 0) AS total_kobo
       FROM wallet_transactions
       WHERE wallet_id = $1
         AND transaction_type = 'FUNDING_CREDIT'
         AND created_at >= NOW() - INTERVAL '24 hours'`,
      [va.walletId]
    );
    const dailyVolume = Number(todaySumRow?.total_kobo ?? 0);
    await tx.execute(
      `INSERT INTO payvessel_webhook_events (
         id, event_id, event_type, reference, tracking_reference, account_number,
         amount_kobo, settlement_amount_kobo, fee_kobo, verified, source_ip,
         processing_status, processing_note, payload_json, processed_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, 'PROCESSED', $11, $12::jsonb, $13)`,
      [
        `pvwh-${crypto26.randomUUID()}`,
        normalized.eventId,
        normalized.eventType,
        normalized.reference,
        normalized.trackingReference,
        normalized.accountNumber,
        normalized.amountKobo,
        normalized.settlementAmountKobo,
        normalized.feeKobo,
        params.sourceIp,
        wasFrozen ? "Credited to frozen wallet (remains locked from spending until admin unfreezes)" : dailyVolume > dailyLimit ? `Credited; daily top-up limit exceeded (${dailyVolume} > ${dailyLimit})` : "Wallet credited cleanly via double-entry ledger",
        JSON.stringify(params.payload),
        nowIso
      ]
    );
    return {
      kind: "FUNDED",
      walletId: va.walletId,
      userId: ownerUserId || String(walletRow.owner_id),
      fundingIntentId,
      creditAmountKobo,
      finalFundingStatus,
      wasFrozen,
      dailyLimitBreached: dailyVolume > dailyLimit,
      updatedWallet: posting.updatedWallets.get(va.walletId)
    };
  });
  if (payoutOutcome.kind === "DUPLICATE") {
    return { ok: true, idempotentDuplicate: true, status: "DUPLICATE" };
  }
  if (payoutOutcome.kind === "UNMATCHED") {
    return { ok: true, idempotentDuplicate: false, status: "UNMATCHED" };
  }
  if (payoutOutcome.kind === "WITHDRAWAL") {
    publishRealtimeEvent(`org:${payoutOutcome.organisationId}`, "merchant_wallet:payout_updated", {
      reference: normalized.reference
    });
    publishRealtimeEvent(`org:${payoutOutcome.organisationId}`, "merchant_wallet:updated", {
      reason: "withdrawal_webhook"
    });
    await flushRealtimeBroadcasts();
    return { ok: true, idempotentDuplicate: false, status: "PROCESSED" };
  }
  const nairaFormatted = `\u20A6${(payoutOutcome.creditAmountKobo / 100).toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
  await createNotificationSafe({
    userId: payoutOutcome.userId,
    title: "N\xEDt\xF2s\xED Wallet funded",
    message: payoutOutcome.finalFundingStatus === "PARTIAL_PAID" ? `Partial transfer received: ${nairaFormatted} has been credited to your N\xEDt\xF2s\xED Wallet.` : payoutOutcome.finalFundingStatus === "OVERPAID" ? `Transfer received (overpayment credited): ${nairaFormatted} added to your N\xEDt\xF2s\xED Wallet.` : `${nairaFormatted} has been credited to your N\xEDt\xF2s\xED Wallet.`,
    category: "SYSTEM"
  });
  await recordAuditLogSafe({
    actorId: payoutOutcome.userId,
    actorRole: "SYSTEM",
    action: payoutOutcome.wasFrozen ? "WALLET_FROZEN_CREDIT_RECEIVED" : payoutOutcome.dailyLimitBreached ? "WALLET_DAILY_LIMIT_EXCEEDED" : "WALLET_FUNDING_CREDITED",
    entityType: "WALLET",
    entityId: payoutOutcome.walletId,
    requestId: params.requestId,
    details: `Credited ${nairaFormatted} via PayVessel webhook (${normalized.reference})`,
    metadata: {
      fundingIntentId: payoutOutcome.fundingIntentId,
      amountKobo: payoutOutcome.creditAmountKobo,
      status: payoutOutcome.finalFundingStatus
    }
  });
  publishRealtimeEvent(`user:${payoutOutcome.userId}`, "wallet:funding_confirmed", {
    walletId: payoutOutcome.walletId,
    fundingIntentId: payoutOutcome.fundingIntentId,
    amountKobo: payoutOutcome.creditAmountKobo,
    status: payoutOutcome.finalFundingStatus,
    availableBalanceKobo: payoutOutcome.updatedWallet?.availableBalanceKobo ?? null
  });
  publishRealtimeEvent(`user:${payoutOutcome.userId}`, "wallet:updated", {
    walletId: payoutOutcome.walletId,
    availableBalanceKobo: payoutOutcome.updatedWallet?.availableBalanceKobo ?? null
  });
  await flushRealtimeBroadcasts();
  return {
    ok: true,
    idempotentDuplicate: false,
    status: "PROCESSED",
    walletId: payoutOutcome.walletId,
    fundingIntentId: payoutOutcome.fundingIntentId
  };
}

// src/server/routes/paymentRoutes.ts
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
paymentRouter.post(
  "/payvessel/webhook",
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const signatureHeader = req.headers["http_payvessel_http_signature"] || req.headers["payvessel-http-signature"];
    const sourceIp = extractWebhookSourceIp(req);
    const result = await processPayVesselWebhookEvent({
      rawBody,
      signatureHeader,
      sourceIp,
      payload: req.body,
      requestId: req.requestId
    });
    res.json(result);
  })
);

// src/server/routes/merchantRoutes.ts
init_auth();
import express, { Router as Router6 } from "express";
import { z as z4 } from "zod";
init_errorHandler();
init_client();
init_errorHandler();
init_businessAlertService();
init_pushNotificationService();
init_realtimeService();
init_dispatchService();

// src/server/services/merchantService.ts
init_client();
init_errorHandler();
init_searchService();
init_verificationService();
init_adminService();
import crypto27 from "node:crypto";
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
        [crypto27.randomUUID(), biz.id, h.dayOfWeek, h.openTime, h.closeTime, Boolean(h.isClosed)]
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
    const id = crypto27.randomUUID();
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
    const id = crypto27.randomUUID();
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
init_orderService();
init_deliveryService();
init_verificationService();
init_storageService();

// src/server/services/merchantPayoutService.ts
init_env();
init_client();
init_auth();
init_errorHandler();
init_ledgerService();
import crypto28 from "node:crypto";
init_walletCheckoutService();
init_adminService();
init_realtimeService();
var cachedBanks = null;
function mapBankAccountRow(row) {
  return {
    id: String(row.id),
    organisationId: String(row.organisation_id),
    businessId: String(row.business_id),
    bankCode: String(row.bank_code),
    bankName: String(row.bank_name),
    maskedAccountNumber: String(row.masked_account_number),
    accountNumberLast4: String(row.account_number_last4),
    accountName: String(row.account_name),
    verificationStatus: row.verification_status,
    verifiedAt: row.verified_at ? toIso(row.verified_at) : null,
    isDefault: toBool(row.is_default),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}
function mapEarningRow(row) {
  return {
    id: String(row.id),
    orderId: String(row.order_id),
    orderNumber: String(row.order_number || row.order_id),
    businessId: String(row.business_id),
    organisationId: String(row.organisation_id),
    grossSubtotalKobo: toInt(row.gross_subtotal_kobo),
    platformCommissionKobo: toInt(row.platform_commission_kobo),
    netMerchantKobo: toInt(row.net_merchant_kobo),
    refundedCommissionKobo: toInt(row.refunded_commission_kobo),
    refundedMerchantKobo: toInt(row.refunded_merchant_kobo),
    settlementStatus: row.settlement_status,
    releasedAt: row.released_at ? toIso(row.released_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}
function mapWithdrawalRow(row) {
  return {
    id: String(row.id),
    organisationId: String(row.organisation_id),
    businessId: String(row.business_id),
    walletId: String(row.wallet_id),
    bankAccountId: String(row.bank_account_id),
    bankName: String(row.bank_name || ""),
    bankCode: String(row.bank_code || ""),
    maskedAccountNumber: String(row.masked_account_number || "******0000"),
    accountName: String(row.account_name || ""),
    reference: String(row.reference),
    providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
    amountKobo: toInt(row.amount_kobo),
    feeKobo: toInt(row.fee_kobo),
    totalDebitedKobo: toInt(row.total_debited_kobo),
    status: row.status,
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
    narration: String(row.narration || ""),
    requestedBy: String(row.requested_by),
    requestedAt: toIso(row.requested_at),
    completedAt: row.completed_at ? toIso(row.completed_at) : null,
    updatedAt: toIso(row.updated_at)
  };
}
async function getMerchantBusinessForOrg(organisationId) {
  const row = await getDb().queryOne(
    "SELECT id, name, organisation_id FROM businesses WHERE organisation_id = $1 LIMIT 1",
    [organisationId]
  );
  if (!row) throw new NotFoundError("No business profile found for this merchant organisation.");
  return { id: row.id, name: row.name, organisationId: row.organisation_id };
}
async function ensureMerchantWallet(businessId) {
  return withTransaction(async (tx) => {
    await ensureSystemLedgerAccountsTx(tx);
    const { wallet } = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", businessId);
    return wallet;
  });
}
async function getSupportedNigerianBanks(options) {
  if (!options?.fetchFn && cachedBanks && Date.now() - cachedBanks.fetchedAt < 10 * 6e4) {
    return cachedBanks.banks;
  }
  const banks = await listPayVesselBanks(options);
  if (!options?.fetchFn && banks.length > 0) {
    cachedBanks = { fetchedAt: Date.now(), banks };
  }
  return banks;
}
async function getMerchantWalletOverview(organisationId) {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const wallet = await ensureMerchantWallet(biz.id);
  const db = getDb();
  const [policy, bankRes, earnRes, wdRes, txRes] = await Promise.all([
    getSettlementPolicy(db),
    db.query(
      `SELECT * FROM merchant_bank_accounts
       WHERE organisation_id = $1 AND business_id = $2
       ORDER BY is_default DESC, created_at DESC`,
      [organisationId, biz.id]
    ),
    db.query(
      `SELECT moe.*, o.order_number
       FROM merchant_order_earnings moe
       JOIN orders o ON o.id = moe.order_id
       WHERE moe.organisation_id = $1
       ORDER BY moe.created_at DESC
       LIMIT 50`,
      [organisationId]
    ),
    db.query(
      `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
       FROM merchant_withdrawals mw
       JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
       WHERE mw.organisation_id = $1
       ORDER BY mw.requested_at DESC
       LIMIT 40`,
      [organisationId]
    ),
    db.query(
      `SELECT wt.*, o.order_number
       FROM wallet_transactions wt
       LEFT JOIN orders o ON o.id = wt.order_id
       WHERE wt.wallet_id = $1
       ORDER BY wt.created_at DESC
       LIMIT 50`,
      [wallet.id]
    )
  ]);
  return {
    wallet,
    settlementPolicy: policy,
    bankAccounts: bankRes.rows.map(mapBankAccountRow),
    earnings: earnRes.rows.map(mapEarningRow),
    withdrawals: wdRes.rows.map(mapWithdrawalRow),
    transactions: txRes.rows.map(mapWalletTransactionRow),
    payvesselConfigured: getPayVesselConfig().configured
  };
}
async function validateAndSaveMerchantBankAccount(actor, organisationId, input, options) {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const validated = await validatePayVesselBankAccount(
    { bankCode: input.bankCode, accountNumber: input.accountNumber },
    options
  );
  const accountNumberHash = hashSensitiveIdentifier(`${validated.bankCode}:${input.accountNumber}`);
  const encryptedAccountNumber = encryptSensitiveValue(input.accountNumber);
  const maskedAccountNumber = maskIdentifier(input.accountNumber, 4);
  const last4 = input.accountNumber.slice(-4);
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const saved = await withTransaction(async (tx) => {
    if (input.setAsDefault) {
      await tx.execute(
        "UPDATE merchant_bank_accounts SET is_default = FALSE, updated_at = $1 WHERE business_id = $2",
        [nowIso, biz.id]
      );
    }
    const existingCountRow = await tx.queryOne(
      "SELECT COUNT(*) AS cnt FROM merchant_bank_accounts WHERE business_id = $1",
      [biz.id]
    );
    const shouldBeDefault = input.setAsDefault || Number(existingCountRow?.cnt ?? 0) === 0;
    const id = `mba-${crypto28.randomUUID()}`;
    await tx.execute(
      `INSERT INTO merchant_bank_accounts (
         id, organisation_id, business_id, bank_code, bank_name,
         encrypted_account_number, account_number_hash, masked_account_number, account_number_last4,
         account_name, verification_status, verified_at, is_default, created_by, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'VERIFIED', $11, $12, $13, $11, $11)
       ON CONFLICT (business_id, bank_code, account_number_hash)
       DO UPDATE SET
         bank_name = EXCLUDED.bank_name,
         account_name = EXCLUDED.account_name,
         encrypted_account_number = EXCLUDED.encrypted_account_number,
         verification_status = 'VERIFIED',
         verified_at = EXCLUDED.verified_at,
         is_default = CASE WHEN EXCLUDED.is_default THEN TRUE ELSE merchant_bank_accounts.is_default END,
         updated_at = EXCLUDED.updated_at`,
      [
        id,
        organisationId,
        biz.id,
        validated.bankCode,
        validated.bankName || input.bankName,
        encryptedAccountNumber,
        accountNumberHash,
        maskedAccountNumber,
        last4,
        validated.accountName,
        nowIso,
        shouldBeDefault,
        actor.id
      ]
    );
    const row = await tx.queryOne(
      `SELECT * FROM merchant_bank_accounts
       WHERE business_id = $1 AND bank_code = $2 AND account_number_hash = $3
       LIMIT 1`,
      [biz.id, validated.bankCode, accountNumberHash]
    );
    await recordAuditLogSafe(
      {
        actor,
        action: "MERCHANT_BANK_ACCOUNT_SAVED",
        entityType: "MERCHANT_BANK_ACCOUNT",
        entityId: String(row.id),
        requestId: options?.requestId,
        details: `Verified and saved payout bank account ${validated.bankName || input.bankName} (${maskedAccountNumber})`,
        metadata: { bankCode: validated.bankCode, maskedAccountNumber, accountName: validated.accountName }
      },
      tx
    );
    return mapBankAccountRow(row);
  });
  publishRealtimeEvent(`org:${organisationId}`, "merchant_wallet:updated", {
    reason: "bank_account_saved"
  });
  await flushRealtimeBroadcasts();
  return saved;
}
async function setDefaultMerchantBankAccount(actor, organisationId, bankAccountId, requestId) {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await withTransaction(async (tx) => {
    const target = await tx.queryOne(
      "SELECT id FROM merchant_bank_accounts WHERE id = $1 AND organisation_id = $2 AND business_id = $3 LIMIT 1",
      [bankAccountId, organisationId, biz.id]
    );
    if (!target) throw new NotFoundError("Bank account not found.");
    await tx.execute(
      "UPDATE merchant_bank_accounts SET is_default = FALSE, updated_at = $1 WHERE business_id = $2",
      [nowIso, biz.id]
    );
    await tx.execute(
      "UPDATE merchant_bank_accounts SET is_default = TRUE, updated_at = $1 WHERE id = $2",
      [nowIso, bankAccountId]
    );
    await recordAuditLogSafe(
      {
        actor,
        action: "MERCHANT_BANK_ACCOUNT_DEFAULT_SET",
        entityType: "MERCHANT_BANK_ACCOUNT",
        entityId: bankAccountId,
        requestId,
        details: "Updated default payout bank account"
      },
      tx
    );
  });
}
async function removeMerchantBankAccount(actor, organisationId, bankAccountId, requestId) {
  const biz = await getMerchantBusinessForOrg(organisationId);
  const db = getDb();
  const existing = await db.queryOne(
    "SELECT id FROM merchant_bank_accounts WHERE id = $1 AND organisation_id = $2 AND business_id = $3 LIMIT 1",
    [bankAccountId, organisationId, biz.id]
  );
  if (!existing) throw new NotFoundError("Bank account not found.");
  const referenced = await db.queryOne(
    "SELECT id FROM merchant_withdrawals WHERE bank_account_id = $1 LIMIT 1",
    [bankAccountId]
  );
  if (referenced) {
    throw new ConflictError(
      "Cannot delete a bank account that has existing payout history; add a new default account instead."
    );
  }
  await db.execute("DELETE FROM merchant_bank_accounts WHERE id = $1", [bankAccountId]);
  await recordAuditLogSafe({
    actor,
    action: "MERCHANT_BANK_ACCOUNT_REMOVED",
    entityType: "MERCHANT_BANK_ACCOUNT",
    entityId: bankAccountId,
    requestId,
    details: "Removed payout bank account"
  });
}
async function verifyMerchantPayoutReauth(actor, password) {
  const userRow = await getDb().queryOne(
    "SELECT password_hash FROM users WHERE id = $1 LIMIT 1",
    [actor.id]
  );
  if (!userRow?.password_hash || userRow.password_hash === "!OAUTH_GOOGLE_ONLY!") {
    throw new ForbiddenError(
      "Set an account password before requesting self-service bank payouts."
    );
  }
  const ok = await verifyPassword(password, userRow.password_hash);
  if (!ok) {
    throw new UnauthorizedError("Incorrect password confirmation for payout request.");
  }
}
async function requestMerchantWithdrawal(actor, organisationId, input, options) {
  if (actor.role !== "MERCHANT_OWNER" && actor.role !== "ADMIN") {
    throw new ForbiddenError("Only the merchant owner can initiate bank withdrawals.");
  }
  await verifyMerchantPayoutReauth(actor, input.password);
  const biz = await getMerchantBusinessForOrg(organisationId);
  const amountKobo = Math.round(input.amountNaira * 100);
  if (!Number.isInteger(amountKobo) || amountKobo < 5e4) {
    throw new ConflictError("Minimum payout withdrawal is \u20A6500.");
  }
  const db = getDb();
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await db.queryOne(
      `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
       FROM merchant_withdrawals mw
       JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
       WHERE mw.organisation_id = $1 AND mw.idempotency_key = $2
       LIMIT 1`,
      [organisationId, idempotencyKey]
    );
    if (existing) {
      return mapWithdrawalRow(existing);
    }
  }
  const reservation = await withTransaction(async (tx) => {
    await ensureSystemLedgerAccountsTx(tx);
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", biz.id);
    const policy = await getSettlementPolicy(tx);
    const feeKobo = policy.withdrawalFeeKobo;
    const totalDebitedKobo = amountKobo + feeKobo;
    const bankRow = await tx.queryOne(
      `SELECT * FROM merchant_bank_accounts
       WHERE id = $1 AND organisation_id = $2 AND business_id = $3
       LIMIT 1`,
      [input.bankAccountId, organisationId, biz.id]
    );
    if (!bankRow) throw new NotFoundError("Selected payout bank account not found.");
    if (bankRow.verification_status !== "VERIFIED") {
      throw new ConflictError("Selected bank account must be verified before payouts.");
    }
    const walletRow = await tx.queryOne("SELECT status, freeze_reason, available_balance_kobo FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE", [
      ensured.wallet.id
    ]);
    if (walletRow.status !== "ACTIVE") {
      throw new ConflictError(
        `Merchant wallet is ${walletRow.status.toLowerCase()}${walletRow.freeze_reason ? `: ${walletRow.freeze_reason}` : "."}`
      );
    }
    const avail = toInt(walletRow.available_balance_kobo);
    if (avail < totalDebitedKobo) {
      throw new ConflictError(
        `Insufficient withdrawable balance. Need \u20A6${(totalDebitedKobo / 100).toFixed(2)} (including \u20A6${(feeKobo / 100).toFixed(2)} transfer fee); available is \u20A6${(avail / 100).toFixed(2)}.`
      );
    }
    const withdrawalId = `wdl-${crypto28.randomUUID()}`;
    const reference = `PVW-${Date.now().toString(36).toUpperCase()}-${crypto28.randomBytes(3).toString("hex").toUpperCase()}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const narration = input.narration?.trim() || `N\xEDt\xF2s\xED payout to ${biz.name} (${reference})`;
    await tx.execute(
      `INSERT INTO merchant_withdrawals (
         id, organisation_id, business_id, wallet_id, bank_account_id,
         reference, idempotency_key, provider, amount_kobo, fee_kobo, total_debited_kobo,
         status, narration, requested_by, requested_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'PAYVESSEL', $8, $9, $10, 'PENDING', $11, $12, $13, $13)`,
      [
        withdrawalId,
        organisationId,
        biz.id,
        ensured.wallet.id,
        bankRow.id,
        reference,
        idempotencyKey,
        amountKobo,
        feeKobo,
        totalDebitedKobo,
        narration,
        actor.id,
        nowIso
      ]
    );
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: ensured.wallet.id,
      transactionType: "WITHDRAWAL_RESERVE",
      reference: `WDL-RES-${reference}`,
      externalReference: reference,
      amountKobo: totalDebitedKobo,
      feeKobo,
      netAmountKobo: amountKobo,
      direction: "INTERNAL",
      withdrawalId,
      narration: `Reserved funds for bank withdrawal ${reference}`,
      metadata: {
        bankCode: bankRow.bank_code,
        maskedAccountNumber: bankRow.masked_account_number,
        accountName: bankRow.account_name
      },
      lines: [
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "DEBIT",
          amountKobo: totalDebitedKobo,
          bucket: "AVAILABLE",
          walletId: ensured.wallet.id
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.reservedId,
          entryType: "CREDIT",
          amountKobo: totalDebitedKobo,
          bucket: "RESERVED",
          walletId: ensured.wallet.id
        }
      ]
    });
    return {
      withdrawalId,
      reference,
      walletId: ensured.wallet.id,
      amountKobo,
      feeKobo,
      totalDebitedKobo,
      narration,
      bankCode: bankRow.bank_code,
      accountNumber: decryptSensitiveValue(bankRow.encrypted_account_number),
      accountName: bankRow.account_name,
      maskedAccountNumber: bankRow.masked_account_number
    };
  });
  try {
    const pvBalance = await getPayVesselBusinessBalance(options);
    if (pvBalance.availableKobo < reservation.amountKobo) {
      await releaseFailedWithdrawal(
        reservation,
        `Insufficient PayVessel settlement liquidity (available: \u20A6${(pvBalance.availableKobo / 100).toFixed(2)})`,
        actor,
        options?.requestId
      );
      throw new ConflictError(
        "Platform payout clearing balance is temporarily insufficient. Your reserved wallet balance has been released back to your available balance."
      );
    }
    const transferRes = await transferViaPayVessel(
      {
        amountKobo: reservation.amountKobo,
        accountNumber: reservation.accountNumber,
        bankCode: reservation.bankCode,
        accountName: reservation.accountName,
        narration: reservation.narration,
        reference: reservation.reference
      },
      options
    );
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (transferRes.status === "success") {
      await finalizeSuccessfulWithdrawal(reservation, transferRes.sessionId, transferRes.rawPayload, nowIso);
    } else if (transferRes.status === "failed") {
      await releaseFailedWithdrawal(reservation, transferRes.message, actor, options?.requestId);
    } else {
      await db.execute(
        `UPDATE merchant_withdrawals
         SET status = 'PROCESSING',
             provider_session_id = $1,
             provider_response_json = $2::jsonb,
             updated_at = $3
         WHERE id = $4`,
        [
          transferRes.sessionId,
          JSON.stringify({ reference: transferRes.reference, status: transferRes.status }),
          nowIso,
          reservation.withdrawalId
        ]
      );
    }
  } catch (err) {
    if (err instanceof ConflictError && err.message.includes("clearing balance")) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : "PayVessel payout request failed.";
    const errCode = err?.code;
    if (errCode === "PAYVESSEL_TIMEOUT" || errCode === "PAYVESSEL_NETWORK_ERROR") {
      await db.execute(
        `UPDATE merchant_withdrawals
         SET status = 'PROCESSING',
             failure_reason = $1,
             updated_at = $2
         WHERE id = $3`,
        [`Awaiting transfer-status confirmation: ${msg}`.slice(0, 280), (/* @__PURE__ */ new Date()).toISOString(), reservation.withdrawalId]
      );
    } else {
      await releaseFailedWithdrawal(reservation, msg, actor, options?.requestId);
    }
  }
  const finalRow = await db.queryOne(
    `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
     FROM merchant_withdrawals mw
     JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
     WHERE mw.id = $1 LIMIT 1`,
    [reservation.withdrawalId]
  );
  publishRealtimeEvent(`org:${organisationId}`, "merchant_wallet:payout_updated", {
    withdrawalId: reservation.withdrawalId,
    status: String(finalRow.status)
  });
  publishRealtimeEvent(`org:${organisationId}`, "merchant_wallet:updated", {
    walletId: reservation.walletId
  });
  await flushRealtimeBroadcasts();
  return mapWithdrawalRow(finalRow);
}
async function finalizeSuccessfulWithdrawal(reservation, sessionId, rawPayload, nowIso) {
  await withTransaction(async (tx) => {
    const wd = await tx.queryOne(
      "SELECT status, business_id, organisation_id, requested_by FROM merchant_withdrawals WHERE id = $1 LIMIT 1 FOR UPDATE",
      [reservation.withdrawalId]
    );
    if (!wd || wd.status === "SUCCESS" || wd.status === "FAILED") return;
    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", wd.business_id);
    const lines = [
      {
        ledgerAccountId: ensured.ledgerAccounts.reservedId,
        entryType: "DEBIT",
        amountKobo: reservation.totalDebitedKobo,
        bucket: "RESERVED",
        walletId: reservation.walletId
      },
      {
        ledgerAccountId: sysAccounts.PAYVESSEL_PAYOUT_CLEARING,
        entryType: "CREDIT",
        amountKobo: reservation.amountKobo,
        bucket: "PLATFORM"
      }
    ];
    if (reservation.feeKobo > 0) {
      lines.push({
        ledgerAccountId: sysAccounts.PLATFORM_REVENUE,
        entryType: "CREDIT",
        amountKobo: reservation.feeKobo,
        bucket: "PLATFORM"
      });
    }
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: reservation.walletId,
      transactionType: "WITHDRAWAL_FINALIZE",
      reference: `WDL-FIN-${reservation.reference}`,
      externalReference: reservation.reference,
      amountKobo: reservation.totalDebitedKobo,
      feeKobo: reservation.feeKobo,
      netAmountKobo: reservation.amountKobo,
      direction: "DEBIT",
      withdrawalId: reservation.withdrawalId,
      narration: `Bank payout completed (${reservation.reference})`,
      allowFrozenCredit: true,
      lines
    });
    await tx.execute(
      `UPDATE merchant_withdrawals
       SET status = 'SUCCESS',
           provider_session_id = COALESCE($1, provider_session_id),
           provider_response_json = $2::jsonb,
           completed_at = $3,
           updated_at = $3
       WHERE id = $4`,
      [
        sessionId,
        JSON.stringify({ status: "SUCCESS", sessionId }),
        nowIso,
        reservation.withdrawalId
      ]
    );
  });
}
async function releaseFailedWithdrawal(reservation, reason, actor, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await withTransaction(async (tx) => {
    const wd = await tx.queryOne(
      "SELECT status, business_id FROM merchant_withdrawals WHERE id = $1 LIMIT 1 FOR UPDATE",
      [reservation.withdrawalId]
    );
    if (!wd || wd.status === "SUCCESS" || wd.status === "FAILED") return;
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, "BUSINESS", wd.business_id);
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: reservation.walletId,
      transactionType: "WITHDRAWAL_RELEASE",
      reference: `WDL-REL-${reservation.reference}`,
      externalReference: reservation.reference,
      amountKobo: reservation.totalDebitedKobo,
      feeKobo: 0,
      netAmountKobo: reservation.totalDebitedKobo,
      direction: "CREDIT",
      withdrawalId: reservation.withdrawalId,
      narration: `Withdrawal failed; reserved funds restored (${reservation.reference})`,
      allowFrozenCredit: true,
      lines: [
        {
          ledgerAccountId: ensured.ledgerAccounts.reservedId,
          entryType: "DEBIT",
          amountKobo: reservation.totalDebitedKobo,
          bucket: "RESERVED",
          walletId: reservation.walletId
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "CREDIT",
          amountKobo: reservation.totalDebitedKobo,
          bucket: "AVAILABLE",
          walletId: reservation.walletId
        }
      ]
    });
    await tx.execute(
      `UPDATE merchant_withdrawals
       SET status = 'FAILED',
           failure_reason = $1,
           updated_at = $2
       WHERE id = $3`,
      [reason.slice(0, 280), nowIso, reservation.withdrawalId]
    );
    await recordAuditLogSafe(
      {
        actor,
        action: "MERCHANT_WITHDRAWAL_FAILED",
        entityType: "MERCHANT_WITHDRAWAL",
        entityId: reservation.withdrawalId,
        requestId,
        details: `Withdrawal ${reservation.reference} failed and reserved funds returned: ${reason}`
      },
      tx
    );
  });
}
async function refreshMerchantWithdrawalStatus(actor, withdrawalId, organisationIdScope, options) {
  const db = getDb();
  const row = await db.queryOne("SELECT * FROM merchant_withdrawals WHERE id = $1 LIMIT 1", [withdrawalId]);
  if (!row) throw new NotFoundError("Withdrawal record not found.");
  if (actor.role !== "ADMIN" && (!organisationIdScope || row.organisation_id !== organisationIdScope)) {
    throw new ForbiddenError("Cannot inspect another merchant\u2019s payout.");
  }
  if (row.status === "PENDING" || row.status === "PROCESSING") {
    const pvStatus = await getPayVesselTransferStatus(
      { reference: row.reference, sessionId: row.provider_session_id || void 0 },
      options
    );
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (pvStatus.status === "success") {
      await finalizeSuccessfulWithdrawal(
        {
          withdrawalId: row.id,
          reference: row.reference,
          walletId: row.wallet_id,
          amountKobo: toInt(row.amount_kobo),
          feeKobo: toInt(row.fee_kobo),
          totalDebitedKobo: toInt(row.total_debited_kobo)
        },
        pvStatus.sessionId,
        pvStatus.rawPayload,
        nowIso
      );
    } else if (pvStatus.status === "failed") {
      await releaseFailedWithdrawal(
        {
          withdrawalId: row.id,
          reference: row.reference,
          walletId: row.wallet_id,
          totalDebitedKobo: toInt(row.total_debited_kobo)
        },
        pvStatus.message,
        actor,
        options?.requestId
      );
    }
  }
  const updated = await db.queryOne(
    `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name
     FROM merchant_withdrawals mw
     JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
     WHERE mw.id = $1 LIMIT 1`,
    [withdrawalId]
  );
  publishRealtimeEvent(`org:${row.organisation_id}`, "merchant_wallet:payout_updated", {
    withdrawalId: row.id,
    status: String(updated.status)
  });
  await flushRealtimeBroadcasts();
  return mapWithdrawalRow(updated);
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
merchantRouter.post(
  "/orders/:id/retry-dispatch",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const orderId = String(req.params.id);
    const row = await getDb().queryOne(
      `SELECT o.id, b.organisation_id
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1 LIMIT 1`,
      [orderId]
    );
    if (!row) throw new NotFoundError("Order not found.");
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError("Cannot retry dispatch for another business\u2019s order.");
    }
    const result = await retryOrderDispatch(orderId, req.requestId);
    res.json(result);
  })
);
merchantRouter.get(
  "/alerts",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const unacknowledgedOnly = req.query.unacknowledged === "true";
    const since = typeof req.query.since === "string" && req.query.since.trim() ? req.query.since.trim() : void 0;
    const alerts = await listBusinessOrderAlerts(organisationId, { unacknowledgedOnly, since });
    res.json({ alerts });
  })
);
merchantRouter.post(
  "/alerts/:id/ack",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    await acknowledgeBusinessOrderAlert(organisationId, String(req.params.id), user.id);
    res.json({ ok: true });
  })
);
merchantRouter.post(
  "/realtime-token",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const tokenInfo = await issueRealtimeChannelToken(user, `org:${organisationId}`);
    res.json(tokenInfo);
  })
);
merchantRouter.get(
  "/push/vapid-key",
  asyncHandler(async (req, res) => {
    requireMerchantTenant(req);
    res.json(getPublicVapidStatus());
  })
);
merchantRouter.post(
  "/push/subscribe",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = pushSubscriptionSchema.parse(req.body);
    await savePushSubscription({
      userId: user.id,
      organisationId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : ""
    });
    res.status(201).json({ ok: true });
  })
);
merchantRouter.post(
  "/push/unsubscribe",
  asyncHandler(async (req, res) => {
    const { user } = requireMerchantTenant(req);
    const { endpoint } = z4.object({ endpoint: z4.string().url().max(2e3) }).parse(req.body);
    await removePushSubscription(user.id, endpoint);
    res.json({ ok: true });
  })
);
merchantRouter.get(
  "/wallet",
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const overview = await getMerchantWalletOverview(organisationId);
    res.json(overview);
  })
);
merchantRouter.get(
  "/banks",
  asyncHandler(async (req, res) => {
    requireMerchantTenant(req);
    const banks = await getSupportedNigerianBanks({ requestId: req.requestId });
    res.json({ banks });
  })
);
merchantRouter.post(
  "/bank-accounts/validate",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    requireMerchantTenant(req);
    const input = validateMerchantBankAccountSchema.parse(req.body);
    const validated = await validatePayVesselBankAccount(input, { requestId: req.requestId });
    res.json({ validated });
  })
);
merchantRouter.post(
  "/bank-accounts",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = saveMerchantBankAccountSchema.parse(req.body);
    const bankAccount = await validateAndSaveMerchantBankAccount(user, organisationId, input, {
      requestId: req.requestId
    });
    res.status(201).json({ bankAccount });
  })
);
merchantRouter.patch(
  "/bank-accounts/:id/default",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    await setDefaultMerchantBankAccount(user, organisationId, String(req.params.id), req.requestId);
    res.json({ ok: true });
  })
);
merchantRouter.delete(
  "/bank-accounts/:id",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    await removeMerchantBankAccount(user, organisationId, String(req.params.id), req.requestId);
    res.json({ ok: true });
  })
);
merchantRouter.post(
  "/withdrawals",
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = requestMerchantWithdrawalSchema.parse(req.body);
    const withdrawal = await requestMerchantWithdrawal(user, organisationId, input, {
      requestId: req.requestId
    });
    res.status(201).json({ withdrawal });
  })
);
merchantRouter.get(
  "/withdrawals/:id/status",
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const withdrawal = await refreshMerchantWithdrawalStatus(
      user,
      String(req.params.id),
      organisationId,
      { requestId: req.requestId }
    );
    res.json({ withdrawal });
  })
);

// src/server/routes/adminRoutes.ts
init_auth();
init_errorHandler();
import { Router as Router7 } from "express";
import { z as z5 } from "zod";
init_adminService();
init_paymentService();
init_jobScheduler();

// src/server/services/reconciliationService.ts
init_env();
init_client();
init_errorHandler();
init_ledgerService();
import crypto29 from "node:crypto";
init_adminService();
init_jobScheduler();
init_realtimeService();
async function getAdminWalletFinancialOverview(options) {
  const db = getDb();
  const pvConfig = getPayVesselConfig();
  const [
    walletsRes,
    intentsRes,
    withdrawalsRes,
    webhooksRes,
    adjustmentsRes,
    unbalancedCountRes,
    fundingSumRes,
    withdrawalSumRes
  ] = await Promise.all([
    db.query(
      `SELECT w.*,
              CASE
                WHEN w.owner_type = 'CUSTOMER' THEN COALESCE(u.full_name, w.owner_id)
                WHEN w.owner_type = 'BUSINESS' THEN COALESCE(b.name, w.owner_id)
                ELSE w.owner_id
              END AS owner_name,
              CASE
                WHEN w.owner_type = 'CUSTOMER' THEN u.email
                WHEN w.owner_type = 'BUSINESS' THEN b.email
                ELSE NULL
              END AS owner_email
       FROM wallets w
       LEFT JOIN users u ON w.owner_type = 'CUSTOMER' AND u.id = w.owner_id
       LEFT JOIN businesses b ON w.owner_type = 'BUSINESS' AND b.id = w.owner_id
       ORDER BY (w.available_balance_kobo + w.pending_balance_kobo + w.reserved_balance_kobo) DESC, w.updated_at DESC
       LIMIT 100`
    ),
    db.query(
      `SELECT wfi.*, va.bank_code, va.bank_name, va.account_number, va.account_name,
              u.full_name AS customer_name, u.email AS customer_email
       FROM wallet_funding_intents wfi
       LEFT JOIN virtual_accounts va ON va.id = wfi.virtual_account_id
       LEFT JOIN users u ON u.id = wfi.user_id
       ORDER BY wfi.created_at DESC
       LIMIT 60`
    ),
    db.query(
      `SELECT mw.*, mba.bank_name, mba.bank_code, mba.masked_account_number, mba.account_name,
              b.name AS business_name
       FROM merchant_withdrawals mw
       JOIN merchant_bank_accounts mba ON mba.id = mw.bank_account_id
       JOIN businesses b ON b.id = mw.business_id
       ORDER BY mw.requested_at DESC
       LIMIT 60`
    ),
    db.query(
      `SELECT *
       FROM payvessel_webhook_events
       ORDER BY processed_at DESC
       LIMIT 60`
    ),
    db.query(
      `SELECT wa.*, w.owner_type, w.owner_id,
              CASE
                WHEN w.owner_type = 'CUSTOMER' THEN COALESCE(ou.full_name, w.owner_id)
                WHEN w.owner_type = 'BUSINESS' THEN COALESCE(ob.name, w.owner_id)
                ELSE w.owner_id
              END AS owner_label,
              req_u.email AS requested_by_email,
              app_u.email AS approved_by_email
       FROM wallet_adjustments wa
       JOIN wallets w ON w.id = wa.wallet_id
       LEFT JOIN users ou ON w.owner_type = 'CUSTOMER' AND ou.id = w.owner_id
       LEFT JOIN businesses ob ON w.owner_type = 'BUSINESS' AND ob.id = w.owner_id
       LEFT JOIN users req_u ON req_u.id = wa.requested_by
       LEFT JOIN users app_u ON app_u.id = wa.approved_by
       ORDER BY CASE WHEN wa.status = 'PENDING_APPROVAL' THEN 0 ELSE 1 END, wa.created_at DESC
       LIMIT 50`
    ),
    db.queryOne(
      `SELECT COUNT(*) AS cnt FROM (
         SELECT transaction_id
         FROM ledger_entries
         GROUP BY transaction_id
         HAVING SUM(CASE WHEN entry_type = 'DEBIT' THEN amount_kobo ELSE 0 END)
             <> SUM(CASE WHEN entry_type = 'CREDIT' THEN amount_kobo ELSE 0 END)
       ) bad`
    ),
    db.queryOne(
      `SELECT COALESCE(SUM(settlement_amount_kobo), 0) AS total
       FROM wallet_funding_intents
       WHERE status IN ('SETTLED', 'PARTIAL_PAID', 'OVERPAID')`
    ),
    db.queryOne(
      `SELECT COALESCE(SUM(amount_kobo), 0) AS total
       FROM merchant_withdrawals
       WHERE status = 'SUCCESS'`
    )
  ]);
  let customerAvailableKobo = 0;
  let merchantAvailableKobo = 0;
  let merchantPendingKobo = 0;
  let merchantReservedKobo = 0;
  const wallets = walletsRes.rows.map((r) => {
    const mapped = mapWalletRow(r);
    if (mapped.ownerType === "CUSTOMER") {
      customerAvailableKobo += mapped.availableBalanceKobo;
    } else if (mapped.ownerType === "BUSINESS") {
      merchantAvailableKobo += mapped.availableBalanceKobo;
      merchantPendingKobo += mapped.pendingBalanceKobo;
      merchantReservedKobo += mapped.reservedBalanceKobo;
    }
    return {
      ...mapped,
      ownerName: String(r.owner_name || mapped.ownerId),
      ownerEmail: r.owner_email ? String(r.owner_email) : null
    };
  });
  let liveBalance;
  if (options?.includeLiveBalance) {
    if (!pvConfig.configured) {
      liveBalance = {
        availableKobo: null,
        ledgerKobo: null,
        error: "PayVessel credentials are not configured on the server."
      };
    } else {
      try {
        const bal = await getPayVesselBusinessBalance(options);
        liveBalance = {
          availableKobo: bal.availableKobo,
          ledgerKobo: bal.ledgerKobo,
          error: null
        };
      } catch (err) {
        liveBalance = {
          availableKobo: null,
          ledgerKobo: null,
          error: err instanceof Error ? err.message : "Unable to fetch PayVessel balance."
        };
      }
    }
  }
  return {
    payvesselStatus: {
      configured: pvConfig.configured,
      webhookConfigured: pvConfig.webhookConfigured,
      environment: pvConfig.environment,
      baseUrl: pvConfig.baseUrl,
      liveBalance
    },
    totals: {
      customerAvailableKobo,
      merchantAvailableKobo,
      merchantPendingKobo,
      merchantReservedKobo,
      platformLiabilityKobo: customerAvailableKobo + merchantAvailableKobo + merchantPendingKobo + merchantReservedKobo,
      settledFundingVolumeKobo: toInt(fundingSumRes?.total ?? 0),
      completedWithdrawalsKobo: toInt(withdrawalSumRes?.total ?? 0),
      unbalancedTransactionsCount: toInt(unbalancedCountRes?.cnt ?? 0)
    },
    wallets,
    fundingIntents: intentsRes.rows.map((r) => ({
      id: String(r.id),
      walletId: String(r.wallet_id),
      userId: String(r.user_id),
      virtualAccountId: r.virtual_account_id ? String(r.virtual_account_id) : null,
      reference: String(r.reference),
      expectedAmountKobo: toInt(r.expected_amount_kobo),
      receivedAmountKobo: toInt(r.received_amount_kobo),
      settlementAmountKobo: toInt(r.settlement_amount_kobo),
      feeKobo: toInt(r.fee_kobo),
      status: r.status,
      paymentChannel: String(r.payment_channel || "PAYVESSEL_DYNAMIC"),
      providerTrackingRef: r.provider_tracking_ref ? String(r.provider_tracking_ref) : null,
      bankCode: r.bank_code ? String(r.bank_code) : null,
      bankName: r.bank_name ? String(r.bank_name) : null,
      accountNumber: r.account_number ? String(r.account_number) : null,
      accountName: r.account_name ? String(r.account_name) : null,
      expiresAt: r.expires_at ? toIso(r.expires_at) : null,
      settledAt: r.settled_at ? toIso(r.settled_at) : null,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      customerName: String(r.customer_name || r.user_id),
      customerEmail: r.customer_email ? String(r.customer_email) : null
    })),
    withdrawals: withdrawalsRes.rows.map((r) => ({
      ...mapWithdrawalRow(r),
      businessName: String(r.business_name || r.business_id)
    })),
    webhookEvents: webhooksRes.rows.map((r) => ({
      id: String(r.id),
      eventId: String(r.event_id),
      eventType: String(r.event_type),
      reference: String(r.reference),
      trackingReference: r.tracking_reference ? String(r.tracking_reference) : null,
      amountKobo: toInt(r.amount_kobo),
      verified: toBool(r.verified),
      processingStatus: String(r.processing_status),
      processingNote: r.processing_note ? String(r.processing_note) : null,
      processedAt: toIso(r.processed_at)
    })),
    adjustments: adjustmentsRes.rows.map(
      (r) => ({
        id: String(r.id),
        walletId: String(r.wallet_id),
        ownerType: r.owner_type,
        ownerLabel: String(r.owner_label || r.owner_id),
        direction: r.direction,
        amountKobo: toInt(r.amount_kobo),
        reason: String(r.reason),
        reference: String(r.reference),
        status: r.status,
        requestedBy: String(r.requested_by),
        requestedByEmail: String(r.requested_by_email || r.requested_by),
        approvedBy: r.approved_by ? String(r.approved_by) : null,
        approvedByEmail: r.approved_by_email ? String(r.approved_by_email) : null,
        approvalNote: r.approval_note ? String(r.approval_note) : null,
        createdAt: toIso(r.created_at),
        resolvedAt: r.resolved_at ? toIso(r.resolved_at) : null
      })
    )
  };
}
async function runWalletAndPayVesselReconciliation(actor, options) {
  const db = getDb();
  const [unbalancedRes, driftRes, unmatchedRes, stuckWdRes, liabilityRes] = await Promise.all([
    db.query(
      `SELECT wt.id AS transaction_id, wt.reference,
              SUM(CASE WHEN le.entry_type = 'DEBIT' THEN le.amount_kobo ELSE 0 END) AS debit_total,
              SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE 0 END) AS credit_total
       FROM wallet_transactions wt
       JOIN ledger_entries le ON le.transaction_id = wt.id
       GROUP BY wt.id, wt.reference
       HAVING SUM(CASE WHEN le.entry_type = 'DEBIT' THEN le.amount_kobo ELSE 0 END)
           <> SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE 0 END)`
    ),
    db.query(
      `SELECT w.id AS wallet_id, w.owner_type, w.owner_id,
              (w.available_balance_kobo + w.pending_balance_kobo + w.reserved_balance_kobo) AS materialized_total,
              COALESCE(SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE -le.amount_kobo END), 0) AS ledger_net
       FROM wallets w
       LEFT JOIN ledger_accounts la ON la.wallet_id = w.id
       LEFT JOIN ledger_entries le ON le.ledger_account_id = la.id
       GROUP BY w.id, w.owner_type, w.owner_id, w.available_balance_kobo, w.pending_balance_kobo, w.reserved_balance_kobo
       HAVING (w.available_balance_kobo + w.pending_balance_kobo + w.reserved_balance_kobo)
           <> COALESCE(SUM(CASE WHEN le.entry_type = 'CREDIT' THEN le.amount_kobo ELSE -le.amount_kobo END), 0)`
    ),
    db.query(
      `SELECT id, reference, tracking_reference, amount_kobo, processing_note, processed_at
       FROM payvessel_webhook_events
       WHERE processing_status = 'UNMATCHED'
       ORDER BY processed_at DESC
       LIMIT 50`
    ),
    db.query(
      `SELECT id, reference, business_id, amount_kobo, status, requested_at
       FROM merchant_withdrawals
       WHERE status IN ('PENDING', 'PROCESSING')
         AND requested_at < NOW() - INTERVAL '10 minutes'
       ORDER BY requested_at ASC
       LIMIT 50`
    ),
    db.queryOne(
      `SELECT COALESCE(SUM(available_balance_kobo + pending_balance_kobo + reserved_balance_kobo), 0) AS total_liability
       FROM wallets
       WHERE owner_type IN ('CUSTOMER', 'BUSINESS')`
    )
  ]);
  const platformTotalLiabilityKobo = toInt(liabilityRes?.total_liability ?? 0);
  const pvConfig = getPayVesselConfig();
  let payvesselBalanceComparison = {
    attempted: false,
    availableKobo: null,
    ledgerKobo: null,
    platformTotalLiabilityKobo,
    varianceKobo: null,
    error: pvConfig.configured ? null : "PayVessel credentials are not configured on the server."
  };
  if (pvConfig.configured || options?.fetchFn) {
    try {
      const bal = await getPayVesselBusinessBalance(options);
      payvesselBalanceComparison = {
        attempted: true,
        availableKobo: bal.availableKobo,
        ledgerKobo: bal.ledgerKobo,
        platformTotalLiabilityKobo,
        varianceKobo: bal.availableKobo - platformTotalLiabilityKobo,
        error: null
      };
    } catch (err) {
      payvesselBalanceComparison = {
        attempted: true,
        availableKobo: null,
        ledgerKobo: null,
        platformTotalLiabilityKobo,
        varianceKobo: null,
        error: err instanceof Error ? err.message : "Unable to query PayVessel wallet balance."
      };
    }
  }
  const unbalancedJournalTransactions = unbalancedRes.rows.map((r) => ({
    transactionId: String(r.transaction_id),
    reference: String(r.reference),
    debitTotalKobo: toInt(r.debit_total),
    creditTotalKobo: toInt(r.credit_total)
  }));
  const walletLedgerDrifts = driftRes.rows.map((r) => {
    const materializedTotalKobo = toInt(r.materialized_total);
    const ledgerNetKobo = toInt(r.ledger_net);
    return {
      walletId: String(r.wallet_id),
      ownerType: String(r.owner_type),
      ownerId: String(r.owner_id),
      materializedTotalKobo,
      ledgerNetKobo,
      driftKobo: materializedTotalKobo - ledgerNetKobo
    };
  });
  const unmatchedFundingEvents = unmatchedRes.rows.map((r) => ({
    id: String(r.id),
    reference: String(r.reference),
    trackingReference: r.tracking_reference ? String(r.tracking_reference) : null,
    amountKobo: toInt(r.amount_kobo),
    processingNote: r.processing_note ? String(r.processing_note) : null,
    processedAt: toIso(r.processed_at)
  }));
  const stuckWithdrawals = stuckWdRes.rows.map((r) => ({
    id: String(r.id),
    reference: String(r.reference),
    businessId: String(r.business_id),
    amountKobo: toInt(r.amount_kobo),
    status: String(r.status),
    requestedAt: toIso(r.requested_at)
  }));
  const healthy = unbalancedJournalTransactions.length === 0 && walletLedgerDrifts.length === 0 && unmatchedFundingEvents.length === 0;
  const report = {
    checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
    healthy,
    unbalancedJournalTransactions,
    walletLedgerDrifts,
    unmatchedFundingEvents,
    stuckWithdrawals,
    payvesselBalanceComparison
  };
  if (options?.persistSnapshot !== false) {
    await db.execute(
      `INSERT INTO payvessel_reconciliation_snapshots (
         id, checked_by, healthy, payvessel_available_kobo, payvessel_ledger_kobo,
         platform_liability_kobo, variance_kobo, summary_json, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        `rec-${crypto29.randomUUID()}`,
        actor.id,
        healthy,
        payvesselBalanceComparison.availableKobo,
        payvesselBalanceComparison.ledgerKobo,
        platformTotalLiabilityKobo,
        payvesselBalanceComparison.varianceKobo,
        JSON.stringify(report),
        report.checkedAt
      ]
    );
  }
  return report;
}
async function adminToggleWalletFreeze(actor, walletId, input, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const updated = await withTransaction(async (tx) => {
    const existing = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE", [walletId]);
    if (!existing) throw new NotFoundError("Wallet not found.");
    const nextStatus = input.frozen ? "FROZEN" : "ACTIVE";
    await tx.execute(
      `UPDATE wallets
       SET status = $1,
           freeze_reason = $2,
           frozen_by = $3,
           frozen_at = $4,
           updated_at = $5
       WHERE id = $6`,
      [
        nextStatus,
        input.frozen ? input.reason : null,
        input.frozen ? actor.id : null,
        input.frozen ? nowIso : null,
        nowIso,
        walletId
      ]
    );
    const row = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1", [walletId]);
    await recordAuditLogSafe(
      {
        actor,
        action: input.frozen ? "WALLET_FROZEN" : "WALLET_UNFROZEN",
        entityType: "WALLET",
        entityId: walletId,
        requestId,
        details: `${input.frozen ? "Froze" : "Unfroze"} wallet ${walletId}: ${input.reason}`
      },
      tx
    );
    return mapWalletRow(row);
  });
  if (updated.ownerType === "CUSTOMER") {
    publishRealtimeEvent(`user:${updated.ownerId}`, "wallet:updated", {
      walletId: updated.id,
      status: updated.status
    });
  } else if (updated.ownerType === "BUSINESS") {
    const biz = await getDb().queryOne(
      "SELECT organisation_id FROM businesses WHERE id = $1 LIMIT 1",
      [updated.ownerId]
    );
    if (biz) {
      publishRealtimeEvent(`org:${biz.organisation_id}`, "merchant_wallet:updated", {
        walletId: updated.id,
        status: updated.status
      });
    }
  }
  await flushRealtimeBroadcasts();
  return updated;
}
async function adminCreateWalletAdjustmentRequest(actor, input, requestId) {
  const amountKobo = Math.round(input.amountNaira * 100);
  if (!Number.isInteger(amountKobo) || amountKobo <= 0) {
    throw new ConflictError("Adjustment amount must be positive.");
  }
  const db = getDb();
  const wallet = await db.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1", [input.walletId]);
  if (!wallet) throw new NotFoundError("Target wallet not found.");
  if (input.direction === "DEBIT" && toInt(wallet.available_balance_kobo) < amountKobo) {
    throw new ConflictError("Target wallet available balance is less than the requested debit adjustment.");
  }
  const id = `wadj-${crypto29.randomUUID()}`;
  const reference = `ADJ-${Date.now().toString(36).toUpperCase()}-${crypto29.randomBytes(2).toString("hex").toUpperCase()}`;
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  await db.execute(
    `INSERT INTO wallet_adjustments (
       id, wallet_id, direction, amount_kobo, reason, reference, status, requested_by, created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, 'PENDING_APPROVAL', $7, $8)`,
    [id, input.walletId, input.direction, amountKobo, input.reason, reference, actor.id, nowIso]
  );
  await recordAuditLogSafe({
    actor,
    action: "WALLET_ADJUSTMENT_REQUESTED",
    entityType: "WALLET_ADJUSTMENT",
    entityId: id,
    requestId,
    details: `Requested dual-approval ${input.direction} adjustment of \u20A6${(amountKobo / 100).toFixed(2)} on wallet ${input.walletId}: ${input.reason}`
  });
  return {
    id,
    walletId: input.walletId,
    ownerType: wallet.owner_type,
    ownerLabel: String(wallet.owner_id),
    direction: input.direction,
    amountKobo,
    reason: input.reason,
    reference,
    status: "PENDING_APPROVAL",
    requestedBy: actor.id,
    requestedByEmail: actor.email,
    approvedBy: null,
    approvedByEmail: null,
    approvalNote: null,
    createdAt: nowIso,
    resolvedAt: null
  };
}
async function adminResolveWalletAdjustmentRequest(actor, adjustmentId, input, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const resolved = await withTransaction(async (tx) => {
    const reqRow = await tx.queryOne("SELECT * FROM wallet_adjustments WHERE id = $1 LIMIT 1 FOR UPDATE", [adjustmentId]);
    if (!reqRow) throw new NotFoundError("Wallet adjustment request not found.");
    if (reqRow.status !== "PENDING_APPROVAL") {
      throw new ConflictError(`Adjustment request has already been ${reqRow.status.toLowerCase()}.`);
    }
    if (reqRow.requested_by === actor.id) {
      throw new ForbiddenError(
        "Dual-approval control: a second administrator must approve or reject this manual adjustment."
      );
    }
    let walletTxId = null;
    const walletRow = await tx.queryOne("SELECT * FROM wallets WHERE id = $1 LIMIT 1 FOR UPDATE", [
      reqRow.wallet_id
    ]);
    if (input.decision === "APPROVE") {
      const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
      const ensured = await ensureWalletWithLedgerAccountsTx(
        tx,
        walletRow.owner_type,
        String(walletRow.owner_id)
      );
      const amt = toInt(reqRow.amount_kobo);
      const lines = reqRow.direction === "CREDIT" ? [
        {
          ledgerAccountId: sysAccounts.ADMIN_ADJUSTMENT_OFFSET,
          entryType: "DEBIT",
          amountKobo: amt,
          bucket: "PLATFORM"
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "CREDIT",
          amountKobo: amt,
          bucket: "AVAILABLE",
          walletId: ensured.wallet.id
        }
      ] : [
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "DEBIT",
          amountKobo: amt,
          bucket: "AVAILABLE",
          walletId: ensured.wallet.id
        },
        {
          ledgerAccountId: sysAccounts.ADMIN_ADJUSTMENT_OFFSET,
          entryType: "CREDIT",
          amountKobo: amt,
          bucket: "PLATFORM"
        }
      ];
      const posting = await postBalancedLedgerTransactionTx(tx, {
        primaryWalletId: ensured.wallet.id,
        transactionType: reqRow.direction === "CREDIT" ? "ADMIN_ADJUSTMENT_CREDIT" : "ADMIN_ADJUSTMENT_DEBIT",
        reference: reqRow.reference,
        amountKobo: amt,
        feeKobo: 0,
        netAmountKobo: amt,
        direction: reqRow.direction,
        allowFrozenCredit: reqRow.direction === "CREDIT",
        narration: `Admin dual-approved ${reqRow.direction.toLowerCase()}: ${reqRow.reason}`,
        metadata: {
          adjustmentId,
          requestedBy: reqRow.requested_by,
          approvedBy: actor.id,
          approvalNote: input.note
        },
        lines
      });
      walletTxId = posting.transaction.id;
    }
    const nextStatus = input.decision === "APPROVE" ? "APPROVED" : "REJECTED";
    await tx.execute(
      `UPDATE wallet_adjustments
       SET status = $1,
           approved_by = $2,
           approval_note = $3,
           wallet_transaction_id = $4,
           resolved_at = $5
       WHERE id = $6`,
      [nextStatus, actor.id, input.note, walletTxId, nowIso, adjustmentId]
    );
    await recordAuditLogSafe(
      {
        actor,
        action: input.decision === "APPROVE" ? "WALLET_ADJUSTMENT_APPROVED" : "WALLET_ADJUSTMENT_REJECTED",
        entityType: "WALLET_ADJUSTMENT",
        entityId: adjustmentId,
        requestId,
        details: `${nextStatus} adjustment ${reqRow.reference}: ${input.note}`
      },
      tx
    );
    return {
      id: reqRow.id,
      walletId: reqRow.wallet_id,
      ownerType: walletRow.owner_type,
      ownerId: String(walletRow.owner_id),
      direction: reqRow.direction,
      amountKobo: toInt(reqRow.amount_kobo),
      reason: reqRow.reason,
      reference: reqRow.reference,
      status: nextStatus,
      requestedBy: reqRow.requested_by,
      approvedBy: actor.id,
      approvalNote: input.note,
      createdAt: toIso(reqRow.created_at),
      resolvedAt: nowIso
    };
  });
  if (resolved.status === "APPROVED" && resolved.ownerType === "CUSTOMER") {
    await createNotificationSafe({
      userId: resolved.ownerId,
      title: "Wallet adjustment applied",
      message: `A verified ${resolved.direction.toLowerCase()} adjustment of \u20A6${(resolved.amountKobo / 100).toFixed(2)} was posted to your wallet.`,
      category: "SYSTEM"
    });
    publishRealtimeEvent(`user:${resolved.ownerId}`, "wallet:updated", {
      walletId: resolved.walletId,
      reason: "admin_adjustment"
    });
    await flushRealtimeBroadcasts();
  }
  return {
    id: resolved.id,
    walletId: resolved.walletId,
    ownerType: resolved.ownerType,
    ownerLabel: resolved.ownerId,
    direction: resolved.direction,
    amountKobo: resolved.amountKobo,
    reason: resolved.reason,
    reference: resolved.reference,
    status: resolved.status,
    requestedBy: resolved.requestedBy,
    requestedByEmail: resolved.requestedBy,
    approvedBy: resolved.approvedBy,
    approvedByEmail: actor.email,
    approvalNote: resolved.approvalNote,
    createdAt: resolved.createdAt,
    resolvedAt: resolved.resolvedAt
  };
}
async function adminResolveUnmatchedWebhookEvent(actor, webhookEventRowId, input, requestId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const result = await withTransaction(async (tx) => {
    const wh = await tx.queryOne("SELECT * FROM payvessel_webhook_events WHERE id = $1 LIMIT 1 FOR UPDATE", [webhookEventRowId]);
    if (!wh) throw new NotFoundError("Webhook event not found.");
    if (wh.processing_status !== "UNMATCHED") {
      throw new ConflictError("Only UNMATCHED PayVessel webhook events can be resolved here.");
    }
    if (!toBool(wh.verified)) {
      throw new ConflictError("Cannot credit funds from an unverified PayVessel webhook event.");
    }
    const userRow = await tx.queryOne("SELECT id FROM users WHERE id = $1 LIMIT 1", [
      input.targetUserId
    ]);
    if (!userRow) throw new NotFoundError("Target customer account not found.");
    const sysAccounts = await ensureSystemLedgerAccountsTx(tx);
    const ensured = await ensureWalletWithLedgerAccountsTx(tx, "CUSTOMER", input.targetUserId);
    const creditKobo = toInt(wh.settlement_amount_kobo) > 0 ? toInt(wh.settlement_amount_kobo) : toInt(wh.amount_kobo);
    await postBalancedLedgerTransactionTx(tx, {
      primaryWalletId: ensured.wallet.id,
      transactionType: "FUNDING_CREDIT",
      reference: `FND-RES-${wh.reference}`,
      externalReference: wh.reference,
      amountKobo: creditKobo,
      feeKobo: toInt(wh.fee_kobo),
      netAmountKobo: creditKobo,
      direction: "CREDIT",
      narration: `Admin-matched PayVessel transfer (${wh.reference}): ${input.note}`,
      metadata: {
        resolvedFromWebhookId: wh.id,
        resolvedBy: actor.id,
        note: input.note
      },
      lines: [
        {
          ledgerAccountId: sysAccounts.PAYVESSEL_COLLECTION_CLEARING,
          entryType: "DEBIT",
          amountKobo: creditKobo,
          bucket: "PLATFORM"
        },
        {
          ledgerAccountId: ensured.ledgerAccounts.availableId,
          entryType: "CREDIT",
          amountKobo: creditKobo,
          bucket: "AVAILABLE",
          walletId: ensured.wallet.id
        }
      ]
    });
    await tx.execute(
      `UPDATE payvessel_webhook_events
       SET processing_status = 'RESOLVED',
           processing_note = $1,
           resolved_by = $2,
           resolved_at = $3
       WHERE id = $4`,
      [input.note, actor.id, nowIso, wh.id]
    );
    await recordAuditLogSafe(
      {
        actor,
        action: "UNMATCHED_PAYVESSEL_WEBHOOK_RESOLVED",
        entityType: "PAYVESSEL_WEBHOOK",
        entityId: wh.id,
        requestId,
        details: `Matched PayVessel transfer ${wh.reference} (\u20A6${(creditKobo / 100).toFixed(2)}) to user ${input.targetUserId}`
      },
      tx
    );
    return { walletId: ensured.wallet.id, amountKobo: creditKobo };
  });
  publishRealtimeEvent(`user:${input.targetUserId}`, "wallet:updated", {
    walletId: result.walletId,
    reason: "unmatched_transfer_resolved"
  });
  await flushRealtimeBroadcasts();
  return result;
}

// src/server/routes/adminRoutes.ts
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
    const input = walletOrderRefundSchema.parse(req.body);
    const amountKobo = input.amountNaira !== void 0 ? Math.round(input.amountNaira * 100) : void 0;
    const result = await refundOrderPayment(
      req.authUser,
      String(req.params.id),
      input.reason,
      req.requestId,
      { amountKobo, refundDestination: input.refundDestination }
    );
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
adminRouter.get(
  "/guides",
  asyncHandler(async (_req, res) => {
    const articles = await listEditorialArticles({ includeDrafts: true, limit: 200 });
    res.json({ articles });
  })
);
adminRouter.post(
  "/guides",
  asyncHandler(async (req, res) => {
    const input = upsertEditorialArticleSchema.parse(req.body);
    const article = await upsertEditorialArticle(req.authUser, input, void 0, req.requestId);
    res.status(201).json({ article });
  })
);
adminRouter.put(
  "/guides/:id",
  asyncHandler(async (req, res) => {
    const input = upsertEditorialArticleSchema.parse(req.body);
    const article = await upsertEditorialArticle(
      req.authUser,
      input,
      String(req.params.id),
      req.requestId
    );
    res.json({ article });
  })
);
adminRouter.patch(
  "/guides/:id/status",
  asyncHandler(async (req, res) => {
    const { status } = z5.object({ status: z5.enum(["DRAFT", "PUBLISHED"]) }).parse(req.body);
    const article = await updateEditorialArticleStatus(
      req.authUser,
      String(req.params.id),
      status,
      req.requestId
    );
    res.json({ article });
  })
);
adminRouter.get(
  "/wallets/overview",
  asyncHandler(async (req, res) => {
    const includeLiveBalance = req.query.liveBalance === "true";
    const overview = await getAdminWalletFinancialOverview({
      includeLiveBalance,
      requestId: req.requestId
    });
    res.json(overview);
  })
);
adminRouter.post(
  "/wallets/:id/freeze",
  asyncHandler(async (req, res) => {
    const input = adminWalletFreezeSchema.parse(req.body);
    const wallet = await adminToggleWalletFreeze(
      req.authUser,
      String(req.params.id),
      input,
      req.requestId
    );
    res.json({ wallet });
  })
);
adminRouter.post(
  "/wallets/adjustments",
  asyncHandler(async (req, res) => {
    const input = adminCreateWalletAdjustmentSchema.parse(req.body);
    const adjustment = await adminCreateWalletAdjustmentRequest(
      req.authUser,
      input,
      req.requestId
    );
    res.status(201).json({ adjustment });
  })
);
adminRouter.post(
  "/wallets/adjustments/:id/resolve",
  asyncHandler(async (req, res) => {
    const input = adminResolveWalletAdjustmentSchema.parse(req.body);
    const adjustment = await adminResolveWalletAdjustmentRequest(
      req.authUser,
      String(req.params.id),
      input,
      req.requestId
    );
    res.json({ adjustment });
  })
);
adminRouter.post(
  "/wallets/reconcile",
  asyncHandler(async (req, res) => {
    const report = await runWalletAndPayVesselReconciliation(req.authUser, {
      requestId: req.requestId
    });
    res.json(report);
  })
);
adminRouter.post(
  "/payvessel/webhooks/:id/resolve",
  asyncHandler(async (req, res) => {
    const input = adminResolveUnmatchedWebhookSchema.parse(req.body);
    const result = await adminResolveUnmatchedWebhookEvent(
      req.authUser,
      String(req.params.id),
      input,
      req.requestId
    );
    res.json(result);
  })
);
adminRouter.post(
  "/withdrawals/:id/refresh",
  asyncHandler(async (req, res) => {
    const withdrawal = await refreshMerchantWithdrawalStatus(
      req.authUser,
      String(req.params.id),
      void 0,
      { requestId: req.requestId }
    );
    res.json({ withdrawal });
  })
);

// src/server/routes/seoRoutes.ts
import { Router as Router8 } from "express";

// src/shared/seo.ts
var NITOSI_DEFAULT_CANONICAL_ORIGIN = "https://nitosi.ng";
var NITOSI_SUPPORT_EMAIL = "support@nitosi.ng";
var NITOSI_SUPPORT_PHONE = "+234 800 648 6740";
var NITOSI_HUB_ADDRESS = "Oke-Fia Operations Hub, Osogbo, Osun State, Nigeria";
var NITOSI_DEFAULT_OG_IMAGE = "/images/hero_osogbo_market.jpg";
var NITOSI_LOGO_PATH = "/pwa-512x512.png";
var OSOGBO_AREA_PAGES = [
  {
    slug: "oke-fia",
    areaName: "Oke-Fia",
    title: "Verified Pharmacies & Food Delivery in Oke-Fia, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Find verified pharmacies, local kitchens, and household essentials around Oke-Fia, Osogbo. Check real-time pharmacy stock or order meals for fast delivery or pickup.",
    headline: "Oke-Fia verified pharmacies, kitchens & local delivery",
    subtitle: "Serving households, clinics, and offices around Oke-Fia Roundabout, Gbongan Road, and the Government House corridor.",
    corridorSummary: "Oke-Fia sits at one of Osogbo\u2019s busiest civic and healthcare intersections. Customers around Oke-Fia Roundabout and Gbongan Road rely on verified neighborhood dispensaries and local heritage kitchens with short courier handoff windows.",
    landmarks: ["Oke-Fia Roundabout", "Gbongan Road Axis", "Government House Corridor"],
    deliveryNotes: "Typical rider dispatch within Oke-Fia takes 18\u201330 minutes depending on kitchen prep time or pharmacist verification.",
    faqs: [
      {
        question: "Can I order both food and pharmacy essentials around Oke-Fia on N\xEDt\xF2s\xED?",
        answer: "Yes. Verified restaurants and eligible over-the-counter pharmacy products in Oke-Fia can be ordered directly, while prescription or pharmacist-reviewed items begin with a quick stock confirmation enquiry."
      },
      {
        question: "Can I pick up my pharmacy items in person near Oke-Fia Roundabout?",
        answer: "Yes. Choose Collection at checkout or when sending an availability enquiry so the dispensary confirms readiness at the counter before you travel."
      }
    ]
  },
  {
    slug: "olaiya",
    areaName: "Olaiya",
    title: "Pharmacies & Local Delivery in Olaiya, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Discover PCN-verified pharmacies and local merchants near Olaiya Junction, Osogbo. Verify medicine stock online and arrange collection or neighbourhood delivery.",
    headline: "Olaiya verified pharmacies & local commerce",
    subtitle: "Covering Olaiya Flyover, Station Road, and adjoining commercial lanes across central Osogbo.",
    corridorSummary: "Olaiya Junction connects Osogbo\u2019s historic commercial arteries along Station Road and Alekuwodo. N\xEDt\xF2s\xED links residents and commuters to verified community pharmacies and trusted retailers with transparent opening hours.",
    landmarks: ["Olaiya Flyover", "Station Road", "Olaiya Commercial Junction"],
    deliveryNotes: "Central Olaiya orders benefit from high rider availability and collection options along Station Road.",
    faqs: [
      {
        question: "How do N\xEDt\xF2s\xED pharmacy enquiries work near Olaiya?",
        answer: "Select any verified Olaiya pharmacy on N\xEDt\xF2s\xED, submit the formulation or strength you need, and receive a confirmation note with collection timing or eligible delivery options."
      },
      {
        question: "Are pharmacy business hours checked for Olaiya branches?",
        answer: "Verified pharmacies maintain published daily opening windows so you can see whether the dispensary counter is currently open before ordering."
      }
    ]
  },
  {
    slug: "oja-oba",
    areaName: "Oja Oba",
    title: "Local Markets, Pharmacies & Food Delivery in Oja Oba, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Browse verified Osogbo stores, botanicals, and local essentials around Oja Oba and Ataoja Palace Road on N\xEDt\xF2s\xED.",
    headline: "Oja Oba local merchants & verified delivery",
    subtitle: "Connecting historic central Osogbo around Ataoja Palace Road and Union Bank Annex with modern order tracking.",
    corridorSummary: "Oja Oba represents the heart of Osogbo\u2019s heritage trade. N\xEDt\xF2s\xED helps verified neighbourhood merchants and nearby pharmacies serve customers across the town without confusing phone-only directions.",
    landmarks: ["Ataoja Palace Road", "Oja Oba Market Square", "Central Osogbo"],
    deliveryNotes: "Clear gate and street landmarks help dispatch riders locate residential compounds and shops smoothly around Oja Oba.",
    faqs: [
      {
        question: "What types of merchants operate around Oja Oba on N\xEDt\xF2s\xED?",
        answer: "Verified local retail businesses, nearby pharmacies, and central Osogbo kitchens operate across the Oja Oba corridor with clear addresses and opening hours."
      }
    ]
  },
  {
    slug: "alekuwodo",
    areaName: "Alekuwodo",
    title: "Food & Pharmacy Delivery in Alekuwodo, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Order fresh meals and verify healthcare stock for delivery to Alekuwodo, Osogbo via N\xEDt\xF2s\xED with live rider tracking.",
    headline: "Alekuwodo food & pharmacy delivery corridor",
    subtitle: "Connecting Alekuwodo streets with verified Osogbo kitchens, pharmacies, and real-time rider tracking.",
    corridorSummary: "Alekuwodo is a dense residential and retail corridor linking Olaiya toward Osogbo\u2019s western neighborhoods. Customers use N\xEDt\xF2s\xED to order meals, daily OTC care, and verify medicine availability before heading out.",
    landmarks: ["Alekuwodo Road", "Odi-Olowo Link", "Central Commercial Spine"],
    deliveryNotes: "Dispatch partners covering Alekuwodo and Olaiya provide live courier route updates directly inside your N\xEDt\xF2s\xED account.",
    faqs: [
      {
        question: "Can riders deliver directly to residential streets in Alekuwodo?",
        answer: "Yes. Add your street name and nearest junction or gate landmark during checkout so your assigned rider can navigate accurately."
      }
    ]
  },
  {
    slug: "dada-estate",
    areaName: "Dada Estate",
    title: "Pharmacy & Restaurant Delivery in Dada Estate, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Browse verified pharmacies and restaurant delivery serving Dada Estate, Osogbo with Paystack, Flutterwave, and live order tracking.",
    headline: "Dada Estate neighbourhood delivery & pharmacy access",
    subtitle: "Serving residential estates, clinics, and schools along the Dada Estate corridor in Osogbo.",
    corridorSummary: "Dada Estate households depend on reliable evening meal delivery and weekend pharmacy confirmation without having to drive across town unnecessarily. N\xEDt\xF2s\xED coordinates verified Osogbo merchants directly to Dada Estate addresses.",
    landmarks: ["Dada Estate Junction", "Estate Residential Lanes", "Osogbo West Corridor"],
    deliveryNotes: "Orders placed to Dada Estate include estate gate instructions and live rider tracking once dispatched.",
    faqs: [
      {
        question: "Are pharmacy orders available for delivery to Dada Estate?",
        answer: "Eligible OTC wellness items can be ordered for delivery, while prescription medicines require valid prescription confirmation by a licensed Osogbo pharmacy before dispatch."
      }
    ]
  },
  {
    slug: "ring-road-lameco",
    areaName: "Ring Road / Lameco",
    title: "Restaurants, Suya & Local Delivery in Ring Road / Lameco, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Order grilled suya, Ofada rice, fresh local meals, and pharmacy essentials around Ring Road & Lameco Roundabout, Osogbo.",
    headline: "Ring Road & Lameco kitchens and local dispatch",
    subtitle: "Serving the Lameco Roundabout and Ring Road commercial axis with verified kitchens, pharmacies, and rider delivery.",
    corridorSummary: "Ring Road and Lameco Roundabout form one of Osogbo\u2019s fastest-growing evening dining and residential belts. Verified grill kitchens and neighbourhood dispensaries serve customers across the ring corridor and surrounding estates.",
    landmarks: ["Lameco Roundabout", "Osogbo Ring Road", "Lameco Commercial Plaza"],
    deliveryNotes: "Meals ordered from verified Lameco kitchens include real kitchen prep estimates and live dispatch confirmation.",
    faqs: [
      {
        question: "Can I order grilled suya and Ofada rice around Lameco Roundabout?",
        answer: "Yes. Verified restaurants along the Lameco and Ring Road corridor list full menus, prep times, and prices in Naira for delivery or pickup."
      }
    ]
  },
  {
    slug: "osunjela",
    areaName: "Osunjela",
    title: "Local Food & Pharmacy Delivery to Osunjela, Osogbo | N\xEDt\xF2s\xED",
    metaDescription: "Connect with verified Osogbo pharmacies and restaurants delivering toward Osunjela and nearby Osogbo corridors on N\xEDt\xF2s\xED.",
    headline: "Osunjela delivery coverage from verified Osogbo merchants",
    subtitle: "Extending verified food ordering, pharmacy stock checks, and dispatch coordination to households along the Osunjela axis.",
    corridorSummary: "Residents and students living toward Osunjela often face inconsistent stock information or long travel times into central Osogbo. N\xEDt\xF2s\xED lets you confirm stock availability and pay securely online before dispatch.",
    landmarks: ["Osunjela Axis", "Ilesa-Osogbo Approach", "Outer Osogbo Delivery Zone"],
    deliveryNotes: "Providing a clear landmark and active phone number helps riders complete Osunjela drop-offs reliably.",
    faqs: [
      {
        question: "How does N\xEDt\xF2s\xED confirm pharmacy availability before I travel from Osunjela?",
        answer: "Submit a pharmacy availability enquiry with the medicine name and strength. Once the pharmacist responds with availability, you can choose delivery or collection."
      }
    ]
  }
];
var PUBLIC_STATIC_PAGE_SEO = {
  "/": {
    path: "/",
    title: "N\xEDt\xF2s\xED - Verified Pharmacies, Food & Local Delivery in Osogbo",
    description: "Discover verified pharmacies, fresh local kitchens, and neighbourhood merchants across Osogbo. Confirm medicine availability safely, order meals online, and track riders live.",
    h1: "Find what you need in Osogbo, verified and delivered.",
    eyebrow: "Osogbo Local Discovery & Dispatch"
  },
  "/pharmacies": {
    path: "/pharmacies",
    title: "Verified Pharmacies in Osogbo - Stock Checks & Eligible Delivery | N\xEDt\xF2s\xED",
    description: "Browse PCN-checked pharmacies across Oke-Fia, Olaiya, and wider Osogbo. Confirm medicine availability with licensed pharmacists and order eligible wellness essentials.",
    h1: "Verified pharmacies across Osogbo",
    eyebrow: "Healthcare & Pharmacy Directory"
  },
  "/restaurants": {
    path: "/restaurants",
    title: "Osogbo Restaurants & Local Kitchens - Order Online | N\xEDt\xF2s\xED",
    description: "Order fresh Jollof, pounded yam, suya, Ofada rice, and local drinks from verified Osogbo kitchens with transparent pricing and live rider tracking.",
    h1: "Curated kitchens and local food in Osogbo",
    eyebrow: "Restaurants & Fresh Kitchens"
  },
  "/businesses": {
    path: "/businesses",
    title: "Verified Local Businesses in Osogbo | N\xEDt\xF2s\xED",
    description: "Explore verified pharmacies, restaurants, and neighbourhood shops operating in Osogbo, Osun State on N\xEDt\xF2s\xED.",
    h1: "Verified neighbourhood businesses in Osogbo",
    eyebrow: "Osogbo Merchant Directory"
  },
  "/osogbo/food-delivery": {
    path: "/osogbo/food-delivery",
    title: "Food Delivery in Osogbo - Order Meals Online from Local Kitchens | N\xEDt\xF2s\xED",
    description: "Order hot local meals, swallows, grilled suya, and drinks across Oke-Fia, Olaiya, Dada Estate, Alekuwodo, and Lameco in Osogbo with Paystack and Flutterwave.",
    h1: "Food delivery across Osogbo neighbourhoods",
    eyebrow: "Osogbo Food Delivery"
  },
  "/osogbo/pharmacy-delivery": {
    path: "/osogbo/pharmacy-delivery",
    title: "Pharmacy Availability & Delivery in Osogbo - Verified Dispensaries | N\xEDt\xF2s\xED",
    description: "Check stock with verified Osogbo pharmacies, order eligible over-the-counter essentials, and coordinate safe prescription collection or local delivery on N\xEDt\xF2s\xED.",
    h1: "Verified pharmacy access & stock checks in Osogbo",
    eyebrow: "Osogbo Pharmacy Network"
  },
  "/guides": {
    path: "/guides",
    title: "Osogbo Delivery, Pharmacy & Customer Guides | N\xEDt\xF2s\xED Journal",
    description: "Practical guides on ordering food online in Osogbo, verifying pharmacy stock safely, tracking riders, USSD ordering, and local neighbourhood delivery zones.",
    h1: "N\xEDt\xF2s\xED Osogbo guides & neighbourhood journal",
    eyebrow: "Editorial Guides"
  },
  "/about": {
    path: "/about",
    title: "About N\xEDt\xF2s\xED - Neighbourhood Commerce & Pharmacy Verification in Osogbo",
    description: "Learn how N\xEDt\xF2s\xED connects households in Osogbo, Osun State with verified community pharmacies, local kitchens, and structured rider dispatch.",
    h1: "About N\xEDt\xF2s\xED",
    eyebrow: "Our Mission in Osogbo"
  },
  "/contact": {
    path: "/contact",
    title: "Contact N\xEDt\xF2s\xED Osogbo - Customer Support & Merchant Onboarding",
    description: "Reach N\xEDt\xF2s\xED customer support, dispatch operations at our Oke-Fia hub in Osogbo, or register your verified pharmacy or restaurant.",
    h1: "Contact N\xEDt\xF2s\xED Osogbo",
    eyebrow: "Support & Operations Hub"
  },
  "/help": {
    path: "/help",
    title: "Help & Ordering Guide - Delivery, Pharmacy Enquiries & USSD | N\xEDt\xF2s\xED",
    description: "Step-by-step guidance on placing food orders, submitting pharmacy stock enquiries, paying via Paystack, Flutterwave, or USSD, and tracking Osogbo riders.",
    h1: "How ordering & pharmacy checks work on N\xEDt\xF2s\xED",
    eyebrow: "Customer Help Centre"
  },
  "/privacy": {
    path: "/privacy",
    title: "Privacy & Health Data Safeguards | N\xEDt\xF2s\xED",
    description: "Read how N\xEDt\xF2s\xED protects customer accounts, delivery addresses, and pharmacy enquiry privacy in Osogbo.",
    h1: "Privacy & health enquiry safeguards",
    eyebrow: "Legal & Trust"
  },
  "/terms": {
    path: "/terms",
    title: "Terms of Service & Pharmacy Safety Rules | N\xEDt\xF2s\xED",
    description: "Review N\xEDt\xF2s\xED terms of service, merchant verification standards, prescription handling rules, and controlled-substance exclusions.",
    h1: "Terms of service & safety policy",
    eyebrow: "Legal & Compliance"
  }
};
function normalizeCanonicalOrigin(origin) {
  const cleaned = (origin || "").trim().replace(/\/+$/, "");
  if (!cleaned) return NITOSI_DEFAULT_CANONICAL_ORIGIN;
  return cleaned;
}
function buildCanonicalUrl(origin, path4) {
  const base = normalizeCanonicalOrigin(origin);
  const cleanPath = path4.startsWith("/") ? path4 : `/${path4}`;
  if (cleanPath === "/") return `${base}/`;
  return `${base}${cleanPath.replace(/\/+$/, "")}`;
}
function isNoindexPath(pathname) {
  const clean = pathname.split("?")[0].toLowerCase();
  if (clean === "/search") return true;
  return clean.startsWith("/login") || clean.startsWith("/register") || clean.startsWith("/merchant-verify") || clean.startsWith("/account") || clean.startsWith("/wallet") || clean.startsWith("/track") || clean.startsWith("/merchant") || clean.startsWith("/admin") || clean.startsWith("/dispatch") || clean.startsWith("/architecture") || clean.startsWith("/api");
}
function findOsogboAreaBySlug(areaSlug) {
  const target = areaSlug.trim().toLowerCase();
  return OSOGBO_AREA_PAGES.find((area) => area.slug === target) ?? null;
}
function buildOrganizationSchema(origin) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${canonicalOrigin}/#organization`,
    name: "N\xEDt\xF2s\xED",
    alternateName: "Nitosi Osogbo",
    url: `${canonicalOrigin}/`,
    logo: {
      "@type": "ImageObject",
      url: `${canonicalOrigin}${NITOSI_LOGO_PATH}`,
      width: 512,
      height: 512
    },
    description: "Local commerce, verified pharmacy availability discovery, and food delivery coordination across Osogbo, Osun State, Nigeria.",
    areaServed: {
      "@type": "City",
      name: "Osogbo",
      containedInPlace: {
        "@type": "State",
        name: "Osun State",
        containedInPlace: {
          "@type": "Country",
          name: "Nigeria"
        }
      }
    },
    address: {
      "@type": "PostalAddress",
      streetAddress: "Oke-Fia Operations Hub",
      addressLocality: "Osogbo",
      addressRegion: "Osun State",
      addressCountry: "NG"
    },
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: NITOSI_SUPPORT_EMAIL,
        telephone: NITOSI_SUPPORT_PHONE,
        areaServed: "NG",
        availableLanguage: ["English", "Yoruba"]
      }
    ]
  };
}
function buildWebsiteSchema(origin) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${canonicalOrigin}/#website`,
    name: "N\xEDt\xF2s\xED",
    url: `${canonicalOrigin}/`,
    publisher: {
      "@id": `${canonicalOrigin}/#organization`
    },
    inLanguage: "en-NG",
    potentialAction: {
      "@type": "SearchAction",
      target: `${canonicalOrigin}/search?q={search_term_string}`,
      "query-input": "required name=search_term_string"
    }
  };
}
function buildBreadcrumbSchema(origin, items) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: buildCanonicalUrl(canonicalOrigin, item.path)
    }))
  };
}
function buildFaqSchema(faqs) {
  if (!faqs || faqs.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.answer
      }
    }))
  };
}
function buildCollectionPageSchema(origin, opts) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  const url = buildCanonicalUrl(canonicalOrigin, opts.path);
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${url}#webpage`,
    url,
    name: opts.name,
    description: opts.description,
    isPartOf: { "@id": `${canonicalOrigin}/#website` },
    mainEntity: opts.businesses ? {
      "@type": "ItemList",
      numberOfItems: opts.businesses.length,
      itemListElement: opts.businesses.slice(0, 20).map((b, idx) => ({
        "@type": "ListItem",
        position: idx + 1,
        name: b.name,
        url: buildCanonicalUrl(canonicalOrigin, `/business/${encodeURIComponent(b.slug)}`)
      }))
    } : void 0
  };
}
var SCHEMA_DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday"
];
function buildBusinessDetailSchemas(origin, opts) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  const { business, menuItems = [], pharmacyProducts = [] } = opts;
  const businessPath = `/business/${encodeURIComponent(business.slug)}`;
  const businessUrl = buildCanonicalUrl(canonicalOrigin, businessPath);
  const schemaType = business.type === "PHARMACY" ? "Pharmacy" : business.type === "RESTAURANT" ? "Restaurant" : "LocalBusiness";
  const openingHoursSpecification = business.hoursVerified && business.hours.length > 0 ? business.hours.filter((h) => !h.isClosed).map((h) => ({
    "@type": "OpeningHoursSpecification",
    dayOfWeek: `https://schema.org/${SCHEMA_DAY_NAMES[h.dayOfWeek] || "Monday"}`,
    opens: h.openTime,
    closes: h.closeTime
  })) : void 0;
  const businessNode = {
    "@context": "https://schema.org",
    "@type": schemaType,
    "@id": `${businessUrl}#business`,
    name: business.name,
    url: businessUrl,
    description: business.description || business.tagline,
    image: business.heroImageUrl.startsWith("http") ? business.heroImageUrl : `${canonicalOrigin}${business.heroImageUrl}`,
    telephone: business.phone || void 0,
    email: business.email || void 0,
    address: {
      "@type": "PostalAddress",
      streetAddress: business.address,
      addressLocality: business.area ? `${business.area}, Osogbo` : "Osogbo",
      addressRegion: "Osun State",
      addressCountry: "NG"
    },
    geo: Number.isFinite(business.latitude) && Number.isFinite(business.longitude) ? {
      "@type": "GeoCoordinates",
      latitude: business.latitude,
      longitude: business.longitude
    } : void 0,
    openingHoursSpecification,
    areaServed: {
      "@type": "City",
      name: "Osogbo"
    },
    parentOrganization: {
      "@id": `${canonicalOrigin}/#organization`
    }
  };
  if (business.type === "RESTAURANT" && menuItems.length > 0) {
    businessNode.servesCuisine = "Nigerian";
    businessNode.hasMenu = {
      "@type": "Menu",
      name: `${business.name} Menu`,
      hasMenuItem: menuItems.slice(0, 15).map((item) => ({
        "@type": "MenuItem",
        name: item.name,
        description: item.description,
        offers: {
          "@type": "Offer",
          priceCurrency: "NGN",
          price: (item.priceKobo / 100).toFixed(2),
          availability: item.isAvailable ? "https://schema.org/InStock" : "https://schema.org/OutOfStock"
        }
      }))
    };
  }
  if (business.type === "PHARMACY" && pharmacyProducts.length > 0) {
    const eligibleProducts = pharmacyProducts.filter(
      (p) => p.listingStatus === "ACTIVE" && p.regulatoryClassification !== "PROHIBITED_CONTROLLED" && p.regulatoryClassification !== "NOT_APPROVED"
    );
    if (eligibleProducts.length > 0) {
      businessNode.makesOffer = eligibleProducts.slice(0, 15).map((prod) => ({
        "@type": "Offer",
        itemOffered: {
          "@type": "Product",
          name: `${prod.name} (${prod.strengthOrPack})`,
          description: prod.description || `${prod.category} available at ${business.name}, ${business.area}, Osogbo.`,
          category: prod.category
        },
        priceCurrency: "NGN",
        price: prod.indicativePriceKobo !== null && prod.indicativePriceKobo > 0 ? (prod.indicativePriceKobo / 100).toFixed(2) : void 0,
        availability: prod.availabilityConfidence === "PROVIDER_CONFIRMED" && prod.stockQuantity > 0 ? "https://schema.org/InStock" : "https://schema.org/LimitedAvailability"
      }));
    }
  }
  const categoryTrail = business.type === "PHARMACY" ? { name: "Pharmacies", path: "/pharmacies" } : business.type === "RESTAURANT" ? { name: "Restaurants", path: "/restaurants" } : { name: "Local Businesses", path: "/businesses" };
  return [
    buildOrganizationSchema(canonicalOrigin),
    businessNode,
    buildBreadcrumbSchema(canonicalOrigin, [
      { name: "Home", path: "/" },
      categoryTrail,
      { name: business.name, path: businessPath }
    ])
  ];
}
function buildArticleSchemas(origin, article) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  const articlePath = `/guides/${encodeURIComponent(article.slug)}`;
  const articleUrl = buildCanonicalUrl(canonicalOrigin, articlePath);
  const imageUrl = article.featuredImageUrl.startsWith("http") ? article.featuredImageUrl : `${canonicalOrigin}${article.featuredImageUrl}`;
  const schemas = [
    buildOrganizationSchema(canonicalOrigin),
    {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      "@id": `${articleUrl}#article`,
      mainEntityOfPage: {
        "@type": "WebPage",
        "@id": articleUrl
      },
      headline: article.title,
      description: article.metaDescription,
      image: [imageUrl],
      articleSection: article.category,
      keywords: article.keywords.join(", "),
      datePublished: article.publishedAt || article.createdAt,
      dateModified: article.updatedAt,
      inLanguage: "en-NG",
      author: {
        "@type": "Person",
        name: article.authorName,
        jobTitle: article.authorRole
      },
      publisher: {
        "@id": `${canonicalOrigin}/#organization`
      }
    },
    buildBreadcrumbSchema(canonicalOrigin, [
      { name: "Home", path: "/" },
      { name: "Guides", path: "/guides" },
      { name: article.title, path: articlePath }
    ])
  ];
  const faqSchema = buildFaqSchema(article.faqs);
  if (faqSchema) {
    schemas.push(faqSchema);
  }
  return schemas;
}

// src/server/routes/seoRoutes.ts
init_env();
init_errorHandler();
init_searchService();

// src/server/services/seoHtmlService.ts
import fs from "node:fs";
import path2 from "node:path";
import { fileURLToPath } from "node:url";
init_env();
init_searchService();
function escapeHtml2(input) {
  return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function serializeJsonLd(schemaObj) {
  return JSON.stringify(schemaObj).replace(/</g, "\\u003c");
}
var cachedTemplateHtml = null;
function loadHtmlTemplate() {
  if (process.env.NODE_ENV === "production" && cachedTemplateHtml) {
    return cachedTemplateHtml;
  }
  const currentDir = path2.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path2.resolve(currentDir, "_index.html"),
    path2.resolve(process.cwd(), "api", "_index.html"),
    path2.resolve(process.cwd(), "dist", "index.html"),
    path2.resolve(process.cwd(), "index.html")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const content = fs.readFileSync(candidate, "utf8");
      if (process.env.NODE_ENV === "production") {
        cachedTemplateHtml = content;
      }
      return content;
    }
  }
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>N\xEDt\xF2s\xED</title>
    <meta name="description" content="Find what you need in Osogbo on N\xEDt\xF2s\xED." />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;
}
function getRequestCanonicalOrigin(req) {
  const host = req.get("host");
  const fallback = host ? `${req.protocol}://${host}` : void 0;
  return getCanonicalSiteUrl(fallback);
}
function renderBusinessSummaryListHtml(businesses) {
  if (businesses.length === 0) {
    return "<p>No verified merchants matched right now. Explore all Osogbo categories on N\xEDt\xF2s\xED.</p>";
  }
  return `<ul>${businesses.slice(0, 12).map(
    (b) => `<li><a href="/business/${encodeURIComponent(b.slug)}">${escapeHtml2(b.name)}</a> - ${escapeHtml2(b.categoryLabel)} in ${escapeHtml2(b.area)}, Osogbo (${escapeHtml2(b.address)})</li>`
  ).join("")}</ul>`;
}
function renderFooterLinksHtml() {
  return `<nav aria-label="Primary sections">
    <a href="/">Home</a> \xB7
    <a href="/pharmacies">Pharmacies</a> \xB7
    <a href="/restaurants">Restaurants</a> \xB7
    <a href="/osogbo/food-delivery">Osogbo Food Delivery</a> \xB7
    <a href="/osogbo/pharmacy-delivery">Osogbo Pharmacy Delivery</a> \xB7
    <a href="/guides">Guides</a> \xB7
    <a href="/about">About</a> \xB7
    <a href="/contact">Contact</a> \xB7
    <a href="/help">Help</a>
  </nav>`;
}
async function resolveSeoPagePayload(pathname, canonicalOrigin) {
  const cleanPath = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");
  if (isNoindexPath(cleanPath)) {
    const titleMap = [
      ["/search", "Search Verified Pharmacies & Restaurants in Osogbo | N\xEDt\xF2s\xED", "Search verified Osogbo pharmacies, healthcare products, restaurants, and local stores on N\xEDt\xF2s\xED."],
      ["/login", "Sign In to N\xEDt\xF2s\xED", "Sign in to track orders, pharmacy stock enquiries, or manage your Osogbo merchant workspace."],
      ["/register", "Create a Customer Account | N\xEDt\xF2s\xED", "Create your N\xEDt\xF2s\xED customer account for Osogbo food delivery and pharmacy stock enquiries."],
      ["/register-merchant", "List Your Osogbo Business | N\xEDt\xF2s\xED", "Register your Osogbo pharmacy, restaurant, or local business for N\xEDt\xF2s\xED verification."],
      ["/merchant-verify", "Merchant Verification Submission | N\xEDt\xF2s\xED", "Submit physical business photos and PCN credentials for Osogbo verification."],
      ["/merchant/verify", "Merchant Verification Submission | N\xEDt\xF2s\xED", "Submit physical business photos and PCN credentials for Osogbo verification."],
      ["/account", "My Account & Order History | N\xEDt\xF2s\xED", "Manage your N\xEDt\xF2s\xED orders, live rider tracking, and pharmacy enquiries."],
      ["/wallet", "N\xEDt\xF2s\xED Wallet & Bank Transfers | N\xEDt\xF2s\xED", "Manage prepaid N\xEDt\xF2s\xED Wallet balances, PayVessel virtual accounts, and order payments."],
      ["/track", "Live Order & Rider Tracking | N\xEDt\xF2s\xED", "Follow your assigned N\xEDt\xF2s\xED dispatch rider live on an interactive Osogbo map."],
      ["/merchant", "Merchant Operations Portal | N\xEDt\xF2s\xED", "Manage incoming Osogbo orders, menu items, and pharmacy stock confirmations."],
      ["/admin", "N\xEDt\xF2s\xED Operations Console", "Internal moderation, verification, and dispatch oversight."],
      ["/dispatch", "N\xEDt\xF2s\xED Dispatch Console", "Live Osogbo rider dispatch management."],
      ["/architecture", "System Architecture | N\xEDt\xF2s\xED", "N\xEDt\xF2s\xED platform engineering architecture overview."]
    ];
    const matched = titleMap.find(([prefix]) => cleanPath === prefix || cleanPath.startsWith(`${prefix}/`));
    return {
      statusCode: 200,
      title: matched?.[1] ?? "N\xEDt\xF2s\xED",
      description: matched?.[2] ?? "Osogbo verified pharmacies, restaurants, and local delivery.",
      canonicalPath: cleanPath,
      noindex: true,
      ogType: "website",
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [],
      ssrHeadline: matched?.[1] ?? "N\xEDt\xF2s\xED",
      ssrBodyHtml: `<main><p>${escapeHtml2(matched?.[2] ?? "")}</p>${renderFooterLinksHtml()}</main>`
    };
  }
  if (cleanPath === "/") {
    const meta = PUBLIC_STATIC_PAGE_SEO["/"];
    const [businesses, guides] = await Promise.all([
      listBusinesses({ verifiedOnly: true }),
      listEditorialArticles({ includeDrafts: false, limit: 6 })
    ]);
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: "/",
      noindex: false,
      ogType: "website",
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildWebsiteSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: "/",
          name: meta.title,
          description: meta.description,
          businesses
        })
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(meta.h1)}</h1>
        <p>${escapeHtml2(meta.description)}</p>
        <h2>Verified Osogbo Pharmacies &amp; Kitchens</h2>
        ${renderBusinessSummaryListHtml(businesses)}
        <h2>Osogbo Delivery Corridors</h2>
        <ul>${OSOGBO_AREA_PAGES.map((a) => `<li><a href="/osogbo/area/${a.slug}">${escapeHtml2(a.areaName)}</a></li>`).join("")}</ul>
        <h2>Editorial Guides</h2>
        <ul>${guides.map((g) => `<li><a href="/guides/${encodeURIComponent(g.slug)}">${escapeHtml2(g.title)}</a></li>`).join("")}</ul>
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  if (cleanPath === "/pharmacies" || cleanPath === "/restaurants" || cleanPath === "/businesses") {
    const meta = PUBLIC_STATIC_PAGE_SEO[cleanPath];
    const typeFilter = cleanPath === "/pharmacies" ? "PHARMACY" : cleanPath === "/restaurants" ? "RESTAURANT" : void 0;
    const businesses = await listBusinesses({ verifiedOnly: true, type: typeFilter });
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: cleanPath,
      noindex: false,
      ogType: "website",
      ogImagePath: cleanPath === "/pharmacies" ? "/images/pharm_oluyole_store.jpg" : cleanPath === "/restaurants" ? "/images/rest_oriolokun_dining.jpg" : NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: cleanPath,
          name: meta.title,
          description: meta.description,
          businesses
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: "Home", path: "/" },
          {
            name: cleanPath === "/pharmacies" ? "Pharmacies" : cleanPath === "/restaurants" ? "Restaurants" : "Local Businesses",
            path: cleanPath
          }
        ])
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(meta.h1)}</h1>
        <p>${escapeHtml2(meta.description)}</p>
        ${renderBusinessSummaryListHtml(businesses)}
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  if (cleanPath.startsWith("/business/")) {
    const rawSlug = decodeURIComponent(cleanPath.slice("/business/".length));
    const detail = await getBusinessBySlugOrId(rawSlug);
    if (!detail) {
      return {
        statusCode: 404,
        title: "Business Not Found | N\xEDt\xF2s\xED Osogbo",
        description: "This business profile could not be found on N\xEDt\xF2s\xED. Browse verified Osogbo pharmacies and restaurants.",
        canonicalPath: cleanPath,
        noindex: true,
        ogType: "website",
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
        ssrHeadline: "Business profile not found",
        ssrBodyHtml: `<main><h1>Business profile not found</h1><p>Explore verified businesses across Osogbo.</p>${renderFooterLinksHtml()}</main>`
      };
    }
    const { business, menuItems, pharmacyProducts } = detail;
    const isVerified = business.verificationStatus === "VERIFIED";
    const canonicalBizPath = `/business/${encodeURIComponent(business.slug)}`;
    const typeLabel = business.type === "PHARMACY" ? "Verified Pharmacy" : business.type === "RESTAURANT" ? "Restaurant & Kitchen" : "Local Business";
    const title = `${business.name} - ${typeLabel} in ${business.area}, Osogbo | N\xEDt\xF2s\xED`;
    const description = business.description?.trim() || `${business.name} in ${business.area}, Osogbo (${business.address}). View verified opening hours, products, and local delivery options on N\xEDt\xF2s\xED.`;
    const itemsSummaryHtml = business.type === "RESTAURANT" ? `<ul>${menuItems.map((m) => `<li>${escapeHtml2(m.name)} - \u20A6${(m.priceKobo / 100).toLocaleString()}</li>`).join("")}</ul>` : `<ul>${pharmacyProducts.filter((p) => p.listingStatus === "ACTIVE").map((p) => `<li>${escapeHtml2(p.name)} (${escapeHtml2(p.strengthOrPack)})</li>`).join("")}</ul>`;
    return {
      statusCode: 200,
      title,
      description,
      canonicalPath: canonicalBizPath,
      noindex: !isVerified,
      ogType: "website",
      ogImagePath: business.heroImageUrl || NITOSI_DEFAULT_OG_IMAGE,
      schemas: isVerified ? buildBusinessDetailSchemas(canonicalOrigin, {
        business,
        menuItems,
        pharmacyProducts
      }) : [],
      ssrHeadline: business.name,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(business.name)}</h1>
        <p>${escapeHtml2(business.categoryLabel)} in ${escapeHtml2(business.area)}, Osogbo \xB7 ${escapeHtml2(business.address)}</p>
        <p>${escapeHtml2(description)}</p>
        ${itemsSummaryHtml}
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  if (cleanPath === "/osogbo/food-delivery" || cleanPath === "/osogbo/pharmacy-delivery") {
    const meta = PUBLIC_STATIC_PAGE_SEO[cleanPath];
    const isFood = cleanPath === "/osogbo/food-delivery";
    const businesses = await listBusinesses({
      verifiedOnly: true,
      type: isFood ? "RESTAURANT" : "PHARMACY"
    });
    const faqs = isFood ? [
      {
        question: "How fast is food delivery in Osogbo on N\xEDt\xF2s\xED?",
        answer: "Once the kitchen prepares your meal, Osogbo dispatch riders typically complete deliveries within 20 to 40 minutes depending on your neighbourhood."
      },
      {
        question: "Which Osogbo neighbourhoods are supported for meal delivery?",
        answer: "Coverage includes Oke-Fia, Olaiya, Oja Oba, Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela."
      }
    ] : [
      {
        question: "How does N\xEDt\xF2s\xED verify pharmacies in Osogbo?",
        answer: "Pharmacies submit physical premises photographs, PCN registration details, and superintendent pharmacist oversight before receiving verified public listing status."
      },
      {
        question: "Can I confirm if a medicine is in stock before paying?",
        answer: "Yes. Submit an availability enquiry to the verified pharmacy and receive stock confirmation before scheduling collection or eligible local delivery."
      }
    ];
    const faqSchema = buildFaqSchema(faqs);
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: cleanPath,
      noindex: false,
      ogType: "website",
      ogImagePath: isFood ? "/images/menu_jollof_goat.jpg" : "/images/pharm_oluyole_store.jpg",
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: cleanPath,
          name: meta.title,
          description: meta.description,
          businesses
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: "Home", path: "/" },
          { name: isFood ? "Osogbo Food Delivery" : "Osogbo Pharmacy Delivery", path: cleanPath }
        ]),
        ...faqSchema ? [faqSchema] : []
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(meta.h1)}</h1>
        <p>${escapeHtml2(meta.description)}</p>
        ${renderBusinessSummaryListHtml(businesses)}
        <h2>Frequently Asked Questions</h2>
        <dl>${faqs.map((f) => `<dt>${escapeHtml2(f.question)}</dt><dd>${escapeHtml2(f.answer)}</dd>`).join("")}</dl>
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  if (cleanPath.startsWith("/osogbo/area/")) {
    const areaSlug = cleanPath.slice("/osogbo/area/".length);
    const areaConfig = findOsogboAreaBySlug(areaSlug);
    if (!areaConfig) {
      return {
        statusCode: 404,
        title: "Area Guide Not Found | N\xEDt\xF2s\xED Osogbo",
        description: "This Osogbo area page does not exist. Explore active Osogbo delivery areas on N\xEDt\xF2s\xED.",
        canonicalPath: cleanPath,
        noindex: true,
        ogType: "website",
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
        ssrHeadline: "Area page not found",
        ssrBodyHtml: `<main><h1>Area page not found</h1>${renderFooterLinksHtml()}</main>`
      };
    }
    const areaBusinesses = await listBusinesses({ verifiedOnly: true, area: areaConfig.areaName });
    const allOsogboBusinesses = areaBusinesses.length > 0 ? areaBusinesses : await listBusinesses({ verifiedOnly: true });
    const faqSchema = buildFaqSchema(areaConfig.faqs);
    return {
      statusCode: 200,
      title: areaConfig.title,
      description: areaConfig.metaDescription,
      canonicalPath: `/osogbo/area/${areaConfig.slug}`,
      noindex: false,
      ogType: "website",
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: `/osogbo/area/${areaConfig.slug}`,
          name: areaConfig.title,
          description: areaConfig.metaDescription,
          businesses: allOsogboBusinesses
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: "Home", path: "/" },
          { name: areaConfig.areaName, path: `/osogbo/area/${areaConfig.slug}` }
        ]),
        ...faqSchema ? [faqSchema] : []
      ],
      ssrHeadline: areaConfig.headline,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(areaConfig.headline)}</h1>
        <p>${escapeHtml2(areaConfig.corridorSummary)}</p>
        ${renderBusinessSummaryListHtml(allOsogboBusinesses)}
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  if (cleanPath === "/guides") {
    const meta = PUBLIC_STATIC_PAGE_SEO["/guides"];
    const articles = await listEditorialArticles({ includeDrafts: false, limit: 50 });
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: "/guides",
      noindex: false,
      ogType: "website",
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: "/guides",
          name: meta.title,
          description: meta.description
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: "Home", path: "/" },
          { name: "Guides", path: "/guides" }
        ])
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(meta.h1)}</h1>
        <p>${escapeHtml2(meta.description)}</p>
        <ul>${articles.map((a) => `<li><a href="/guides/${encodeURIComponent(a.slug)}">${escapeHtml2(a.title)}</a> - ${escapeHtml2(a.excerpt)}</li>`).join("")}</ul>
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  if (cleanPath.startsWith("/guides/")) {
    const slug = decodeURIComponent(cleanPath.slice("/guides/".length));
    const article = await getEditorialArticleBySlug(slug, { includeDrafts: false });
    if (!article) {
      return {
        statusCode: 404,
        title: "Guide Not Found | N\xEDt\xF2s\xED",
        description: "This editorial guide could not be found. Browse all Osogbo delivery and pharmacy guides on N\xEDt\xF2s\xED.",
        canonicalPath: cleanPath,
        noindex: true,
        ogType: "website",
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
        ssrHeadline: "Guide not found",
        ssrBodyHtml: `<main><h1>Guide not found</h1><p>Explore published N\xEDt\xF2s\xED guides.</p>${renderFooterLinksHtml()}</main>`
      };
    }
    const related = await getRelatedEditorialArticles(article, 3);
    const articleHtml = article.sections.map(
      (sec) => `<section><h2>${escapeHtml2(sec.heading)}</h2>${sec.paragraphs.map((p) => `<p>${escapeHtml2(p)}</p>`).join("")}${sec.bullets && sec.bullets.length > 0 ? `<ul>${sec.bullets.map((b) => `<li>${escapeHtml2(b)}</li>`).join("")}</ul>` : ""}</section>`
    ).join("");
    return {
      statusCode: 200,
      title: `${article.title} | N\xEDt\xF2s\xED Guides`,
      description: article.metaDescription,
      canonicalPath: `/guides/${encodeURIComponent(article.slug)}`,
      noindex: false,
      ogType: "article",
      ogImagePath: article.featuredImageUrl,
      schemas: buildArticleSchemas(canonicalOrigin, article),
      ssrHeadline: article.title,
      articlePublishedTime: article.publishedAt,
      articleModifiedTime: article.updatedAt,
      ssrBodyHtml: `<main>
        <article>
          <h1>${escapeHtml2(article.title)}</h1>
          <p>By ${escapeHtml2(article.authorName)} \xB7 ${escapeHtml2(article.category)}</p>
          <p>${escapeHtml2(article.excerpt)}</p>
          ${articleHtml}
          ${related.length > 0 ? `<h2>Related Guides</h2><ul>${related.map((r) => `<li><a href="/guides/${encodeURIComponent(r.slug)}">${escapeHtml2(r.title)}</a></li>`).join("")}</ul>` : ""}
        </article>
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  const staticMeta = PUBLIC_STATIC_PAGE_SEO[cleanPath];
  if (staticMeta) {
    return {
      statusCode: 200,
      title: staticMeta.title,
      description: staticMeta.description,
      canonicalPath: staticMeta.path,
      noindex: false,
      ogType: "website",
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: "Home", path: "/" },
          { name: staticMeta.h1, path: staticMeta.path }
        ])
      ],
      ssrHeadline: staticMeta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml2(staticMeta.h1)}</h1>
        <p>${escapeHtml2(staticMeta.description)}</p>
        <p>${escapeHtml2(NITOSI_HUB_ADDRESS)} \xB7 ${escapeHtml2(NITOSI_SUPPORT_EMAIL)} \xB7 ${escapeHtml2(NITOSI_SUPPORT_PHONE)}</p>
        ${renderFooterLinksHtml()}
      </main>`
    };
  }
  return {
    statusCode: 404,
    title: "Page Not Found (404) | N\xEDt\xF2s\xED",
    description: "The requested page on N\xEDt\xF2s\xED was not found. Browse verified Osogbo pharmacies, kitchens, and guides.",
    canonicalPath: cleanPath,
    noindex: true,
    ogType: "website",
    ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
    schemas: [],
    ssrHeadline: "Page not found",
    ssrBodyHtml: `<main>
      <h1>Page not found</h1>
      <p>The page you requested could not be found on N\xEDt\xF2s\xED.</p>
      ${renderFooterLinksHtml()}
    </main>`
  };
}
function buildInjectedHeadTags(payload, canonicalOrigin) {
  const canonicalUrl = buildCanonicalUrl(canonicalOrigin, payload.canonicalPath);
  const ogImageUrl = payload.ogImagePath.startsWith("http") ? payload.ogImagePath : `${canonicalOrigin}${payload.ogImagePath.startsWith("/") ? "" : "/"}${payload.ogImagePath}`;
  const { googleSiteVerification, bingSiteVerification, ga4MeasurementId } = getSeoIntegrationConfig();
  const robotsContent = payload.noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large";
  const tags = [
    `<meta name="robots" content="${robotsContent}" />`,
    `<link rel="canonical" href="${escapeHtml2(canonicalUrl)}" />`,
    `<meta property="og:site_name" content="N\xEDt\xF2s\xED" />`,
    `<meta property="og:locale" content="en_NG" />`,
    `<meta property="og:url" content="${escapeHtml2(canonicalUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml2(ogImageUrl)}" />`,
    `<meta name="twitter:title" content="${escapeHtml2(payload.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml2(payload.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml2(ogImageUrl)}" />`
  ];
  if (payload.ogType === "article") {
    if (payload.articlePublishedTime) {
      tags.push(`<meta property="article:published_time" content="${escapeHtml2(payload.articlePublishedTime)}" />`);
    }
    if (payload.articleModifiedTime) {
      tags.push(`<meta property="article:modified_time" content="${escapeHtml2(payload.articleModifiedTime)}" />`);
    }
  }
  if (googleSiteVerification) {
    tags.push(`<meta name="google-site-verification" content="${escapeHtml2(googleSiteVerification)}" />`);
  }
  if (bingSiteVerification) {
    tags.push(`<meta name="msvalidate.01" content="${escapeHtml2(bingSiteVerification)}" />`);
  }
  if (ga4MeasurementId && !payload.noindex) {
    tags.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4MeasurementId)}"></script>`,
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${escapeHtml2(ga4MeasurementId)}',{send_page_view:false});</script>`
    );
  }
  for (const schemaObj of payload.schemas) {
    tags.push(
      `<script type="application/ld+json" data-nitosi-schema="ssr">${serializeJsonLd(schemaObj)}</script>`
    );
  }
  return tags.join("\n    ");
}
function applySeoPayloadToHtml(templateHtml, payload, canonicalOrigin) {
  let html = templateHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml2(payload.title)}</title>`);
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/?>/i,
    `<meta name="description" content="${escapeHtml2(payload.description)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"[\s\S]*?\/?>/i,
    `<meta property="og:title" content="${escapeHtml2(payload.title)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"[\s\S]*?\/?>/i,
    `<meta property="og:description" content="${escapeHtml2(payload.description)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:type"[\s\S]*?\/?>/i,
    `<meta property="og:type" content="${payload.ogType}" />`
  );
  html = html.replace(/<link\s+rel="canonical"[\s\S]*?\/?>\s*/gi, "").replace(/<meta\s+name="robots"[\s\S]*?\/?>\s*/gi, "");
  const injectedHeadTags = buildInjectedHeadTags(payload, canonicalOrigin);
  html = html.replace(/<\/head>/i, `    ${injectedHeadTags}
  </head>`);
  html = html.replace(
    /<div\s+id="root"\s*><\/div>/i,
    `<div id="root">${payload.ssrBodyHtml}</div>`
  );
  return html;
}
async function renderSeoHtmlResponse(req, res, overrideTemplateHtml) {
  const canonicalOrigin = getRequestCanonicalOrigin(req);
  const rawPath = req.path || "/";
  const payload = await resolveSeoPagePayload(rawPath, canonicalOrigin);
  const templateHtml = overrideTemplateHtml ?? loadHtmlTemplate();
  const renderedHtml = applySeoPayloadToHtml(templateHtml, payload, canonicalOrigin);
  if (payload.noindex) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Cache-Control", "private, no-store");
  } else {
    res.setHeader("X-Robots-Tag", "index, follow, max-image-preview:large");
    res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  }
  res.status(payload.statusCode).type("html").send(renderedHtml);
}

// src/server/routes/seoRoutes.ts
function escapeXml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function toW3cDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}
function resolveCanonicalBase(req) {
  const host = req.get("host");
  const fallback = host ? `${req.protocol}://${host}` : void 0;
  return getCanonicalSiteUrl(fallback);
}
var seoRouter = Router8();
seoRouter.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    next();
    return;
  }
  if (!req.path.startsWith("/api") && !req.path.startsWith("/ws")) {
    if (shouldEnforceCanonicalHost()) {
      try {
        const canonical = new URL(getCanonicalSiteUrl());
        const incomingHost = ((typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"].split(",")[0]?.trim() : "") || req.get("host") || "").toLowerCase().replace(/:\d+$/, "");
        const canonicalHost = canonical.hostname.toLowerCase();
        if (incomingHost && incomingHost !== "localhost" && incomingHost !== "127.0.0.1" && (incomingHost === `www.${canonicalHost}` || `www.${incomingHost}` === canonicalHost) && incomingHost !== canonicalHost) {
          res.redirect(301, `${canonical.origin}${req.originalUrl}`);
          return;
        }
      } catch {
      }
    }
    if (req.path.length > 1 && req.path.endsWith("/")) {
      const normalizedPath = req.path.replace(/\/+$/, "") || "/";
      const queryIndex = req.originalUrl.indexOf("?");
      const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : "";
      res.redirect(301, `${normalizedPath}${query}`);
      return;
    }
  }
  next();
});
seoRouter.get("/robots.txt", (req, res) => {
  const baseUrl = resolveCanonicalBase(req);
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.type("text/plain").send(
    [
      "User-agent: *",
      "Allow: /",
      "Disallow: /api/",
      "Disallow: /ws/",
      "Disallow: /admin",
      "Disallow: /merchant",
      "Disallow: /account",
      "Disallow: /merchant-verify",
      "Disallow: /dispatch",
      `Sitemap: ${baseUrl}/sitemap.xml`,
      ""
    ].join("\n")
  );
});
seoRouter.get(
  "/sitemap.xml",
  asyncHandler(async (req, res) => {
    const baseUrl = resolveCanonicalBase(req);
    const [businesses, publishedArticles] = await Promise.all([
      listBusinesses({ verifiedOnly: true }),
      listEditorialArticles({ includeDrafts: false, limit: 500 })
    ]);
    const todayIso = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const entries = [
      { loc: buildCanonicalUrl(baseUrl, "/"), lastmod: todayIso, changefreq: "daily", priority: "1.0" },
      { loc: buildCanonicalUrl(baseUrl, "/pharmacies"), lastmod: todayIso, changefreq: "daily", priority: "0.9" },
      { loc: buildCanonicalUrl(baseUrl, "/restaurants"), lastmod: todayIso, changefreq: "daily", priority: "0.9" },
      { loc: buildCanonicalUrl(baseUrl, "/businesses"), lastmod: todayIso, changefreq: "daily", priority: "0.8" },
      { loc: buildCanonicalUrl(baseUrl, "/osogbo/food-delivery"), lastmod: todayIso, changefreq: "weekly", priority: "0.9" },
      { loc: buildCanonicalUrl(baseUrl, "/osogbo/pharmacy-delivery"), lastmod: todayIso, changefreq: "weekly", priority: "0.9" },
      ...OSOGBO_AREA_PAGES.map((area) => ({
        loc: buildCanonicalUrl(baseUrl, `/osogbo/area/${area.slug}`),
        lastmod: todayIso,
        changefreq: "weekly",
        priority: "0.8"
      })),
      { loc: buildCanonicalUrl(baseUrl, "/guides"), lastmod: todayIso, changefreq: "weekly", priority: "0.8" },
      { loc: buildCanonicalUrl(baseUrl, "/about"), lastmod: todayIso, changefreq: "monthly", priority: "0.6" },
      { loc: buildCanonicalUrl(baseUrl, "/contact"), lastmod: todayIso, changefreq: "monthly", priority: "0.6" },
      { loc: buildCanonicalUrl(baseUrl, "/help"), lastmod: todayIso, changefreq: "monthly", priority: "0.6" },
      { loc: buildCanonicalUrl(baseUrl, "/privacy"), lastmod: todayIso, changefreq: "monthly", priority: "0.4" },
      { loc: buildCanonicalUrl(baseUrl, "/terms"), lastmod: todayIso, changefreq: "monthly", priority: "0.4" },
      ...businesses.map((b) => ({
        loc: buildCanonicalUrl(baseUrl, `/business/${encodeURIComponent(b.slug)}`),
        lastmod: toW3cDate(b.createdAt) || todayIso,
        changefreq: "daily",
        priority: "0.8"
      })),
      ...publishedArticles.map((art) => ({
        loc: buildCanonicalUrl(baseUrl, `/guides/${encodeURIComponent(art.slug)}`),
        lastmod: toW3cDate(art.updatedAt || art.publishedAt) || todayIso,
        changefreq: "weekly",
        priority: "0.7"
      }))
    ];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(
      (entry) => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>${entry.lastmod ? `
    <lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ""}
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`
    ).join("\n")}
</urlset>`;
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=600");
    res.type("application/xml").send(xml);
  })
);
var seoHtmlPageRouter = Router8();
var SKIP_HTML_SSR_PREFIXES = ["/api", "/ws", "/assets/", "/images/", "/@", "/src/", "/node_modules/"];
var STATIC_EXTENSION_REGEX = /\.(js|mjs|css|map|png|jpg|jpeg|webp|svg|ico|woff|woff2|ttf|json|webmanifest|txt|xml)$/i;
seoHtmlPageRouter.get(
  "*",
  asyncHandler(async (req, res, next) => {
    const cleanPath = req.path || "/";
    if (SKIP_HTML_SSR_PREFIXES.some((prefix) => cleanPath === prefix || cleanPath.startsWith(prefix)) || STATIC_EXTENSION_REGEX.test(cleanPath)) {
      next();
      return;
    }
    await renderSeoHtmlResponse(req, res);
  })
);

// src/server/routes/purchaseIntentRoutes.ts
init_errorHandler();
import { Router as Router9 } from "express";

// src/server/services/purchaseIntentService.ts
init_client();
init_stateMachines();
init_errorHandler();
init_searchService();
init_orderService();
import crypto30 from "node:crypto";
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
  const id = crypto30.randomUUID();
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
init_env();
import express2, { Router as Router10 } from "express";

// src/server/services/ussd/africasTalkingAdapter.ts
init_errorHandler();
import crypto31 from "node:crypto";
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
  return crypto31.timingSafeEqual(a, b);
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

// src/server/services/ussd/ussdCommerceService.ts
init_client();
init_stateMachines();
init_orderService();
init_paymentService();
init_searchService();
init_env();

// src/server/services/ussd/ussdSessionManager.ts
init_client();
import crypto32 from "node:crypto";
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
      crypto32.randomUUID(),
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
  const id = crypto32.randomUUID();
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
  const userId = crypto32.randomUUID();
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
init_errorHandler();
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

// src/server/routes/walletRoutes.ts
import { Router as Router11 } from "express";
import { z as z6 } from "zod";
init_auth();
init_errorHandler();
init_realtimeService();
init_walletCheckoutService();
var walletRouter = Router11();
var walletWriteLimiter = rateLimit({ keyPrefix: "wallet-write", windowMs: 6e4, maxRequests: 20 });
var kycLimiter = rateLimit({ keyPrefix: "wallet-kyc", windowMs: 6e4, maxRequests: 10 });
walletRouter.use(requireAuth);
walletRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const overview = await getCustomerWalletOverview(req.authUser);
    res.json(overview);
  })
);
walletRouter.get(
  "/transactions",
  asyncHandler(async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 40);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 40;
    const transactions = await listCustomerWalletTransactions(req.authUser.id, limit);
    res.json({ transactions });
  })
);
walletRouter.post(
  "/realtime-token",
  asyncHandler(async (req, res) => {
    const tokenInfo = await issueRealtimeChannelToken(req.authUser, `user:${req.authUser.id}`);
    res.json(tokenInfo);
  })
);
walletRouter.post(
  "/kyc/verify",
  kycLimiter,
  asyncHandler(async (req, res) => {
    const input = verifyKycSchema.parse(req.body);
    const result = await submitCustomerKycVerification(req.authUser, input, {
      requestId: req.requestId
    });
    res.json(result);
  })
);
walletRouter.post(
  "/virtual-accounts/permanent",
  walletWriteLimiter,
  asyncHandler(async (req, res) => {
    const input = createPermanentVirtualAccountSchema.parse(req.body ?? {});
    const virtualAccount = await provisionCustomerPermanentVirtualAccount(
      req.authUser,
      input.bankCode,
      { requestId: req.requestId }
    );
    res.status(201).json({ virtualAccount });
  })
);
walletRouter.post(
  "/funding-intents",
  walletWriteLimiter,
  asyncHandler(async (req, res) => {
    const input = createDisposableFundingIntentSchema.parse(req.body);
    const fundingIntent = await createDisposableWalletFundingIntent(req.authUser, input, {
      requestId: req.requestId
    });
    res.status(201).json({ fundingIntent });
  })
);
walletRouter.get(
  "/funding-intents/:id",
  asyncHandler(async (req, res) => {
    const status = await getWalletFundingIntentStatus(req.authUser, String(req.params.id), {
      requestId: req.requestId
    });
    res.json(status);
  })
);
walletRouter.post(
  "/pay-order",
  walletWriteLimiter,
  asyncHandler(async (req, res) => {
    const { orderId } = z6.object({ orderId: entityIdSchema }).parse(req.body);
    const order = await payExistingOrderWithWallet(req.authUser, orderId, req.requestId);
    res.json({ order });
  })
);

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
function createApiApp(options = {}) {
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
  mountBetterAuthRoutes(app);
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
  app.use("/api/wallet", walletRouter);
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
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.sendFile(path3.resolve(process.cwd(), "public/manifest.webmanifest"));
  });
  if (options.staticDistDir) {
    app.use(
      express3.static(options.staticDistDir, {
        index: false,
        maxAge: "1h",
        setHeaders: (res, filePath) => {
          if (filePath.includes("/assets/")) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        }
      })
    );
  }
  if (options.mountSsrHtml !== false) {
    app.use("/", seoHtmlPageRouter);
  }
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

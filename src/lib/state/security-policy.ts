/**
 * Canonical zero-I/O Security Policy & API Error Taxonomy tables.
 *
 * Single source of truth live-called by Layer-0 HTTP/API primitives,
 * /api/images/proxy, /api/ai/*, image clients, and share codec,
 * and directly exported to Lean 4 formal proofs via scripts/export_state_tables.mjs.
 */

export const ALLOWED_EXTERNAL_SCHEMES = ["https:"] as const;

export const IMAGE_PROXY_ALLOWED_HOSTS = [
  "image.tmdb.org",
  "upload.wikimedia.org",
  "commons.wikimedia.org",
  "en.wikipedia.org",
] as const;

export const EXTERNAL_API_ALLOWED_HOSTS = [
  "api.themoviedb.org",
  "en.wikipedia.org",
  "query.wikidata.org",
  "image.tmdb.org",
  "upload.wikimedia.org",
  "commons.wikimedia.org",
] as const;

/**
 * Strictly raster image MIME types allowed by the image proxy and data-URL sanitizer.
 * Active/scriptable image formats such as image/svg+xml are deliberately excluded.
 */
export const ALLOWED_RASTER_IMAGE_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
] as const;

/**
 * Explicitly blocked active/scriptable content types that must never be proxied
 * or rendered inside data URLs.
 */
export const BLOCKED_ACTIVE_MIMES = [
  "image/svg+xml",
  "text/html",
  "application/javascript",
  "text/javascript",
  "application/xhtml+xml",
] as const;

export const API_ERROR_CODES = [
  "BAD_REQUEST",
  "FORBIDDEN_HOST",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "RATE_LIMITED",
  "CLIENT_ABORTED",
  "INTERNAL_ERROR",
  "UPSTREAM_BAD_GATEWAY",
  "SERVICE_UNAVAILABLE",
  "UPSTREAM_TIMEOUT",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const API_ERROR_HTTP_STATUS: Readonly<Record<ApiErrorCode, number>> = {
  BAD_REQUEST: 400,
  FORBIDDEN_HOST: 403,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  CLIENT_ABORTED: 499,
  INTERNAL_ERROR: 500,
  UPSTREAM_BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  UPSTREAM_TIMEOUT: 504,
} as const;

export const SECURITY_LIMITS = {
  IMAGE_PROXY_MAX_BYTES: 5 * 1024 * 1024,
  EXTERNAL_JSON_MAX_BYTES: 2 * 1024 * 1024,
  AI_REQUEST_MAX_BYTES: 64 * 1024,
  SHARE_PAYLOAD_MAX_BYTES: 16 * 1024,
  MAX_CACHED_IMAGE_BYTES: 5 * 1024 * 1024,
  MAX_BACKUP_IMPORT_BYTES: 10 * 1024 * 1024,
  HTTP_DEFAULT_TIMEOUT_MS: 10_000,
  AI_REQUEST_TIMEOUT_MS: 45_000,
  AI_PROMPT_MIN_LENGTH: 3,
  AI_PROMPT_MAX_LENGTH: 500,
  AI_COUNT_MIN: 3,
  AI_COUNT_MAX: 60,
  AI_VALIDATE_MAX_PEOPLE: 100,
  MIN_BIRTH_YEAR: 1850,
  MAX_AGE_BOUND: 120,
  MIN_AGE_BOUND: 18,
} as const;

export const FORBIDDEN_PROTOTYPE_KEYS = [
  "__proto__",
  "constructor",
  "prototype",
] as const;

export const IMAGE_PROXY_RESPONSE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
  "Referrer-Policy": "no-referrer",
} as const;

export function isAllowedExternalScheme(protocol: string): boolean {
  return (ALLOWED_EXTERNAL_SCHEMES as readonly string[]).includes(
    protocol.toLowerCase()
  );
}

export function isDefaultHttpsPort(port: string): boolean {
  return port === "" || port === "443";
}

/**
 * Exact canonical lowercase hostname match against the image proxy allowlist.
 * Never uses substring matching; rejects trailing dots, IP literals, and subdomains.
 */
export function isAllowedImageProxyHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (IMAGE_PROXY_ALLOWED_HOSTS as readonly string[]).includes(normalized);
}

/**
 * Exact canonical lowercase hostname match against the external API allowlist.
 */
export function isAllowedExternalApiHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (EXTERNAL_API_ALLOWED_HOSTS as readonly string[]).includes(normalized);
}

export function normalizeMimeType(contentTypeHeader: string | null | undefined): string {
  if (!contentTypeHeader) return "";
  const semi = contentTypeHeader.indexOf(";");
  const raw = semi === -1 ? contentTypeHeader : contentTypeHeader.slice(0, semi);
  return raw.trim().toLowerCase();
}

export type ImageMimeVerdict =
  | { ok: true; mime: string }
  | { ok: false; reason: "missing_mime" | "blocked_active_mime" | "unsupported_mime"; mime: string };

export function classifyImageMime(contentTypeHeader: string | null | undefined): ImageMimeVerdict {
  const mime = normalizeMimeType(contentTypeHeader);
  if (!mime) {
    return { ok: false, reason: "missing_mime", mime: "" };
  }
  if ((BLOCKED_ACTIVE_MIMES as readonly string[]).includes(mime)) {
    return { ok: false, reason: "blocked_active_mime", mime };
  }
  if ((ALLOWED_RASTER_IMAGE_MIMES as readonly string[]).includes(mime)) {
    return { ok: true, mime };
  }
  return { ok: false, reason: "unsupported_mime", mime };
}

export function isAllowedRasterImageMime(contentTypeHeader: string | null | undefined): boolean {
  return classifyImageMime(contentTypeHeader).ok;
}

export function getHttpStatusForApiError(code: ApiErrorCode): number {
  if (!Object.hasOwn(API_ERROR_HTTP_STATUS, code)) {
    return 500;
  }
  return API_ERROR_HTTP_STATUS[code];
}

export function isForbiddenPrototypeKey(key: string): boolean {
  return (FORBIDDEN_PROTOTYPE_KEYS as readonly string[]).includes(key);
}

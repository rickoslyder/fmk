import {
  SECURITY_LIMITS,
  isAllowedExternalApiHost,
  isAllowedExternalScheme,
  isAllowedImageProxyHost,
  isAllowedRasterImageMime,
  isDefaultHttpsPort,
  isForbiddenPrototypeKey,
} from "@/lib/state";

/**
 * Prototype-safe own-property lookup on plain record maps.
 */
export function safeGet<T extends Readonly<Record<string, unknown>>>(
  record: T,
  key: string
): T[keyof T] | undefined {
  if (isForbiddenPrototypeKey(key)) {
    return undefined;
  }
  if (!Object.hasOwn(record, key)) {
    return undefined;
  }
  return record[key as keyof T];
}

/**
 * Creates a null-prototype dictionary immune to Object.prototype collisions.
 */
export function createNullProtoRecord<V>(): Record<string, V> {
  return Object.create(null) as Record<string, V>;
}

export type SafeJsonResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/**
 * Parses JSON while stripping prototype-pollution keys (__proto__, constructor, prototype).
 */
export function safeJsonParse<T = unknown>(raw: string): SafeJsonResult<T> {
  try {
    const parsed = JSON.parse(raw, (key, value: unknown) => {
      if (isForbiddenPrototypeKey(key)) {
        return undefined;
      }
      return value;
    }) as T;
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: "Invalid JSON payload" };
  }
}

export type ExternalUrlPolicy = "image-proxy" | "external-api";

export type ExternalUrlValidation =
  | { ok: true; url: URL }
  | {
      ok: false;
      code: "BAD_REQUEST" | "FORBIDDEN_HOST";
      reason: string;
    };

/**
 * Strictly validates external URLs against canonical HTTPS-only, default-port,
 * no-userinfo, exact-hostname allowlist policies.
 */
export function validateExternalUrl(
  rawUrl: string,
  policy: ExternalUrlPolicy
): ExternalUrlValidation {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { ok: false, code: "BAD_REQUEST", reason: "Missing URL" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, code: "BAD_REQUEST", reason: "Malformed URL" };
  }

  if (!isAllowedExternalScheme(parsed.protocol)) {
    return {
      ok: false,
      code: "FORBIDDEN_HOST",
      reason: "Only HTTPS URLs are allowed",
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      ok: false,
      code: "FORBIDDEN_HOST",
      reason: "URL credentials are not allowed",
    };
  }

  if (!isDefaultHttpsPort(parsed.port)) {
    return {
      ok: false,
      code: "FORBIDDEN_HOST",
      reason: "Non-default ports are not allowed",
    };
  }

  const hostAllowed =
    policy === "image-proxy"
      ? isAllowedImageProxyHost(parsed.hostname)
      : isAllowedExternalApiHost(parsed.hostname);

  if (!hostAllowed) {
    return {
      ok: false,
      code: "FORBIDDEN_HOST",
      reason: "Domain not allowed",
    };
  }

  return { ok: true, url: parsed };
}

const BASE64_DATA_URL_RE = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/;

/**
 * Validates that an image `src` string is either:
 * 1) A bounded raster image base64 data URL (excluding image/svg+xml & active types), OR
 * 2) An HTTPS URL on the canonical image proxy host allowlist.
 * Returns null for any unsafe/unrecognized URL.
 */
export function sanitizeImageSrc(src: string | null | undefined): string | null {
  if (typeof src !== "string") {
    return null;
  }
  const trimmed = src.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.startsWith("data:")) {
    // Upper bound on base64 string size corresponding to MAX_CACHED_IMAGE_BYTES
    const maxDataUrlChars =
      Math.ceil((SECURITY_LIMITS.MAX_CACHED_IMAGE_BYTES * 4) / 3) + 128;
    if (trimmed.length > maxDataUrlChars) {
      return null;
    }
    const match = BASE64_DATA_URL_RE.exec(trimmed);
    if (!match) {
      return null;
    }
    const mime = match[1];
    if (!isAllowedRasterImageMime(mime)) {
      return null;
    }
    return trimmed;
  }

  const externalCheck = validateExternalUrl(trimmed, "image-proxy");
  if (!externalCheck.ok) {
    return null;
  }
  return externalCheck.url.toString();
}

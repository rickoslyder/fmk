import {
  SECURITY_LIMITS,
  classifyImageMime,
  getHttpStatusForApiError,
  type ApiErrorCode,
} from "@/lib/state";
import {
  safeJsonParse,
  validateExternalUrl,
  type ExternalUrlPolicy,
} from "./safe-map";

/**
 * Typed error raised by the Layer-0 HTTP primitive.
 */
export class HttpPrimitiveError extends Error {
  readonly code: ApiErrorCode;
  readonly httpStatus: number;
  readonly upstreamStatus?: number;

  constructor(code: ApiErrorCode, message: string, upstreamStatus?: number) {
    super(message);
    this.name = "HttpPrimitiveError";
    this.code = code;
    this.httpStatus = getHttpStatusForApiError(code);
    this.upstreamStatus = upstreamStatus;
  }
}

export interface TimedAbortHandle {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/**
 * Combines an optional caller AbortSignal with an internal timeout AbortController,
 * guaranteeing deterministic timer and listener cleanup.
 */
export function createTimedAbortSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number
): TimedAbortHandle {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("Request timed out"));
  }, timeoutMs);

  const cleanup = () => {
    clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  };

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup,
  };
}

function matchesAsciiAt(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (offset < 0 || offset + ascii.length > bytes.byteLength) {
    return false;
  }
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[offset + i] !== ascii.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function readAscii4(bytes: Uint8Array, offset: number): string {
  if (offset < 0 || offset + 4 > bytes.byteLength) {
    return "";
  }
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

/**
 * Verifies that binary image bytes match the expected raster magic signature
 * for a canonical allowlisted MIME type (blocking disguised SVG/HTML/empty bodies).
 */
export function matchesRasterImageMagicBytes(
  bytes: Uint8Array,
  mime: string
): boolean {
  if (bytes.byteLength === 0) {
    return false;
  }

  switch (mime.toLowerCase()) {
    case "image/jpeg":
      return (
        bytes.byteLength >= 3 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff
      );
    case "image/png":
      return (
        bytes.byteLength >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case "image/gif":
      return (
        bytes.byteLength >= 6 &&
        (matchesAsciiAt(bytes, 0, "GIF87a") || matchesAsciiAt(bytes, 0, "GIF89a"))
      );
    case "image/webp":
      return (
        bytes.byteLength >= 12 &&
        matchesAsciiAt(bytes, 0, "RIFF") &&
        matchesAsciiAt(bytes, 8, "WEBP")
      );
    case "image/avif": {
      if (bytes.byteLength < 12 || !matchesAsciiAt(bytes, 4, "ftyp")) {
        return false;
      }
      const majorBrand = readAscii4(bytes, 8);
      if (majorBrand === "avif" || majorBrand === "avis" || majorBrand === "mif1") {
        return true;
      }
      const boxSize =
        ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
      const limit = Math.min(
        bytes.byteLength,
        boxSize >= 16 ? boxSize : bytes.byteLength,
        64
      );
      for (let offset = 16; offset + 4 <= limit; offset += 4) {
        const brand = readAscii4(bytes, offset);
        if (brand === "avif" || brand === "avis") {
          return true;
        }
      }
      return false;
    }
    default:
      return false;
  }
}

/**
 * Incrementally streams a ReadableStream<Uint8Array> enforcing a strict maxBytes cap.
 * Immediately cancels the stream reader when maxBytes is exceeded or when `signal` aborts,
 * even while `reader.read()` is pending on a stalled stream.
 */
export async function readStreamWithByteCap(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) {
    await stream?.cancel().catch(() => undefined);
    throw new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted");
  }

  if (!stream) {
    return new Uint8Array(0);
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  let onAbort: (() => void) | null = null;
  let abortPromise: Promise<never> | null = null;

  if (signal) {
    let rejectAbort!: (err: HttpPrimitiveError) => void;
    abortPromise = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    // Mark abortPromise handled so synchronous aborts never trigger unhandledRejection
    abortPromise.catch(() => undefined);

    onAbort = () => {
      // Reject abortPromise BEFORE cancelling the reader so reader.cancel()'s
      // synchronous `{ done: true }` resolution can never win Promise.race as EOF.
      rejectAbort(new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted"));
      void reader.cancel().catch(() => undefined);
    };

    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted");
      }

      const readPromise = reader.read();
      if (abortPromise) {
        // Prevent unhandled rejection if reader.cancel()/releaseLock rejects readPromise after abort wins
        readPromise.catch(() => undefined);
      }

      const { done, value } = abortPromise
        ? await Promise.race([readPromise, abortPromise])
        : await readPromise;

      // Never treat a cancelled/aborted stream's `{ done: true }` as clean EOF
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted");
      }

      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }

      if (totalBytes + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpPrimitiveError(
          "PAYLOAD_TOO_LARGE",
          `Response exceeds maximum size of ${maxBytes} bytes`
        );
      }

      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export interface ExternalBytesFetchOptions {
  policy: ExternalUrlPolicy;
  maxBytes?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  requireRasterImageMime?: boolean;
}

export interface ExternalBytesFetchResult {
  bytes: Uint8Array;
  contentType: string;
  status: number;
}

/**
 * Sole owner of outbound external `fetch()` calls.
 * Enforces:
 * - Canonical HTTPS scheme + default port + exact host allowlist
 * - `redirect: "manual"` (rejects all 3xx redirects to prevent SSRF pivots)
 * - Timeout + caller AbortSignal propagation
 * - Optional strict raster-only Content-Type allowlist (rejects SVG/HTML)
 * - Streaming incremental byte cap with immediate body cancellation on oversize
 */
export async function fetchExternalBytes(
  rawUrl: string,
  options: ExternalBytesFetchOptions
): Promise<ExternalBytesFetchResult> {
  const validated = validateExternalUrl(rawUrl, options.policy);
  if (!validated.ok) {
    throw new HttpPrimitiveError(validated.code, validated.reason);
  }

  const maxBytes = options.maxBytes ?? SECURITY_LIMITS.IMAGE_PROXY_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? SECURITY_LIMITS.HTTP_DEFAULT_TIMEOUT_MS;
  const timed = createTimedAbortSignal(options.signal, timeoutMs);

  try {
    // Only attach custom User-Agent in server/non-browser runtimes so client-side
    // browser GET requests remain CORS-simple without triggering OPTIONS preflights.
    const headers: Record<string, string> = {
      ...(typeof window === "undefined" ? { "User-Agent": "FMK-Game/1.0" } : {}),
      ...(options.headers ?? {}),
    };
    const response = await fetch(validated.url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: timed.signal,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });

    // Reject all redirects (manual mode returns 3xx or opaque redirect)
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new HttpPrimitiveError(
        "FORBIDDEN_HOST",
        "Redirects are not allowed"
      );
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      const code: ApiErrorCode =
        response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_BAD_GATEWAY";
      throw new HttpPrimitiveError(
        code,
        `Upstream request failed with status ${response.status}`,
        response.status
      );
    }

    const rawContentType = response.headers.get("content-type");
    let resolvedContentType = rawContentType ?? "application/octet-stream";

    if (options.requireRasterImageMime) {
      const verdict = classifyImageMime(rawContentType);
      if (!verdict.ok) {
        await response.body?.cancel().catch(() => undefined);
        const msg =
          verdict.reason === "blocked_active_mime"
            ? "Active or scriptable image content types are not allowed"
            : "Unsupported image content type";
        throw new HttpPrimitiveError("UNSUPPORTED_MEDIA_TYPE", msg);
      }
      resolvedContentType = verdict.mime;
    }

    // Fast-path Content-Length rejection before reading body
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpPrimitiveError(
          "PAYLOAD_TOO_LARGE",
          `Response exceeds maximum size of ${maxBytes} bytes`
        );
      }
      if (
        options.requireRasterImageMime &&
        Number.isFinite(declaredLength) &&
        declaredLength === 0
      ) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpPrimitiveError(
          "UNSUPPORTED_MEDIA_TYPE",
          "Image response body is empty"
        );
      }
    }

    const bytes = await readStreamWithByteCap(
      response.body,
      maxBytes,
      timed.signal
    );

    if (options.requireRasterImageMime) {
      if (bytes.byteLength === 0) {
        throw new HttpPrimitiveError(
          "UNSUPPORTED_MEDIA_TYPE",
          "Image response body is empty"
        );
      }
      if (!matchesRasterImageMagicBytes(bytes, resolvedContentType)) {
        throw new HttpPrimitiveError(
          "UNSUPPORTED_MEDIA_TYPE",
          "Image content does not match declared media type"
        );
      }
    }

    return {
      bytes,
      contentType: resolvedContentType,
      status: response.status,
    };
  } catch (err) {
    if (err instanceof HttpPrimitiveError) {
      if (err.code === "CLIENT_ABORTED" && timed.didTimeout()) {
        throw new HttpPrimitiveError(
          "UPSTREAM_TIMEOUT",
          "Upstream request timed out"
        );
      }
      throw err;
    }
    if (timed.didTimeout()) {
      throw new HttpPrimitiveError("UPSTREAM_TIMEOUT", "Upstream request timed out");
    }
    if (
      options.signal?.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted");
    }
    throw new HttpPrimitiveError(
      "UPSTREAM_BAD_GATEWAY",
      "Upstream network request failed"
    );
  } finally {
    timed.cleanup();
  }
}

export interface ExternalJsonFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * Fetches and prototype-safely parses JSON from an allowlisted external HTTPS API.
 */
export async function fetchExternalJson<T = unknown>(
  rawUrl: string,
  options: ExternalJsonFetchOptions = {}
): Promise<T> {
  const result = await fetchExternalBytes(rawUrl, {
    policy: "external-api",
    maxBytes: options.maxBytes ?? SECURITY_LIMITS.EXTERNAL_JSON_MAX_BYTES,
    timeoutMs: options.timeoutMs ?? SECURITY_LIMITS.HTTP_DEFAULT_TIMEOUT_MS,
    headers: options.headers,
    signal: options.signal,
  });

  const text = new TextDecoder().decode(result.bytes);
  const parsed = safeJsonParse<T>(text);
  if (!parsed.ok) {
    throw new HttpPrimitiveError("UPSTREAM_BAD_GATEWAY", "Invalid upstream JSON");
  }
  return parsed.value;
}

export interface LocalApiFetchOptions {
  method?: "GET" | "POST";
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface LocalApiFetchResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
}

/**
 * Sole owner of client-side same-origin `/api/*` requests.
 * Rejects protocol-relative or cross-origin paths, enforces timeout + AbortSignal
 * and streaming bounded JSON reading.
 */
export async function fetchLocalApiJson<T = unknown>(
  apiPath: string,
  options: LocalApiFetchOptions = {}
): Promise<LocalApiFetchResult<T>> {
  if (!apiPath.startsWith("/api/") || apiPath.startsWith("//")) {
    throw new HttpPrimitiveError(
      "BAD_REQUEST",
      "Local API path must be a relative /api/ route"
    );
  }

  const maxBytes = options.maxBytes ?? SECURITY_LIMITS.IMAGE_PROXY_MAX_BYTES * 2;
  const timeoutMs = options.timeoutMs ?? SECURITY_LIMITS.AI_REQUEST_TIMEOUT_MS;
  const timed = createTimedAbortSignal(options.signal, timeoutMs);

  try {
    const response = await fetch(apiPath, {
      method: options.method ?? "GET",
      headers:
        options.body !== undefined
          ? { "Content-Type": "application/json" }
          : undefined,
      body:
        options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: timed.signal,
      redirect: "manual",
    });

    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new HttpPrimitiveError("FORBIDDEN_HOST", "Unexpected redirect");
    }

    const bytes = await readStreamWithByteCap(
      response.body,
      maxBytes,
      timed.signal
    );
    const text = new TextDecoder().decode(bytes);
    const parsed = text.length > 0 ? safeJsonParse<T>(text) : { ok: false as const, error: "Empty" };

    return {
      ok: response.ok,
      status: response.status,
      data: parsed.ok ? parsed.value : null,
    };
  } catch (err) {
    if (err instanceof HttpPrimitiveError) {
      if (err.code === "CLIENT_ABORTED" && timed.didTimeout()) {
        throw new HttpPrimitiveError("UPSTREAM_TIMEOUT", "Request timed out");
      }
      throw err;
    }
    if (timed.didTimeout()) {
      throw new HttpPrimitiveError("UPSTREAM_TIMEOUT", "Request timed out");
    }
    if (
      options.signal?.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted");
    }
    throw new HttpPrimitiveError("UPSTREAM_BAD_GATEWAY", "Network request failed");
  } finally {
    timed.cleanup();
  }
}

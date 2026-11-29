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

/**
 * Incrementally streams a ReadableStream<Uint8Array> enforcing a strict maxBytes cap.
 * Immediately cancels the stream reader the moment maxBytes is exceeded.
 */
export async function readStreamWithByteCap(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (!stream) {
    return new Uint8Array(0);
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new HttpPrimitiveError("CLIENT_ABORTED", "Request aborted");
      }

      const { done, value } = await reader.read();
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
    const response = await fetch(validated.url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: timed.signal,
      headers: {
        "User-Agent": "FMK-Game/1.0",
        ...(options.headers ?? {}),
      },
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
    }

    const bytes = await readStreamWithByteCap(
      response.body,
      maxBytes,
      timed.signal
    );

    return {
      bytes,
      contentType: resolvedContentType,
      status: response.status,
    };
  } catch (err) {
    if (err instanceof HttpPrimitiveError) {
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

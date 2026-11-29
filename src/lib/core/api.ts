import { NextResponse } from "next/server";
import {
  SECURITY_LIMITS,
  getHttpStatusForApiError,
  type ApiErrorCode,
} from "@/lib/state";
import { HttpPrimitiveError, readStreamWithByteCap } from "./http";
import { safeJsonParse } from "./safe-map";

/**
 * Canonical API error with safe public message and live-mapped HTTP status.
 */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly httpStatus: number;
  readonly publicMessage: string;

  constructor(code: ApiErrorCode, publicMessage: string) {
    super(publicMessage);
    this.name = "ApiError";
    this.code = code;
    this.httpStatus = getHttpStatusForApiError(code);
    this.publicMessage = publicMessage;
  }
}

/**
 * Streaming bounded JSON body reader for Next.js API route handlers.
 * Reads incrementally via `request.body.getReader()` and cancels the stream
 * immediately if bytes exceed `maxBytes` — never calls `request.text()` or
 * `request.json()` before verifying size.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number = SECURITY_LIMITS.AI_REQUEST_MAX_BYTES,
  signal: AbortSignal | undefined = request.signal
): Promise<unknown> {
  if (signal?.aborted) {
    await request.body?.cancel().catch(() => undefined);
    throw new ApiError("CLIENT_ABORTED", "Request was cancelled");
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await request.body?.cancel().catch(() => undefined);
      throw new ApiError(
        "PAYLOAD_TOO_LARGE",
        `Request payload exceeds maximum allowed size (${maxBytes} bytes)`
      );
    }
  }

  let bytes: Uint8Array;
  try {
    bytes = await readStreamWithByteCap(request.body, maxBytes, signal);
  } catch (err) {
    if (err instanceof HttpPrimitiveError) {
      if (err.code === "PAYLOAD_TOO_LARGE") {
        throw new ApiError(
          "PAYLOAD_TOO_LARGE",
          `Request payload exceeds maximum allowed size (${maxBytes} bytes)`
        );
      }
      if (err.code === "CLIENT_ABORTED") {
        throw new ApiError("CLIENT_ABORTED", "Request was cancelled");
      }
    }
    if (
      signal?.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw new ApiError("CLIENT_ABORTED", "Request was cancelled");
    }
    throw new ApiError("BAD_REQUEST", "Failed to read request body");
  }

  if (bytes.byteLength === 0) {
    throw new ApiError("BAD_REQUEST", "Request body is required");
  }

  const rawText = new TextDecoder().decode(bytes);
  const parsed = safeJsonParse<unknown>(rawText);
  if (!parsed.ok) {
    throw new ApiError("BAD_REQUEST", "Invalid JSON request body");
  }
  return parsed.value;
}

function extractNumericStatus(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const candidate = (err as { status?: unknown; statusCode?: unknown }).status ??
    (err as { statusCode?: unknown }).statusCode;
  return typeof candidate === "number" && Number.isFinite(candidate)
    ? candidate
    : null;
}

/**
 * Classifies an unknown error into a safe public ApiError without leaking
 * API keys, internal stack traces, or raw upstream diagnostics.
 */
export function classifyApiError(
  error: unknown,
  options: { signal?: AbortSignal; didTimeout?: boolean } = {}
): ApiError {
  if (error instanceof ApiError) {
    if (error.code === "CLIENT_ABORTED" && options.didTimeout) {
      return new ApiError("UPSTREAM_TIMEOUT", "Upstream service timed out");
    }
    return error;
  }

  if (error instanceof HttpPrimitiveError) {
    if (error.code === "CLIENT_ABORTED" && options.didTimeout) {
      return new ApiError("UPSTREAM_TIMEOUT", "Upstream service timed out");
    }
    return new ApiError(error.code, error.message);
  }

  if (options.didTimeout) {
    return new ApiError("UPSTREAM_TIMEOUT", "Upstream service timed out");
  }

  if (
    options.signal?.aborted ||
    (error instanceof Error && error.name === "AbortError")
  ) {
    return new ApiError("CLIENT_ABORTED", "Request was cancelled");
  }

  const status = extractNumericStatus(error);
  if (status === 429) {
    return new ApiError(
      "RATE_LIMITED",
      "Rate limit exceeded. Please try again shortly."
    );
  }
  if (status === 408 || status === 504) {
    return new ApiError("UPSTREAM_TIMEOUT", "Upstream service timed out");
  }
  if (status !== null && status >= 500) {
    return new ApiError("UPSTREAM_BAD_GATEWAY", "Upstream AI provider error");
  }

  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    if (lower.includes("timed out") || lower.includes("timeout")) {
      return new ApiError("UPSTREAM_TIMEOUT", "Upstream service timed out");
    }
    if (lower.includes("abort") || lower.includes("cancel")) {
      return new ApiError("CLIENT_ABORTED", "Request was cancelled");
    }
    if (lower.includes("rate limit") || lower.includes("quota") || lower.includes("429")) {
      return new ApiError(
        "RATE_LIMITED",
        "Rate limit exceeded. Please try again shortly."
      );
    }
    if (lower.includes("api_key") || lower.includes("not configured")) {
      return new ApiError("SERVICE_UNAVAILABLE", "AI service is not configured");
    }
  }

  return new ApiError("UPSTREAM_BAD_GATEWAY", "Upstream service request failed");
}

/**
 * Builds a consistent JSON error NextResponse using the canonical status table.
 */
export function apiErrorResponse(
  error: ApiError,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    {
      error: error.publicMessage,
      code: error.code,
    },
    {
      status: error.httpStatus,
      headers: {
        "X-Content-Type-Options": "nosniff",
        ...(extraHeaders ?? {}),
      },
    }
  );
}

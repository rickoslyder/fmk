import { NextRequest, NextResponse } from "next/server";
import {
  IMAGE_PROXY_RESPONSE_HEADERS,
  SECURITY_LIMITS,
} from "@/lib/state";
import {
  ApiError,
  apiErrorResponse,
  classifyApiError,
  fetchExternalBytes,
} from "@/lib/core";

const PROXY_ERROR_HEADERS = {
  "X-Content-Type-Options": IMAGE_PROXY_RESPONSE_HEADERS["X-Content-Type-Options"],
  "Content-Security-Policy": IMAGE_PROXY_RESPONSE_HEADERS["Content-Security-Policy"],
  "Referrer-Policy": IMAGE_PROXY_RESPONSE_HEADERS["Referrer-Policy"],
} as const;

/**
 * Hardened image proxy endpoint.
 * Enforces HTTPS-only, default port, exact host allowlist, manual redirects (rejected),
 * raster-only MIME allowlist + binary magic-byte & non-empty verification (blocking
 * SVG/HTML XSS and MIME spoofing), streaming byte cap, and sandboxed headers.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl.searchParams.get("url");

  if (!url || url.trim().length === 0) {
    return apiErrorResponse(
      new ApiError("BAD_REQUEST", "Missing url parameter"),
      PROXY_ERROR_HEADERS
    );
  }

  try {
    const result = await fetchExternalBytes(url, {
      policy: "image-proxy",
      maxBytes: SECURITY_LIMITS.IMAGE_PROXY_MAX_BYTES,
      timeoutMs: SECURITY_LIMITS.HTTP_DEFAULT_TIMEOUT_MS,
      signal: request.signal,
      requireRasterImageMime: true,
    });

    if (result.bytes.byteLength === 0) {
      return apiErrorResponse(
        new ApiError("UNSUPPORTED_MEDIA_TYPE", "Image response body is empty"),
        PROXY_ERROR_HEADERS
      );
    }

    const base64 = Buffer.from(result.bytes).toString("base64");
    const dataUrl = `data:${result.contentType};base64,${base64}`;

    return NextResponse.json(
      {
        success: true,
        dataUrl,
        contentType: result.contentType,
        size: result.bytes.byteLength,
      },
      {
        status: 200,
        headers: IMAGE_PROXY_RESPONSE_HEADERS,
      }
    );
  } catch (error) {
    const classified = classifyApiError(error, { signal: request.signal });
    return apiErrorResponse(classified, PROXY_ERROR_HEADERS);
  }
}

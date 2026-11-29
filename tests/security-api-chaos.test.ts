import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as proxyGet } from "@/app/api/images/proxy/route";
import { POST as aiGeneratePost } from "@/app/api/ai/generate/route";
import { POST as aiValidatePost } from "@/app/api/ai/validate/route";
import { sanitizeImageSrc, safeJsonParse } from "@/lib/core";
import { SECURITY_LIMITS } from "@/lib/state";
import { getTMDBImageUrl } from "@/lib/images/tmdb";
import { getWikidataImage } from "@/lib/images/wikipedia";
import {
  encodeSharePayload,
  decodeSharePayload,
  validateShareUrl,
  shareContent,
  type SharePayload,
} from "@/lib/share";

function makeChunkedStream(
  chunkSize: number,
  chunkCount: number,
  onCancel: () => void
): ReadableStream<Uint8Array> {
  let emitted = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (emitted >= chunkCount) {
        controller.close();
        return;
      }
      emitted += 1;
      controller.enqueue(new Uint8Array(chunkSize).fill(0x41));
    },
    cancel() {
      onCancel();
    },
  });
}

describe("Security & Chaos: Image Proxy SSRF, Redirect, MIME & Byte-Cap Guards", () => {
  const blockedUrls = [
    // Substring & domain spoofing attacks
    "https://image.tmdb.org.evil.com/t/p/w342/x.jpg",
    "https://evil-upload.wikimedia.org/x.jpg",
    "https://en.wikipedia.org./x.jpg",
    "https://sub.image.tmdb.org/x.jpg",
    // Non-HTTPS schemes
    "http://image.tmdb.org/t/p/w342/x.jpg",
    "file:///etc/passwd",
    "ftp://image.tmdb.org/x.jpg",
    "javascript:alert(1)",
    // Internal / loopback / metadata targets
    "https://127.0.0.1/x.jpg",
    "https://localhost/x.jpg",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/x.jpg",
    // Non-default ports & credential smuggling
    "https://image.tmdb.org:8443/x.jpg",
    "https://image.tmdb.org:80/x.jpg",
    "https://image.tmdb.org:6379/x.jpg",
    "https://user:pass@image.tmdb.org/x.jpg",
  ];

  for (const target of blockedUrls) {
    it(`rejects disallowed proxy target: ${target}`, async () => {
      const origFetch = globalThis.fetch;
      let fetchCalled = false;
      globalThis.fetch = (async () => {
        fetchCalled = true;
        return new Response("should not happen", { status: 200 });
      }) as typeof fetch;

      try {
        const req = new NextRequest(
          `http://localhost:3000/api/images/proxy?url=${encodeURIComponent(target)}`
        );
        const res = await proxyGet(req);
        assert.equal(res.status, 403);
        assert.equal(fetchCalled, false, "fetch must not execute for blocked URL");
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(
          res.headers.get("content-security-policy"),
          "default-src 'none'; sandbox"
        );
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  }

  it("enforces redirect: 'manual' and rejects 302 redirects to internal metadata IPs", async () => {
    const origFetch = globalThis.fetch;
    let observedRedirect: RequestRedirect | undefined;
    let bodyCancelled = false;

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      observedRedirect = init?.redirect;
      const stream = makeChunkedStream(16, 1, () => {
        bodyCancelled = true;
      });
      return new Response(stream, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      });
    }) as typeof fetch;

    try {
      const req = new NextRequest(
        "http://localhost:3000/api/images/proxy?url=" +
          encodeURIComponent("https://en.wikipedia.org/wiki/Special:Redirect")
      );
      const res = await proxyGet(req);
      assert.equal(observedRedirect, "manual");
      assert.equal(res.status, 403);
      assert.equal(bodyCancelled, true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("blocks image/svg+xml, text/html, and missing Content-Type with 415 and cancels body", async () => {
    const badContentTypes = [
      "image/svg+xml",
      "image/svg+xml; charset=utf-8",
      "text/html; charset=utf-8",
      "application/javascript",
      "",
    ];

    for (const ct of badContentTypes) {
      const origFetch = globalThis.fetch;
      let bodyCancelled = false;

      globalThis.fetch = (async () => {
        const stream = makeChunkedStream(32, 1, () => {
          bodyCancelled = true;
        });
        const headers: Record<string, string> = ct ? { "content-type": ct } : {};
        return new Response(stream, { status: 200, headers });
      }) as typeof fetch;

      try {
        const req = new NextRequest(
          "http://localhost:3000/api/images/proxy?url=" +
            encodeURIComponent("https://upload.wikimedia.org/wikipedia/commons/x.svg")
        );
        const res = await proxyGet(req);
        assert.equal(res.status, 415, `expected 415 for Content-Type '${ct}'`);
        assert.equal(bodyCancelled, true);
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  });

  it("cancels oversized streaming image response without Content-Length and returns 413", async () => {
    const origFetch = globalThis.fetch;
    let bodyCancelled = false;

    globalThis.fetch = (async () => {
      // 7 chunks x 1 MiB = 7 MiB > 5 MiB cap, with NO Content-Length header
      const stream = makeChunkedStream(1024 * 1024, 7, () => {
        bodyCancelled = true;
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      });
    }) as typeof fetch;

    try {
      const req = new NextRequest(
        "http://localhost:3000/api/images/proxy?url=" +
          encodeURIComponent("https://image.tmdb.org/t/p/w500/huge.jpg")
      );
      const res = await proxyGet(req);
      assert.equal(res.status, 413);
      assert.equal(bodyCancelled, true, "stream reader must be cancelled on oversize");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("sets nosniff, CSP sandbox, and Cache-Control on valid raster image response", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        status: 200,
        headers: { "content-type": "image/jpeg; charset=binary" },
      })) as typeof fetch;

    try {
      const req = new NextRequest(
        "http://localhost:3000/api/images/proxy?url=" +
          encodeURIComponent("https://image.tmdb.org/t/p/w342/valid.jpg")
      );
      const res = await proxyGet(req);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(
        res.headers.get("content-security-policy"),
        "default-src 'none'; sandbox"
      );
      assert.ok(res.headers.get("cache-control")?.includes("max-age="));
      const body = await res.json();
      assert.equal(body.contentType, "image/jpeg");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("Security & Chaos: AI Route Bounded Streaming Reader & Validation", () => {
  it("cancels chunked >64KiB body stream on /api/ai/generate and returns 413", async () => {
    let cancelled = false;
    const oversizedChunks = Math.ceil(SECURITY_LIMITS.AI_REQUEST_MAX_BYTES / 8192) + 3;
    const stream = makeChunkedStream(8192, oversizedChunks, () => {
      cancelled = true;
    });

    const req = new NextRequest("http://localhost:3000/api/ai/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      // @ts-expect-error duplex is required by undici for ReadableStream bodies
      duplex: "half",
    });

    const res = await aiGeneratePost(req);
    assert.equal(res.status, 413);
    assert.equal(cancelled, true);
    const body = await res.json();
    assert.equal(body.code, "PAYLOAD_TOO_LARGE");
    assert.equal("debug" in body, false);
    assert.equal("stack" in body, false);
  });

  it("cancels chunked >64KiB body stream on /api/ai/validate and returns 413", async () => {
    let cancelled = false;
    const oversizedChunks = Math.ceil(SECURITY_LIMITS.AI_REQUEST_MAX_BYTES / 8192) + 3;
    const stream = makeChunkedStream(8192, oversizedChunks, () => {
      cancelled = true;
    });

    const req = new NextRequest("http://localhost:3000/api/ai/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      // @ts-expect-error duplex is required by undici for ReadableStream bodies
      duplex: "half",
    });

    const res = await aiValidatePost(req);
    assert.equal(res.status, 413);
    assert.equal(cancelled, true);
  });

  it("rejects invalid counts, age ranges, malformed JSON, and aborted requests cleanly", async () => {
    const badPayloads = [
      "{not-json",
      JSON.stringify({ prompt: "90s actors", count: 999 }),
      JSON.stringify({ prompt: "90s actors", count: -1 }),
      JSON.stringify({ prompt: "x".repeat(600) }),
      JSON.stringify({ prompt: "90s actors", ageRange: [60, 20] }),
      JSON.stringify({ prompt: "90s actors", genderFilter: ["alien"] }),
    ];

    for (const payload of badPayloads) {
      const req = new NextRequest("http://localhost:3000/api/ai/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
      });
      const res = await aiGeneratePost(req);
      assert.equal(res.status, 400, `expected 400 for payload: ${payload.slice(0, 60)}`);
      const body = await res.json();
      assert.equal("debug" in body, false);
      assert.equal("stack" in body, false);
    }

    // Pre-aborted signal returns 499
    const controller = new AbortController();
    controller.abort();
    const abortedReq = new NextRequest("http://localhost:3000/api/ai/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "90s actors" }),
      signal: controller.signal,
    });
    const abortedRes = await aiGeneratePost(abortedReq);
    assert.equal(abortedRes.status, 499);
  });
});

describe("Security: Share Codec, Image Sanitizers, Prototype Pollution & SPARQL Guards", () => {
  it("round-trips valid share payloads and blocks XSS URLs, oversized tokens, and prototype keys", async () => {
    const valid: SharePayload = {
      v: 1,
      categoryName: "Movie Stars",
      rounds: [
        {
          assignments: [
            { personName: "Alice", assignment: "fuck" },
            { personName: "Bob", assignment: "marry" },
            { personName: "Charlie", assignment: "kill" },
          ],
        },
      ],
      url: "https://fmk.app/play",
    };

    const token = encodeSharePayload(valid);
    const decoded = decodeSharePayload(token);
    assert.equal(decoded.ok, true);
    if (decoded.ok) {
      assert.deepEqual(decoded.payload, valid);
    }

    // Reject javascript: URL in shareContent and decodeSharePayload
    assert.equal(validateShareUrl("javascript:alert(1)"), null);
    assert.equal(validateShareUrl("data:text/html,<script>alert(1)</script>"), null);
    assert.equal(validateShareUrl("http://fmk.app"), null);
    const badShare = await shareContent("FMK", "test", "javascript:alert(1)");
    assert.equal(badShare.success, false);

    // Reject oversized encoded share token before decoding
    const hugeToken = "A".repeat(30_000);
    assert.equal(decodeSharePayload(hugeToken).ok, false);

    // Prototype pollution payload decoded safely without polluting Object.prototype
    const rawPoison = JSON.stringify({
      v: 1,
      categoryName: "Safe",
      __proto__: { polluted: true },
      constructor: { prototype: { polluted: true } },
      rounds: [
        {
          assignments: [
            { personName: "A", assignment: "fuck" },
            { personName: "B", assignment: "marry" },
            { personName: "C", assignment: "kill" },
          ],
        },
      ],
    });
    const poisonToken = Buffer.from(rawPoison, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    const decodedPoison = decodeSharePayload(poisonToken);
    assert.equal(decodedPoison.ok, true);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // Duplicate FMK slot inside shared round rejected
    const dupSlotToken = Buffer.from(
      JSON.stringify({
        v: 1,
        categoryName: "Bad",
        rounds: [
          {
            assignments: [
              { personName: "A", assignment: "fuck" },
              { personName: "B", assignment: "fuck" },
              { personName: "C", assignment: "kill" },
            ],
          },
        ],
      }),
      "utf8"
    )
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    assert.equal(decodeSharePayload(dupSlotToken).ok, false);
  });

  it("sanitizes image sources and blocks SVG data URLs, SPARQL injection, and TMDB path traversal", async () => {
    assert.ok(sanitizeImageSrc("data:image/png;base64,iVBORw0KGgo="));
    assert.ok(sanitizeImageSrc("https://image.tmdb.org/t/p/w342/a.jpg"));
    assert.equal(sanitizeImageSrc("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), null);
    assert.equal(sanitizeImageSrc("data:text/html;base64,PHNjcmlwdD4="), null);
    assert.equal(sanitizeImageSrc("javascript:alert(1)"), null);
    assert.equal(sanitizeImageSrc("https://evil.example/a.jpg"), null);

    // TMDB path validation
    assert.equal(getTMDBImageUrl("/../etc/passwd"), null);
    assert.equal(getTMDBImageUrl("//evil.com/x.jpg"), null);
    assert.equal(getTMDBImageUrl("/x.jpg?foo=bar"), null);
    assert.equal(
      getTMDBImageUrl("/valid_photo-1.jpg", "w342"),
      "https://image.tmdb.org/t/p/w342/valid_photo-1.jpg"
    );

    // Wikidata SPARQL injection blocked before fetch
    const origFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      const injected = await getWikidataImage("Q42} ; DROP ALL #");
      assert.equal(injected, null);
      assert.equal(called, false);
    } finally {
      globalThis.fetch = origFetch;
    }

    // safeJsonParse strips __proto__ / constructor / prototype
    const parsed = safeJsonParse<Record<string, unknown>>(
      '{"ok":1,"__proto__":{"x":1},"constructor":{"y":2},"prototype":{"z":3}}'
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(Object.hasOwn(parsed.value, "__proto__"), false);
      assert.equal(Object.hasOwn(parsed.value, "constructor"), false);
      assert.equal(Object.hasOwn(parsed.value, "prototype"), false);
      assert.equal(parsed.value.ok, 1);
    }
  });
});

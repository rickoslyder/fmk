import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as proxyGet } from "@/app/api/images/proxy/route";
import { POST as aiGeneratePost } from "@/app/api/ai/generate/route";
import { POST as aiValidatePost } from "@/app/api/ai/validate/route";

describe("Characterization: API Routes", () => {
  it("image proxy returns 400 when url param is missing", async () => {
    const req = new NextRequest("http://localhost:3000/api/images/proxy");
    const res = await proxyGet(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(typeof body.error === "string");
  });

  it("image proxy returns 403 for disallowed host", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/images/proxy?url=" +
        encodeURIComponent("https://example.com/photo.jpg")
    );
    const res = await proxyGet(req);
    assert.equal(res.status, 403);
  });

  it("image proxy proxies allowlisted image as base64 dataUrl", async () => {
    const origFetch = globalThis.fetch;
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    globalThis.fetch = (async () =>
      new Response(pngBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      })) as typeof fetch;

    try {
      const req = new NextRequest(
        "http://localhost:3000/api/images/proxy?url=" +
          encodeURIComponent("https://image.tmdb.org/t/p/w342/sample.png")
      );
      const res = await proxyGet(req);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.contentType, "image/png");
      assert.equal(body.size, pngBytes.length);
      assert.ok(body.dataUrl.startsWith("data:image/png;base64,"));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("AI generate returns 400 for short/missing prompt and 503 when unconfigured", async () => {
    const badReq = new NextRequest("http://localhost:3000/api/ai/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "ab" }),
    });
    const badRes = await aiGeneratePost(badReq);
    assert.equal(badRes.status, 400);

    const prevGoogle = process.env.GOOGLE_AI_API_KEY;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    delete process.env.GOOGLE_AI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const req = new NextRequest("http://localhost:3000/api/ai/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "90s sitcom actors", count: 10 }),
      });
      const res = await aiGeneratePost(req);
      assert.equal(res.status, 503);
    } finally {
      if (prevGoogle !== undefined) process.env.GOOGLE_AI_API_KEY = prevGoogle;
      if (prevAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropic;
    }
  });

  it("AI validate returns 400 for missing fields and 503 when unconfigured", async () => {
    const badReq = new NextRequest("http://localhost:3000/api/ai/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryDescription: "", people: [] }),
    });
    const badRes = await aiValidatePost(badReq);
    assert.equal(badRes.status, 400);

    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const req = new NextRequest("http://localhost:3000/api/ai/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          categoryDescription: "90s actors",
          people: [{ name: "Keanu Reeves", gender: "male", birthYear: 1964 }],
        }),
      });
      const res = await aiValidatePost(req);
      assert.equal(res.status, 503);
    } finally {
      if (prevAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropic;
    }
  });
});

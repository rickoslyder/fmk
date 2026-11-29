import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as proxyGet } from "@/app/api/images/proxy/route";
import { POST as aiGeneratePost } from "@/app/api/ai/generate/route";
import { POST as aiValidatePost } from "@/app/api/ai/validate/route";
import {
  HttpPrimitiveError,
  classifyApiError,
  createTimedAbortSignal,
  fetchExternalJson,
  matchesRasterImageMagicBytes,
  readBoundedJsonBody,
  readStreamWithByteCap,
} from "@/lib/core";
import {
  IMAGE_FETCH_STATES,
  SECURITY_LIMITS,
  canStartRoundPhase,
  canTransitionGamePhase,
  canTransitionImageFetchState,
} from "@/lib/state";
import {
  gameReducer,
  initialGameState,
  filterPeople,
  hasEnoughPeople,
  selectThreePeople,
} from "@/lib/game";
import { searchPerson } from "@/lib/images/tmdb";
import { getWikipediaImage } from "@/lib/images/wikipedia";
import {
  clearAllData,
  createSingleFlightInitializer,
  getDatabaseInitState,
  initializeDatabase,
  resetPreferencesInitializer,
} from "@/lib/db/init";
import {
  getSeedInitState,
  resetSeedInitializer,
  seedCategories,
} from "@/lib/db/seed";
import { db } from "@/lib/db/schema";
import {
  isBackupFileSizeAllowed,
  parseAndValidateBackupJson,
} from "@/lib/db/backup";
import { resolveNextImageFetchStatus } from "@/hooks/usePersonImage";
import { decodeSharePayload, encodeSharePayload } from "@/lib/share";
import type { Person, TimerConfig } from "@/types";

const DEFAULT_TIMER: TimerConfig = {
  enabled: false,
  decisionTime: 30,
  discussionTime: 0,
  tickSound: true,
};

function makePerson(id: string): Person {
  return {
    id,
    name: `Person ${id}`,
    gender: "female",
    birthYear: 1990,
    categoryId: "test",
  };
}

describe("Cold-Review #1: Browser CORS Simple-Request Compliance", () => {
  it("omits User-Agent header in browser runtime (window defined) for TMDB & Wikipedia fetches", async () => {
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origTmdbKey = process.env.TMDB_API_KEY;
    const capturedInits: Array<RequestInit | undefined> = [];

    process.env.TMDB_API_KEY = "test-tmdb-key";
    (globalThis as Record<string, unknown>).window = {};

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      capturedInits.push(init);
      return new Response(
        JSON.stringify({
          results: [{ id: 1, name: "Keanu Reeves", profile_path: "/k.jpg", known_for_department: "Acting", popularity: 10 }],
          query: {
            pages: {
              "1": {
                pageid: 1,
                title: "Keanu Reeves",
                thumbnail: {
                  source: "https://upload.wikimedia.org/wikipedia/commons/k.jpg",
                  width: 400,
                  height: 400,
                },
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as typeof fetch;

    try {
      await fetchExternalJson("https://api.themoviedb.org/3/search/person?query=test");
      const tmdbPerson = await searchPerson("Keanu Reeves");
      const wikiImg = await getWikipediaImage("Keanu Reeves");

      assert.ok(tmdbPerson);
      assert.equal(wikiImg, "https://upload.wikimedia.org/wikipedia/commons/k.jpg");
      assert.equal(capturedInits.length, 3);

      for (const init of capturedInits) {
        assert.equal(
          init?.headers,
          undefined,
          `browser GET request must omit headers to stay CORS-simple, got: ${JSON.stringify(init?.headers)}`
        );
      }
    } finally {
      globalThis.fetch = origFetch;
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
      if (origTmdbKey === undefined) {
        delete process.env.TMDB_API_KEY;
      } else {
        process.env.TMDB_API_KEY = origTmdbKey;
      }
    }
  });

  it("attaches FMK User-Agent header in server runtime (window undefined)", async () => {
    const origFetch = globalThis.fetch;
    let observedHeaders: HeadersInit | undefined;

    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      observedHeaders = init?.headers;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    try {
      assert.equal(typeof (globalThis as Record<string, unknown>).window, "undefined");
      await fetchExternalJson("https://api.themoviedb.org/3/configuration");
      const headersRecord = observedHeaders as Record<string, string> | undefined;
      assert.equal(headersRecord?.["User-Agent"], "FMK-Game/1.0");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("Cold-Review #2: Image Proxy Magic-Byte & Non-Empty Verification", () => {
  it("rejects disguised SVG, HTML, mismatched magic bytes, and 0-byte payloads with 415", async () => {
    const enc = new TextEncoder();
    const cases: Array<{ label: string; contentType: string; body: Uint8Array; headers?: Record<string, string> }> = [
      {
        label: "SVG disguised as image/jpeg",
        contentType: "image/jpeg",
        body: enc.encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'),
      },
      {
        label: "HTML disguised as image/png",
        contentType: "image/png",
        body: enc.encode("<!doctype html><html><body>Not an image</body></html>"),
      },
      {
        label: "0-byte body without Content-Length",
        contentType: "image/jpeg",
        body: new Uint8Array(0),
      },
      {
        label: "0-byte body with Content-Length: 0",
        contentType: "image/png",
        body: new Uint8Array(0),
        headers: { "content-length": "0" },
      },
      {
        label: "PNG bytes disguised as image/jpeg",
        contentType: "image/jpeg",
        body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      },
      {
        label: "MP4 ftypisom disguised as image/avif",
        contentType: "image/avif",
        body: new Uint8Array([
          0x00, 0x00, 0x00, 0x14,
          0x66, 0x74, 0x79, 0x70, // ftyp
          0x69, 0x73, 0x6f, 0x6d, // isom
          0x00, 0x00, 0x02, 0x00,
          0x69, 0x73, 0x6f, 0x6d,
        ]),
      },
    ];

    for (const tc of cases) {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(Buffer.from(tc.body), {
          status: 200,
          headers: { "content-type": tc.contentType, ...(tc.headers ?? {}) },
        })) as typeof fetch;

      try {
        const req = new NextRequest(
          "http://localhost:3000/api/images/proxy?url=" +
            encodeURIComponent("https://image.tmdb.org/t/p/w342/fake.jpg")
        );
        const res = await proxyGet(req);
        assert.equal(res.status, 415, `Expected 415 for ${tc.label}, got ${res.status}`);
        const json = await res.json();
        assert.equal(json.code, "UNSUPPORTED_MEDIA_TYPE");
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  });

  it("accepts valid magic-byte payloads for JPEG, PNG, GIF87a/GIF89a, WebP, and AVIF", async () => {
    const validCases: Array<{ mime: string; bytes: Uint8Array }> = [
      { mime: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]) },
      { mime: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
      { mime: "image/gif", bytes: new TextEncoder().encode("GIF87a\x01\x00") },
      { mime: "image/gif", bytes: new TextEncoder().encode("GIF89a\x01\x00") },
      { mime: "image/webp", bytes: new TextEncoder().encode("RIFF\x24\x00\x00\x00WEBPVP8 ") },
      {
        mime: "image/avif",
        bytes: new Uint8Array([
          0x00, 0x00, 0x00, 0x10,
          0x66, 0x74, 0x79, 0x70, // ftyp
          0x61, 0x76, 0x69, 0x66, // avif
          0x00, 0x00, 0x00, 0x00,
        ]),
      },
      {
        mime: "image/avif",
        bytes: new Uint8Array([
          0x00, 0x00, 0x00, 0x10,
          0x66, 0x74, 0x79, 0x70, // ftyp
          0x61, 0x76, 0x69, 0x73, // avis
          0x00, 0x00, 0x00, 0x00,
        ]),
      },
    ];

    for (const tc of validCases) {
      assert.equal(matchesRasterImageMagicBytes(tc.bytes, tc.mime), true);
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(Buffer.from(tc.bytes), {
          status: 200,
          headers: { "content-type": tc.mime },
        })) as typeof fetch;

      try {
        const req = new NextRequest(
          "http://localhost:3000/api/images/proxy?url=" +
            encodeURIComponent("https://image.tmdb.org/t/p/w342/valid.img")
        );
        const res = await proxyGet(req);
        assert.equal(res.status, 200, `Expected 200 for ${tc.mime}`);
      } finally {
        globalThis.fetch = origFetch;
      }
    }
  });
});

describe("Cold-Review #3: Stalled-Stream Abort & AI Body-Read Timeout", () => {
  it("cancels reader and rejects immediately when AbortSignal fires on a stalled stream", async () => {
    let streamCancelled = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {
          // Intentionally never resolves to simulate a stalled slowloris stream
        });
      },
      cancel() {
        streamCancelled = true;
      },
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30);
    const t0 = Date.now();

    try {
      await assert.rejects(
        readStreamWithByteCap(stalledStream, 1024, controller.signal),
        (err: unknown) =>
          err instanceof HttpPrimitiveError && err.code === "CLIENT_ABORTED"
      );
      const elapsedMs = Date.now() - t0;
      assert.ok(elapsedMs < 500, `Expected prompt abort rejection, took ${elapsedMs}ms`);
      assert.equal(streamCancelled, true, "Stalled stream reader must be cancelled on abort");
    } finally {
      clearTimeout(timer);
    }
  });

  it("aborts stalled request bodies in /api/ai/generate, /api/ai/validate, and timed readBoundedJsonBody", async () => {
    // 1. Timed AbortSignal bounds readBoundedJsonBody and classifies as 504 UPSTREAM_TIMEOUT
    let timedCancelled = false;
    const stalledTimed = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {});
      },
      cancel() {
        timedCancelled = true;
      },
    });
    const slowReq = new Request("http://localhost:3000/api/ai/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stalledTimed,
      // @ts-expect-error duplex required by undici for ReadableStream body
      duplex: "half",
    });

    const timed = createTimedAbortSignal(undefined, 35);
    try {
      let caught: unknown;
      try {
        await readBoundedJsonBody(slowReq, SECURITY_LIMITS.AI_REQUEST_MAX_BYTES, timed.signal);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, "Expected stalled readBoundedJsonBody to reject on timeout");
      assert.equal(timedCancelled, true);
      const classified = classifyApiError(caught, {
        signal: slowReq.signal,
        didTimeout: timed.didTimeout(),
      });
      assert.equal(classified.code, "UPSTREAM_TIMEOUT");
      assert.equal(classified.httpStatus, 504);
    } finally {
      timed.cleanup();
    }

    // 2. Both /api/ai/generate and /api/ai/validate cancel stalled bodies when caller aborts mid-read
    for (const [label, handler] of [
      ["generate", aiGeneratePost],
      ["validate", aiValidatePost],
    ] as const) {
      let cancelled = false;
      const stalled = new ReadableStream<Uint8Array>({
        pull() {
          return new Promise<void>(() => {});
        },
        cancel() {
          cancelled = true;
        },
      });
      const ac = new AbortController();
      const abortTimer = setTimeout(() => ac.abort(), 30);

      try {
        const req = new NextRequest(`http://localhost:3000/api/ai/${label}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: stalled,
          signal: ac.signal,
          // @ts-expect-error duplex required by undici for ReadableStream body
          duplex: "half",
        });
        const res = await handler(req);
        assert.equal(res.status, 499, `${label} must return 499 on stalled-body abort`);
        assert.equal(cancelled, true, `${label} must cancel stalled stream on abort`);
      } finally {
        clearTimeout(abortTimer);
      }
    }
  });
});

describe("Cold-Review #5 & #13: SET_ROUND_PEOPLE During Playing & NEXT_ROUND During Reviewing", () => {
  it("forbids SET_ROUND_PEOPLE during active playing phase, preserving active round & pool", () => {
    const [p1, p2, p3, p4, p5, p6] = ["p1", "p2", "p3", "p4", "p5", "p6"].map(makePerson);

    assert.equal(canStartRoundPhase("selecting"), true);
    assert.equal(canStartRoundPhase("playing"), false);
    assert.equal(canTransitionGamePhase("playing", "playing"), false);

    let state = gameReducer(initialGameState, {
      type: "START_GAME",
      payload: {
        categoryId: "test",
        categoryName: "Test",
        mode: "solo",
        players: [{ id: "solo", name: "Player" }],
        timerConfig: DEFAULT_TIMER,
      },
    });
    state = gameReducer(state, { type: "SET_ROUND_PEOPLE", payload: [p1, p2, p3] });
    state = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p1, assignment: "fuck" },
    });

    const attemptedOverwrite = gameReducer(state, {
      type: "SET_ROUND_PEOPLE",
      payload: [p4, p5, p6],
    });
    assert.ok(attemptedOverwrite.error, "Expected error rejecting overwrite during playing");
    assert.equal(attemptedOverwrite.status, "playing");
    assert.equal(attemptedOverwrite.usedPersonIds.size, 3);
    assert.deepEqual(
      attemptedOverwrite.currentRound?.people.map((p) => p.id),
      ["p1", "p2", "p3"]
    );
    assert.equal(attemptedOverwrite.currentRound?.assignments.length, 1);
  });

  it("prevents NEXT_ROUND from silently discarding an unrecorded reviewing round", () => {
    const [p1, p2, p3] = ["p1", "p2", "p3"].map(makePerson);
    let state = gameReducer(initialGameState, {
      type: "START_GAME",
      payload: {
        categoryId: "test",
        categoryName: "Test",
        mode: "solo",
        players: [{ id: "solo", name: "Player" }],
        timerConfig: DEFAULT_TIMER,
      },
    });
    state = gameReducer(state, { type: "SET_ROUND_PEOPLE", payload: [p1, p2, p3] });
    state = gameReducer(state, { type: "ASSIGN_PERSON", payload: { person: p1, assignment: "fuck" } });
    state = gameReducer(state, { type: "ASSIGN_PERSON", payload: { person: p2, assignment: "marry" } });
    state = gameReducer(state, { type: "ASSIGN_PERSON", payload: { person: p3, assignment: "kill" } });
    assert.equal(state.status, "reviewing");

    const blockedNext = gameReducer(state, { type: "NEXT_ROUND" });
    assert.ok(blockedNext.error);
    assert.equal(blockedNext.status, "reviewing");
    assert.ok(blockedNext.currentRound, "Unrecorded reviewing round must not be discarded");
    assert.equal(blockedNext.session?.rounds.length, 0);

    // Completing round records it cleanly, and END_GAME -> NEXT_ROUND still works
    state = gameReducer(state, { type: "COMPLETE_ROUND" });
    assert.equal(state.session?.rounds.length, 1);
    state = gameReducer(state, { type: "END_GAME" });
    assert.equal(state.status, "complete");
    state = gameReducer(state, { type: "NEXT_ROUND" });
    assert.equal(state.status, "selecting");
    assert.equal(state.error, null);
  });
});

describe("Cold-Review #7: Single-Flight DB Initializer Generation Epoch on reset()", () => {
  it("invalidates stale in-flight promises when reset() fires before or during a new run()", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let invocations = 0;

    const init = createSingleFlightInitializer(async () => {
      invocations += 1;
      if (invocations === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      } else if (invocations === 2) {
        await new Promise<void>((resolve) => {
          releaseSecond = resolve;
        });
      }
    });

    // 1. Start Task 1, reset while in-flight, start Task 2
    const p1 = init.run();
    assert.equal(init.getState(), "initializing");
    assert.equal(init.getGeneration(), 0);

    init.reset();
    assert.equal(init.getState(), "uninitialized");
    assert.equal(init.getGeneration(), 1);

    const p2 = init.run();
    assert.equal(init.getState(), "initializing");
    assert.equal(invocations, 2);

    // 2. Stale Task 1 resolves while Task 2 is still pending -> MUST NOT mark ready or drop lock!
    releaseFirst();
    await p1;
    assert.equal(init.getState(), "initializing");

    // 3. A 3rd caller must still join Task 2 (single-flight lock intact)
    const p3 = init.run();
    assert.equal(invocations, 2);

    // 4. Task 2 resolves -> transitions cleanly to ready
    releaseSecond();
    await Promise.all([p2, p3]);
    assert.equal(init.getState(), "ready");
    assert.equal(invocations, 2);
  });

  it("does not throw or transition to ready/failed if stale promise settles while uninitialized or during new run", async () => {
    let resolveStale!: () => void;
    let rejectStale!: (err: Error) => void;
    let callCount = 0;

    const init = createSingleFlightInitializer(async () => {
      callCount += 1;
      if (callCount === 1) {
        await new Promise<void>((resolve) => {
          resolveStale = resolve;
        });
      } else if (callCount === 2) {
        await new Promise<void>((_resolve, reject) => {
          rejectStale = reject;
        });
      }
    });

    // Case A: stale resolve after reset() while still "uninitialized"
    const p1 = init.run();
    init.reset();
    resolveStale();
    await p1;
    assert.equal(init.getState(), "uninitialized");

    // Case B: stale rejection after reset() while newer task runs cleanly
    const p2 = init.run();
    init.reset();
    const p3 = init.run();
    rejectStale(new Error("stale failure"));
    await assert.rejects(p2, /stale failure/);
    await p3;
    assert.equal(init.getState(), "ready");
  });

  it("clearAllData() resets both preferencesInitializer and seedInitializer so re-seeding works", async () => {
    const origTransaction = db.transaction.bind(db);
    let txCalls = 0;

    // Stub db.transaction to simulate successful IndexedDB commits in bare Node
    (db as unknown as { transaction: (...args: unknown[]) => Promise<void> }).transaction =
      async () => {
        txCalls += 1;
      };

    try {
      resetPreferencesInitializer();
      resetSeedInitializer();

      await initializeDatabase();
      await seedCategories();
      assert.equal(getDatabaseInitState(), "ready");
      assert.equal(getSeedInitState(), "ready");
      assert.equal(txCalls, 2);

      // clearAllData must reset BOTH initializers (not leave seedInitializer stuck in "ready")
      await clearAllData();
      assert.equal(getDatabaseInitState(), "uninitialized");
      assert.equal(getSeedInitState(), "uninitialized");
      assert.equal(txCalls, 3);

      // Re-running seedCategories after clearAllData must execute again instead of no-oping
      await seedCategories();
      assert.equal(getSeedInitState(), "ready");
      assert.equal(txCalls, 4);
    } finally {
      (db as unknown as { transaction: typeof db.transaction }).transaction = origTransaction;
      resetPreferencesInitializer();
      resetSeedInitializer();
    }
  });
});

describe("Cold-Review #8: Strict IMAGE_FETCH_TRANSITIONS Enforcement", () => {
  it("blocks direct loaded -> error and error -> loaded jumps without implicit two-hop bypass", () => {
    assert.equal(resolveNextImageFetchStatus("loaded", "error"), "loaded");
    assert.equal(resolveNextImageFetchStatus("error", "loaded"), "error");

    // Verify exact agreement with canonical Lean-exported table for all 16 pairs
    for (const from of IMAGE_FETCH_STATES) {
      for (const to of IMAGE_FETCH_STATES) {
        const expected =
          from === to || canTransitionImageFetchState(from, to) ? to : from;
        assert.equal(
          resolveNextImageFetchStatus(from, to),
          expected,
          `Transition ${from} -> ${to} diverged from IMAGE_FETCH_TRANSITIONS`
        );
      }
    }
  });
});

describe("Cold-Review #9: Pool Deduplication by Person ID", () => {
  it("deduplicates repeated IDs in filterPeople, hasEnoughPeople, and selectThreePeople", () => {
    const p1 = makePerson("dup-1");
    const p2 = makePerson("dup-2");
    const p3 = makePerson("dup-3");
    const opts = {
      excludeIds: new Set<string>(),
      genderFilter: ["female" as const],
      ageRange: [18, 99] as [number, number],
    };

    assert.equal(filterPeople([p1, p1, p2], opts).length, 2);
    assert.equal(hasEnoughPeople([p1, p1, p2], opts), false);
    assert.equal(selectThreePeople([p1, p1, p2], opts), null);

    assert.equal(hasEnoughPeople([p1, p1, p2, p3], opts), true);
    const chosen = selectThreePeople([p1, p1, p2, p3], opts);
    assert.ok(chosen);
    assert.equal(new Set(chosen.map((p) => p.id)).size, 3);
  });
});

describe("Cold-Review #12: Share Base64Url length % 4 === 1 & Encoder Validation", () => {
  it("explicitly rejects invalid base64url tokens with length % 4 === 1", () => {
    for (const badToken of ["A", "AAAAA", "AAAAAAAAA"]) {
      const res = decodeSharePayload(badToken);
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.error, "Malformed base64url share payload");
      }
    }
  });

  it("rejects duplicate FMK slots or wrong assignment count inside encodeSharePayload", () => {
    assert.throws(
      () =>
        encodeSharePayload({
          v: 1,
          categoryName: "Test",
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
      /Duplicate FMK slot/
    );

    assert.throws(
      () =>
        encodeSharePayload({
          v: 1,
          categoryName: "Test",
          rounds: [
            {
              assignments: [
                { personName: "A", assignment: "fuck" },
                { personName: "B", assignment: "marry" },
              ],
            },
          ],
        }),
      /exactly 3 assignments/
    );
  });
});

describe("Cold-Review #13: Bounded Backup File Import & Row Validation", () => {
  it("enforces max 10 MiB backup file cap and validates basic row structure", () => {
    assert.equal(isBackupFileSizeAllowed(SECURITY_LIMITS.MAX_BACKUP_IMPORT_BYTES), true);
    assert.equal(isBackupFileSizeAllowed(SECURITY_LIMITS.MAX_BACKUP_IMPORT_BYTES + 1), false);
    assert.equal(isBackupFileSizeAllowed(-1), false);

    // Reject malformed rows (missing id / invalid gender)
    const badPeople = parseAndValidateBackupJson(
      JSON.stringify({
        version: 1,
        exportedAt: "2026-01-01T00:00:00.000Z",
        people: [{ id: "p1", name: "Alice", gender: "alien", categoryId: "test" }],
      })
    );
    assert.equal(badPeople.ok, false);

    const missingId = parseAndValidateBackupJson(
      JSON.stringify({
        version: 1,
        exportedAt: "2026-01-01T00:00:00.000Z",
        customLists: [{ name: "No ID" }],
      })
    );
    assert.equal(missingId.ok, false);

    // Valid backup parses cleanly and strips prototype keys
    const valid = parseAndValidateBackupJson(
      JSON.stringify({
        version: 1,
        exportedAt: "2026-01-01T00:00:00.000Z",
        __proto__: { polluted: true },
        people: [{ id: "p1", name: "Alice", gender: "female", categoryId: "test" }],
        customLists: [{ id: "l1", name: "Favorites", createdAt: 1, updatedAt: 1 }],
      })
    );
    assert.equal(valid.ok, true);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  initialGameState,
  gameReducer,
  selectThreePeople,
  selectOnePerson,
} from "@/lib/game";
import {
  FMK_SLOTS,
  canTransitionGamePhase,
  getHttpStatusForApiError,
  hasThreeDistinctPeople,
  isValidRoundBijection,
  type ApiErrorCode,
  type GamePhase,
} from "@/lib/state";
import { MonotonicRequestGuard, safeGet } from "@/lib/core";
import { createSingleFlightInitializer } from "@/lib/db/init";
import { countPeopleByCategory } from "@/lib/db/seed";
import { getCategoryById, getPeopleByCategory } from "@/data/categories";
import type { Assignment, GameState, Person, TimerConfig } from "@/types";

/** Deterministic mulberry32 PRNG for reproducible fuzz/property runs */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIMER: TimerConfig = {
  enabled: false,
  decisionTime: 30,
  discussionTime: 0,
  tickSound: true,
};

function makePool(size: number): Person[] {
  return Array.from({ length: size }, (_, i) => ({
    id: `p-${i}`,
    name: `Person ${i}`,
    gender: i % 3 === 0 ? "male" : i % 3 === 1 ? "female" : "other",
    birthYear: 1980 + (i % 25),
    categoryId: "fuzz",
  }));
}

function assertGameStateInvariants(state: GameState): void {
  if (state.status === "playing" || state.status === "reviewing") {
    assert.ok(state.currentRound, "active phase must have currentRound");
    const ids = state.currentRound.people.map((p) => p.id);
    assert.equal(
      hasThreeDistinctPeople(ids),
      true,
      `active round must have 3 distinct people, got ${JSON.stringify(ids)}`
    );

    const activeSet = new Set(ids);
    const seenPeople = new Set<string>();
    const seenSlots = new Set<Assignment>();
    for (const a of state.currentRound.assignments) {
      assert.equal(
        activeSet.has(a.person.id),
        true,
        `stale assignment for ${a.person.id} outside active round`
      );
      assert.equal(
        seenPeople.has(a.person.id),
        false,
        `person ${a.person.id} assigned to multiple slots`
      );
      assert.equal(
        seenSlots.has(a.assignment),
        false,
        `slot ${a.assignment} assigned to multiple people`
      );
      seenPeople.add(a.person.id);
      seenSlots.add(a.assignment);
    }

    if (state.status === "reviewing") {
      assert.equal(
        isValidRoundBijection(
          ids,
          state.currentRound.assignments.map((a) => ({
            personId: a.person.id,
            assignment: a.assignment,
          }))
        ),
        true,
        "reviewing round must be an exact F/M/K bijection"
      );
    }
  }

  if (state.session) {
    for (const round of state.session.rounds) {
      const ids = round.people.map((p) => p.id);
      assert.equal(
        isValidRoundBijection(
          ids,
          round.assignments.map((a) => ({
            personId: a.person.id,
            assignment: a.assignment,
          }))
        ),
        true,
        "every committed round must be a complete 3-slot F/M/K bijection"
      );
    }
  }
}

describe("Property & Fuzz: Game Engine Bijection, Skip/Replace & Pool Exhaustion", () => {
  it("preserves all game/round bijection invariants across 250 seeded adversarial traces", () => {
    const rng = createRng(0xf00dcafe);
    const pool = makePool(12);
    const allSlots: readonly Assignment[] = FMK_SLOTS;

    for (let trial = 0; trial < 250; trial++) {
      let state = gameReducer(initialGameState, {
        type: "START_GAME",
        payload: {
          categoryId: "fuzz",
          categoryName: "Fuzz",
          mode: trial % 2 === 0 ? "solo" : "pass-and-play",
          players:
            trial % 2 === 0
              ? [{ id: "solo", name: "Solo" }]
              : [
                  { id: "pl-1", name: "One" },
                  { id: "pl-2", name: "Two" },
                ],
          timerConfig: TIMER,
          customPeople: pool,
        },
      });
      assertGameStateInvariants(state);

      for (let step = 0; step < 30; step++) {
        const pick = rng();

        if (pick < 0.2) {
          // Attempt load round (including occasionally duplicate/corrupted payloads!)
          const sel = selectThreePeople(pool, {
            excludeIds: state.usedPersonIds,
            genderFilter: ["male", "female", "other"],
            ageRange: [18, 100],
          });
          if (sel) {
            const payload =
              rng() < 0.15 ? ([sel[0], sel[0], sel[2]] as [Person, Person, Person]) : sel;
            state = gameReducer(state, { type: "SET_ROUND_PEOPLE", payload });
          }
        } else if (pick < 0.55) {
          // Attempt assignment (mix of valid active people and adversarial duplicates/outsiders)
          const person = pool[Math.floor(rng() * pool.length)];
          const slot = allSlots[Math.floor(rng() * allSlots.length)];
          state = gameReducer(state, {
            type: "ASSIGN_PERSON",
            payload: { person, assignment: slot },
          });
        } else if (pick < 0.72) {
          // Attempt REPLACE_PERSON (including replacing an already-assigned person!)
          const oldPerson =
            state.currentRound && rng() < 0.8
              ? state.currentRound.people[Math.floor(rng() * 3)]
              : pool[Math.floor(rng() * pool.length)];
          const replacement =
            selectOnePerson(pool, {
              excludeIds: new Set([
                ...state.usedPersonIds,
                ...(state.currentRound?.people.map((p) => p.id) ?? []),
              ]),
              genderFilter: ["male", "female", "other"],
              ageRange: [18, 100],
            }) ?? pool[Math.floor(rng() * pool.length)];

          state = gameReducer(state, {
            type: "REPLACE_PERSON",
            payload: { oldPerson, newPerson: replacement },
          });
        } else if (pick < 0.78) {
          // Adversarial unreplaced SKIP_PERSON must NEVER leave 2 people
          const target = pool[Math.floor(rng() * pool.length)];
          state = gameReducer(state, { type: "SKIP_PERSON", payload: target });
        } else if (pick < 0.92) {
          // Attempt COMPLETE_ROUND (both premature in playing and valid in reviewing)
          state = gameReducer(state, { type: "COMPLETE_ROUND" });
        } else if (pick < 0.97) {
          state = gameReducer(state, { type: "END_GAME" });
        } else {
          state = gameReducer(state, { type: "RESET" });
        }

        assertGameStateInvariants(state);
      }
    }
  });

  it("prunes stale assignment when replacing an already-assigned person", () => {
    const [p1, p2, p3, p4] = makePool(4);
    let state = gameReducer(initialGameState, {
      type: "START_GAME",
      payload: {
        categoryId: "fuzz",
        categoryName: "Fuzz",
        mode: "solo",
        players: [{ id: "solo", name: "Player" }],
        timerConfig: TIMER,
      },
    });
    state = gameReducer(state, { type: "SET_ROUND_PEOPLE", payload: [p1, p2, p3] });
    state = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p1, assignment: "fuck" },
    });
    state = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p2, assignment: "marry" },
    });

    // Replace already-assigned p1 with p4 -> p1's "fuck" slot MUST be pruned, p2's "marry" preserved!
    state = gameReducer(state, {
      type: "REPLACE_PERSON",
      payload: { oldPerson: p1, newPerson: p4 },
    });
    assert.equal(state.error, null);
    assert.deepEqual(
      state.currentRound?.people.map((p) => p.id),
      [p4.id, p2.id, p3.id]
    );
    assert.deepEqual(
      state.currentRound?.assignments.map((a) => [a.person.id, a.assignment]),
      [[p2.id, "marry"]]
    );
    assertGameStateInvariants(state);

    // Reject duplicate assignment of same person (p2 already has marry)
    const dupPerson = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p2, assignment: "kill" },
    });
    assert.ok(dupPerson.error);
    assert.equal(dupPerson.currentRound?.assignments.length, 1);

    // Reject premature COMPLETE_ROUND
    const premature = gameReducer(state, { type: "COMPLETE_ROUND" });
    assert.ok(premature.error);
    assert.equal(premature.session?.rounds.length, 0);
  });
});

describe("Concurrency & Chaos: Single-Flight DB Init & Monotonic Image Fetch Guard", () => {
  it("deduplicates 10 concurrent StrictMode DB init calls into exactly 1 seed write", async () => {
    let seedExecutions = 0;
    let releaseSeed!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSeed = resolve;
    });

    const init = createSingleFlightInitializer(async () => {
      seedExecutions += 1;
      await gate;
    });

    assert.equal(init.getState(), "uninitialized");
    const calls = Array.from({ length: 10 }, () => init.run());
    assert.equal(init.getState(), "initializing");
    assert.equal(seedExecutions, 1);

    releaseSeed();
    await Promise.all(calls);
    assert.equal(init.getState(), "ready");
    assert.equal(seedExecutions, 1);

    // Subsequent calls remain idempotent no-ops
    await init.run();
    assert.equal(seedExecutions, 1);
  });

  it("recovers cleanly from failed DB init and allows retry without duplicate writes", async () => {
    let attempts = 0;
    const init = createSingleFlightInitializer(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("Transient IndexedDB failure");
      }
    });

    await assert.rejects(Promise.all([init.run(), init.run()]), /Transient/);
    assert.equal(init.getState(), "failed");
    assert.equal(attempts, 1);

    await Promise.all([init.run(), init.run()]);
    assert.equal(init.getState(), "ready");
    assert.equal(attempts, 2);
  });

  it("prevents stale out-of-order image responses from clobbering active person across 50 chaos interleavings", async () => {
    const rng = createRng(0xdeadbeef);
    const guard = new MonotonicRequestGuard();

    let activePerson = "p-0";
    const slotState: {
      displayedOwner: string | null;
      status: "idle" | "loading" | "loaded" | "error";
    } = {
      displayedOwner: null,
      status: "idle",
    };

    interface PendingReq {
      person: string;
      token: number;
      signal: AbortSignal;
      resolve: (ok: boolean) => void;
    }
    const pending: PendingReq[] = [];

    const startFetch = (personId: string) => {
      activePerson = personId;
      slotState.displayedOwner = null;
      slotState.status = "loading";
      const { token, signal } = guard.begin();

      let resolveFn!: (ok: boolean) => void;
      const promise = new Promise<boolean>((r) => {
        resolveFn = r;
      });
      pending.push({ person: personId, token, signal, resolve: resolveFn });

      void promise.then((ok) => {
        if (!guard.isCurrent(token) || signal.aborted) {
          return;
        }
        guard.finish(token);
        if (ok) {
          slotState.displayedOwner = personId;
          slotState.status = "loaded";
        } else {
          slotState.displayedOwner = null;
          slotState.status = "error";
        }
      });
    };

    for (let step = 0; step < 50; step++) {
      const action = rng();
      if (action < 0.45) {
        startFetch(`p-${step % 5}`);
      } else if (action < 0.85 && pending.length > 0) {
        // Resolve an arbitrary out-of-order pending request!
        const idx = Math.floor(rng() * pending.length);
        const [req] = pending.splice(idx, 1);
        req.resolve(rng() < 0.7);
        await Promise.resolve();
        await Promise.resolve();
      } else {
        guard.cancel();
        slotState.displayedOwner = null;
        slotState.status = "idle";
      }

      // Core safety invariant: if loaded, displayedOwner MUST match activePerson
      if (slotState.status === "loaded") {
        assert.equal(slotState.displayedOwner, activePerson);
      } else {
        assert.equal(slotState.displayedOwner, null);
      }
    }

    // Drain all remaining pending requests after dispose -> ZERO late writes allowed
    guard.dispose();
    slotState.displayedOwner = null;
    slotState.status = "idle";
    while (pending.length > 0) {
      const req = pending.pop()!;
      assert.equal(req.signal.aborted, true);
      req.resolve(true);
    }
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(slotState.displayedOwner, null);
    assert.equal(slotState.status, "idle");
  });
});

describe("Prototype Safety: Object.prototype Key Collision Resistance", () => {
  const protoKeys = ["__proto__", "constructor", "prototype", "toString", "valueOf"];

  it("handles Object.prototype keys safely across lookup maps and category counters", () => {
    const map = { alpha: 1, beta: 2 };
    for (const key of protoKeys) {
      assert.equal(safeGet(map, key), undefined);
      assert.equal(getCategoryById(key), undefined);
      assert.deepEqual(getPeopleByCategory(key), []);
      assert.equal(canTransitionGamePhase(key as GamePhase, "playing"), false);
      assert.equal(getHttpStatusForApiError(key as ApiErrorCode), 500);
    }

    const counts = countPeopleByCategory([
      { categoryId: "constructor" },
      { categoryId: "constructor" },
      { categoryId: "toString" },
      { categoryId: "__proto__" },
    ]);
    assert.equal(Object.getPrototypeOf(counts), null);
    assert.equal(counts.constructor, 2);
    assert.equal(counts.toString, 1);
    assert.equal(counts["__proto__"], 1);
  });
});

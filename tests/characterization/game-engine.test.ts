import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  initialGameState,
  gameReducer,
  isValidAssignment,
  getRemainingAssignments,
  getUnassignedPeople,
  filterPeople,
  shuffle,
  selectThreePeople,
  selectOnePerson,
  hasEnoughPeople,
} from "@/lib/game";
import {
  CATEGORIES_DATA,
  getCategoryMeta,
  getPeopleByCategory,
  getAllPeople,
  getRandomPeople,
  getCategoryById,
} from "@/data/categories";
import type { Person, TimerConfig } from "@/types";

const DEFAULT_TIMER: TimerConfig = {
  enabled: false,
  decisionTime: 30,
  discussionTime: 0,
  tickSound: true,
};

function makePerson(id: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    name: `Person ${id}`,
    gender: "female",
    birthYear: 1990,
    categoryId: "movie-stars",
    ...overrides,
  };
}

describe("Characterization: Game Engine & Selection", () => {
  it("transitions through START_GAME -> SET_ROUND_PEOPLE -> 3x ASSIGN_PERSON -> COMPLETE_ROUND -> END_GAME", () => {
    const p1 = makePerson("p1");
    const p2 = makePerson("p2");
    const p3 = makePerson("p3");

    let state = gameReducer(initialGameState, {
      type: "START_GAME",
      payload: {
        categoryId: "movie-stars",
        categoryName: "Movie Stars",
        mode: "solo",
        players: [{ id: "solo", name: "Player" }],
        timerConfig: DEFAULT_TIMER,
      },
    });
    assert.equal(state.status, "selecting");
    assert.ok(state.session);
    assert.equal(state.session.categoryId, "movie-stars");

    state = gameReducer(state, {
      type: "SET_ROUND_PEOPLE",
      payload: [p1, p2, p3],
    });
    assert.equal(state.status, "playing");
    assert.equal(state.currentRound?.people.length, 3);
    assert.equal(state.usedPersonIds.size, 3);
    assert.deepEqual(getRemainingAssignments(state), ["fuck", "marry", "kill"]);
    assert.equal(getUnassignedPeople(state).length, 3);

    state = gameReducer(state, { type: "SELECT_PERSON", payload: p1 });
    assert.equal(state.selectedPerson?.id, "p1");

    state = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p1, assignment: "fuck" },
    });
    assert.equal(state.status, "playing");
    assert.equal(isValidAssignment(state, "fuck"), false);
    assert.equal(isValidAssignment(state, "marry"), true);

    // Reject duplicate assignment slot
    const dup = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p2, assignment: "fuck" },
    });
    assert.ok(dup.error);
    assert.equal(dup.currentRound?.assignments.length, 1);

    state = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p2, assignment: "marry" },
    });
    state = gameReducer(state, {
      type: "ASSIGN_PERSON",
      payload: { person: p3, assignment: "kill" },
    });
    assert.equal(state.status, "reviewing");
    assert.deepEqual(getRemainingAssignments(state), []);
    assert.deepEqual(getUnassignedPeople(state), []);

    state = gameReducer(state, { type: "COMPLETE_ROUND" });
    assert.equal(state.status, "selecting");
    assert.equal(state.session?.rounds.length, 1);
    assert.equal(state.session?.currentRoundIndex, 1);
    assert.equal(state.currentRound, null);

    state = gameReducer(state, { type: "END_GAME" });
    assert.equal(state.status, "complete");
    assert.ok(state.session?.completedAt);

    state = gameReducer(state, { type: "RESET" });
    assert.equal(state.status, "idle");
    assert.equal(state.session, null);
  });

  it("supports REPLACE_PERSON swapping a person in the current round", () => {
    const p1 = makePerson("p1");
    const p2 = makePerson("p2");
    const p3 = makePerson("p3");
    const p4 = makePerson("p4");

    let state = gameReducer(initialGameState, {
      type: "START_GAME",
      payload: {
        categoryId: "movie-stars",
        categoryName: "Movie Stars",
        mode: "solo",
        players: [{ id: "solo", name: "Player" }],
        timerConfig: DEFAULT_TIMER,
      },
    });
    state = gameReducer(state, { type: "SET_ROUND_PEOPLE", payload: [p1, p2, p3] });
    state = gameReducer(state, {
      type: "REPLACE_PERSON",
      payload: { oldPerson: p2, newPerson: p4 },
    });

    assert.deepEqual(
      state.currentRound?.people.map((p) => p.id),
      ["p1", "p4", "p3"]
    );
    assert.deepEqual(
      state.currentRound?.skipped.map((p) => p.id),
      ["p2"]
    );
    assert.equal(state.usedPersonIds.has("p4"), true);
  });

  it("filters and selects people according to gender, age range, and exclusions", () => {
    const currentYear = new Date().getFullYear();
    const pool: Person[] = [
      makePerson("a", { gender: "male", birthYear: currentYear - 25 }),
      makePerson("b", { gender: "female", birthYear: currentYear - 30 }),
      makePerson("c", { gender: "male", birthYear: currentYear - 40 }),
      makePerson("d", { gender: "other", birthYear: currentYear - 22 }),
      makePerson("e", { gender: "male", birthYear: currentYear - 80 }),
    ];

    const filtered = filterPeople(pool, {
      excludeIds: new Set(["a"]),
      genderFilter: ["male", "female"],
      ageRange: [20, 50],
    });
    assert.deepEqual(
      filtered.map((p) => p.id).sort(),
      ["b", "c"]
    );

    const shuffled = shuffle(pool);
    assert.equal(shuffled.length, pool.length);
    assert.deepEqual(
      shuffled.map((p) => p.id).sort(),
      pool.map((p) => p.id).sort()
    );

    assert.equal(
      selectThreePeople(pool, {
        excludeIds: new Set(["a"]),
        genderFilter: ["male", "female"],
        ageRange: [20, 50],
      }),
      null
    );

    const three = selectThreePeople(pool, {
      excludeIds: new Set(),
      genderFilter: ["male", "female", "other"],
      ageRange: [18, 100],
    });
    assert.ok(three);
    assert.equal(new Set(three.map((p) => p.id)).size, 3);

    assert.equal(
      hasEnoughPeople(pool, {
        excludeIds: new Set(),
        genderFilter: ["male", "female", "other"],
        ageRange: [18, 100],
      }),
      true
    );

    const one = selectOnePerson(pool, {
      excludeIds: new Set(["a", "b", "c", "e"]),
      genderFilter: ["other"],
      ageRange: [18, 100],
    });
    assert.equal(one?.id, "d");
  });

  it("loads all 10 pre-built categories with 330 unique people", () => {
    assert.equal(CATEGORIES_DATA.length, 10);
    const meta = getCategoryMeta();
    assert.equal(meta.length, 10);
    const all = getAllPeople();
    assert.equal(all.length, 330);
    assert.equal(new Set(all.map((p) => p.id)).size, 330);
    assert.ok(getPeopleByCategory("movie-stars").length >= 30);
    assert.equal(getCategoryById("movie-stars")?.name, "Movie Stars");
    assert.equal(getRandomPeople(15).length, 15);
  });
});

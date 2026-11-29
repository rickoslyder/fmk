/**
 * Canonical zero-I/O Game & Round state machine tables and F/M/K bijection rules.
 *
 * Single source of truth live-called by production game engine, React context,
 * and directly exported to Lean 4 formal proofs via scripts/export_state_tables.mjs.
 */

export const GAME_PHASES = [
  "idle",
  "setup",
  "selecting",
  "playing",
  "reviewing",
  "complete",
] as const;

export type GamePhase = (typeof GAME_PHASES)[number];

export const FMK_SLOTS = ["fuck", "marry", "kill"] as const;

export type FmkSlot = (typeof FMK_SLOTS)[number];

export const ROUND_PERSON_COUNT = 3 as const;
export const MIN_CUSTOM_CATEGORY_PEOPLE = 3 as const;
export const MIN_PASS_AND_PLAY_PLAYERS = 2 as const;
export const MAX_PASS_AND_PLAY_PLAYERS = 10 as const;

export const GAME_PHASE_TRANSITIONS: Readonly<
  Record<GamePhase, readonly GamePhase[]>
> = {
  idle: ["setup", "selecting", "idle"],
  setup: ["selecting", "idle"],
  selecting: ["playing", "complete", "idle"],
  playing: ["reviewing", "complete", "idle"],
  reviewing: ["selecting", "complete", "idle"],
  complete: ["selecting", "idle"],
} as const;

export const ROUND_START_ALLOWED_PHASES: readonly GamePhase[] = [
  "selecting",
] as const;

export const ROUND_MUTATION_ALLOWED_PHASES: readonly GamePhase[] = [
  "playing",
] as const;

export const ROUND_COMPLETE_ALLOWED_PHASES: readonly GamePhase[] = [
  "reviewing",
] as const;

export function isFmkSlot(value: string): value is FmkSlot {
  return (FMK_SLOTS as readonly string[]).includes(value);
}

export function canTransitionGamePhase(from: GamePhase, to: GamePhase): boolean {
  if (!Object.hasOwn(GAME_PHASE_TRANSITIONS, from)) {
    return false;
  }
  return GAME_PHASE_TRANSITIONS[from].includes(to);
}

export function canStartRoundPhase(phase: GamePhase): boolean {
  return ROUND_START_ALLOWED_PHASES.includes(phase);
}

export function canMutateActiveRound(phase: GamePhase): boolean {
  return ROUND_MUTATION_ALLOWED_PHASES.includes(phase);
}

export function canCompleteRoundPhase(phase: GamePhase): boolean {
  return ROUND_COMPLETE_ALLOWED_PHASES.includes(phase);
}

/**
 * Verifies a round has exactly ROUND_PERSON_COUNT (3) distinct non-empty person IDs.
 */
export function hasThreeDistinctPeople(personIds: readonly string[]): boolean {
  if (personIds.length !== ROUND_PERSON_COUNT) {
    return false;
  }
  const seen = new Set<string>();
  for (const id of personIds) {
    if (typeof id !== "string" || id.trim().length === 0) {
      return false;
    }
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
  }
  return seen.size === ROUND_PERSON_COUNT;
}

export interface SlotAssignmentRef {
  personId: string;
  assignment: FmkSlot;
}

/**
 * Verifies that assignments form a valid bijection between the 3 active people
 * in the round and the 3 F/M/K slots.
 */
export function isValidRoundBijection(
  roundPersonIds: readonly string[],
  assignments: readonly SlotAssignmentRef[]
): boolean {
  if (!hasThreeDistinctPeople(roundPersonIds)) {
    return false;
  }
  if (assignments.length !== ROUND_PERSON_COUNT) {
    return false;
  }
  const roundSet = new Set(roundPersonIds);
  const assignedPeople = new Set<string>();
  const usedSlots = new Set<FmkSlot>();

  for (const entry of assignments) {
    if (!roundSet.has(entry.personId)) {
      return false;
    }
    if (!isFmkSlot(entry.assignment)) {
      return false;
    }
    if (assignedPeople.has(entry.personId)) {
      return false;
    }
    if (usedSlots.has(entry.assignment)) {
      return false;
    }
    assignedPeople.add(entry.personId);
    usedSlots.add(entry.assignment);
  }

  return (
    assignedPeople.size === ROUND_PERSON_COUNT &&
    usedSlots.size === FMK_SLOTS.length
  );
}

export type SlotAssignmentCheck =
  | { ok: true; completesRound: boolean }
  | { ok: false; reason: string };

/**
 * Validates assigning `slot` to `personId` during an active playing round.
 * Preserves injectivity on both people and slots (guaranteeing a bijection at 3).
 */
export function canAssignSlot(
  phase: GamePhase,
  roundPersonIds: readonly string[],
  existingAssignments: readonly SlotAssignmentRef[],
  personId: string,
  slot: FmkSlot
): SlotAssignmentCheck {
  if (!canMutateActiveRound(phase)) {
    return { ok: false, reason: "Round is not in playing state" };
  }
  if (!hasThreeDistinctPeople(roundPersonIds)) {
    return { ok: false, reason: "Round does not have 3 distinct people" };
  }
  if (!isFmkSlot(slot)) {
    return { ok: false, reason: "Invalid assignment slot" };
  }
  if (!roundPersonIds.includes(personId)) {
    return { ok: false, reason: "Person is not in the current round" };
  }
  if (existingAssignments.some((a) => a.assignment === slot)) {
    return { ok: false, reason: `${slot} already assigned` };
  }
  if (existingAssignments.some((a) => a.personId === personId)) {
    return { ok: false, reason: "Person already assigned" };
  }
  const nextCount = existingAssignments.length + 1;
  if (nextCount > ROUND_PERSON_COUNT) {
    return { ok: false, reason: "Round already has maximum assignments" };
  }
  return {
    ok: true,
    completesRound: nextCount === ROUND_PERSON_COUNT,
  };
}

export type ReplacePersonCheck =
  | { ok: true; slotIndex: number }
  | { ok: false; reason: string };

/**
 * Validates replacing `oldPersonId` with `newPersonId` in the current round.
 * Guarantees 3 distinct people remain after substitution.
 */
export function canReplacePersonInRound(
  phase: GamePhase,
  roundPersonIds: readonly string[],
  oldPersonId: string,
  newPersonId: string
): ReplacePersonCheck {
  if (!canMutateActiveRound(phase)) {
    return { ok: false, reason: "Cannot replace person outside playing state" };
  }
  if (!hasThreeDistinctPeople(roundPersonIds)) {
    return { ok: false, reason: "Round does not have 3 distinct people" };
  }
  const slotIndex = roundPersonIds.indexOf(oldPersonId);
  if (slotIndex === -1) {
    return { ok: false, reason: "Target person is not in the current round" };
  }
  if (typeof newPersonId !== "string" || newPersonId.trim().length === 0) {
    return { ok: false, reason: "Replacement person has invalid ID" };
  }
  if (oldPersonId === newPersonId) {
    return { ok: false, reason: "Replacement must be a different person" };
  }
  if (roundPersonIds.includes(newPersonId)) {
    return { ok: false, reason: "Replacement person is already in the current round" };
  }
  return { ok: true, slotIndex };
}

/**
 * Removes any existing assignment belonging to a replaced person so stale
 * assignments can never survive person replacement.
 */
export function pruneAssignmentsForPerson<T extends { person: { id: string } }>(
  assignments: readonly T[],
  removedPersonId: string
): T[] {
  return assignments.filter((entry) => entry.person.id !== removedPersonId);
}

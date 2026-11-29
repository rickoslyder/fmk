import type {
  GameState,
  GameAction,
  Round,
  GameSession,
  Player,
  TimerConfig,
  Assignment,
  Person,
  CustomPerson,
} from "@/types";
import {
  FMK_SLOTS,
  canAssignSlot,
  canCompleteRoundPhase,
  canMutateActiveRound,
  canReplacePersonInRound,
  canStartRoundPhase,
  canTransitionGamePhase,
  hasThreeDistinctPeople,
  isValidRoundBijection,
  pruneAssignmentsForPerson,
} from "@/lib/state";

/** Initial game state */
export const initialGameState: GameState = {
  status: "idle",
  session: null,
  currentRound: null,
  selectedPerson: null,
  usedPersonIds: new Set(),
  error: null,
};

/** Generate a unique ID */
function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

/** Create a new round */
function createRound(
  people: [Person | CustomPerson, Person | CustomPerson, Person | CustomPerson],
  playerId?: string
): Round {
  return {
    id: generateId(),
    people,
    assignments: [],
    skipped: [],
    playerId,
    timestamp: Date.now(),
  };
}

/** Create a new game session */
function createSession(
  categoryId: string,
  categoryName: string,
  mode: "solo" | "pass-and-play",
  players: Player[],
  timerConfig: TimerConfig,
  customPeople?: Person[]
): GameSession {
  const normalizedPlayers =
    players.length > 0 ? players : [{ id: "solo", name: "Player" }];
  return {
    id: generateId(),
    mode,
    categoryId,
    categoryName,
    players: normalizedPlayers,
    rounds: [],
    currentRoundIndex: 0,
    timerConfig,
    startedAt: Date.now(),
    customPeople,
  };
}

/** Game state reducer enforcing canonical phase transitions and F/M/K bijection */
export function gameReducer(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case "START_GAME": {
      const { categoryId, categoryName, mode, players, timerConfig, customPeople } =
        action.payload;
      const session = createSession(
        categoryId,
        categoryName,
        mode,
        players,
        timerConfig,
        customPeople
      );

      return {
        ...state,
        status: "selecting",
        session,
        currentRound: null,
        selectedPerson: null,
        usedPersonIds: new Set(),
        error: null,
      };
    }

    case "SET_ROUND_PEOPLE": {
      if (!state.session) {
        return { ...state, error: "No active session" };
      }
      if (
        !canStartRoundPhase(state.status) ||
        !canTransitionGamePhase(state.status, "playing")
      ) {
        return {
          ...state,
          error: `Cannot start a round from ${state.status} state`,
        };
      }

      const people = action.payload;
      const personIds = people.map((p) => p.id);
      if (!hasThreeDistinctPeople(personIds)) {
        return {
          ...state,
          error: "A round requires exactly 3 distinct people",
        };
      }

      const currentPlayerId =
        state.session.mode === "pass-and-play" && state.session.players.length > 0
          ? state.session.players[
              state.session.currentRoundIndex % state.session.players.length
            ]?.id
          : undefined;

      const round = createRound(people, currentPlayerId);

      const newUsedIds = new Set(state.usedPersonIds);
      people.forEach((p) => newUsedIds.add(p.id));

      return {
        ...state,
        status: "playing",
        currentRound: round,
        selectedPerson: null,
        usedPersonIds: newUsedIds,
        error: null,
      };
    }

    case "SELECT_PERSON": {
      if (!state.currentRound || !canMutateActiveRound(state.status)) {
        return { ...state, error: "Cannot select a person outside active play" };
      }

      const target = action.payload;
      const inRound = state.currentRound.people.some((p) => p.id === target.id);
      if (!inRound) {
        return { ...state, error: "Person is not in the current round" };
      }

      const alreadyAssigned = state.currentRound.assignments.some(
        (a) => a.person.id === target.id
      );
      if (alreadyAssigned) {
        return { ...state, error: "Person already assigned" };
      }

      return {
        ...state,
        selectedPerson: target,
        error: null,
      };
    }

    case "ASSIGN_PERSON": {
      if (!state.currentRound) {
        return { ...state, error: "No active round" };
      }

      const { person, assignment } = action.payload;
      const roundPersonIds = state.currentRound.people.map((p) => p.id);
      const existingRefs = state.currentRound.assignments.map((a) => ({
        personId: a.person.id,
        assignment: a.assignment,
      }));

      const check = canAssignSlot(
        state.status,
        roundPersonIds,
        existingRefs,
        person.id,
        assignment
      );
      if (!check.ok) {
        return { ...state, error: check.reason };
      }

      const newAssignments = [
        ...state.currentRound.assignments,
        { person, assignment },
      ];

      const updatedRound: Round = {
        ...state.currentRound,
        assignments: newAssignments,
      };

      const nextStatus = check.completesRound ? "reviewing" : "playing";
      if (
        nextStatus !== state.status &&
        !canTransitionGamePhase(state.status, nextStatus)
      ) {
        return { ...state, error: "Invalid phase transition" };
      }

      return {
        ...state,
        status: nextStatus,
        currentRound: updatedRound,
        selectedPerson: null,
        error: null,
      };
    }

    case "SKIP_PERSON": {
      // Unreplaced skip would leave 2 people for 3 F/M/K slots and break bijection.
      return {
        ...state,
        error: "Use REPLACE_PERSON to swap a person with a replacement",
      };
    }

    case "REPLACE_PERSON": {
      if (!state.currentRound) {
        return { ...state, error: "No active round" };
      }

      const { oldPerson, newPerson } = action.payload;
      const roundPersonIds = state.currentRound.people.map((p) => p.id);
      const check = canReplacePersonInRound(
        state.status,
        roundPersonIds,
        oldPerson.id,
        newPerson.id
      );
      if (!check.ok) {
        return { ...state, error: check.reason };
      }

      const newPeople: [
        Person | CustomPerson,
        Person | CustomPerson,
        Person | CustomPerson,
      ] = [
        state.currentRound.people[0],
        state.currentRound.people[1],
        state.currentRound.people[2],
      ];
      newPeople[check.slotIndex] = newPerson;

      // Guarantee no stale assignment survives person replacement
      const cleanedAssignments = pruneAssignmentsForPerson(
        state.currentRound.assignments,
        oldPerson.id
      );

      const updatedRound: Round = {
        ...state.currentRound,
        people: newPeople,
        assignments: cleanedAssignments,
        skipped: [...state.currentRound.skipped, oldPerson],
      };

      const newUsedIds = new Set(state.usedPersonIds);
      newUsedIds.add(newPerson.id);

      const nextSelected =
        state.selectedPerson && state.selectedPerson.id === oldPerson.id
          ? null
          : state.selectedPerson;

      return {
        ...state,
        currentRound: updatedRound,
        usedPersonIds: newUsedIds,
        selectedPerson: nextSelected,
        error: null,
      };
    }

    case "COMPLETE_ROUND": {
      if (!state.session || !state.currentRound) {
        return { ...state, error: "No active round" };
      }
      if (!canCompleteRoundPhase(state.status)) {
        return {
          ...state,
          error: "Round cannot be completed until all 3 assignments are finalized",
        };
      }

      const roundPersonIds = state.currentRound.people.map((p) => p.id);
      const assignmentRefs = state.currentRound.assignments.map((a) => ({
        personId: a.person.id,
        assignment: a.assignment,
      }));
      if (!isValidRoundBijection(roundPersonIds, assignmentRefs)) {
        return {
          ...state,
          error: "Round assignments must form a complete F/M/K bijection",
        };
      }

      const completedRound: Round = {
        ...state.currentRound,
        timeTaken: Date.now() - state.currentRound.timestamp,
      };

      const updatedSession: GameSession = {
        ...state.session,
        rounds: [...state.session.rounds, completedRound],
        currentRoundIndex: state.session.currentRoundIndex + 1,
      };

      return {
        ...state,
        status: "selecting",
        session: updatedSession,
        currentRound: null,
        selectedPerson: null,
        error: null,
      };
    }

    case "NEXT_ROUND": {
      if (!state.session) {
        return { ...state, error: "No active session" };
      }
      if (state.status === "reviewing") {
        return {
          ...state,
          error: "Complete the current round before advancing to the next round",
        };
      }
      if (
        state.status !== "complete" ||
        !canTransitionGamePhase(state.status, "selecting")
      ) {
        return { ...state, error: "Cannot advance to next round from current state" };
      }

      return {
        ...state,
        status: "selecting",
        currentRound: null,
        selectedPerson: null,
        error: null,
      };
    }

    case "END_GAME": {
      if (!state.session) {
        return {
          ...initialGameState,
          usedPersonIds: new Set(),
        };
      }
      if (!canTransitionGamePhase(state.status, "complete")) {
        return { ...state, error: "Cannot end game from current state" };
      }

      const completedSession: GameSession = {
        ...state.session,
        completedAt: Date.now(),
      };

      return {
        ...state,
        status: "complete",
        session: completedSession,
        currentRound: null,
        selectedPerson: null,
        error: null,
      };
    }

    case "RESET": {
      return {
        ...initialGameState,
        usedPersonIds: new Set(),
      };
    }

    case "SET_ERROR": {
      return {
        ...state,
        error: action.payload,
      };
    }

    default:
      return state;
  }
}

/** Check if an assignment is valid */
export function isValidAssignment(
  state: GameState,
  assignment: Assignment
): boolean {
  if (!state.currentRound || !canMutateActiveRound(state.status)) return false;

  const usedAssignments = state.currentRound.assignments.map((a) => a.assignment);
  return !usedAssignments.includes(assignment);
}

/** Get remaining assignments */
export function getRemainingAssignments(state: GameState): Assignment[] {
  if (!state.currentRound) return [...FMK_SLOTS];

  const usedAssignments = state.currentRound.assignments.map((a) => a.assignment);
  return FMK_SLOTS.filter((a) => !usedAssignments.includes(a));
}

/** Get unassigned people */
export function getUnassignedPeople(
  state: GameState
): (Person | CustomPerson)[] {
  if (!state.currentRound) return [];

  const assignedIds = new Set(
    state.currentRound.assignments.map((a) => a.person.id)
  );

  return state.currentRound.people.filter((p) => !assignedIds.has(p.id));
}

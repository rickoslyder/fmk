"use client";

import {
  createContext,
  useContext,
  useReducer,
  useCallback,
  type ReactNode,
} from "react";
import {
  gameReducer,
  initialGameState,
  selectThreePeople,
  selectOnePerson,
  hasEnoughPeople,
  getRemainingAssignments,
  getUnassignedPeople,
} from "@/lib/game";
import { getPeopleByCategory, getAllPeople } from "@/data/categories";
import type {
  GameState,
  GameSession,
  GameMode,
  Player,
  TimerConfig,
  Assignment,
  Person,
  CustomPerson,
  Gender,
} from "@/types";

interface GameContextValue extends GameState {
  // Actions
  startGame: (
    categoryId: string,
    categoryName: string,
    mode: GameMode,
    players: Player[],
    timerConfig: TimerConfig,
    customPeople?: Person[]
  ) => void;
  loadNextRound: (genderFilter: Gender[], ageRange: [number, number]) => boolean;
  selectPerson: (person: Person | CustomPerson) => void;
  assignPerson: (person: Person | CustomPerson, assignment: Assignment) => void;
  skipPerson: (
    person: Person | CustomPerson,
    replacement: Person | CustomPerson
  ) => void;
  replacePerson: (
    person: Person | CustomPerson,
    genderFilter: Gender[],
    ageRange: [number, number]
  ) => boolean;
  completeRound: () => void;
  nextRound: () => void;
  endGame: () => void;
  reset: () => void;

  // Computed
  remainingAssignments: Assignment[];
  unassignedPeople: (Person | CustomPerson)[];
  canContinue: (genderFilter: Gender[], ageRange: [number, number]) => boolean;
  canReplace: (genderFilter: Gender[], ageRange: [number, number]) => boolean;
}

const GameContext = createContext<GameContextValue | null>(null);

interface GameProviderProps {
  children: ReactNode;
}

/** Single-owner session pool resolver shared by loadNextRound, replacePerson, canContinue, and canReplace. */
function resolveSessionPeoplePool(session: GameSession): Person[] {
  if (session.customPeople && session.customPeople.length > 0) {
    return session.customPeople;
  }
  if (session.categoryId === "random") {
    return getAllPeople();
  }
  return getPeopleByCategory(session.categoryId);
}

export function GameProvider({ children }: GameProviderProps) {
  const [state, dispatch] = useReducer(gameReducer, initialGameState);

  const startGame = useCallback(
    (
      categoryId: string,
      categoryName: string,
      mode: GameMode,
      players: Player[],
      timerConfig: TimerConfig,
      customPeople?: Person[]
    ) => {
      dispatch({
        type: "START_GAME",
        payload: {
          categoryId,
          categoryName,
          mode,
          players,
          timerConfig,
          customPeople,
        },
      });
    },
    []
  );

  const loadNextRound = useCallback(
    (genderFilter: Gender[], ageRange: [number, number]): boolean => {
      if (!state.session) return false;

      const people = resolveSessionPeoplePool(state.session);
      const selection = selectThreePeople(people, {
        excludeIds: state.usedPersonIds,
        genderFilter,
        ageRange,
      });

      if (!selection) {
        dispatch({
          type: "SET_ERROR",
          payload: "Not enough eligible people remaining",
        });
        return false;
      }

      dispatch({ type: "SET_ROUND_PEOPLE", payload: selection });
      return true;
    },
    [state.session, state.usedPersonIds]
  );

  const selectPerson = useCallback((person: Person | CustomPerson) => {
    dispatch({ type: "SELECT_PERSON", payload: person });
  }, []);

  const assignPerson = useCallback(
    (person: Person | CustomPerson, assignment: Assignment) => {
      dispatch({ type: "ASSIGN_PERSON", payload: { person, assignment } });
    },
    []
  );

  const skipPerson = useCallback(
    (person: Person | CustomPerson, replacement: Person | CustomPerson) => {
      dispatch({
        type: "REPLACE_PERSON",
        payload: { oldPerson: person, newPerson: replacement },
      });
    },
    []
  );

  const replacePerson = useCallback(
    (
      person: Person | CustomPerson,
      genderFilter: Gender[],
      ageRange: [number, number]
    ): boolean => {
      if (!state.session || !state.currentRound) return false;

      const people = resolveSessionPeoplePool(state.session);
      const currentRoundIds = new Set(state.currentRound.people.map((p) => p.id));
      const excludeIds = new Set([...state.usedPersonIds, ...currentRoundIds]);

      const replacement = selectOnePerson(people, {
        excludeIds,
        genderFilter,
        ageRange,
      });

      if (!replacement) {
        dispatch({ type: "SET_ERROR", payload: "No replacement available" });
        return false;
      }

      dispatch({
        type: "REPLACE_PERSON",
        payload: { oldPerson: person, newPerson: replacement },
      });
      return true;
    },
    [state.session, state.currentRound, state.usedPersonIds]
  );

  const completeRound = useCallback(() => {
    dispatch({ type: "COMPLETE_ROUND" });
  }, []);

  const nextRound = useCallback(() => {
    dispatch({ type: "NEXT_ROUND" });
  }, []);

  const endGame = useCallback(() => {
    dispatch({ type: "END_GAME" });
  }, []);

  const reset = useCallback(() => {
    dispatch({ type: "RESET" });
  }, []);

  const canContinue = useCallback(
    (genderFilter: Gender[], ageRange: [number, number]): boolean => {
      if (!state.session) return false;
      const people = resolveSessionPeoplePool(state.session);
      return hasEnoughPeople(people, {
        excludeIds: state.usedPersonIds,
        genderFilter,
        ageRange,
      });
    },
    [state.session, state.usedPersonIds]
  );

  const canReplace = useCallback(
    (genderFilter: Gender[], ageRange: [number, number]): boolean => {
      if (!state.session || !state.currentRound) return false;

      const people = resolveSessionPeoplePool(state.session);
      const currentRoundIds = new Set(state.currentRound.people.map((p) => p.id));
      const excludeIds = new Set([...state.usedPersonIds, ...currentRoundIds]);

      return (
        selectOnePerson(people, {
          excludeIds,
          genderFilter,
          ageRange,
        }) !== null
      );
    },
    [state.session, state.currentRound, state.usedPersonIds]
  );

  const value: GameContextValue = {
    ...state,
    startGame,
    loadNextRound,
    selectPerson,
    assignPerson,
    skipPerson,
    replacePerson,
    completeRound,
    nextRound,
    endGame,
    reset,
    remainingAssignments: getRemainingAssignments(state),
    unassignedPeople: getUnassignedPeople(state),
    canContinue,
    canReplace,
  };

  return <GameContext.Provider value={value}>{children}</GameContext.Provider>;
}

export function useGame() {
  const context = useContext(GameContext);
  if (!context) {
    throw new Error("useGame must be used within a GameProvider");
  }
  return context;
}

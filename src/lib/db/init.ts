import { db } from "./schema";
import { DEFAULT_PREFERENCES } from "@/types";
import {
  canTransitionDbInitState,
  type DbInitState,
} from "@/lib/state";

export interface SingleFlightInitializer {
  getState: () => DbInitState;
  run: () => Promise<void>;
  reset: () => void;
}

/**
 * Pure single-flight, idempotent initializer governed by canonical DB_INIT_TRANSITIONS.
 * Prevents React StrictMode double-mount races and concurrent duplicate writes.
 */
export function createSingleFlightInitializer(
  task: () => Promise<void>
): SingleFlightInitializer {
  let state: DbInitState = "uninitialized";
  let inFlight: Promise<void> | null = null;

  const transition = (next: DbInitState) => {
    if (!canTransitionDbInitState(state, next)) {
      throw new Error(`Invalid DB init state transition: ${state} -> ${next}`);
    }
    state = next;
  };

  const run = async (): Promise<void> => {
    if (state === "ready") {
      return;
    }
    if (inFlight !== null) {
      return inFlight;
    }

    transition("initializing");
    const promise = (async () => {
      try {
        await task();
        transition("ready");
      } catch (err) {
        if (canTransitionDbInitState(state, "failed")) {
          transition("failed");
        }
        throw err;
      } finally {
        inFlight = null;
      }
    })();

    inFlight = promise;
    return promise;
  };

  const reset = (): void => {
    inFlight = null;
    if (state !== "uninitialized" && canTransitionDbInitState(state, "uninitialized")) {
      state = "uninitialized";
    } else if (state === "initializing") {
      state = "uninitialized";
    }
  };

  return {
    getState: () => state,
    run,
    reset,
  };
}

const preferencesInitializer = createSingleFlightInitializer(async () => {
  await db.transaction("rw", db.preferences, async () => {
    const existingPrefs = await db.preferences.get("user-preferences");
    if (!existingPrefs) {
      await db.preferences.put({
        ...DEFAULT_PREFERENCES,
        updatedAt: Date.now(),
      });
    }
  });
});

/**
 * Initialize the database with default data (single-flight, transactional, idempotent).
 */
export async function initializeDatabase(): Promise<void> {
  return preferencesInitializer.run();
}

export function getDatabaseInitState(): DbInitState {
  return preferencesInitializer.getState();
}

/**
 * Check if this is the first time the user is using the app
 */
export async function isFirstTimeUser(): Promise<boolean> {
  const prefs = await db.preferences.get("user-preferences");
  return !prefs || !prefs.onboardingComplete;
}

/**
 * Mark onboarding as complete
 */
export async function completeOnboarding(): Promise<void> {
  await db.transaction("rw", db.preferences, async () => {
    const prefs = await db.preferences.get("user-preferences");
    await db.preferences.put({
      ...(prefs ?? DEFAULT_PREFERENCES),
      id: "user-preferences",
      onboardingComplete: true,
      updatedAt: Date.now(),
    });
  });
}

/**
 * Clear all user data (including savedPlayers) atomically.
 */
export async function clearAllData(): Promise<void> {
  await db.transaction(
    "rw",
    [
      db.preferences,
      db.people,
      db.customPeople,
      db.customCategories,
      db.customLists,
      db.gameHistory,
      db.cachedImages,
      db.dailyChallenges,
      db.savedPlayers,
    ],
    async () => {
      await db.preferences.clear();
      await db.people.clear();
      await db.customPeople.clear();
      await db.customCategories.clear();
      await db.customLists.clear();
      await db.gameHistory.clear();
      await db.cachedImages.clear();
      await db.dailyChallenges.clear();
      await db.savedPlayers.clear();
    }
  );
  preferencesInitializer.reset();
}

/**
 * Save a game to history
 */
export async function saveGameToHistory(
  game: Parameters<typeof db.gameHistory.add>[0]
): Promise<void> {
  await db.gameHistory.add(game);
}

/**
 * Delete a game from history
 */
export async function deleteGameFromHistory(id: string): Promise<void> {
  await db.gameHistory.delete(id);
}

/**
 * Clear all game history
 */
export async function clearGameHistory(): Promise<void> {
  await db.gameHistory.clear();
}

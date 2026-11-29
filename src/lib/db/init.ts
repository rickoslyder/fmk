import { db } from "./schema";
import { DEFAULT_PREFERENCES } from "@/types";
import type { DbInitState } from "@/lib/state";
import {
  createSingleFlightInitializer,
  type SingleFlightInitializer,
} from "./single-flight";
import { resetSeedInitializer } from "./seed";

export { createSingleFlightInitializer, type SingleFlightInitializer };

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

export function resetPreferencesInitializer(): void {
  preferencesInitializer.reset();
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
 * Clear all user and seeded data (including savedPlayers) atomically and reset
 * both preferences and seed single-flight initializers so subsequent re-init runs cleanly.
 */
export async function clearAllData(): Promise<void> {
  preferencesInitializer.reset();
  resetSeedInitializer();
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
  resetSeedInitializer();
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

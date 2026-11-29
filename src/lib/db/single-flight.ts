import {
  canTransitionDbInitState,
  type DbInitState,
} from "@/lib/state";

export interface SingleFlightInitializer {
  getState: () => DbInitState;
  getGeneration: () => number;
  run: () => Promise<void>;
  reset: () => void;
}

/**
 * Pure single-flight, idempotent initializer governed by canonical DB_INIT_TRANSITIONS
 * and a monotonic generation epoch.
 *
 * Prevents React StrictMode double-mount races and guarantees that `reset()` called
 * while an initialization task is in-flight invalidates the stale promise so it can
 * never transition state to "ready"/"failed" or clear a newer epoch's `inFlight` lock.
 */
export function createSingleFlightInitializer(
  task: () => Promise<void>
): SingleFlightInitializer {
  let state: DbInitState = "uninitialized";
  let inFlight: Promise<void> | null = null;
  let generation = 0;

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
    const myGeneration = generation;
    const promise = (async () => {
      try {
        await task();
        if (myGeneration === generation) {
          transition("ready");
        }
      } catch (err) {
        if (
          myGeneration === generation &&
          canTransitionDbInitState(state, "failed")
        ) {
          transition("failed");
        }
        throw err;
      } finally {
        if (myGeneration === generation) {
          inFlight = null;
        }
      }
    })();

    inFlight = promise;
    return promise;
  };

  const reset = (): void => {
    generation += 1;
    inFlight = null;
    if (state !== "uninitialized") {
      transition("uninitialized");
    }
  };

  return {
    getState: () => state,
    getGeneration: () => generation,
    run,
    reset,
  };
}

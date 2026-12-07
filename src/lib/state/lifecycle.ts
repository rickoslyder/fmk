/**
 * Canonical zero-I/O Lifecycle State Machine tables for DB Initialization
 * and Person Image Fetching.
 *
 * Single source of truth live-called by src/lib/db/init.ts, src/lib/db/seed.ts,
 * src/lib/images/fetcher.ts, and src/hooks/usePersonImage.ts, and directly
 * exported to Lean 4 formal proofs via scripts/export_state_tables.mjs.
 */

export const DB_INIT_STATES = [
  "uninitialized",
  "initializing",
  "ready",
  "failed",
] as const;

export type DbInitState = (typeof DB_INIT_STATES)[number];

export const DB_INIT_TRANSITIONS: Readonly<
  Record<DbInitState, readonly DbInitState[]>
> = {
  uninitialized: ["initializing"],
  initializing: ["ready", "failed", "uninitialized"],
  ready: ["ready", "uninitialized"],
  failed: ["initializing", "uninitialized"],
} as const;

export function canTransitionDbInitState(
  from: DbInitState,
  to: DbInitState
): boolean {
  if (!Object.hasOwn(DB_INIT_TRANSITIONS, from)) {
    return false;
  }
  return DB_INIT_TRANSITIONS[from].includes(to);
}

export const IMAGE_FETCH_STATES = [
  "idle",
  "loading",
  "loaded",
  "error",
] as const;

export type ImageFetchState = (typeof IMAGE_FETCH_STATES)[number];

export const IMAGE_FETCH_TRANSITIONS: Readonly<
  Record<ImageFetchState, readonly ImageFetchState[]>
> = {
  idle: ["loading", "loaded", "error"],
  loading: ["loaded", "error", "idle"],
  loaded: ["loading", "idle"],
  error: ["loading", "idle"],
} as const;

export function canTransitionImageFetchState(
  from: ImageFetchState,
  to: ImageFetchState
): boolean {
  if (!Object.hasOwn(IMAGE_FETCH_TRANSITIONS, from)) {
    return false;
  }
  return IMAGE_FETCH_TRANSITIONS[from].includes(to);
}

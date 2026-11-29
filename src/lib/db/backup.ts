import { SECURITY_LIMITS } from "@/lib/state";
import { safeJsonParse } from "@/lib/core";
import type {
  CustomCategory,
  CustomPerson,
  GameHistoryEntry,
  Gender,
  Person,
  Preferences,
} from "@/types";
import type { CustomList } from "./schema";

export interface ValidatedBackupPayload {
  version: number;
  exportedAt: string;
  preferences?: Preferences[];
  people?: Person[];
  customPeople?: CustomPerson[];
  customCategories?: CustomCategory[];
  customLists?: CustomList[];
  gameHistory?: GameHistoryEntry[];
}

export type BackupParseResult =
  | { ok: true; data: ValidatedBackupPayload }
  | { ok: false; error: string };

const VALID_GENDERS: readonly Gender[] = ["male", "female", "other"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasNonEmptyStringId(row: Record<string, unknown>): boolean {
  return typeof row.id === "string" && row.id.trim().length > 0;
}

function isValidGender(value: unknown): value is Gender {
  return (
    typeof value === "string" &&
    (VALID_GENDERS as readonly string[]).includes(value)
  );
}

function validateTableRows<T>(
  raw: unknown,
  tableName: string,
  rowCheck: (row: Record<string, unknown>) => boolean
): { ok: true; rows: T[] | undefined } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, rows: undefined };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `Invalid ${tableName} table: expected an array` };
  }
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item) || !hasNonEmptyStringId(item) || !rowCheck(item)) {
      return {
        ok: false,
        error: `Invalid row at ${tableName}[${i}]`,
      };
    }
  }
  return { ok: true, rows: raw as T[] };
}

/**
 * Checks whether a backup file size is within the canonical import limit (10 MiB).
 */
export function isBackupFileSizeAllowed(byteSize: number): boolean {
  return (
    typeof byteSize === "number" &&
    Number.isFinite(byteSize) &&
    byteSize >= 0 &&
    byteSize <= SECURITY_LIMITS.MAX_BACKUP_IMPORT_BYTES
  );
}

/**
 * Prototype-safely parses and validates an admin database backup JSON payload,
 * enforcing the byte-size cap and basic per-row structural integrity.
 */
export function parseAndValidateBackupJson(rawText: string): BackupParseResult {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return { ok: false, error: "Backup file is empty" };
  }

  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (!isBackupFileSizeAllowed(byteLength)) {
    return {
      ok: false,
      error: `Backup file exceeds maximum allowed size (${SECURITY_LIMITS.MAX_BACKUP_IMPORT_BYTES} bytes)`,
    };
  }

  const parsed = safeJsonParse<unknown>(rawText);
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    return { ok: false, error: "Invalid backup file format" };
  }

  const obj = parsed.value;
  if (
    typeof obj.version !== "number" ||
    !Number.isInteger(obj.version) ||
    obj.version < 1
  ) {
    return { ok: false, error: "Invalid backup version" };
  }
  if (
    typeof obj.exportedAt !== "string" ||
    obj.exportedAt.trim().length === 0 ||
    Number.isNaN(Date.parse(obj.exportedAt))
  ) {
    return { ok: false, error: "Invalid backup exportedAt timestamp" };
  }

  const preferences = validateTableRows<Preferences>(
    obj.preferences,
    "preferences",
    (row) => Array.isArray(row.genderFilter) && Array.isArray(row.ageRange)
  );
  if (!preferences.ok) return preferences;

  const people = validateTableRows<Person>(
    obj.people,
    "people",
    (row) =>
      typeof row.name === "string" &&
      row.name.trim().length > 0 &&
      isValidGender(row.gender) &&
      typeof row.categoryId === "string"
  );
  if (!people.ok) return people;

  const customPeople = validateTableRows<CustomPerson>(
    obj.customPeople,
    "customPeople",
    (row) =>
      typeof row.name === "string" &&
      row.name.trim().length > 0 &&
      isValidGender(row.gender) &&
      typeof row.listId === "string"
  );
  if (!customPeople.ok) return customPeople;

  const customCategories = validateTableRows<CustomCategory>(
    obj.customCategories,
    "customCategories",
    (row) =>
      typeof row.name === "string" &&
      row.name.trim().length > 0 &&
      Array.isArray(row.people)
  );
  if (!customCategories.ok) return customCategories;

  const customLists = validateTableRows<CustomList>(
    obj.customLists,
    "customLists",
    (row) => typeof row.name === "string" && row.name.trim().length > 0
  );
  if (!customLists.ok) return customLists;

  const gameHistory = validateTableRows<GameHistoryEntry>(
    obj.gameHistory,
    "gameHistory",
    (row) =>
      typeof row.categoryId === "string" && Array.isArray(row.rounds)
  );
  if (!gameHistory.ok) return gameHistory;

  return {
    ok: true,
    data: {
      version: obj.version,
      exportedAt: obj.exportedAt,
      ...(preferences.rows !== undefined ? { preferences: preferences.rows } : {}),
      ...(people.rows !== undefined ? { people: people.rows } : {}),
      ...(customPeople.rows !== undefined ? { customPeople: customPeople.rows } : {}),
      ...(customCategories.rows !== undefined
        ? { customCategories: customCategories.rows }
        : {}),
      ...(customLists.rows !== undefined ? { customLists: customLists.rows } : {}),
      ...(gameHistory.rows !== undefined ? { gameHistory: gameHistory.rows } : {}),
    },
  };
}

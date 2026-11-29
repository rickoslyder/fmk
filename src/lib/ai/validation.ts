import { SECURITY_LIMITS } from "@/lib/state";
import { safeJsonParse } from "@/lib/core";
import type { Gender } from "@/types";

export interface ValidatedGenerateRequest {
  prompt: string;
  count: number;
  genderFilter?: Gender[];
  ageRange?: [number, number];
}

export interface ValidatedPersonInput {
  name: string;
  gender: Gender;
  birthYear: number;
}

export interface ValidatedValidateRequest {
  categoryDescription: string;
  people: ValidatedPersonInput[];
}

export interface GeneratedPersonPayload {
  name: string;
  gender: Gender;
  birthYear: number;
  reason?: string;
}

export interface ValidationScoreResult {
  scores: {
    relevance: number;
    recognition: number;
    diversity: number;
    appropriateness: number;
    imageAvailability: number;
  };
  overallScore: number;
  feedback: string;
  flaggedPeople: string[];
  suggestions: string[];
}

const VALID_GENDERS: readonly Gender[] = ["male", "female", "other"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidGender(value: unknown): value is Gender {
  return typeof value === "string" && (VALID_GENDERS as readonly string[]).includes(value);
}

/**
 * Validates and normalizes POST /api/ai/generate request body.
 */
export function validateGenerateRequest(
  raw: unknown
): { ok: true; value: ValidatedGenerateRequest } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const rawPrompt = raw.prompt;
  if (typeof rawPrompt !== "string") {
    return { ok: false, error: "Please provide a category description" };
  }
  const prompt = rawPrompt.trim();
  if (prompt.length < SECURITY_LIMITS.AI_PROMPT_MIN_LENGTH) {
    return {
      ok: false,
      error: `Category description must be at least ${SECURITY_LIMITS.AI_PROMPT_MIN_LENGTH} characters`,
    };
  }
  if (prompt.length > SECURITY_LIMITS.AI_PROMPT_MAX_LENGTH) {
    return {
      ok: false,
      error: `Category description must not exceed ${SECURITY_LIMITS.AI_PROMPT_MAX_LENGTH} characters`,
    };
  }

  let count = 30;
  if (raw.count !== undefined) {
    if (
      typeof raw.count !== "number" ||
      !Number.isInteger(raw.count) ||
      raw.count < SECURITY_LIMITS.AI_COUNT_MIN ||
      raw.count > SECURITY_LIMITS.AI_COUNT_MAX
    ) {
      return {
        ok: false,
        error: `count must be an integer between ${SECURITY_LIMITS.AI_COUNT_MIN} and ${SECURITY_LIMITS.AI_COUNT_MAX}`,
      };
    }
    count = raw.count;
  }

  let genderFilter: Gender[] | undefined;
  if (raw.genderFilter !== undefined) {
    if (
      !Array.isArray(raw.genderFilter) ||
      raw.genderFilter.length === 0 ||
      raw.genderFilter.length > VALID_GENDERS.length ||
      !raw.genderFilter.every(isValidGender)
    ) {
      return {
        ok: false,
        error: "genderFilter must be a non-empty list of valid genders",
      };
    }
    genderFilter = [...new Set(raw.genderFilter)];
  }

  let ageRange: [number, number] | undefined;
  if (raw.ageRange !== undefined) {
    if (
      !Array.isArray(raw.ageRange) ||
      raw.ageRange.length !== 2 ||
      typeof raw.ageRange[0] !== "number" ||
      typeof raw.ageRange[1] !== "number" ||
      !Number.isInteger(raw.ageRange[0]) ||
      !Number.isInteger(raw.ageRange[1]) ||
      raw.ageRange[0] < SECURITY_LIMITS.MIN_AGE_BOUND ||
      raw.ageRange[1] > SECURITY_LIMITS.MAX_AGE_BOUND ||
      raw.ageRange[0] > raw.ageRange[1]
    ) {
      return {
        ok: false,
        error: `ageRange must be [min, max] integers within ${SECURITY_LIMITS.MIN_AGE_BOUND}-${SECURITY_LIMITS.MAX_AGE_BOUND}`,
      };
    }
    ageRange = [raw.ageRange[0], raw.ageRange[1]];
  }

  return {
    ok: true,
    value: { prompt, count, genderFilter, ageRange },
  };
}

/**
 * Validates and normalizes POST /api/ai/validate request body.
 */
export function validateValidateRequest(
  raw: unknown
): { ok: true; value: ValidatedValidateRequest } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  if (typeof raw.categoryDescription !== "string") {
    return { ok: false, error: "Missing required fields" };
  }
  const categoryDescription = raw.categoryDescription.trim();
  if (
    categoryDescription.length < SECURITY_LIMITS.AI_PROMPT_MIN_LENGTH ||
    categoryDescription.length > SECURITY_LIMITS.AI_PROMPT_MAX_LENGTH
  ) {
    return {
      ok: false,
      error: `categoryDescription must be ${SECURITY_LIMITS.AI_PROMPT_MIN_LENGTH}-${SECURITY_LIMITS.AI_PROMPT_MAX_LENGTH} characters`,
    };
  }

  if (
    !Array.isArray(raw.people) ||
    raw.people.length === 0 ||
    raw.people.length > SECURITY_LIMITS.AI_VALIDATE_MAX_PEOPLE
  ) {
    return {
      ok: false,
      error: `people must contain between 1 and ${SECURITY_LIMITS.AI_VALIDATE_MAX_PEOPLE} entries`,
    };
  }

  const maxBirthYear = new Date().getFullYear();
  const validatedPeople: ValidatedPersonInput[] = [];
  for (const item of raw.people) {
    if (!isRecord(item)) {
      return { ok: false, error: "Each person entry must be an object" };
    }
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (name.length === 0 || name.length > 120) {
      return { ok: false, error: "Each person must have a valid name (1-120 chars)" };
    }
    if (!isValidGender(item.gender)) {
      return { ok: false, error: "Each person must have a valid gender" };
    }
    if (
      typeof item.birthYear !== "number" ||
      !Number.isInteger(item.birthYear) ||
      item.birthYear < SECURITY_LIMITS.MIN_BIRTH_YEAR ||
      item.birthYear > maxBirthYear
    ) {
      return { ok: false, error: "Each person must have a valid integer birthYear" };
    }
    validatedPeople.push({
      name,
      gender: item.gender,
      birthYear: item.birthYear,
    });
  }

  return {
    ok: true,
    value: { categoryDescription, people: validatedPeople },
  };
}

/**
 * Extracts and strictly validates a JSON array of generated people from raw LLM text.
 */
export function parseGeneratedPeopleFromText(
  rawText: string,
  maxItems: number = SECURITY_LIMITS.AI_COUNT_MAX
): GeneratedPersonPayload[] {
  let cleaned = rawText;
  if (cleaned.includes("```")) {
    cleaned = cleaned.replace(/```(?:json)?\s*/g, "").replace(/```\s*/g, "");
  }

  const jsonMatch = cleaned.match(/\[[\s\S]*\]/);
  if (!jsonMatch) {
    throw new Error("No JSON array found in AI response");
  }

  const parsed = safeJsonParse<unknown>(jsonMatch[0]);
  if (!parsed.ok || !Array.isArray(parsed.value)) {
    throw new Error("Failed to parse JSON array from AI response");
  }

  const maxBirthYear = new Date().getFullYear() - SECURITY_LIMITS.MIN_AGE_BOUND;
  const seenNames = new Set<string>();
  const results: GeneratedPersonPayload[] = [];

  for (const entry of parsed.value) {
    if (results.length >= maxItems) break;
    if (!isRecord(entry)) continue;

    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (name.length === 0 || name.length > 120) continue;

    const dedupeKey = name.toLowerCase();
    if (seenNames.has(dedupeKey)) continue;

    const gender: Gender = isValidGender(entry.gender) ? entry.gender : "other";
    const rawBirthYear = entry.birthYear;
    const birthYear =
      typeof rawBirthYear === "number" &&
      Number.isInteger(rawBirthYear) &&
      rawBirthYear >= SECURITY_LIMITS.MIN_BIRTH_YEAR &&
      rawBirthYear <= maxBirthYear
        ? rawBirthYear
        : 1990;

    const reason =
      typeof entry.reason === "string" ? entry.reason.trim().slice(0, 240) : undefined;

    seenNames.add(dedupeKey);
    results.push({ name, gender, birthYear, reason });
  }

  return results;
}

function clampScore(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(10, Math.round(value * 10) / 10));
}

function sanitizeStringArray(value: unknown, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, 200))
    .filter((item) => item.length > 0)
    .slice(0, maxLen);
}

/**
 * Extracts and validates the AI category validation JSON object.
 */
export function parseValidationResultFromText(
  rawText: string
): ValidationScoreResult | null {
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;

  const parsed = safeJsonParse<unknown>(jsonMatch[0]);
  if (!parsed.ok || !isRecord(parsed.value)) return null;

  const rawScores = isRecord(parsed.value.scores) ? parsed.value.scores : {};
  const scores = {
    relevance: clampScore(rawScores.relevance, 7),
    recognition: clampScore(rawScores.recognition, 7),
    diversity: clampScore(rawScores.diversity, 7),
    appropriateness: clampScore(rawScores.appropriateness, 8),
    imageAvailability: clampScore(rawScores.imageAvailability, 7),
  };

  const avg =
    (scores.relevance +
      scores.recognition +
      scores.diversity +
      scores.appropriateness +
      scores.imageAvailability) /
    5;

  return {
    scores,
    overallScore: clampScore(parsed.value.overallScore, avg),
    feedback:
      typeof parsed.value.feedback === "string"
        ? parsed.value.feedback.trim().slice(0, 500)
        : "List evaluated.",
    flaggedPeople: sanitizeStringArray(parsed.value.flaggedPeople, 50),
    suggestions: sanitizeStringArray(parsed.value.suggestions, 20),
  };
}

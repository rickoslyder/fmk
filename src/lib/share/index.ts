/**
 * Share functionality and safe share-payload codec for FMK game results.
 * Enforces URL scheme validation, bounded payload size, and prototype-pollution guards.
 */

import type { Round, Assignment } from "@/types";
import {
  SECURITY_LIMITS,
  isAllowedExternalScheme,
  isFmkSlot,
} from "@/lib/state";
import { safeJsonParse } from "@/lib/core";

export interface ShareResult {
  success: boolean;
  method: "webshare" | "clipboard" | "none";
  error?: string;
}

export interface SharedAssignmentEntry {
  personName: string;
  assignment: Assignment;
}

export interface SharedRoundSummary {
  assignments: SharedAssignmentEntry[];
}

export interface SharePayload {
  v: 1;
  categoryName: string;
  rounds: SharedRoundSummary[];
  url?: string;
}

export type DecodeSharePayloadResult =
  | { ok: true; payload: SharePayload }
  | { ok: false; error: string };

const MAX_SHARE_ROUNDS = 50;
const MAX_SHARE_LABEL_LENGTH = 120;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

function sanitizeText(input: string, maxLength: number): string {
  return input.replace(CONTROL_CHARS_RE, " ").trim().slice(0, maxLength);
}

/**
 * Validates that an optional share URL uses HTTPS and carries no embedded credentials.
 */
export function validateShareUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!isAllowedExternalScheme(parsed.protocol)) {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  return parsed.toString();
}

function toBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(encoded: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    return null;
  }
  if (encoded.length % 4 === 1) {
    return null;
  }
  const padded =
    encoded.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (encoded.length % 4)) % 4);
  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(padded, "base64"));
    }
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Encodes a validated SharePayload into a bounded base64url token.
 */
export function encodeSharePayload(payload: SharePayload): string {
  const categoryName = sanitizeText(payload.categoryName, MAX_SHARE_LABEL_LENGTH);
  if (categoryName.length === 0) {
    throw new Error("Empty categoryName in share payload");
  }
  if (!Array.isArray(payload.rounds) || payload.rounds.length === 0) {
    throw new Error("Share payload requires at least one round");
  }

  const sanitizedRounds: SharedRoundSummary[] = payload.rounds
    .slice(0, MAX_SHARE_ROUNDS)
    .map((round) => {
      if (!Array.isArray(round.assignments) || round.assignments.length !== 3) {
        throw new Error("Each shared round must have exactly 3 assignments");
      }
      const usedSlots = new Set<Assignment>();
      const entries: SharedAssignmentEntry[] = round.assignments.map((entry) => {
        const personName = sanitizeText(entry.personName, MAX_SHARE_LABEL_LENGTH);
        if (personName.length === 0) {
          throw new Error("Empty personName in share payload");
        }
        if (!isFmkSlot(entry.assignment)) {
          throw new Error("Invalid FMK assignment slot in share payload");
        }
        if (usedSlots.has(entry.assignment)) {
          throw new Error("Duplicate FMK slot in shared round");
        }
        usedSlots.add(entry.assignment);
        return {
          personName,
          assignment: entry.assignment,
        };
      });
      return { assignments: entries };
    });

  const sanitized: SharePayload = {
    v: 1,
    categoryName,
    rounds: sanitizedRounds,
  };

  if (payload.url !== undefined) {
    const safeUrl = validateShareUrl(payload.url);
    if (!safeUrl) {
      throw new Error("Invalid share URL scheme");
    }
    sanitized.url = safeUrl;
  }

  const json = JSON.stringify(sanitized);
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > SECURITY_LIMITS.SHARE_PAYLOAD_MAX_BYTES) {
    throw new Error("Share payload exceeds maximum allowed size");
  }
  return toBase64Url(bytes);
}

/**
 * Decodes and strictly validates an untrusted base64url share payload.
 * Enforces encoded & decoded byte caps, prototype-pollution guards,
 * schema validation, and HTTPS-only URL checks.
 */
export function decodeSharePayload(rawToken: string): DecodeSharePayloadResult {
  if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
    return { ok: false, error: "Empty share payload" };
  }

  const trimmed = rawToken.trim();
  const maxEncodedChars = Math.ceil(
    (SECURITY_LIMITS.SHARE_PAYLOAD_MAX_BYTES * 4) / 3
  ) + 4;
  if (trimmed.length > maxEncodedChars) {
    return { ok: false, error: "Share payload exceeds maximum encoded size" };
  }

  const decodedBytes = fromBase64Url(trimmed);
  if (!decodedBytes) {
    return { ok: false, error: "Malformed base64url share payload" };
  }
  if (decodedBytes.byteLength > SECURITY_LIMITS.SHARE_PAYLOAD_MAX_BYTES) {
    return { ok: false, error: "Share payload exceeds maximum decoded size" };
  }

  const rawJson = new TextDecoder().decode(decodedBytes);
  const parsed = safeJsonParse<unknown>(rawJson);
  if (
    !parsed.ok ||
    typeof parsed.value !== "object" ||
    parsed.value === null ||
    Array.isArray(parsed.value)
  ) {
    return { ok: false, error: "Invalid share payload JSON" };
  }

  const obj = parsed.value as Record<string, unknown>;
  if (obj.v !== 1) {
    return { ok: false, error: "Unsupported share payload version" };
  }

  if (typeof obj.categoryName !== "string") {
    return { ok: false, error: "Invalid categoryName in share payload" };
  }
  const categoryName = sanitizeText(obj.categoryName, MAX_SHARE_LABEL_LENGTH);
  if (categoryName.length === 0) {
    return { ok: false, error: "Empty categoryName in share payload" };
  }

  if (
    !Array.isArray(obj.rounds) ||
    obj.rounds.length === 0 ||
    obj.rounds.length > MAX_SHARE_ROUNDS
  ) {
    return { ok: false, error: "Invalid rounds array in share payload" };
  }

  const validatedRounds: SharedRoundSummary[] = [];
  for (const roundItem of obj.rounds) {
    if (
      typeof roundItem !== "object" ||
      roundItem === null ||
      Array.isArray(roundItem)
    ) {
      return { ok: false, error: "Invalid round entry in share payload" };
    }
    const rawAssignments = (roundItem as Record<string, unknown>).assignments;
    if (!Array.isArray(rawAssignments) || rawAssignments.length !== 3) {
      return { ok: false, error: "Each shared round must have 3 assignments" };
    }

    const usedSlots = new Set<Assignment>();
    const entries: SharedAssignmentEntry[] = [];
    for (const item of rawAssignments) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        return { ok: false, error: "Invalid assignment entry in share payload" };
      }
      const entryObj = item as Record<string, unknown>;
      if (typeof entryObj.personName !== "string") {
        return { ok: false, error: "Invalid personName in share payload" };
      }
      const personName = sanitizeText(
        entryObj.personName,
        MAX_SHARE_LABEL_LENGTH
      );
      if (personName.length === 0) {
        return { ok: false, error: "Empty personName in share payload" };
      }
      if (
        typeof entryObj.assignment !== "string" ||
        !isFmkSlot(entryObj.assignment)
      ) {
        return { ok: false, error: "Invalid FMK assignment slot in share payload" };
      }
      if (usedSlots.has(entryObj.assignment)) {
        return { ok: false, error: "Duplicate FMK slot in shared round" };
      }
      usedSlots.add(entryObj.assignment);
      entries.push({ personName, assignment: entryObj.assignment });
    }
    validatedRounds.push({ assignments: entries });
  }

  let validatedUrl: string | undefined;
  if (obj.url !== undefined) {
    if (typeof obj.url !== "string") {
      return { ok: false, error: "Invalid url field in share payload" };
    }
    const safeUrl = validateShareUrl(obj.url);
    if (!safeUrl) {
      return { ok: false, error: "Disallowed URL scheme in share payload" };
    }
    validatedUrl = safeUrl;
  }

  return {
    ok: true,
    payload: {
      v: 1,
      categoryName,
      rounds: validatedRounds,
      ...(validatedUrl ? { url: validatedUrl } : {}),
    },
  };
}

/**
 * Check if Web Share API is available
 */
export function canWebShare(): boolean {
  return typeof navigator !== "undefined" && "share" in navigator;
}

/**
 * Check if clipboard API is available
 */
export function canCopyToClipboard(): boolean {
  return typeof navigator !== "undefined" && "clipboard" in navigator;
}

/**
 * Format assignment for display
 */
function formatAssignment(assignment: Assignment): string {
  switch (assignment) {
    case "fuck":
      return "💕 F";
    case "marry":
      return "💍 M";
    case "kill":
      return "💀 K";
    default:
      return assignment;
  }
}

function getSafeShareOrigin(): string {
  if (typeof window !== "undefined") {
    const validated = validateShareUrl(window.location.origin);
    if (validated) return validated.replace(/\/$/, "");
  }
  return "fmk.app";
}

/**
 * Generate share text for a round
 */
export function generateRoundShareText(
  round: Round,
  categoryName: string
): string {
  const safeCategory = sanitizeText(categoryName, MAX_SHARE_LABEL_LENGTH);
  const assignments = round.assignments
    .map(
      (a) =>
        `${formatAssignment(a.assignment)}: ${sanitizeText(a.person.name, MAX_SHARE_LABEL_LENGTH)}`
    )
    .join("\n");

  return `FMK: ${safeCategory}\n\n${assignments}\n\nPlay at ${getSafeShareOrigin()}`;
}

/**
 * Generate share text for a full game session
 */
export function generateSessionShareText(
  rounds: Round[],
  categoryName: string
): string {
  const safeCategory = sanitizeText(categoryName, MAX_SHARE_LABEL_LENGTH);
  const roundTexts = rounds.slice(0, MAX_SHARE_ROUNDS).map((round, index) => {
    const assignments = round.assignments
      .map(
        (a) =>
          `${formatAssignment(a.assignment)}: ${sanitizeText(a.person.name, MAX_SHARE_LABEL_LENGTH)}`
      )
      .join(" | ");
    return `Round ${index + 1}: ${assignments}`;
  });

  return `FMK Game - ${safeCategory}\n\n${roundTexts.join("\n")}\n\n${rounds.length} rounds played!\n\nPlay at ${getSafeShareOrigin()}`;
}

/**
 * Share content using Web Share API or clipboard fallback.
 * Rejects any non-HTTPS URL before dispatching.
 */
export async function shareContent(
  title: string,
  text: string,
  url?: string
): Promise<ShareResult> {
  const safeTitle = sanitizeText(title, MAX_SHARE_LABEL_LENGTH);
  let safeUrl: string | undefined;

  if (url !== undefined) {
    const validated = validateShareUrl(url);
    if (!validated) {
      return {
        success: false,
        method: "none",
        error: "Invalid share URL",
      };
    }
    safeUrl = validated;
  }

  // Try Web Share API first
  if (canWebShare()) {
    try {
      await navigator.share({
        title: safeTitle,
        text,
        url: safeUrl,
      });
      return { success: true, method: "webshare" };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { success: false, method: "none", error: "Share cancelled" };
      }
      // Fall through to clipboard
    }
  }

  // Fallback to clipboard
  if (canCopyToClipboard()) {
    try {
      const fullText = safeUrl ? `${text}\n\n${safeUrl}` : text;
      await navigator.clipboard.writeText(fullText);
      return { success: true, method: "clipboard" };
    } catch {
      return {
        success: false,
        method: "clipboard",
        error: "Failed to copy to clipboard",
      };
    }
  }

  return {
    success: false,
    method: "none",
    error: "Sharing not supported on this device",
  };
}

/**
 * Share a round result
 */
export async function shareRound(
  round: Round,
  categoryName: string
): Promise<ShareResult> {
  const text = generateRoundShareText(round, categoryName);
  return shareContent("FMK Round Result", text);
}

/**
 * Share a full game session
 */
export async function shareSession(
  rounds: Round[],
  categoryName: string
): Promise<ShareResult> {
  const text = generateSessionShareText(rounds, categoryName);
  return shareContent("FMK Game Result", text);
}

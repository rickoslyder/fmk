/**
 * Haptic feedback manager for FMK game.
 * Uses Vibration API with prototype-safe pattern lookup.
 */

import { safeGet } from "@/lib/core";

type HapticType =
  | "light"
  | "medium"
  | "heavy"
  | "success"
  | "error"
  | "select";

const HAPTIC_PATTERNS: Readonly<Record<HapticType, number | number[]>> = {
  light: 10,
  medium: 25,
  heavy: 50,
  success: [30, 50, 30],
  error: [50, 30, 50, 30, 50],
  select: [15, 30, 40],
};

let hapticsEnabled = true;

function isVibrationSupported(): boolean {
  return typeof navigator !== "undefined" && "vibrate" in navigator;
}

export function triggerHaptic(type: HapticType): void {
  if (!hapticsEnabled || !isVibrationSupported()) return;

  const pattern = safeGet(HAPTIC_PATTERNS, type);
  if (pattern === undefined) return;

  try {
    navigator.vibrate(pattern);
  } catch {
    // Vibration may fail silently on some devices
  }
}

export function setHapticsEnabled(enabled: boolean): void {
  hapticsEnabled = enabled;
}

export function isHapticsEnabled(): boolean {
  return hapticsEnabled;
}

export function areHapticsAvailable(): boolean {
  return isVibrationSupported();
}

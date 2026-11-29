"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { fetchPersonImage, type ImageFetchStatus } from "@/lib/images";
import { MonotonicRequestGuard, sanitizeImageSrc } from "@/lib/core";
import { canTransitionImageFetchState } from "@/lib/state";
import type { Person, CustomPerson } from "@/types";

interface UsePersonImageResult {
  imageUrl: string | null;
  status: ImageFetchStatus;
  error: string | null;
  refetch: () => void;
}

/**
 * Pure single-hop transition resolver strictly enforcing canonical IMAGE_FETCH_TRANSITIONS.
 * Rejects forbidden direct jumps (e.g. loaded -> error or error -> loaded) with no
 * implicit two-hop bypass.
 */
export function resolveNextImageFetchStatus(
  current: ImageFetchStatus,
  next: ImageFetchStatus
): ImageFetchStatus {
  if (current === next) return current;
  return canTransitionImageFetchState(current, next) ? next : current;
}

/**
 * Hook to fetch and cache a person's image with monotonic generation guard
 * and AbortController cancellation to eliminate stale-response clobbering.
 */
export function usePersonImage(
  person: Person | CustomPerson
): UsePersonImageResult {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<ImageFetchStatus>("idle");
  const [error, setError] = useState<string | null>(null);

  const statusRef = useRef<ImageFetchStatus>("idle");
  const guardRef = useRef<MonotonicRequestGuard | null>(null);
  const personRef = useRef<Person | CustomPerson>(person);
  personRef.current = person;

  const setSafeStatus = useCallback((next: ImageFetchStatus) => {
    const current = statusRef.current;
    const resolved = resolveNextImageFetchStatus(current, next);
    if (resolved === current) return;
    statusRef.current = resolved;
    setStatus(resolved);
  }, []);

  const runFetch = useCallback(
    async (bypassCache: boolean) => {
      const currentPerson = personRef.current;
      if (!guardRef.current) {
        guardRef.current = new MonotonicRequestGuard();
      }
      const guard = guardRef.current;

      // Cancel any previous in-flight request and acquire monotonic token
      const { token, signal } = guard.begin();

      // Clear previous person's image immediately so stale avatars never flash
      setImageUrl(null);
      setError(null);

      // Explicitly transition into "loading" (valid single-hop from idle, loaded, or error)
      setSafeStatus("loading");

      // Custom people might have their own base64 image — validate strictly
      if ("imageBase64" in currentPerson && currentPerson.imageBase64) {
        const safeSrc = sanitizeImageSrc(currentPerson.imageBase64);
        if (!guard.isCurrent(token)) return;
        guard.finish(token);
        if (safeSrc) {
          setImageUrl(safeSrc);
          setSafeStatus("loaded");
        } else {
          setError("Invalid image format");
          setSafeStatus("error");
        }
        return;
      }

      // Custom people without images get a placeholder
      if ("listId" in currentPerson) {
        if (!guard.isCurrent(token)) return;
        guard.finish(token);
        setError("No image");
        setSafeStatus("error");
        return;
      }

      try {
        const result = await fetchPersonImage(currentPerson as Person, {
          signal,
          bypassCache,
        });

        // Drop stale response if superseded or unmounted
        if (!guard.isCurrent(token) || signal.aborted) {
          return;
        }
        guard.finish(token);

        if (result.status === "loaded" && result.imageUrl) {
          const safeSrc = sanitizeImageSrc(result.imageUrl);
          if (safeSrc) {
            setImageUrl(safeSrc);
            setError(null);
            setSafeStatus("loaded");
            return;
          }
        }

        setImageUrl(null);
        setError(result.error || "Failed to load image");
        setSafeStatus("error");
      } catch (err) {
        if (!guard.isCurrent(token) || signal.aborted) {
          return;
        }
        guard.finish(token);
        setImageUrl(null);
        setError("Failed to load image");
        setSafeStatus("error");
        console.error("usePersonImage error:", err);
      }
    },
    [setSafeStatus]
  );

  useEffect(() => {
    const guard = new MonotonicRequestGuard();
    guardRef.current = guard;
    setSafeStatus("idle");
    void runFetch(false);

    return () => {
      guard.dispose();
      setSafeStatus("idle");
    };
  }, [person.id, runFetch, setSafeStatus]);

  const refetch = useCallback(() => {
    void runFetch(true);
  }, [runFetch]);

  return {
    imageUrl,
    status,
    error,
    refetch,
  };
}

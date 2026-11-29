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
    if (current === next) return;
    if (canTransitionImageFetchState(current, next)) {
      statusRef.current = next;
      setStatus(next);
    } else if (
      canTransitionImageFetchState(current, "idle") &&
      canTransitionImageFetchState("idle", next)
    ) {
      statusRef.current = next;
      setStatus(next);
    }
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

      setSafeStatus("loading");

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
    void runFetch(false);

    return () => {
      guard.dispose();
    };
  }, [person.id, runFetch]);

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

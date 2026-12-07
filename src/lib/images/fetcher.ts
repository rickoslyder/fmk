/**
 * Waterfall image fetcher.
 * Tries sources in order: IndexedDB cache -> TMDB -> Wikipedia -> error.
 * Routes all network I/O through Layer-0 HTTP primitives with AbortSignal propagation.
 */

import { getPersonImageByTMDBId, getPersonImageByName } from "./tmdb";
import { getWikipediaImage } from "./wikipedia";
import { getCachedImage, cacheImage } from "./cache";
import { fetchLocalApiJson, sanitizeImageSrc } from "@/lib/core";
import type { ImageFetchState } from "@/lib/state";
import type { Person } from "@/types";

export type ImageFetchStatus = ImageFetchState;

export interface ImageFetchResult {
  status: ImageFetchStatus;
  imageUrl: string | null;
  source: "cache" | "tmdb" | "wikipedia" | null;
  error?: string;
}

export interface FetchPersonImageOptions {
  signal?: AbortSignal;
  bypassCache?: boolean;
}

interface ProxyApiResponse {
  success?: boolean;
  dataUrl?: string;
}

/**
 * Fetch image through local /api/images/proxy and validate the returned data URL.
 */
async function fetchViaProxy(
  url: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) return null;

  try {
    const proxyUrl = `/api/images/proxy?url=${encodeURIComponent(url)}`;
    const result = await fetchLocalApiJson<ProxyApiResponse>(proxyUrl, {
      method: "GET",
      signal,
    });

    if (!result.ok || !result.data?.success || !result.data.dataUrl) {
      return null;
    }

    return sanitizeImageSrc(result.data.dataUrl);
  } catch {
    return null;
  }
}

/**
 * Fetch image for a person using waterfall strategy with cancellation checks.
 */
export async function fetchPersonImage(
  person: Person,
  options: FetchPersonImageOptions = {}
): Promise<ImageFetchResult> {
  const { signal, bypassCache = false } = options;

  if (signal?.aborted) {
    return {
      status: "idle",
      imageUrl: null,
      source: null,
      error: "Cancelled",
    };
  }

  // 1. Check cache first unless explicitly bypassing on refetch
  if (!bypassCache) {
    const cached = await getCachedImage(person.id);
    if (signal?.aborted) {
      return { status: "idle", imageUrl: null, source: null, error: "Cancelled" };
    }
    if (cached) {
      return {
        status: "loaded",
        imageUrl: cached,
        source: "cache",
      };
    }
  }

  // 2. Try TMDB
  let imageUrl: string | null = null;

  if (person.tmdbId) {
    imageUrl = await getPersonImageByTMDBId(person.tmdbId, "w342", signal);
  }

  if (!imageUrl && !signal?.aborted) {
    imageUrl = await getPersonImageByName(person.name, "w342", signal);
  }

  if (signal?.aborted) {
    return { status: "idle", imageUrl: null, source: null, error: "Cancelled" };
  }

  if (imageUrl) {
    const dataUrl = await fetchViaProxy(imageUrl, signal);
    if (signal?.aborted) {
      return { status: "idle", imageUrl: null, source: null, error: "Cancelled" };
    }
    if (dataUrl) {
      await cacheImage(person.id, dataUrl);
      return {
        status: "loaded",
        imageUrl: dataUrl,
        source: "tmdb",
      };
    }
  }

  // 3. Try Wikipedia
  if (signal?.aborted) {
    return { status: "idle", imageUrl: null, source: null, error: "Cancelled" };
  }

  const wikiUrl = await getWikipediaImage(person.name, signal);
  if (signal?.aborted) {
    return { status: "idle", imageUrl: null, source: null, error: "Cancelled" };
  }

  if (wikiUrl) {
    const dataUrl = await fetchViaProxy(wikiUrl, signal);
    if (signal?.aborted) {
      return { status: "idle", imageUrl: null, source: null, error: "Cancelled" };
    }
    if (dataUrl) {
      await cacheImage(person.id, dataUrl);
      return {
        status: "loaded",
        imageUrl: dataUrl,
        source: "wikipedia",
      };
    }
  }

  // 4. All sources failed
  return {
    status: "error",
    imageUrl: null,
    source: null,
    error: "No image found",
  };
}

/**
 * Prefetch images for multiple people (bounded concurrency with cancellation)
 */
export async function prefetchImages(
  people: Person[],
  signal?: AbortSignal
): Promise<void> {
  const concurrency = 3;
  const queue = [...people];

  const workers = Array.from({ length: concurrency }, async () => {
    while (queue.length > 0 && !signal?.aborted) {
      const person = queue.shift();
      if (person) {
        await fetchPersonImage(person, { signal });
      }
    }
  });

  await Promise.all(workers);
}

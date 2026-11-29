/**
 * TMDB API client for fetching celebrity photos.
 * All network I/O goes through the Layer-0 HTTP primitive.
 */

import { fetchExternalJson } from "@/lib/core";

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const TMDB_IMAGE_BASE_URL = "https://image.tmdb.org/t/p";
const SAFE_TMDB_PATH_RE = /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

function getTmdbApiKey(): string | undefined {
  return process.env.TMDB_API_KEY || process.env.NEXT_PUBLIC_TMDB_API_KEY;
}

/** Image sizes available from TMDB */
export type TMDBImageSize =
  | "w92"
  | "w154"
  | "w185"
  | "w342"
  | "w500"
  | "w780"
  | "original";

const VALID_TMDB_SIZES: readonly TMDBImageSize[] = [
  "w92",
  "w154",
  "w185",
  "w342",
  "w500",
  "w780",
  "original",
] as const;

/** TMDB person search result */
interface TMDBPersonResult {
  id: number;
  name: string;
  profile_path: string | null;
  known_for_department: string;
  popularity: number;
}

/** TMDB search response */
interface TMDBSearchResponse {
  page: number;
  results: TMDBPersonResult[];
  total_pages: number;
  total_results: number;
}

/** TMDB person details */
interface TMDBPersonDetails {
  id: number;
  name: string;
  profile_path: string | null;
  biography: string;
  birthday: string | null;
  place_of_birth: string | null;
  images?: {
    profiles: Array<{
      file_path: string;
      width: number;
      height: number;
    }>;
  };
}

/**
 * Build a validated TMDB image URL, rejecting path traversal or URL injection.
 */
export function getTMDBImageUrl(
  path: string | null,
  size: TMDBImageSize = "w342"
): string | null {
  if (!path || typeof path !== "string") return null;
  if (!VALID_TMDB_SIZES.includes(size)) return null;
  if (path.includes("..") || !SAFE_TMDB_PATH_RE.test(path)) {
    return null;
  }
  return `${TMDB_IMAGE_BASE_URL}/${size}${path}`;
}

/**
 * Search for a person by name
 */
export async function searchPerson(
  name: string,
  signal?: AbortSignal
): Promise<TMDBPersonResult | null> {
  const apiKey = getTmdbApiKey();
  if (!apiKey) {
    return null;
  }

  try {
    const url = new URL(`${TMDB_BASE_URL}/search/person`);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("query", name);
    url.searchParams.set("include_adult", "false");

    const data = await fetchExternalJson<TMDBSearchResponse>(url.toString(), {
      signal,
    });

    if (Array.isArray(data?.results) && data.results.length > 0) {
      return data.results[0];
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Get person details by TMDB ID (includes multiple images)
 */
export async function getPersonDetails(
  tmdbId: number,
  signal?: AbortSignal
): Promise<TMDBPersonDetails | null> {
  const apiKey = getTmdbApiKey();
  if (!apiKey) {
    return null;
  }
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return null;
  }

  try {
    const url = new URL(`${TMDB_BASE_URL}/person/${tmdbId}`);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("append_to_response", "images");

    return await fetchExternalJson<TMDBPersonDetails>(url.toString(), {
      signal,
    });
  } catch {
    return null;
  }
}

/**
 * Get image URL for a person by TMDB ID
 */
export async function getPersonImageByTMDBId(
  tmdbId: number,
  size: TMDBImageSize = "w342",
  signal?: AbortSignal
): Promise<string | null> {
  const details = await getPersonDetails(tmdbId, signal);
  if (!details) return null;

  return getTMDBImageUrl(details.profile_path, size);
}

/**
 * Get image URL for a person by name (search + get image)
 */
export async function getPersonImageByName(
  name: string,
  size: TMDBImageSize = "w342",
  signal?: AbortSignal
): Promise<string | null> {
  const person = await searchPerson(name, signal);
  if (!person) return null;

  return getTMDBImageUrl(person.profile_path, size);
}

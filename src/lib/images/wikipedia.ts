/**
 * Wikipedia/Wikidata API client for fetching person images.
 * All network I/O goes through the Layer-0 HTTP primitive and validates
 * returned image URLs against the canonical image proxy host allowlist.
 */

import { fetchExternalJson, validateExternalUrl } from "@/lib/core";

const WIKIPEDIA_API_URL = "https://en.wikipedia.org/w/api.php";
const WIKIDATA_SPARQL_URL = "https://query.wikidata.org/sparql";
const WIKIDATA_ID_RE = /^Q[1-9]\d{0,15}$/;

/** Wikipedia page image response */
interface WikipediaImageResponse {
  query?: {
    pages?: Record<
      string,
      {
        pageid: number;
        title: string;
        original?: {
          source: string;
          width: number;
          height: number;
        };
        thumbnail?: {
          source: string;
          width: number;
          height: number;
        };
      }
    >;
  };
}

interface WikidataSparqlResponse {
  results?: {
    bindings?: Array<{
      image?: {
        value?: string;
      };
    }>;
  };
}

function validateProxyableImageUrl(candidate: string | undefined): string | null {
  if (!candidate) return null;
  const check = validateExternalUrl(candidate, "image-proxy");
  return check.ok ? check.url.toString() : null;
}

/**
 * Get image URL from Wikipedia for a person
 */
export async function getWikipediaImage(
  name: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (typeof name !== "string" || name.trim().length === 0) {
    return null;
  }

  try {
    const url = new URL(WIKIPEDIA_API_URL);
    url.searchParams.set("action", "query");
    url.searchParams.set("titles", name.trim());
    url.searchParams.set("prop", "pageimages");
    url.searchParams.set("format", "json");
    url.searchParams.set("pithumbsize", "400");
    url.searchParams.set("pilicense", "any");
    url.searchParams.set("origin", "*");

    const data = await fetchExternalJson<WikipediaImageResponse>(
      url.toString(),
      { signal }
    );

    if (!data?.query?.pages || typeof data.query.pages !== "object") {
      return null;
    }

    const pages = Object.values(data.query.pages);
    if (pages.length === 0) return null;

    const page = pages[0];

    const original = validateProxyableImageUrl(page?.original?.source);
    if (original) return original;

    const thumbnail = validateProxyableImageUrl(page?.thumbnail?.source);
    if (thumbnail) return thumbnail;

    return null;
  } catch {
    return null;
  }
}

/**
 * Get image URL from Wikidata SPARQL endpoint.
 * Strictly validates wikidataId against /^Q[1-9]\d{0,15}$/ to prevent SPARQL injection.
 */
export async function getWikidataImage(
  wikidataId: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (typeof wikidataId !== "string" || !WIKIDATA_ID_RE.test(wikidataId)) {
    return null;
  }

  try {
    const sparqlQuery = `
      SELECT ?image WHERE {
        wd:${wikidataId} wdt:P18 ?image .
      }
      LIMIT 1
    `;

    const url = new URL(WIKIDATA_SPARQL_URL);
    url.searchParams.set("query", sparqlQuery);
    url.searchParams.set("format", "json");

    const data = await fetchExternalJson<WikidataSparqlResponse>(
      url.toString(),
      {
        signal,
        headers: {
          Accept: "application/sparql-results+json",
        },
      }
    );

    const candidate = data?.results?.bindings?.[0]?.image?.value;
    return validateProxyableImageUrl(candidate);
  } catch {
    return null;
  }
}

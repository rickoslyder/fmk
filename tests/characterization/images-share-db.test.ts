import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getTMDBImageUrl, searchPerson } from "@/lib/images/tmdb";
import { getWikipediaImage, getWikidataImage } from "@/lib/images/wikipedia";
import {
  generateRoundShareText,
  generateSessionShareText,
  canWebShare,
  canCopyToClipboard,
  shareContent,
} from "@/lib/share";
import { buildGenerationPrompt, buildValidationPrompt } from "@/lib/ai/prompts";
import type { Round, Person } from "@/types";

const samplePeople: [Person, Person, Person] = [
  { id: "1", name: "Alice", gender: "female", birthYear: 1990, categoryId: "test" },
  { id: "2", name: "Bob", gender: "male", birthYear: 1985, categoryId: "test" },
  { id: "3", name: "Charlie", gender: "other", birthYear: 1995, categoryId: "test" },
];

const sampleRound: Round = {
  id: "r1",
  people: samplePeople,
  assignments: [
    { person: samplePeople[0], assignment: "fuck" },
    { person: samplePeople[1], assignment: "marry" },
    { person: samplePeople[2], assignment: "kill" },
  ],
  skipped: [],
  timestamp: 1700000000000,
};

describe("Characterization: Images, Share & Prompts", () => {
  it("formats TMDB image URLs and returns null on missing path or key", async () => {
    assert.equal(getTMDBImageUrl(null), null);
    assert.equal(
      getTMDBImageUrl("/abc123.jpg", "w500"),
      "https://image.tmdb.org/t/p/w500/abc123.jpg"
    );
    const result = await searchPerson("Keanu Reeves");
    assert.equal(result, null);
  });

  it("extracts Wikipedia and Wikidata image URLs from API responses", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "123": {
                  pageid: 123,
                  title: "Keanu Reeves",
                  thumbnail: {
                    source: "https://upload.wikimedia.org/wikipedia/commons/thumb/keanu.jpg",
                    width: 400,
                    height: 500,
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          results: {
            bindings: [
              { image: { value: "https://commons.wikimedia.org/wiki/Special:FilePath/Keanu.jpg" } },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/sparql-results+json" } }
      );
    }) as typeof fetch;

    try {
      const wikiImg = await getWikipediaImage("Keanu Reeves");
      assert.equal(
        wikiImg,
        "https://upload.wikimedia.org/wikipedia/commons/thumb/keanu.jpg"
      );
      const wdImg = await getWikidataImage("Q43416");
      assert.equal(
        wdImg,
        "https://commons.wikimedia.org/wiki/Special:FilePath/Keanu.jpg"
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("generates round and session share text and degrades cleanly without browser APIs", async () => {
    const roundText = generateRoundShareText(sampleRound, "Movie Stars");
    assert.ok(roundText.includes("FMK: Movie Stars"));
    assert.ok(roundText.includes("Alice"));
    assert.ok(roundText.includes("Bob"));
    assert.ok(roundText.includes("Charlie"));

    const sessionText = generateSessionShareText([sampleRound], "Movie Stars");
    assert.ok(sessionText.includes("Round 1:"));
    assert.ok(sessionText.includes("1 rounds played!"));

    assert.equal(canWebShare(), false);
    assert.equal(canCopyToClipboard(), false);

    const shareRes = await shareContent("FMK", roundText);
    assert.equal(shareRes.success, false);
    assert.equal(shareRes.method, "none");
  });

  it("builds generation and validation prompts", () => {
    const gen = buildGenerationPrompt("90s actors", 20, ["female"], [25, 45]);
    assert.ok(gen.includes("20"));
    assert.ok(gen.includes("90s actors"));
    assert.ok(gen.includes("female"));

    const val = buildValidationPrompt("90s actors", [
      { name: "Alice", gender: "female", birthYear: 1990 },
    ]);
    assert.ok(val.includes("Alice"));
    assert.ok(val.includes("1990"));
  });
});

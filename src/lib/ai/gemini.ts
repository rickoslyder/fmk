import { GoogleGenAI } from "@google/genai";
import {
  parseGeneratedPeopleFromText,
  type GeneratedPersonPayload,
} from "./validation";

// Initialize Gemini client (server-side only)
let geminiClient: GoogleGenAI | null = null;
let cachedGeminiKey: string | undefined;

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) {
    geminiClient = null;
    cachedGeminiKey = undefined;
    return null;
  }
  if (!geminiClient || cachedGeminiKey !== apiKey) {
    geminiClient = new GoogleGenAI({ apiKey });
    cachedGeminiKey = apiKey;
  }
  return geminiClient;
}

export type GeminiGeneratedPerson = GeneratedPersonPayload;

export interface GeminiGenerationResult {
  people: GeminiGeneratedPerson[];
}

/**
 * Generate people using Gemini with Google Search grounding.
 * Propagates AbortSignal into the SDK request and strictly validates output JSON.
 */
export async function generatePeopleWithGemini(
  categoryDescription: string,
  count: number = 30,
  genderFilter?: string[],
  ageRange?: [number, number],
  abortSignal?: AbortSignal
): Promise<GeminiGenerationResult> {
  const client = getGeminiClient();
  if (!client) {
    throw new Error("GOOGLE_AI_API_KEY is not configured");
  }

  let prompt = `I need you to search the web and find REAL people who match this specific category: "${categoryDescription}"

IMPORTANT: You MUST use Google Search to find the ACTUAL people for this category. Do NOT make up names or guess. Search for real, verified information.

For example:
- If asked for "Big Brother 2025 contestants", search for the actual cast list
- If asked for "Oscar 2024 winners", search for the real winners
- If asked for "current NBA players", search for actual roster information

Search the web now and find ${count} real people matching: "${categoryDescription}"`;

  if (genderFilter && genderFilter.length < 3) {
    const genders = genderFilter.join(" and ");
    prompt += `\n\nFilter: Only include ${genders} people.`;
  }

  if (ageRange) {
    const currentYear = new Date().getFullYear();
    const minBirthYear = currentYear - ageRange[1];
    const maxBirthYear = currentYear - ageRange[0];
    prompt += `\n\nAge filter: Only include people born between ${minBirthYear} and ${maxBirthYear} (currently aged ${ageRange[0]}-${ageRange[1]}).`;
  }

  prompt += `

After searching, output ONLY a valid JSON array with this exact structure (no other text, no markdown code blocks):
[
  {
    "name": "Full Name",
    "gender": "male" | "female" | "other",
    "birthYear": 1990,
    "reason": "Brief reason why they match the category based on your search results"
  }
]

Remember: Search first, then return ONLY the JSON array based on what you found.`;

  const response = await client.models.generateContent({
    model: "gemini-2.5-flash",
    contents: prompt,
    config: {
      abortSignal,
      tools: [{ googleSearch: {} }],
      systemInstruction:
        "You are a research assistant that ALWAYS uses Google Search to find accurate, real-world information. Never make up or guess information - always search first. Your responses must be based on actual search results.",
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error("No text response from Gemini");
  }

  const people = parseGeneratedPeopleFromText(text, count);
  return { people };
}

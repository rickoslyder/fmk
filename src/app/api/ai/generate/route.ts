import { NextRequest, NextResponse } from "next/server";
import {
  getAnthropicClient,
  getGeminiClient,
  generatePeopleWithGemini,
  CATEGORY_GENERATION_SYSTEM_PROMPT,
  buildGenerationPrompt,
  validateGenerateRequest,
  parseGeneratedPeopleFromText,
  type GeneratedPersonPayload,
} from "@/lib/ai";
import { SECURITY_LIMITS } from "@/lib/state";
import {
  ApiError,
  apiErrorResponse,
  classifyApiError,
  createTimedAbortSignal,
  readBoundedJsonBody,
} from "@/lib/core";
import type { Person, Gender } from "@/types";

export async function POST(request: NextRequest) {
  const timed = createTimedAbortSignal(
    request.signal,
    SECURITY_LIMITS.AI_REQUEST_TIMEOUT_MS
  );

  try {
    const rawBody = await readBoundedJsonBody(
      request,
      SECURITY_LIMITS.AI_REQUEST_MAX_BYTES,
      timed.signal
    );

    const validated = validateGenerateRequest(rawBody);
    if (!validated.ok) {
      throw new ApiError("BAD_REQUEST", validated.error);
    }

    const { prompt, count, genderFilter, ageRange } = validated.value;

    const geminiAvailable = Boolean(getGeminiClient());
    const claudeAvailable = Boolean(process.env.ANTHROPIC_API_KEY);

    if (!geminiAvailable && !claudeAvailable) {
      throw new ApiError(
        "SERVICE_UNAVAILABLE",
        "No AI providers configured. Set GOOGLE_AI_API_KEY or ANTHROPIC_API_KEY."
      );
    }

    let generatedPeople: GeneratedPersonPayload[];
    let provider: "gemini" | "anthropic";

    if (geminiAvailable) {
      try {
        const geminiResult = await generatePeopleWithGemini(
          prompt,
          count,
          genderFilter,
          ageRange,
          timed.signal
        );
        generatedPeople = geminiResult.people;
        provider = "gemini";
      } catch (geminiError) {
        if (timed.signal.aborted) {
          throw geminiError;
        }
        if (claudeAvailable) {
          generatedPeople = await generateWithClaude(
            prompt,
            count,
            genderFilter,
            ageRange,
            timed.signal
          );
          provider = "anthropic";
        } else {
          throw geminiError;
        }
      }
    } else {
      generatedPeople = await generateWithClaude(
        prompt,
        count,
        genderFilter,
        ageRange,
        timed.signal
      );
      provider = "anthropic";
    }

    const categoryId = `custom-${Date.now()}`;
    const people: Person[] = generatedPeople.map((p, index) => ({
      id: `${categoryId}-${index}`,
      name: p.name,
      gender: p.gender,
      birthYear: p.birthYear,
      categoryId,
    }));

    return NextResponse.json(
      {
        success: true,
        categoryId,
        categoryName: prompt,
        people,
        provider,
        count: people.length,
      },
      {
        status: 200,
        headers: { "X-Content-Type-Options": "nosniff" },
      }
    );
  } catch (error) {
    const classified = classifyApiError(error, {
      signal: request.signal,
      didTimeout: timed.didTimeout(),
    });
    return apiErrorResponse(classified);
  } finally {
    timed.cleanup();
  }
}

async function generateWithClaude(
  prompt: string,
  count: number,
  genderFilter?: Gender[],
  ageRange?: [number, number],
  signal?: AbortSignal
): Promise<GeneratedPersonPayload[]> {
  const client = getAnthropicClient();
  const userPrompt = buildGenerationPrompt(prompt, count, genderFilter, ageRange);

  const message = await client.messages.create(
    {
      model: "claude-sonnet-4-20250514",
      max_tokens: 4096,
      system: CATEGORY_GENERATION_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: userPrompt,
        },
      ],
    },
    { signal }
  );

  const textContent = message.content.find((c) => c.type === "text");
  if (!textContent || textContent.type !== "text") {
    throw new Error("No text response from Claude");
  }

  return parseGeneratedPeopleFromText(textContent.text, count);
}

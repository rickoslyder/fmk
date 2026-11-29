import { NextRequest, NextResponse } from "next/server";
import {
  getAnthropicClient,
  CATEGORY_VALIDATION_SYSTEM_PROMPT,
  buildValidationPrompt,
  validateValidateRequest,
  parseValidationResultFromText,
  type ValidationScoreResult,
} from "@/lib/ai";
import { SECURITY_LIMITS } from "@/lib/state";
import {
  ApiError,
  apiErrorResponse,
  classifyApiError,
  createTimedAbortSignal,
  readBoundedJsonBody,
} from "@/lib/core";

const DEFAULT_FALLBACK_VALIDATION: ValidationScoreResult = {
  scores: {
    relevance: 7,
    recognition: 7,
    diversity: 7,
    appropriateness: 8,
    imageAvailability: 7,
  },
  overallScore: 7.2,
  feedback: "Unable to fully validate, but list appears reasonable.",
  flaggedPeople: [],
  suggestions: [],
};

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

    const validated = validateValidateRequest(rawBody);
    if (!validated.ok) {
      throw new ApiError("BAD_REQUEST", validated.error);
    }

    const { categoryDescription, people } = validated.value;
    const client = getAnthropicClient();
    const userPrompt = buildValidationPrompt(categoryDescription, people);

    const message = await client.messages.create(
      {
        model: "claude-sonnet-4-20250514",
        max_tokens: 1024,
        system: CATEGORY_VALIDATION_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: userPrompt,
          },
        ],
      },
      { signal: timed.signal }
    );

    const textContent = message.content.find((c) => c.type === "text");
    if (!textContent || textContent.type !== "text") {
      throw new Error("No text response from AI");
    }

    const validation =
      parseValidationResultFromText(textContent.text) ??
      DEFAULT_FALLBACK_VALIDATION;

    return NextResponse.json(
      {
        success: true,
        validation,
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

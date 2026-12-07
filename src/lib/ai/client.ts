import Anthropic from "@anthropic-ai/sdk";

// Initialize Anthropic client (server-side only)
let anthropicClient: Anthropic | null = null;
let cachedApiKey: string | undefined;

export function getAnthropicClient(): Anthropic {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    anthropicClient = null;
    cachedApiKey = undefined;
    throw new Error("ANTHROPIC_API_KEY is not configured");
  }
  if (!anthropicClient || cachedApiKey !== apiKey) {
    anthropicClient = new Anthropic({ apiKey });
    cachedApiKey = apiKey;
  }
  return anthropicClient;
}

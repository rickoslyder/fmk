"use client";

import { useState, useRef, useEffect } from "react";
import { Wand2, Loader2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { fetchLocalApiJson, MonotonicRequestGuard } from "@/lib/core";
import { API_ROUTES } from "@/lib/constants";
import type { Person } from "@/types";

interface CustomCategoryFormProps {
  onGenerate: (people: Person[], categoryName: string) => void;
  isOffline?: boolean;
}

interface GenerateApiResponse {
  success?: boolean;
  categoryName?: string;
  people?: Person[];
  provider?: string;
  error?: string;
}

const LOADING_MESSAGES = [
  "Connecting to AI...",
  "Searching the web for people...",
  "Finding famous faces...",
  "Gathering celebrity data...",
  "Almost there...",
];

export function CustomCategoryForm({
  onGenerate,
  isOffline,
}: CustomCategoryFormProps) {
  const [prompt, setPrompt] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState("");
  const [error, setError] = useState<string | null>(null);

  const guardRef = useRef<MonotonicRequestGuard | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const guard = new MonotonicRequestGuard();
    guardRef.current = guard;
    return () => {
      guard.dispose();
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, []);

  const clearMessageInterval = () => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || isLoading) return;

    if (!guardRef.current) {
      guardRef.current = new MonotonicRequestGuard();
    }
    const guard = guardRef.current;
    const { token, signal } = guard.begin();

    setIsLoading(true);
    setError(null);
    setLoadingMessage(LOADING_MESSAGES[0]);

    clearMessageInterval();
    let messageIndex = 0;
    intervalRef.current = setInterval(() => {
      messageIndex = (messageIndex + 1) % LOADING_MESSAGES.length;
      setLoadingMessage(LOADING_MESSAGES[messageIndex]);
    }, 2000);

    try {
      const result = await fetchLocalApiJson<GenerateApiResponse>(
        API_ROUTES.AI_GENERATE,
        {
          method: "POST",
          body: {
            prompt: prompt.trim(),
            count: 30,
          },
          signal,
        }
      );

      if (!guard.isCurrent(token)) return;
      guard.finish(token);

      if (!result.ok || !result.data) {
        throw new Error(result.data?.error || "Failed to generate category");
      }

      const data = result.data;
      if (!Array.isArray(data.people) || data.people.length === 0) {
        throw new Error("No people were generated. Please try a different prompt.");
      }

      onGenerate(data.people, data.categoryName || prompt.trim());
    } catch (err) {
      if (!guard.isCurrent(token)) return;
      guard.finish(token);
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      clearMessageInterval();
      if (guard.isCurrent(token)) {
        setIsLoading(false);
        setLoadingMessage("");
      }
    }
  };

  const examplePrompts = [
    "90s sitcom actors",
    "Famous chefs with TV shows",
    "Olympic gold medalists",
    "British musicians",
    "Silicon Valley founders",
  ];

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="prompt" className="text-sm font-medium mb-2 block">
          Describe your category
        </label>
        <textarea
          id="prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g., Famous chefs with TV shows..."
          className="w-full h-24 px-4 py-3 rounded-lg bg-secondary border border-input text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring resize-none"
          disabled={isLoading || isOffline}
        />
      </div>

      {/* Example prompts */}
      <div className="flex flex-wrap gap-2">
        {examplePrompts.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => setPrompt(example)}
            className="text-xs px-3 py-1 rounded-full bg-secondary hover:bg-secondary/80 transition-colors"
            disabled={isLoading}
          >
            {example}
          </button>
        ))}
      </div>

      {error && (
        <Card className="border-destructive bg-destructive/10">
          <CardContent className="p-3 space-y-2">
            <div className="flex items-start gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          </CardContent>
        </Card>
      )}

      {isOffline && (
        <Card className="border-yellow-500 bg-yellow-500/10">
          <CardContent className="p-3 text-sm text-yellow-500">
            AI generation requires an internet connection
          </CardContent>
        </Card>
      )}

      <Button
        type="submit"
        size="touch-lg"
        className="w-full"
        disabled={!prompt.trim() || isLoading || isOffline}
      >
        {isLoading ? (
          <div className="flex flex-col items-center">
            <div className="flex items-center">
              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
              <span>Generating...</span>
            </div>
            {loadingMessage && (
              <span className="text-xs opacity-75 mt-1">{loadingMessage}</span>
            )}
          </div>
        ) : (
          <>
            <Wand2 className="h-5 w-5 mr-2" />
            Generate Category
          </>
        )}
      </Button>
    </form>
  );
}

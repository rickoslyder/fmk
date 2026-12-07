"use client";

import { useEffect, useState, useRef } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

interface TimerProps {
  duration: number;
  onComplete: () => void;
  onTick?: () => void;
  isPaused?: boolean;
  showWarning?: boolean;
  warningThreshold?: number;
  className?: string;
}

export function Timer({
  duration,
  onComplete,
  onTick,
  isPaused = false,
  showWarning = true,
  warningThreshold = 10,
  className,
}: TimerProps) {
  const safeDuration = Math.max(1, Math.floor(duration));
  const [remaining, setRemaining] = useState(safeDuration);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  const onTickRef = useRef(onTick);
  onCompleteRef.current = onComplete;
  onTickRef.current = onTick;

  useEffect(() => {
    setRemaining(safeDuration);
    completedRef.current = false;
  }, [safeDuration]);

  const isFinished = remaining === 0;

  // Run single stable 1-second interval without side effects in state updater;
  // automatically stops as soon as remaining reaches 0.
  useEffect(() => {
    if (isPaused || isFinished) return;

    const interval = setInterval(() => {
      setRemaining((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => clearInterval(interval);
  }, [isPaused, isFinished, safeDuration]);

  // Emit tick/complete side effects outside state updater (React 19 StrictMode safe)
  useEffect(() => {
    if (remaining === 0 && !completedRef.current) {
      completedRef.current = true;
      onCompleteRef.current();
      return;
    }
    if (
      remaining > 0 &&
      remaining < safeDuration &&
      remaining <= warningThreshold
    ) {
      onTickRef.current?.();
    }
  }, [remaining, safeDuration, warningThreshold]);

  const percentage = (remaining / safeDuration) * 100;
  const isWarning = showWarning && remaining <= warningThreshold;

  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      {/* Circular progress */}
      <div className="relative h-20 w-20">
        <svg className="h-20 w-20 -rotate-90 transform">
          {/* Background circle */}
          <circle
            cx="40"
            cy="40"
            r="36"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            className="text-secondary"
          />
          {/* Progress circle */}
          <motion.circle
            cx="40"
            cy="40"
            r="36"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={226}
            strokeDashoffset={226 - (226 * percentage) / 100}
            className={cn(
              "transition-all duration-300",
              isWarning ? "text-destructive" : "text-primary"
            )}
          />
        </svg>

        {/* Time display */}
        <div className="absolute inset-0 flex items-center justify-center">
          <span
            className={cn(
              "text-lg font-bold tabular-nums",
              isWarning && "text-destructive animate-pulse"
            )}
          >
            {formatTime(remaining)}
          </span>
        </div>
      </div>
    </div>
  );
}

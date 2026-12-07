"use client";

import { motion } from "framer-motion";
import { User, Loader2, RefreshCw, Shuffle } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { usePersonImage } from "@/hooks/usePersonImage";
import { safeGet, sanitizeImageSrc } from "@/lib/core";
import type { Person, CustomPerson, Assignment } from "@/types";
import { cn } from "@/lib/utils";

interface PersonCardProps {
  person: Person | CustomPerson;
  assignment?: Assignment;
  isSelected?: boolean;
  onClick?: () => void;
  onReplace?: () => void;
  canReplace?: boolean;
  className?: string;
}

const assignmentColors: Record<Assignment, string> = {
  fuck: "from-[hsl(var(--fmk-fuck))] to-[hsl(var(--fmk-fuck))]/80",
  marry: "from-[hsl(var(--fmk-marry))] to-[hsl(var(--fmk-marry))]/80",
  kill: "from-[hsl(var(--fmk-kill))] to-[hsl(var(--fmk-kill))]/80",
};

const assignmentLabels: Record<Assignment, string> = {
  fuck: "FUCK",
  marry: "MARRY",
  kill: "KILL",
};

export function PersonCard({
  person,
  assignment,
  isSelected,
  onClick,
  onReplace,
  canReplace = false,
  className,
}: PersonCardProps) {
  const currentYear = new Date().getFullYear();
  const age = person.birthYear ? currentYear - person.birthYear : null;
  const { imageUrl, status, refetch } = usePersonImage(person);
  const safeImageUrl = sanitizeImageSrc(imageUrl);

  const handleRefetch = (e: React.MouseEvent) => {
    e.stopPropagation();
    refetch();
  };

  const handleReplace = (e: React.MouseEvent) => {
    e.stopPropagation();
    onReplace?.();
  };

  return (
    <motion.div
      whileTap={{ scale: 0.98 }}
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -20 }}
    >
      <Card
        onClick={onClick}
        className={cn(
          "relative overflow-hidden cursor-pointer transition-all touch-target",
          "aspect-[3/4] flex flex-col items-center justify-center",
          isSelected && "ring-2 ring-primary ring-offset-2 ring-offset-background",
          assignment && "opacity-80",
          className
        )}
      >
        {/* Image or placeholder */}
        <div className="absolute inset-0 bg-gradient-to-b from-secondary to-secondary/50">
          {status === "loading" && (
            <div className="absolute inset-0 flex items-center justify-center">
              <Loader2 className="h-8 w-8 text-muted-foreground/50 animate-spin" />
            </div>
          )}

          {(status === "error" || (status === "loaded" && !safeImageUrl)) && (
            <div className="absolute inset-0 flex items-center justify-center">
              <User className="h-16 w-16 text-muted-foreground/50" />
            </div>
          )}

          {status === "loaded" && safeImageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={safeImageUrl}
              alt={person.name}
              className="absolute inset-0 w-full h-full object-cover"
            />
          )}
        </div>

        {/* Action buttons (top right) - only show when not assigned */}
        {!assignment && (
          <div className="absolute top-1 right-1 z-20 flex gap-1">
            {/* Refetch image button - show when image failed */}
            {status === "error" && (
              <Button
                variant="secondary"
                size="icon"
                className="h-7 w-7 bg-black/50 hover:bg-black/70 backdrop-blur-sm"
                onClick={handleRefetch}
                title="Retry loading image"
              >
                <RefreshCw className="h-3.5 w-3.5 text-white" />
              </Button>
            )}
            {/* Replace person button */}
            {onReplace && canReplace && (
              <Button
                variant="secondary"
                size="icon"
                className="h-7 w-7 bg-black/50 hover:bg-black/70 backdrop-blur-sm"
                onClick={handleReplace}
                title="Replace with different person"
              >
                <Shuffle className="h-3.5 w-3.5 text-white" />
              </Button>
            )}
          </div>
        )}

        {/* Name overlay */}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-3 z-10">
          <h3 className="font-semibold text-white text-sm truncate">
            {person.name}
          </h3>
          {age && (
            <p className="text-xs text-white/70">{age} years old</p>
          )}
        </div>

        {/* Assignment badge */}
        {assignment && (
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className={cn(
              "absolute inset-0 flex items-center justify-center z-20",
              "bg-gradient-to-br",
              safeGet(assignmentColors, assignment) ?? ""
            )}
          >
            <span className="text-2xl font-black text-white drop-shadow-lg">
              {safeGet(assignmentLabels, assignment) ?? ""}
            </span>
          </motion.div>
        )}
      </Card>
    </motion.div>
  );
}

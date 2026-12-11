import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, MotionConfig } from "motion/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryClient } from "@/lib/query/query-client";

const loadMotionFeatures = () => import("@/lib/motion/motion-features").then((module) => module.default);

interface AppProvidersProps {
  children: ReactNode;
}

export function AppProviders({ children }: AppProvidersProps) {
  return (
    <QueryClientProvider client={queryClient}>
      {/* `strict`: components must use `m.*`, so the full `motion.*` bundle cannot creep back. */}
      <LazyMotion features={loadMotionFeatures} strict>
        <MotionConfig reducedMotion="user">
          <TooltipProvider delayDuration={600} skipDelayDuration={500}>
            {children}
          </TooltipProvider>
        </MotionConfig>
      </LazyMotion>
    </QueryClientProvider>
  );
}

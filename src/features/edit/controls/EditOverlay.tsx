import { useIsPresent, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { EditHeader } from "@/features/edit/controls/EditHeader";
import { EditToolbar } from "@/features/edit/controls/EditToolbar";
import type { EditSession } from "@/features/edit/edit-store";
import type { CropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { EDIT_FIT_EASE, EDIT_FIT_MS } from "@/features/edit/preview/use-fit-on-edit";
import { EASE_OUT } from "@/lib/motion/motion";
import type { SaveMode } from "@/types/gallery";

export function EditOverlay({
  session,
  geometry,
  save,
  cancel,
}: {
  session: EditSession;
  geometry: CropGeometry;
  save: (mode: SaveMode) => Promise<void>;
  cancel: () => void;
}) {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const rowMotion = (edge: "top" | "bottom") => {
    const direction = edge === "top" ? -1 : 1;
    return {
      initial: reduced
        ? (false as const)
        : {
            opacity: 0,
            transform: `translateY(${direction * geometry.rowTravel}px)`,
          },
      animate: {
        opacity: 1,
        transform: "translateY(0px)",
        transition: reduced
          ? { duration: 0 }
          : {
              delay: 0.01,
              duration: (EDIT_FIT_MS - 10) / 1000,
              ease: EDIT_FIT_EASE,
            },
      },
      exit: {
        opacity: 0,
        transform: `translateY(${direction * 100}%)`,
        transition: { duration: reduced ? 0 : 0.11, ease: EASE_OUT },
      },
    };
  };

  return (
    <div
      inert={!present}
      aria-hidden={!present}
      className="pointer-events-none absolute inset-0 z-40 text-foreground"
    >
      <m.div
        className="absolute inset-x-0 top-0 p-3 [&>div>*]:pointer-events-auto"
        {...rowMotion("top")}
      >
        <EditHeader session={session} save={save} cancel={cancel} />
      </m.div>
      <m.div
        ref={geometry.toolbarRef}
        className="absolute inset-x-0 bottom-0 p-3 [&>div>*]:pointer-events-auto"
        {...rowMotion("bottom")}
      >
        <EditToolbar session={session} />
      </m.div>
    </div>
  );
}

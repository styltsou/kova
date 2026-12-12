import { AnimatePresence } from "motion/react";
import { EditOverlay } from "@/features/edit/controls/EditOverlay";
import { useEditKeyboard } from "@/features/edit/interaction/use-edit-keyboard";
import type { CropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { useEditSession } from "@/features/edit/session/use-edit-session";

interface EditModeProps {
  path: string;
  geometry: CropGeometry | null;
  /** After Save as copy, the viewer follows the new file. */
  onExit: (copyPath?: string) => void;
}

/** The session ends immediately. Only its non-interactive controls may linger for the fade. */
export function EditMode({ path, geometry, onExit }: EditModeProps) {
  const { session, save, cancel } = useEditSession(path, onExit);
  const active = session?.path === path && geometry !== null;
  useEditKeyboard(active, save, cancel);

  return (
    <AnimatePresence>
      {active ? (
        <EditOverlay session={session} geometry={geometry} save={save} cancel={cancel} />
      ) : null}
    </AnimatePresence>
  );
}

export type { EditSession } from "@/features/edit/edit-store";

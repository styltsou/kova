import { createPortal } from "react-dom";
import { Crop, Info } from "lucide-react";
import { TitleBarButton } from "@/components/shared/title-bar-button";

/** Portaled tools keep their original title-bar host and step aside for edit mode. */
export function ViewerTools({
  toolsSlot,
  editing,
  isVideo,
  canEdit,
  startEditing,
  infoOpen,
  toggleInfo,
}: {
  toolsSlot: HTMLElement | null | undefined;
  editing: boolean;
  isVideo: boolean;
  canEdit: boolean;
  startEditing: () => void;
  infoOpen: boolean;
  toggleInfo: () => void;
}) {
  return toolsSlot && !editing
    ? createPortal(
        <>
          {isVideo ? null : (
            <>
              <TitleBarButton label="Edit" shortcut="E" onClick={startEditing} disabled={!canEdit}>
                <Crop />
              </TitleBarButton>
            </>
          )}
          <TitleBarButton
            label="Image info"
            shortcut={infoOpen ? "I or Esc" : "I"}
            pressed={infoOpen}
            onClick={toggleInfo}
          >
            <Info />
          </TitleBarButton>
        </>,
        toolsSlot,
      )
    : null;
}

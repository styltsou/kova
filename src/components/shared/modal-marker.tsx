import { useEffect } from "react";
import { markModalOpen } from "@/lib/modal-title-bar";

/** Rendered inside a modal's overlay, which is mounted only while the modal shows. */
export function ModalMarker() {
  useEffect(() => markModalOpen(), []);
  return null;
}

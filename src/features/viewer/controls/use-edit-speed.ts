import { useEffect, useRef, useState } from "react";
import { EDIT_FIT_MS } from "@/features/edit/preview/use-fit-on-edit";

/**
 * True while editing and for the return transition, so the chrome leaving and coming back
 * for edit mode moves at the photo's speed instead of the normal 200 ms.
 */
export function useEditSpeed(editing: boolean) {
  const [returning, setReturning] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (editing) {
      setReturning(true);
      return;
    }
    if (!returning) return;
    timer.current = window.setTimeout(() => setReturning(false), EDIT_FIT_MS);
  }, [editing, returning]);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return editing || returning;
}

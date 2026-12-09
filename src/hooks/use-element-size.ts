import { useCallback, useLayoutEffect, useState } from "react";

export interface ElementSize {
  width: number;
  height: number;
  /** Width the element's vertical scrollbar takes up right now (0 when none shows). */
  scrollbar: number;
}

/**
 * Track the rendered size of an element.
 *
 * The returned ref is a callback ref, not a ref object: the measured element is rendered
 * conditionally (it only exists once the first listing arrives), so the observer has to be
 * created when the node actually attaches rather than once on mount.
 */
export function useElementSize<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0, scrollbar: 0 });

  const ref = useCallback((node: T | null) => {
    setElement(node);
  }, []);

  useLayoutEffect(() => {
    if (!element) return;

    const update = () => {
      const next = {
        width: element.clientWidth,
        height: element.clientHeight,
        // Border-box width less the inner width and the side borders.
        scrollbar: Math.max(0, element.offsetWidth - element.clientWidth - 2 * element.clientLeft),
      };
      setSize((previous) =>
        previous.width === next.width &&
        previous.height === next.height &&
        previous.scrollbar === next.scrollbar
          ? previous
          : next,
      );
    };

    update();

    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [ref, size] as const;
}

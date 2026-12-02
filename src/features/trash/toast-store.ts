import { create } from "zustand";

export type ToastKind = "info" | "error";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  /** Label of the action button, when the toast offers one (for example "Undo"). */
  actionLabel?: string;
  action?: () => void;
}

/** How long an undo stays offered on screen. Ctrl+Z keeps working after the toast is gone. */
export const UNDO_TOAST_MS = 6_000;
const ERROR_TOAST_MS = 8_000;

interface ToastState {
  toast: Toast | null;
  show: (toast: Omit<Toast, "id">) => number;
  dismiss: (id?: number) => void;
}

let nextId = 1;
let timer: ReturnType<typeof setTimeout> | null = null;

export const useToastStore = create<ToastState>()((set, get) => ({
  toast: null,
  show: (toast) => {
    const id = nextId++;
    if (timer) clearTimeout(timer);
    set({ toast: { ...toast, id } });
    timer = setTimeout(
      () => get().dismiss(id),
      toast.kind === "error" ? ERROR_TOAST_MS : UNDO_TOAST_MS,
    );
    return id;
  },
  dismiss: (id) => {
    const current = get().toast;
    if (!current || (id !== undefined && current.id !== id)) return;
    if (timer) clearTimeout(timer);
    timer = null;
    set({ toast: null });
  },
}));

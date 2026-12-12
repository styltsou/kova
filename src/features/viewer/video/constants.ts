import { EASE_OUT } from "@/lib/motion/motion";

/** A spinner only shows after this long, so brief stalls never flash it. */
export const BUFFERING_SPINNER_DELAY_MS = 180;
export const SEEK_FEEDBACK_MS = 420;
export const VOLUME_FEEDBACK_MS = 1_400;
export const SEEK_SECONDS = 5;
export const VOLUME_STEP = 0.1;
/** Volume restored when unmuting a video whose stored volume is 0. */
export const UNMUTE_VOLUME = 0.75;
export const ENTER = { duration: 0.18, ease: EASE_OUT };
export const EXIT = { duration: 0.12, ease: EASE_OUT };

export const BUTTON =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground/85 outline-none transition-colors duration-150 ease-out hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/15 motion-reduce:transition-none";
export const CONTROL_ICON = "size-5 stroke-[1.75]";

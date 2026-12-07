import { CHECKIN_READERS } from "./checkins/state.ts";
import type { Reader } from "./types.ts";

/** Built-in readers, one a read kind. */
export const READERS: Record<string, Reader> = {
  ...CHECKIN_READERS,
};

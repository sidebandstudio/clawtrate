import { TASK_READERS } from "./tasks/state.ts";
import type { Reader } from "./types.ts";

/** Built-in readers, one a read kind. */
export const READERS: Record<string, Reader> = {
  ...TASK_READERS,
};

// Every update test starts its own app, in one of three workers. If the first starts all fail,
// so would the rest, each after its full wait. The workers share what happened in one folder.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** How long one stage of a start may take. A whole start takes a few seconds. */
export const STAGE_MS = 30_000;
/** With no app started yet, this many failed starts end the rest at once: one in each worker. */
export const STARTS = 3;

/** Ends `work` after `ms` with an error that names what it waited for. */
export async function within<T>(stage: string, work: Promise<T>, ms = STAGE_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the app's start stopped at: ${stage}`)), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export function starts(folder: string) {
  const dir = join(folder, "starts");
  mkdirSync(dir, { recursive: true });
  const started = join(dir, "started");
  return {
    ok: () => writeFileSync(started, ""),
    failed: (error: unknown) =>
      writeFileSync(join(dir, `failed-${randomUUID()}`), String(error).split("\n")[0]!),
    /** Throws once the first starts have all failed. One app that started turns this off. */
    check: () => {
      if (existsSync(started)) return;
      const failed = readdirSync(dir).filter((name) => name.startsWith("failed-"));
      if (failed.length < STARTS) return;
      const why = new Set(failed.map((name) => readFileSync(join(dir, name), "utf8")));
      throw new Error(
        `Not run: the first ${failed.length} apps all failed to start.\n${[...why].join("\n")}`,
      );
    },
  };
}

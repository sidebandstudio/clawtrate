import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, Page } from "@playwright/test";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
export function appEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(CLAWTRATE_|ELECTRON_|NODE_OPTIONS$|OPENCLAW_)/.test(
          process.platform === "win32" ? key.toUpperCase() : key,
        ),
    ),
  );
}
/** Waits for Chromium to write the debugging port it chose into the data folder, and reads it. */
export async function debuggingPort(userData: string, app: ChildProcess): Promise<number> {
  const portFile = join(userData, "DevToolsActivePort");
  const deadline = Date.now() + 30_000;
  let text: string;
  for (;;) {
    try {
      text = readFileSync(portFile, "utf8");
      // Chromium can create the file before writing it: wait for the port's line to end.
      if (text.includes("\n")) break;
    } catch (error) {
      // Chromium may still hold the file open on Windows after creating it.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EBUSY") throw error;
    }
    // Ended by a signal too, as Chromium ends itself when it finds no sandbox on Linux.
    if (app.exitCode !== null || app.signalCode !== null)
      throw new Error(`the app exited with ${app.exitCode ?? app.signalCode}`);
    if (Date.now() > deadline) throw new Error("the app did not open its debugging port");
    await sleep(200);
  }
  const port = Number(text.split("\n")[0]);
  if (!Number.isInteger(port) || port <= 0 || FORBIDDEN_PORTS.includes(port)) {
    throw new Error(`unexpected debugging port ${port}`);
  }
  return port;
}

/** How long a connected app may take to open its own window: as long as its bots may take after it. */
const WINDOW_MS = 30_000;

/**
 * The app's own window, over its debugging connection: the one page read from the app's files. A
 * start that takes long shows a small window beside it, whose page is its own `data:` address
 * (apps/desktop/src/main/starting-window.ts), and the connection lists the two in either order. An
 * app that has ended, as `exit` reports it, opens none, so that fails at once and says how it ended.
 */
export async function ownWindow(
  browser: Pick<Browser, "contexts" | "isConnected">,
  exit: () => { code: number | null; signal: string | null } | string,
): Promise<Page> {
  const deadline = Date.now() + WINDOW_MS;
  for (;;) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const own = pages.find((page) => page.url().startsWith("file:"));
    if (own) return own;
    const ended = exit();
    if (typeof ended === "object")
      throw new Error(`the app exited with ${ended.code ?? ended.signal} before its window opened`);
    if (Date.now() > deadline) {
      // By their kind alone: the small window's address holds its whole page.
      const kinds = pages.map((page) => page.url().split(":")[0] || "blank").join(", ");
      throw new Error(
        `the app did not open its own window in ${WINDOW_MS / 1000} seconds: its pages are ${kinds || "none"}, and its debugging connection is ${browser.isConnected() ? "open" : "closed"}`,
      );
    }
    await sleep(200);
  }
}

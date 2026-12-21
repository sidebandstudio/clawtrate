// Files a bot made, as its agent makes them: written into the bot's own folder under the engine's
// home (`bots/<id>`), which the Work pane's Files tab reads through the engine. And where the engine
// keeps a file a person sent: its store under its home, `files/<sha256>`.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { botsRoot } from "./bot-folder.ts";

/** Each file written into the bot's folder at its path there, folders made as needed. */
export function writeBotFiles(botId: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, content] of Object.entries(files)) {
    const at = join(botsRoot(), botId, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, content);
  }
}

/** The bytes of a file at its path in the bot's folder. */
export const botFileBytes = (botId: string, path: string): Buffer =>
  readFileSync(join(botsRoot(), botId, path));

/** Whether the shared engine's folder holds `path` of the bot: its own files are on disk too. */
export const inBotFolder = (botId: string, path: string): boolean =>
  existsSync(join(botsRoot(), botId, path));

/** The bytes the shared engine's store keeps under the hash of `bytes`; null when it keeps none. */
export function storedBytes(bytes: Uint8Array): Buffer | null {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const path = join(dirname(botsRoot()), "files", hash);
  return existsSync(path) ? readFileSync(path) : null;
}

/** The bot's page, its Work pane open on Files and that on the bot's whole folder. */
export async function openBotFolder(page: Page, url: string, bot: string): Promise<void> {
  await page.goto(url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await pane.getByRole("tab", { name: "Library" }).click();
  await pane.getByRole("button", { name: `${bot}'s workspace, all files, by folder` }).click();
  await expect(pane.getByRole("heading", { name: `${bot}'s workspace` })).toBeFocused();
}

/** Each request of the page for anything but its host's own origin, a data: or a blob: URL. */
export function watchElsewhere(page: Page, url: string): string[] {
  const own = new URL(url).origin;
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    const asked = new URL(request.url());
    if (asked.protocol !== "data:" && asked.protocol !== "blob:" && asked.origin !== own)
      elsewhere.push(request.url());
  });
  return elsewhere;
}

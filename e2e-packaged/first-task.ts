// A fresh Windows copy, on its own engine. Only the attachment carries the random line the
// agent must read. The engine keeps the original and gives the bot a separate, editable copy.
import { expect, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { globSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { answerFileChange, attachFiles } from "../e2e-engine/handed.ts";

export function firstTask(choice: "Allow" | "Don't allow") {
  const dir = realpathSync.native(
    mkdtempSync(join(process.env.CLAWTRATE_PACKAGED_PLACE!, "first-task-")),
  );
  const engine = join(dir, "data", "engine");
  const name = "Café notes.txt";
  const bytes = Buffer.from(`Clawtrate check ${randomBytes(12).toString("hex")}\r\nCafé\r\n`);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const message = "Mark the test note as read.";
  const allow = choice === "Allow";
  const reply = allow ? `I marked the note as read. ${hash}` : `You declined the change. ${hash}`;

  function checkFiles(changed: boolean) {
    expect(readFileSync(join(engine, "files", hash))).toEqual(bytes);
    const folder = join(engine, "task-files");
    const copies = globSync("*/*/*", { cwd: folder });
    expect(copies).toHaveLength(1);
    const expected = changed ? Buffer.concat([bytes, Buffer.from("Read.\r\n")]) : bytes;
    expect(readFileSync(join(folder, copies[0]!))).toEqual(expected);
  }

  async function settled(page: Page) {
    const chat = page.getByTestId("transcript");
    await expect(chat.getByText(message, { exact: true })).toBeVisible();
    await expect(chat.getByTestId("sent-file")).toContainText(name);
    await expect(chat.getByText(reply, { exact: true })).toBeVisible({ timeout: 30_000 });
    const card = page.getByTestId("approval-card");
    await expect(card).toHaveAttribute("data-state", allow ? "allowed" : "denied");
    await expect(card.getByRole("button", { name: "Allow", exact: true })).toHaveCount(0);
    checkFiles(allow);
  }

  async function send(page: Page) {
    await page.getByTestId("plus").click();
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Wren");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Checks notes.");
    await dialog
      .getByRole("radiogroup", { name: "Subscription" })
      .getByRole("radio", { name: /^Claude Code(,|$)/ })
      .click();
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);

    await page.getByTestId("composer-input").fill(message);
    await attachFiles(page, [{ name, mimeType: "text/plain", buffer: bytes }]);
    const attached = page.locator(".composer .attachments");
    await expect(attached.locator(".chip")).toContainText(name);
    await expect(attached.locator("[aria-busy]")).toHaveCount(0);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const card = page.getByTestId("approval-card");
    await expect(card).toHaveAttribute("data-state", "pending", { timeout: 30_000 });
    await expect(card).toContainText(name);
    await expect(page.getByTestId("transcript").getByText(reply)).toHaveCount(0);
    checkFiles(false);
    await answerFileChange(page, choice);
    await settled(page);
  }

  async function reopen(page: Page) {
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Wren(,|$)/ })
      .click();
    await settled(page);
  }

  return { dir, send, reopen };
}

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { expect, test } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot } from "./seed.ts";

test("#6484: the bot reads both same-name files in drop order after Send", async ({ page }) => {
  const own = await startScriptEngine({
    answer: ({ files }) =>
      files.length
        ? [
            {
              type: "say",
              pieces: [files.map(({ path }) => readFileSync(path).toString("hex")).join(" ")],
            },
          ]
        : undefined,
  });
  try {
    await seedBot(own.url, "Larkspur");
    await page.goto(own.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Larkspur(,|$)/ })
      .click();
    const field = page.getByTestId("composer-input");
    const request = "Read both lists in order.";
    await field.fill(request);
    // The markers are only in the files. Name, size and modification time are identical.
    const marker = randomBytes(5).toString("hex");
    const lists = ["A", "B"].map((row) => `${marker}\r\nCafé ${row}\n`);
    const transcript = page.getByTestId("transcript");
    const dropped = await transcript.evaluate((area, lists) => {
      const dataTransfer = new DataTransfer();
      for (const text of lists)
        dataTransfer.items.add(
          new File([text], "list.txt", { type: "text/plain", lastModified: 1000 }),
        );
      const fire = (type: string) =>
        area.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      fire("dragenter");
      fire("dragover");
      return !fire("drop");
    }, lists);
    expect(dropped).toBe(true);
    const chips = page.locator(".composer .attachments .chip");
    await expect(chips).toHaveCount(2);
    await expect(chips.locator("b")).toHaveText(["list.txt", "list.txt"]);
    await expect(page.locator(".composer .chip[aria-busy=true]")).toHaveCount(0);
    await expect(field).toHaveValue(request);
    expect(own.turns).toHaveLength(0);

    await field.press("Enter");
    const reply = lists.map((text) => Buffer.from(text).toString("hex")).join(" ");
    await expect(transcript.getByText(reply, { exact: true })).toBeVisible();
    expect(own.turns.map((turn) => turn.text)).toEqual([request]);
    const files = own.turns[0]!.files;
    expect(files.map(({ name, path }) => name ?? basename(path))).toEqual(["list.txt", "list.txt"]);
    expect(files[0]!.path).not.toBe(files[1]!.path);
  } finally {
    await own.stop();
  }
});

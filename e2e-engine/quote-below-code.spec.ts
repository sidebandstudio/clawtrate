// A quote taken below a collapsed block, after a file's link or from a block's hidden lines is sent
// to the engine, and pressing it leads to its words (#7023).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const LINES = Array.from({ length: 20 }, (_, i) => `row-${i + 1} dry`).join("\n");
const REPLY = `Check the rows first.

\`\`\`
${LINES}
\`\`\`

Water the north row twice.

Read [the crew's notes](/srv/shared/crew-notes.txt), then close the gate.

Print [the watering list](watering.txt) before Friday.`;
const QUOTES = ["Water the north row twice.", "then close the gate.", "before Friday."];

/** Selects `words` in the bot's reply, as a drag does. */
const select = (page: Page, words: string) =>
  page
    .locator('.msg[data-role="assistant"] [data-markdown]')
    .first()
    .evaluate((reply, words) => {
      const walk = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const text = walk.currentNode as Text;
        const at = text.data.indexOf(words);
        if (at < 0) continue;
        getSelection()!.setBaseAndExtent(text, at, text, at + words.length);
        return;
      }
      throw new Error("Not drawn: " + words);
    }, words);

test("#7023: a quote from below a collapsed block, after a file's link and from a block's hidden lines is sent and found again", async ({
  page,
}) => {
  const own = await startRecordingEngine({
    answer: (text) => (text === "Plan it" ? [{ type: "say", pieces: [REPLY] }] : undefined),
  });
  try {
    const botId = await seedBot(own.url, "Lanner", "full");
    const folder = join(own.home, "bots", botId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "watering.txt"), "North row: twice.\n");
    await page.goto(own.url);
    const open = () =>
      page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Lanner(,|$)/ })
        .click();
    await open();
    const field = page.getByTestId("composer-input");
    await field.fill("Plan it");
    await field.press("Enter");
    // Handed over by its link: a button with the file's name.
    await expect(page.locator("button.reply-file-link")).toHaveText("watering.txt");
    const showAll = page.getByRole("button", { name: "Show all 20 lines" });
    await expect(showAll).toBeVisible();

    const held = page.getByRole("list", { name: "Quoted" }).getByRole("listitem");
    const quote = async (words: string, count: number) => {
      await select(page, words);
      await page.getByRole("button", { name: "Quote", exact: true }).click();
      await page.getByRole("button", { name: "Add to draft" }).click();
      await expect(held).toHaveCount(count);
    };
    for (const [i, words] of QUOTES.entries()) await quote(words, i + 1);
    await showAll.click();
    await quote("row-18", 4);
    await field.fill("Do these.");
    await field.press("Enter");
    await expect.poll(() => own.turns.length).toBe(2);
    expect(own.turns[1]).toBe(
      [...QUOTES, "row-18"].map((words) => `> Quoting Lanner:\n> ${words}\n\n`).join("") +
        "Do these.",
    );
    await expect(held).toHaveCount(0);

    // Drawn anew, the block is collapsed again.
    await page.reload();
    await open();
    await expect(showAll).toBeVisible();
    const passages = page.getByTestId("transcript").locator(".quoted-passage");
    await expect(passages).toHaveCount(4);
    const lit = () =>
      page.evaluate(() => {
        const [range] = [...(CSS.highlights.get("quoted") ?? [])] as Range[];
        return range ? range.toString() : null;
      });
    for (const [i, words] of [...QUOTES, "row-18"].entries()) {
      // Words outside the block leave it as it is.
      await expect(showAll).toBeVisible();
      await passages.nth(i).getByRole("button").click();
      await expect.poll(lit).toBe(words);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect.poll(lit).toBeNull();
    }
    await expect(showAll).toHaveCount(0);
  } finally {
    await own.stop();
  }
});

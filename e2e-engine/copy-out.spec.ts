// What a copied reply gives other programs: every line of a collapsed code block, the name of a file
// it links, and no address that only Clawtrate can open.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const LINES = Array.from({ length: 20 }, (_, i) => `row-${i + 1} dry`);
const REPLY = `Check the rows first.

\`\`\`
${LINES.join("\n")}
\`\`\`

Print [the watering list](watering.txt) before Friday.`;

const clipboard = (page: Page) =>
  page.evaluate(async () => {
    const read = async (item: ClipboardItem, type: string) =>
      item.types.includes(type) ? (await item.getType(type)).text() : "";
    const [item] = await navigator.clipboard.read();
    return { plain: await read(item!, "text/plain"), html: await read(item!, "text/html") };
  });

test("#8741: a copied reply has every line of a collapsed code block and its linked file's name, with no button's words and no inside address", async ({
  page,
}) => {
  const own = await startRecordingEngine({ answer: () => [{ type: "say", pieces: [REPLY] }] });
  try {
    const botId = await seedBot(own.url, "Lanner", "full");
    const folder = join(own.home, "bots", botId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "watering.txt"), "North row: twice.\n");
    await page.goto(own.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Lanner(,|$)/ })
      .click();
    const field = page.getByTestId("composer-input");
    await field.fill("Plan it");
    await field.press("Enter");
    const reply = page.locator('.msg[data-role="assistant"] [data-markdown]');
    await expect(reply.locator("button.reply-file-link")).toHaveText("watering.txt");
    await expect(page.getByRole("button", { name: "Show all 20 lines" })).toBeVisible();
    // Off the message field, whose copy is its own.
    await page.getByTestId("transcript").focus();

    const copy = async (from: string, to: string) => {
      await reply.evaluate(
        (md, [from, to]) => {
          const find = (words: string) => {
            const walk = document.createTreeWalker(md, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) {
              const at = (walk.currentNode as Text).data.indexOf(words);
              if (at >= 0) return { node: walk.currentNode, at };
            }
            throw new Error("Not drawn: " + words);
          };
          const [start, end] = [find(from!), find(to!)];
          getSelection()!.setBaseAndExtent(start.node, start.at, end.node, end.at + to!.length);
        },
        [from, to],
      );
      await page.keyboard.press("ControlOrMeta+C");
      return clipboard(page);
    };
    const whole = await copy("Check", "Friday.");
    expect(whole.plain).toBe(
      `Check the rows first.\n\n${LINES.join("\n")}\n\nPrint watering.txt before Friday.`,
    );
    expect(whole.html).toContain(
      `<p>Check the rows first.</p><pre><code>${LINES.join("\n")}</code></pre><p>Print watering.txt before Friday.</p>`,
    );
    expect((await copy("row-14", "Print")).plain).toBe(`${LINES.slice(13).join("\n")}\n\nPrint`);
    // Only lines on the screen: only those.
    expect((await copy("row-14", "row-15")).plain).toBe("row-14 dry\nrow-15");
    await expect(page.getByRole("button", { name: "Show all 20 lines" })).toBeVisible();

    const more = page.getByRole("button", { name: "More for Lanner's message" });
    await more.focus();
    await more.press("Enter");
    await page.getByRole("menuitem", { name: "Copy text" }).press("Enter");
    await expect(page.getByTestId("announcer")).toHaveText("Copied text");
    expect((await clipboard(page)).plain).toBe(
      REPLY.replace("[the watering list](watering.txt)", "the watering list"),
    );
  } finally {
    await own.stop();
  }
});

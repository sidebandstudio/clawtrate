// A chat in other languages in a real browser: which side a paragraph, a list's markers, a quote's
// line and a table's first column are on for text read from right to left (#9009), "@" after a
// Japanese word (#9012), and the clock of a region that counts 24 hours (#9014). The words are made
// up; the rest of the app stays in English.
import { test, type Locator, type Page } from "@playwright/test";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { expect, NOW, openFixture, OTTO_DISK, settle } from "./fixture.ts";
import { type Fixture, onEngine, TASK } from "./link-chips-helpers.ts";

const REPLY = [
  "Claude هو المساعد، وليس العكس.",
  "In English, as before.",
  "- احجز الفندق أولًا.\n- شغّل `npm install --force` ثم أعد المحاولة.",
  "1. القطار الأول",
  "> الاقتباس الأول، بفاصلة.",
  "| المدينة | السعر |\n|---|---|\n| القاهرة | 120 |",
  "```sh\nnpm install --force\n```",
].join("\n\n");

/** Otto's disk task with one reply, `text`, and its title. */
async function chat(page: Page, text: string, title: string) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
  await onEngine(page);
  await page.evaluate(
    ({ task, text, title, at }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const reply: TranscriptItem = {
          id: "a",
          role: "assistant",
          messageId: "a",
          timestamp: at,
          model: null,
          blocks: [{ kind: "text", text }],
        };
        return {
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((row) => (row.key === task ? { ...row, title } : row)),
          },
          transcripts: {
            ...state.transcripts,
            [task]: { ...state.transcripts[task]!, items: [reply], runs: [] },
          },
        };
      });
    },
    { task: TASK, text, title, at: NOW.getTime() - 60_000 },
  );
  await settle(page);
}

/** How far `text` in `block` is from the block's left and right edges, by what is painted. */
const gaps = (block: Locator, text: string) =>
  block.evaluate((node, text) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const at = walker.currentNode.nodeValue!.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(walker.currentNode, at);
      range.setEnd(walker.currentNode, at + text.length);
      const words = range.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return { left: words.left - box.left, right: box.right - words.right };
    }
    throw new Error(`No ${text} here`);
  }, text);

test("#9009: an Arabic reply is laid out from the right, and an English line in it is not", async ({
  page,
}) => {
  await chat(page, REPLY, "خطة الرحلة (2026)!");
  const reply = page.locator(".md").filter({ hasText: "In English, as before." });
  // The sentence begins at the right with its first word, and ends with its full stop on the left.
  const first = reply.locator("p").first();
  expect((await gaps(first, "Claude")).right).toBeLessThan(2);
  const stop = await gaps(first, ".");
  const verb = await gaps(first, "العكس");
  expect(stop.left).toBeLessThan(verb.left);
  expect((await gaps(reply.locator("p").nth(1), "In")).left).toBeLessThan(2);
  // Markers and the quote's line stand on the side the text starts at.
  for (const list of ["ul", "ol"]) {
    const box = reply.locator(list);
    await expect(box).toHaveCSS("padding-left", "0px");
    await expect(box).not.toHaveCSS("padding-right", "0px");
  }
  await expect(reply.locator("blockquote")).toHaveCSS("border-left-width", "0px");
  await expect(reply.locator("blockquote")).not.toHaveCSS("border-right-width", "0px");
  const city = (await reply.locator("th").nth(0).boundingBox())!;
  const price = (await reply.locator("th").nth(1).boundingBox())!;
  expect(city.x).toBeGreaterThan(price.x);
  // A command keeps its own order, in a line and in a block.
  const command = reply.locator("li code");
  expect((await gaps(command, "npm")).left).toBeLessThan((await gaps(command, "force")).left);
  await expect(reply.locator("pre code").first()).toHaveCSS("direction", "ltr");
  // The mark that ends an Arabic title is on its left.
  const title = page
    .locator(".title-pill-task bdi, .task-title")
    .filter({ hasText: "خطة" })
    .first();
  expect((await gaps(title, "!")).left).toBeLessThan((await gaps(title, "خطة")).left);
});

test("#9009: a sentence and its translation are each at their own side", async ({ page }) => {
  await chat(page, "مرحبا بك!\nIn English!\n\n> هذا اقتباس.\n>\n> In a quote!", "Trip");
  const reply = page.locator(".md").filter({ hasText: "In English!" });
  const lines = reply.locator("p").first();
  expect((await gaps(lines, "مرحبا")).right).toBeLessThan(2);
  expect((await gaps(lines, "In")).left).toBeLessThan(2);
  expect((await gaps(lines, "!")).left).toBeLessThan((await gaps(lines, "مرحبا")).left);
  const quoted = reply.locator("blockquote p").last();
  expect((await gaps(quoted, "In")).left).toBeLessThan(2);
});

test("#9009: the message being typed takes each line's direction from its words", async ({
  page,
}) => {
  await chat(page, "Ready.", "Trip");
  const box = page.getByRole("textbox", { name: /message/i }).first();
  await box.fill("أريد 3 نسخ!\nIn English.");
  await expect(box).toHaveCSS("unicode-bidi", "plaintext");
});

test('#9012: "@" straight after a Japanese word opens its menu', async ({ page }) => {
  await chat(page, "Ready.", "Trip");
  const box = page.getByRole("textbox", { name: /message/i }).first();
  await box.click();
  await page.keyboard.insertText("これを@");
  await expect(page.getByRole("listbox")).toBeVisible();
  await box.fill("");
  await page.keyboard.insertText("mail@");
  await expect(page.getByRole("listbox")).toBeHidden();
});

test.describe("on a computer set to Germany", () => {
  test.use({ locale: "de-DE", timezoneId: "Europe/Berlin" });
  test("#9014: Routines has every time on a 24-hour clock", async ({ page }) => {
    await openFixture(page, "scene=main&routines=on&others=show&access=admin");
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const view = page.getByTestId("routines-view");
    await expect(view.getByTestId("routine-row").first()).toContainText(/\d{2}:\d{2}/);
    await settle(page);
    expect(await view.innerText()).not.toMatch(/\d\s?[AP]M\b/);
  });
});

import { join } from "node:path";
import { expect, test, type FileChooser, type Page } from "@playwright/test";
import { startRecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const choices = [
  ["Make me a small app", "Make me a small app to track my reading list."],
  ["Do something every morning", "Every morning, ask me what I want to get done today."],
  ["Work with a file", "Summarize the file I attach and list the next steps."],
] as const;

async function pictures(page: Page, name: string) {
  const folder = process.env.CLAWTRATE_REFERENCE_PICTURES;
  if (!folder) return;
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: join(folder, `${name}-${theme}-${width}.png`) });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
}

for (const action of [...choices, "Dismiss", "Third message"] as const) {
  const name = typeof action === "string" ? action : action[0];
  test(`#8110: ${name} puts the first answer’s suggestions away for good without sending a suggestion`, async ({
    page,
  }) => {
    const own = await startRecordingEngine();
    try {
      await seedBot(own.url, "Fern");
      await page.goto(own.url);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Fern(,|$)/ })
        .click();
      const field = page.getByTestId("composer-input");
      const row = page.getByRole("group", { name: "Things to try" });
      const say = async (words: string, count: number) => {
        await field.fill(words);
        await field.press("Enter");
        await expect(
          page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
        ).toHaveCount(count);
      };
      await expect(field).toBeVisible();
      await expect(row).toHaveCount(0);
      await say("Hello", 1);
      for (const [label] of choices)
        await expect(row.getByRole("button", { name: label })).toBeVisible();
      if (action === choices[0]) {
        await pictures(page, "after");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await field.fill("My own words");
        await expect(row).toHaveCount(0);
        await expect(field).toHaveValue("My own words");
        await field.fill("");
      }
      if (action === "Third message") {
        await say("Another", 2);
        await expect(row).toBeVisible();
        await expect(
          page.getByTestId("transcript").locator(".turn, .first-suggestions"),
        ).toHaveText([
          "Hello",
          /Hello from the scripted bot/,
          /Make me a small app/,
          "Another",
          /Hello from the scripted bot/,
        ]);
        await say("Last", 3);
      } else if (action === "Dismiss") {
        await row.getByRole("button", { name: "Dismiss suggestions" }).click();
        await expect(field).toHaveValue("");
      } else {
        const choice = row.getByRole("button", { name: action[0] });
        if (action === choices[0]) await choice.press("Enter");
        else await choice.click();
        await expect(field).toBeFocused();
        await expect(field).toHaveValue(action[1]);
        await field.fill("Edited");
        await expect(field).toHaveValue("Edited");
        await field.fill("");
      }
      await expect(row).toHaveCount(0);
      await page.reload();
      await expect(
        page
          .getByTestId("transcript")
          .getByText("Hello from the scripted bot.", { exact: true })
          .first(),
      ).toBeVisible();
      await expect(row).toHaveCount(0);
      if (action === "Dismiss") await pictures(page, "before");
      expect(own.turns).toEqual(
        action === "Third message" ? ["Hello", "Another", "Last"] : ["Hello"],
      );
    } finally {
      await own.stop();
    }
  });
}

for (const [label, words] of choices.slice(1)) {
  const opens = label === "Work with a file";
  const name = opens
    ? "Work with a file opens the file picker, and its words stay when no file is chosen"
    : `${label} opens no file picker`;
  test(`#9554: ${name}`, async ({ page }) => {
    const own = await startRecordingEngine();
    try {
      const pickers: FileChooser[] = [];
      page.on("filechooser", (picker) => pickers.push(picker));
      await seedBot(own.url, "Fern");
      await page.goto(own.url);
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Fern(,|$)/ })
        .click();
      const field = page.getByTestId("composer-input");
      const files = page.locator(".composer .attachments .chip");
      const row = page.getByRole("group", { name: "Things to try" });
      await field.fill("Hello");
      await field.press("Enter");
      await row.getByRole("button", { name: label }).click();
      await expect(field).toHaveValue(words);
      await expect(row).toHaveCount(0);
      await expect.poll(() => pickers.length).toBe(opens ? 1 : 0);
      await expect(files).toHaveCount(0);
      if (opens) {
        await pickers[0]!.setFiles({
          name: "plan.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Paint the fence.\n"),
        });
        await expect(files).toHaveCount(1);
        await expect(files).toContainText("plan.txt");
        await expect(field).toHaveValue(words);
        await expect(row).toHaveCount(0);
      }
      expect(pickers).toHaveLength(opens ? 1 : 0);
      expect(own.turns).toEqual(["Hello"]);
    } finally {
      await own.stop();
    }
  });
}

test("#9154: the next message stands as far from the things to try as from the answer under it", async ({
  page,
}) => {
  const own = await startRecordingEngine();
  try {
    await seedBot(own.url, "Fern");
    await page.goto(own.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Fern(,|$)/ })
      .click();
    const field = page.getByTestId("composer-input");
    const answers = page
      .getByTestId("transcript")
      .getByText("Hello from the scripted bot.", { exact: true });
    const row = page.getByRole("group", { name: "Things to try" });
    for (const [count, words] of ["Hello", "My own words"].entries()) {
      await field.fill(words);
      await field.press("Enter");
      await expect(answers).toHaveCount(count + 1);
      await expect(row).toBeVisible();
    }
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const spaces = await row.evaluate((things) => {
        const message = things.nextElementSibling!;
        const under = (each: Element) =>
          each.nextElementSibling!.getBoundingClientRect().top -
          each.getBoundingClientRect().bottom;
        return { words: message.textContent, above: under(things), below: under(message) };
      });
      expect(spaces.words).toBe("My own words");
      expect(spaces.above).toBeGreaterThanOrEqual(8);
      expect(spaces.above).toBeCloseTo(spaces.below, 0);
      const folder = process.env.CLAWTRATE_REFERENCE_PICTURES;
      if (folder) await page.screenshot({ path: join(folder, `own-words-${width}.png`) });
    }
  } finally {
    await own.stop();
  }
});

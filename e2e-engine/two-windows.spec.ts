// One chat open in two windows of the same browser (#5866): the message being written is one, in the
// box of both. An empty box in one window takes nothing from the other, and a message sent from one
// is in the chat and in neither box. The engine is this file's own.

import { expect, test, type Page } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot } from "./seed.ts";

const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
async function openBot(page: Page, name: string) {
  await botRow(page, name).click();
  await expect(botRow(page, name)).toHaveAttribute("aria-current", "true");
  await expect(field(page)).toBeEditable();
}

test("#5866: a draft typed in one of two windows is in both, also after a reload, and is gone from both once sent", async ({
  page: one,
  context,
}) => {
  const own = await startScriptEngine();
  try {
    for (const name of ["Alder", "Birch"]) await seedBot(own.url, name);
    const two = await context.newPage();
    for (const page of [one, two]) {
      await page.goto(own.url);
      await openBot(page, "Alder");
    }
    // Typed and taken back in one window, before anything is typed in the other.
    await field(two).pressSequentially("x");
    await field(two).press("Backspace");
    await expect(field(two)).toHaveValue("");

    await field(one).pressSequentially("Water the beds");
    await expect(field(two)).toHaveValue("Water the beds");
    await field(two).press("End");
    await field(two).pressSequentially(" on the left");
    await expect(field(one)).toHaveValue("Water the beds on the left");

    // Written while the other window shows another chat, it is there on the way back.
    await openBot(two, "Birch");
    await expect(field(two)).toHaveValue("");
    await field(one).fill("Water every bed");
    await openBot(two, "Alder");
    await expect(field(two)).toHaveValue("Water every bed");
    await two.reload();
    await openBot(two, "Alder");
    await expect(field(two)).toHaveValue("Water every bed");

    await field(two).press("Enter");
    for (const page of [two, one]) {
      await expect(
        page.getByTestId("transcript").getByText("Water every bed").first(),
      ).toBeVisible();
      await expect(field(page)).toHaveValue("");
    }
  } finally {
    await own.stop();
  }
});

test("#5866: a reply typed in a thread is in both windows, and the name of a file added in one stays beside its draft", async ({
  page: one,
  context,
}) => {
  const own = await startScriptEngine();
  try {
    for (const name of ["Alder", "Birch"]) await seedBot(own.url, name);
    const two = await context.newPage();
    for (const page of [one, two]) {
      await page.goto(own.url);
      await openBot(page, "Alder");
    }
    // Only its own window has the file. What the browser keeps is its name, for after a reload.
    await one.locator('.composer input[type="file"]').setInputFiles({
      name: "beds.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Left: tomatoes. Right: beans.\n"),
    });
    await field(one).fill("Water the beds");
    await expect(field(two)).toHaveValue("Water the beds");
    await field(two).fill("Water every bed");
    await expect(field(one)).toHaveValue("Water every bed");
    const names = (page: Page) =>
      page.evaluate(() =>
        Object.entries(localStorage).filter(([key]) => key.startsWith("clawtrate.draft-files.")),
      );
    expect((await names(one)).map(([, kept]) => kept)).toEqual(['["beds.txt"]']);

    // Also when the name is there before the other window has the words, and nobody writes it again.
    const [name] = (await names(one))[0]!;
    await field(one).fill("");
    await expect(field(two)).toHaveValue("");
    await openBot(one, "Birch");
    await one.evaluate((at) => {
      localStorage.setItem(at, '["beds.txt"]');
      localStorage.setItem(at.replace(".draft-files.", ".draft."), "Water the beds");
    }, name);
    await expect(field(two)).toHaveValue("Water the beds");
    // As the other window has it once it is drawn.
    await two.evaluate(
      () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
    );
    expect((await names(two)).map(([, kept]) => kept)).toEqual(['["beds.txt"]']);

    await openBot(one, "Alder");
    await field(one).press("Enter");
    for (const page of [one, two]) {
      const reply = page.locator('.msg[data-role="assistant"]').filter({ hasText: "Hello" });
      await reply.hover();
      await page.getByRole("button", { name: "Reply in a thread to Alder's message" }).click();
    }
    const thread = (page: Page) =>
      page.getByRole("dialog", { name: "Thread" }).getByTestId("thread-input");
    await thread(two).pressSequentially("x");
    await thread(two).press("Backspace");
    await thread(one).pressSequentially("Which bed?");
    await expect(thread(two)).toHaveValue("Which bed?");
  } finally {
    await own.stop();
  }
});

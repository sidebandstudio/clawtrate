// A queued message taken back on the engine with Edit: its words come back above the draft, a blank
// line between, its file and thread chip join the draft's, and the caret is after its words.
// A queued reply in a thread offers no Edit: the composer cannot hold the message it answers.

import { expect, test, type Page } from "@playwright/test";
import { seedBot, seedTask } from "./seed.ts";
import { openMain, openViewer } from "./viewer.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const field = (page: Page) => page.getByTestId("composer-input");
const attached = (page: Page) => page.locator(".composer .attachments");

/** A file pasted into the field, as the browser hands it over, once the host holds it. */
async function paste(page: Page, name: string): Promise<void> {
  await field(page).evaluate((input, name) => {
    const data = new DataTransfer();
    data.items.add(new File(["notes"], name, { type: "text/plain" }));
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
  }, name);
  await expect(attached(page)).toContainText(name);
  await expect(page.locator(".composer .attachments [aria-busy]")).toHaveCount(0);
}

test("Edit on a queued message puts it back above the draft, with its file and thread", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Marjoram");
  await seedTask(URL, botId, "Greenhouse rota");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Marjoram(,|$)/ })
    .click();
  await expect(field(page)).toBeVisible();

  // A turn that runs, and a message queued behind it with a file and a thread.
  await field(page).fill("Please wait");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Working on it.")).toBeVisible();
  await field(page).fill("@Greenhouse");
  await page.getByRole("option", { name: /Greenhouse rota/ }).click();
  await paste(page, "seeds.txt");
  await field(page).fill("Then check the beds");
  await field(page).press("Alt+Enter");
  const row = page.getByTestId("shelf-row");
  await expect(row).toContainText("Sends when it's done");
  await expect(row.getByRole("button")).toHaveText(["Edit", "Tell it now", "Cancel"]);
  await expect(attached(page)).toHaveCount(0);

  // A draft of its own, then Edit: nothing typed is lost.
  await paste(page, "shed.txt");
  await field(page).fill("And the shed");
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(row).toHaveCount(0);
  await expect(field(page)).toHaveValue("Then check the beds\n\nAnd the shed");
  await expect(attached(page)).toContainText("shed.txt");
  await expect(attached(page)).toContainText("seeds.txt");
  await expect(page.locator(".composer").getByTestId("thread-chip")).toContainText(
    "Greenhouse rota",
  );
  await expect(field(page)).toBeFocused();
  expect(await field(page).evaluate((input) => (input as HTMLTextAreaElement).selectionStart)).toBe(
    "Then check the beds".length,
  );
  // The turn it waited behind is stopped, so no other check waits on it.
  await page.getByRole("button", { name: "Stop Marjoram" }).click();
  await expect(page.getByRole("button", { name: "Stop Marjoram" })).toHaveCount(0);
});

test("a reply in a thread queued from another window keeps the message it answers: its row offers no Edit", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Greycap");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Greycap(,|$)/ })
    .click();
  await field(page).fill("Please wait");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Working on it.")).toBeVisible();
  const viewer = await openViewer(URL);
  try {
    const key = await openMain(viewer, botId);
    const answer = () =>
      viewer.state().transcripts[key]?.items.find((item) => item.role === "assistant")?.messageId;
    await expect.poll(answer).toBeTruthy();
    await viewer.call({
      type: "sendMessage",
      key,
      text: "Which part?",
      mode: "queue",
      attachmentIds: [],
      replyToId: answer(),
    });
    const row = page.getByTestId("shelf-row");
    await expect(row).toContainText("Which part?");
    await expect(row.getByRole("button")).toHaveText(["Tell it now", "Cancel"]);
    // Once the turn ahead of it stops, the reply goes as it was queued, naming what it answers.
    await page.getByRole("button", { name: "Stop Greycap" }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId("transcript").getByTestId("reply-quote")).toHaveText(
      "Greycap: Working on it.",
    );
  } finally {
    viewer.close();
  }
});

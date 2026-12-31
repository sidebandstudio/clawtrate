// A queued message edited in the message box on the engine: it is there alone, with its file and thread
// chip, and the draft that was there comes back after it.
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

test("#6500: Edit on a queued message has it alone in the box, with its file and thread, and the draft is back after Cancel and after Send", async ({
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
  await expect(row.getByRole("button")).toHaveText(["Edit", "Cancel"]);
  await expect(attached(page)).toHaveCount(0);

  // A draft of its own, then Edit: neither has anything of the other.
  const line = page.getByTestId("editing-waiting");
  const chip = page.locator(".composer").getByTestId("thread-chip");
  const edit = async (words = "Then check the beds") => {
    await expect(line).toContainText(
      "Editing a waiting message. Your draft comes back after this.",
    );
    await expect(row).toHaveCount(0);
    await expect(field(page)).toHaveValue(words);
    await expect(attached(page)).toContainText("seeds.txt");
    await expect(attached(page)).not.toContainText("shed.txt");
    await expect(chip).toContainText("Greenhouse rota");
  };
  const draft = async () => {
    await expect(line).toHaveCount(0);
    await expect(field(page)).toHaveValue("And the shed");
    // Opened anew the page no longer has a file that was only added: it says so by its name.
    await expect(page.locator(".composer")).toContainText("shed.txt");
    await expect(attached(page).filter({ hasText: "seeds.txt" })).toHaveCount(0);
    await expect(chip).toHaveCount(0);
    await expect(field(page)).toBeFocused();
  };
  // What waits on the engine, by the files of each.
  const viewer = await openViewer(URL);
  const key = await openMain(viewer, botId);
  const queued = () =>
    viewer
      .state()
      .transcripts[key]?.outbox.map(({ attachments }) => attachments.map((file) => file.fileName));
  await expect.poll(queued).toEqual([["seeds.txt"]]);
  await paste(page, "shed.txt");
  await field(page).fill("And the shed");
  await row.getByRole("button", { name: "Edit" }).click();
  await edit();
  await expect(field(page)).toBeFocused();
  // Nothing can start it while it is edited.
  await expect.poll(queued).toEqual([]);
  await line.getByRole("button", { name: "Cancel" }).click();
  await draft();
  await expect(row).toContainText("Then check the beds");
  await expect.poll(queued).toEqual([["seeds.txt"]]);

  // Opened anew while it is edited, the page has both still.
  await row.getByRole("button", { name: "Edit" }).click();
  await edit();
  await field(page).fill("Then check the beds twice");
  await page.reload();
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Marjoram(,|$)/ })
    .click();
  await edit("Then check the beds twice");
  await field(page).press("Alt+Enter");
  await draft();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Then check the beds twice");
  await expect(row).toContainText("seeds.txt");
  await expect.poll(queued).toEqual([["seeds.txt"]]);
  viewer.close();
  // The turn it waited behind is stopped, so no other check waits on it.
  await page.getByRole("button", { name: "Stop Marjoram" }).click();
  await expect(page.getByRole("button", { name: "Stop Marjoram" })).toHaveCount(0);
});

test("#4791: a message taken back has its file again after the page is opened anew, and Send carries it", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Cicely");
  const open = async () => {
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Cicely(,|$)/ })
      .click();
    await expect(field(page)).toBeVisible();
  };
  await page.goto(URL);
  await open();
  await field(page).fill("Please wait");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Working on it.")).toBeVisible();
  await paste(page, "seeds.txt");
  await field(page).fill("Then check the beds");
  await field(page).press("Alt+Enter");
  const row = page.getByTestId("shelf-row");
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(row).toHaveCount(0);
  await expect(attached(page)).toContainText("seeds.txt");

  // Opened anew, the page has nothing in its memory: the engine's record has the file.
  await page.goto("about:blank");
  await page.goto(URL);
  await open();
  await expect(field(page)).toHaveValue("Then check the beds");
  await expect(attached(page)).toContainText("seeds.txt");
  await field(page).press("Alt+Enter");
  await expect(row).toContainText("Then check the beds");
  await expect(attached(page)).toHaveCount(0);

  // The engine holds it on that message, once.
  const viewer = await openViewer(URL);
  try {
    const key = await openMain(viewer, botId);
    const files = () =>
      viewer
        .state()
        .transcripts[key]?.outbox.find((message) => message.text === "Then check the beds")
        ?.attachments.map((file) => file.fileName);
    await expect.poll(files).toEqual(["seeds.txt"]);
  } finally {
    viewer.close();
  }
  await page.getByRole("button", { name: "Stop Cicely" }).click();
  await expect(page.getByRole("button", { name: "Stop Cicely" })).toHaveCount(0);
});

test("#6500: canceled once the bot is done, the message waits beside the draft without starting it, and Send on it sends it once with its file", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Salsify");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Salsify(,|$)/ })
    .click();
  await field(page).fill("Please wait");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Working on it.")).toBeVisible();
  await paste(page, "seeds.txt");
  await field(page).fill("Then check the beds");
  await field(page).press("Alt+Enter");
  await expect(page.getByTestId("shelf-row")).toHaveCount(1);
  const viewer = await openViewer(URL);
  try {
    const key = await openMain(viewer, botId);
    const chat = () => viewer.state().transcripts[key];
    /** The files of each time the message is in the chat, waiting or sent. */
    const there = () =>
      [...(chat()?.outbox ?? []), ...(chat()?.items ?? [])].flatMap((each) =>
        JSON.stringify(each).includes("Then check the beds")
          ? [(each.attachments ?? []).map((file) => file.fileName)]
          : [],
      );
    await expect.poll(there).toEqual([["seeds.txt"]]);
    await field(page).fill("And the shed");
    await page.getByTestId("shelf-row").getByRole("button", { name: "Edit" }).click();
    await expect(field(page)).toHaveValue("Then check the beds");
    // The turn it waited behind ends while it is edited.
    await page.getByRole("button", { name: "Stop Salsify" }).click();
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    const runs = () => chat()?.runs.length;
    const before = runs();
    await page.getByTestId("editing-waiting").getByRole("button", { name: "Cancel" }).click();
    await expect(field(page)).toHaveValue("And the shed");
    const row = page.getByTestId("waiting-send");
    await expect(row).toContainText("Then check the beds");
    await expect(row).toContainText("seeds.txt");
    await expect(row.getByRole("button")).toHaveText(["Copy", "Send", "Delete"]);
    expect([there(), runs()]).toEqual([[], before]);
    await row.getByRole("button", { name: "Send" }).click();
    await expect(row).toHaveCount(0);
    await expect.poll(there).toEqual([["seeds.txt"]]);
    await expect(field(page)).toHaveValue("And the shed");
  } finally {
    viewer.close();
  }
});

test("#6500: with two messages waiting, Cancel puts the edited one back behind the other", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Scorzonera");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Scorzonera(,|$)/ })
    .click();
  await field(page).fill("Please wait");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Working on it.")).toBeVisible();
  const row = page.getByTestId("shelf-row");
  for (const [at, words] of ["Then the pots", "And the shed"].entries()) {
    await field(page).fill(words);
    await field(page).press("Alt+Enter");
    await expect(row).toHaveCount(at + 1);
  }
  const viewer = await openViewer(URL);
  try {
    const key = await openMain(viewer, botId);
    const queued = () => viewer.state().transcripts[key]?.outbox.map(({ text }) => text);
    await expect.poll(queued).toEqual(["Then the pots", "And the shed"]);
    await row.filter({ hasText: "Then the pots" }).getByRole("button", { name: "Edit" }).click();
    await expect(field(page)).toHaveValue("Then the pots");
    await expect.poll(queued).toEqual(["And the shed"]);
    await field(page).fill("Then the pots and the path");
    await page.getByTestId("editing-waiting").getByRole("button", { name: "Cancel" }).click();
    await expect(field(page)).toHaveValue("");
    await expect.poll(queued).toEqual(["And the shed", "Then the pots"]);
  } finally {
    viewer.close();
  }
  await page.getByRole("button", { name: "Stop Scorzonera" }).click();
  await expect(page.getByRole("button", { name: "Stop Scorzonera" })).toHaveCount(0);
});

test("#6623: “And west”, taken back into an empty box, is there once wherever the app ended, and goes once with its files", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Alkanet");
  const open = async (on: Page) => {
    await on.goto(URL);
    await on
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Alkanet(,|$)/ })
      .click();
    await expect(field(on)).toBeVisible();
  };
  await open(page);
  await field(page).fill("Please wait");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Working on it.")).toBeVisible();
  await paste(page, "north.txt");
  await paste(page, "south.txt");
  await field(page).fill("And west");
  await field(page).press("Alt+Enter");
  const row = page.getByTestId("shelf-row");
  await expect(row).toContainText("And west");
  await expect(attached(page)).toHaveCount(0);

  // What the browser keeps after each write of Edit: the app can end at any of them.
  await page.evaluate(() => {
    const ends: Record<string, string>[] = [];
    Object.assign(window, { ends });
    const kept = Storage.prototype;
    const { setItem, removeItem } = kept;
    kept.setItem = function (this: Storage, name: string, value: string) {
      setItem.call(this, name, value);
      if (this === localStorage) ends.push({ ...localStorage });
    };
    kept.removeItem = function (this: Storage, name: string) {
      removeItem.call(this, name);
      if (this === localStorage) ends.push({ ...localStorage });
    };
  });
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(row).toHaveCount(0);
  await expect(field(page)).toHaveValue("And west");
  await expect(attached(page).locator(".chip")).toHaveText([/north\.txt/, /south\.txt/]);
  const ends = await page.evaluate(
    () => (window as unknown as { ends: Record<string, string>[] }).ends,
  );
  const isKept = (end: Record<string, string>) =>
    Object.keys(end).some((name) => name.startsWith("clawtrate.draft-sending."));
  const inDraft = (end: Record<string, string>) =>
    Object.keys(end).some(
      (name) => name.startsWith("clawtrate.draft-entry.") && end[name] === "null\nAnd west",
    );
  const before = ends.findLast((end) => isKept(end) && !inDraft(end));
  const after = ends.find((end) => isKept(end) && inDraft(end));
  if (!before || !after) throw new Error("Edit never kept a copy on both sides of its write");
  const context = page.context();
  await page.close();

  const viewer = await openViewer(URL);
  try {
    const key = await openMain(viewer, botId);
    const queued = () =>
      viewer
        .state()
        .transcripts[key]?.outbox.map(({ text, attachments }) => [
          text,
          ...attachments.map((file) => file.fileName),
        ]);
    for (const end of [before, after]) {
      // Started on that storage, and then once more on what that start left.
      const next = await context.newPage();
      await next.addInitScript((end) => {
        if (location.protocol === "about:" || sessionStorage.getItem("started")) return;
        sessionStorage.setItem("started", "1");
        localStorage.clear();
        for (const [name, value] of Object.entries(end)) localStorage.setItem(name, value);
      }, end);
      const opened = async (words: string) => {
        await next.goto("about:blank");
        await open(next);
        await expect
          .poll(() => next.evaluate(() => Object.keys(localStorage).join("\n")))
          .not.toContain("draft-sending");
        await expect(field(next)).toHaveValue(words);
        await expect(attached(next).locator(".chip")).toHaveText([/north\.txt/, /south\.txt/]);
        expect(queued()).toEqual([]);
      };
      await opened("And west");
      await opened("And west");
      if (end === after) {
        // Typed again on purpose, the same words are the person's own.
        await field(next).fill("And west\nAnd west");
        await opened("And west\nAnd west");
        await field(next).press("Alt+Enter");
        await expect(field(next)).toHaveValue("");
        await expect.poll(queued).toEqual([["And west\nAnd west", "north.txt", "south.txt"]]);
        await next.getByRole("button", { name: "Stop Alkanet" }).click();
        await expect(next.getByRole("button", { name: "Stop Alkanet" })).toHaveCount(0);
      }
      await next.close();
    }
  } finally {
    viewer.close();
  }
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
    await expect(row.getByRole("button")).toHaveText(["Cancel"]);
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

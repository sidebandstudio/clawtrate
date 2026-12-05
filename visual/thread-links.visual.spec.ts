// A thread's link in the fixture mode. In a message: drawn as the thread, its bot's face and its
// title now, opening it on a press as its row does; and, for a thread the list doesn't hold or
// another gateway's, its title as written and why it opens nothing. In the composer: a thread's row
// dragged onto the chat, or chosen from "@", is the same chip, sent as its link after the words.
// The rules are in packages/core/test/thread-link.test.ts, packages/ui/test/thread-link.test.ts
// and packages/ui/test/menu-rows.test.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** The fixture gateway's identity, as Copy link on one of its threads writes it. */
let gateway = "";
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({
    ...contextFor(WIDE),
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  const row = page.getByTestId("task").filter({ hasText: "Weekly backup check" });
  await row.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menu").getByRole("menuitem", { name: "Copy link" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const parts =
    /^\[Weekly backup check\]\(clawtrate:\/\/thread\/([0-9a-f]{64})\/agent:otto:backup-check\)$/.exec(
      copied,
    );
  expect(parts, copied).not.toBeNull();
  gateway = parts![1]!;
  await context.close();
});

const link = (title: string, key: string, on = gateway) =>
  `[${title}](clawtrate://thread/${on}/${key})`;

async function send(page: Page) {
  const text = [
    `What did ${link("Heat pump notes", "agent:clawtrate-main-bot:heat-pump")} decide?`,
    `Also ${link("Old router thread", "agent:otto:router-2025")}`,
    `and ${link("Trip plan", "agent:pip:trip", "e".repeat(64))}.`,
  ].join(" ");
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  await page.getByTestId("composer-input").fill(text);
  await page.keyboard.press("Enter");
  const sent = page.getByTestId("outgoing").last();
  await expect(sent.locator(".thread-link")).toHaveCount(3);
  return sent;
}

test.describe("a thread link in a message", () => {
  test.use(contextFor(WIDE));

  test("shows the thread by its title now, and a press opens it as its row does", async ({
    page,
  }) => {
    const sent = await send(page);
    const open = sent.getByRole("button", { name: "Heat pump vs. gas furnace" });
    await expect(open).toBeVisible();
    await expect(sent).not.toContainText("Heat pump notes");
    await expect(sent).not.toContainText("clawtrate://");
    await expect(sent.locator('.thread-link[data-state="gone"]')).toHaveText(
      "Old router threadNo longer available",
    );
    await expect(sent.locator('.thread-link[data-state="elsewhere"]')).toHaveText(
      "Trip planOn another gateway",
    );
    await open.click();
    await expect(page.locator("h1.task-line")).toContainText("Heat pump vs. gas furnace");
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a thread link in a message ${size.name}`, () => {
    test.use(contextFor(size));

    test("matches its baseline", async ({ page }) => {
      const sent = await send(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await sent.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`thread-link-message-dark-${size.name}.png`);
    });
  });
}

const field = (page: Page) => page.getByTestId("composer-input");
const box = (page: Page) => page.locator(".composer-box");
const row = (page: Page, title: string) => page.getByTestId("task").filter({ hasText: title });
const sentTexts = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string; text?: string }> } }
    ).clawtrateFixture.sent
      .filter((each) => each.type === "sendMessage")
      .map((each) => each.text),
  );
const openChat = (page: Page) => openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
/** "@" and what follows it, then the thread's row chosen with Enter. */
async function mention(page: Page, query: string, title: string) {
  await page.keyboard.type(`@${query}`);
  const option = page.getByRole("option").filter({ hasText: title });
  await expect(option.locator(".composer-menu-tag")).toHaveText("Task");
  await expect(option).toContainText("Otto");
  await page.keyboard.press("Enter");
}

test.describe("a thread dragged onto a chat, or chosen from @", () => {
  test.use(contextFor(WIDE));

  test("is the same chip either way, and goes after the words as the thread's link", async ({
    page,
  }) => {
    await openChat(page);
    const chip = page.getByTestId("thread-chip");
    // Dragged from the list onto the chat.
    await row(page, "Weekly backup check").dragTo(box(page));
    await expect(chip).toHaveText("Weekly backup check");
    await expect(chip.locator(".avatar")).toHaveCount(1);
    await expect(box(page), "the drop state ends with the drop").not.toHaveAttribute("data-drop");
    // Dropped again, it is still one chip.
    await row(page, "Weekly backup check").dragTo(box(page));
    await expect(chip).toHaveCount(1);
    await field(page).fill("What did it find?");
    await page.keyboard.press("Enter");
    await expect(chip).toHaveCount(0);
    // Chosen from "@", where it was typed.
    await field(page).click();
    await page.keyboard.type("What did it find? ");
    await mention(page, "weekly", "Weekly backup check");
    await expect(field(page)).toHaveValue("What did it find? ");
    await expect(chip).toHaveText("Weekly backup check");
    await page.keyboard.press("Enter");
    const link = `[Weekly backup check](clawtrate://thread/${gateway}/agent:otto:backup-check)`;
    expect(await sentTexts(page)).toEqual([
      `What did it find?\n\n${link}`,
      `What did it find?\n\n${link}`,
    ]);
    // Sent, it is the thread in the message, as a link to it always is.
    const sent = page.getByTestId("outgoing").last();
    await expect(sent.locator(".thread-link")).toHaveText("Weekly backup check");
    await expect(sent).not.toContainText("clawtrate://");
  });

  test("a chip comes off with its button, and a thread alone is a message", async ({ page }) => {
    await openChat(page);
    await field(page).click();
    await mention(page, "weekly", "Weekly backup check");
    const chip = page.getByTestId("thread-chip");
    await chip.getByRole("button", { name: "Remove Weekly backup check" }).click();
    await expect(chip).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await mention(page, "cert", "Certificate renewal warning");
    await page.keyboard.press("Enter");
    expect(await sentTexts(page)).toEqual([
      `[Certificate renewal warning](clawtrate://thread/${gateway}/agent:otto:cert-renewal)`,
    ]);
  });
});

/** A drop on the chat carrying `data` under the app's own drag type, as any page could make one. */
const dropData = (page: Page, data: string) =>
  page.evaluate(
    ([data, type]) => {
      const target = document.querySelector(".composer-box")!;
      const transfer = new DataTransfer();
      transfer.setData(type, data);
      for (const name of ["dragover", "drop"])
        target.dispatchEvent(
          new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: transfer }),
        );
    },
    [data, "application/x-clawtrate-thread"] as const,
  );

test.describe("what the composer keeps of a task: its key", () => {
  test.use(contextFor(WIDE));

  test("a drop adds only a task the list holds on this gateway, drawn from the list", async ({
    page,
  }) => {
    await openChat(page);
    await field(page).fill("Words stay.");
    const chip = page.getByTestId("thread-chip");
    for (const data of [
      link("Not listed", "agent:otto:not-a-task"),
      link("Weekly backup check", "agent:otto:backup-check", "e".repeat(64)),
      `${link("Weekly backup check", "agent:otto:backup-check")} and more`,
      `clawtrate://thread/${gateway}/agent:otto:backup-check`,
      "agent:otto:backup-check",
      "",
    ]) {
      await dropData(page, data);
      await expect(chip, data).toHaveCount(0);
      await expect(field(page), data).toHaveValue("Words stay.");
    }
    // A listed task with another title in the drop: the chip shows the list's.
    await dropData(page, link("Something else", "agent:otto:backup-check"));
    await expect(chip).toHaveText("Weekly backup check");
  });

  test("its key comes back with the words when the person leaves the chat and returns", async ({
    page,
  }) => {
    await openChat(page);
    await field(page).fill("Back to this later.");
    await row(page, "Weekly backup check").dragTo(box(page));
    await row(page, "Certificate renewal warning").click();
    await expect(page.getByTestId("thread-chip")).toHaveCount(0);
    await row(page, "Disk almost full on the media box").click();
    await expect(field(page)).toHaveValue("Back to this later.");
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
  });

  test("a task added while a send is still on its way stays in the draft", async ({ page }) => {
    // A quote behind a command typed by hand: the send first reads the "/" list, held here.
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    await expect(page.locator(".reader-preview p").first()).toBeVisible();
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".reader-preview p")!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await page.getByTestId("ask-about-this").click();
    await dropData(page, link("Certificate", "agent:otto:cert-renewal"));
    await field(page).fill("/zz Which is it?");
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (c: { type: string; trigger?: string }) => Promise<unknown> };
        release: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      const held = new Promise<void>((resolve) => (w.release = resolve));
      w.clawtrateFixture.invoke = async (command) => {
        if (command.type === "readComposerMenu" && command.trigger === "/") await held;
        return invoke(command);
      };
    });
    await page.keyboard.press("Enter");
    await dropData(page, link("Weekly backup check", "agent:otto:backup-check"));
    await expect(page.getByTestId("thread-chip")).toHaveCount(2);
    await page.evaluate(() => (window as unknown as { release: () => void }).release());
    await expect.poll(() => sentTexts(page)).toHaveLength(1);
    const [text] = await sentTexts(page);
    expect(text).toContain(`(clawtrate://thread/${gateway}/agent:otto:cert-renewal)`);
    expect(text).not.toContain("backup-check");
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
  });

  test("a task that leaves the list isn't sent, and shows as gone until it comes off", async ({
    page,
  }) => {
    await openChat(page);
    await field(page).click();
    await mention(page, "weekly", "Weekly backup check");
    await mention(page, "cert", "Certificate renewal warning");
    const task = row(page, "Weekly backup check");
    await task.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").getByRole("menuitem", { name: "Archive" }).click();
    await expect(task).toHaveCount(0);
    const gone = page.locator('[data-testid="thread-chip"][data-state="gone"]');
    await expect(gone).toHaveText("TaskNo longer available");
    await field(page).fill("Only this one.");
    await page.keyboard.press("Enter");
    expect(await sentTexts(page)).toEqual([
      `Only this one.\n\n[Certificate renewal warning](clawtrate://thread/${gateway}/agent:otto:cert-renewal)`,
    ]);
    await expect(page.getByTestId("thread-chip")).toHaveCount(1);
    await gone.getByRole("button", { name: "Remove Task" }).click();
    await expect(page.getByTestId("thread-chip")).toHaveCount(0);
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a thread in the composer ${size.name}`, () => {
    test.use(contextFor(size));

    test("the chip and the @ list with threads match their baselines", async ({ page }) => {
      await openChat(page);
      await field(page).click();
      await page.keyboard.type("Compare it with ");
      await page.keyboard.type("@check");
      await expect(
        page
          .getByRole("option")
          .filter({ has: page.locator(".composer-menu-tag", { hasText: /^Task$/ }) })
          .first(),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`thread-mention-list-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      await field(page).fill("Compare it with ");
      await mention(page, "weekly", "Weekly backup check");
      await settle(page);
      await expect(page).toHaveScreenshot(`thread-chip-composer-dark-${size.name}.png`);
    });
  });
}

test.describe("a thread's row held over the chat 1440", () => {
  test.use(contextFor(WIDE));

  test("the field shows it takes it, and matches its baseline", async ({ page }) => {
    await openChat(page);
    const from = (await row(page, "Weekly backup check").boundingBox())!;
    const to = (await box(page).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    // The field hears the drag move over it on the next move.
    await page.mouse.move(to.x + to.width / 2 + 4, to.y + to.height / 2);
    await expect(box(page)).toHaveAttribute("data-drop", "thread");
    await settle(page);
    await expect(page).toHaveScreenshot("thread-drop-dark-1440.png");
    await page.mouse.up();
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
  });
});

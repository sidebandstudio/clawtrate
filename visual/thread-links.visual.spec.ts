// A thread's link in the fixture mode. In a message: drawn as the thread, its bot's face and its
// title now, opening it on a press as its row does; and, for a thread the list doesn't hold or
// another gateway's, its title as written and why it opens nothing. In the composer: a thread's row
// dragged onto the chat, or chosen from "@", is the same chip, sent as its link after the words.
// The rules are in packages/core/test/thread-link.test.ts, packages/ui/test/thread-link.test.ts
// and packages/ui/test/menu-rows.test.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import { onEngine } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const BACK = process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft";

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
      "Trip planOn another computer",
    );
    await open.click();
    await expect(page.locator("h1.task-line")).toContainText("Heat pump vs. gas furnace");
  });
});

test.describe("a thread link in a message, short of room", () => {
  test.use(contextFor(PHONE));

  test("a link it can't open keeps its title whole; why it can't open gives way first", async ({
    page,
  }) => {
    const sent = await send(page);
    for (const state of ["gone", "elsewhere"]) {
      const chip = sent.locator(`.thread-link[data-state="${state}"]`);
      await expect(chip, state).toBeVisible();
      const cut = await chip.evaluate((element) => {
        const title = element.querySelector("b")!;
        return title.scrollWidth > title.clientWidth;
      });
      expect(cut, `${state}: the title is cut`).toBe(false);
    }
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
  await expect(option.locator(".composer-menu-tag")).toHaveText("Chat");
  await expect(option).toContainText("Otto");
  await page.keyboard.press("Enter");
}

test.describe("a chat's link pasted into the message box", () => {
  test.use({ ...contextFor(WIDE), permissions: ["clipboard-read", "clipboard-write"] });
  const paste = async (page: Page, text: string) => {
    await page.evaluate((words) => navigator.clipboard.writeText(words), text);
    await field(page).press("ControlOrMeta+V");
  };

  test("#7261: alone it is the chat's chip; Undo gives the text back, and Redo the chip", async ({
    page,
  }) => {
    await openChat(page);
    await onEngine(page);
    const chip = page.getByTestId("thread-chip");
    const offer = page.getByTestId("link-offer");
    const link = `[Weekly backup check](clawtrate://thread/${gateway}/agent:otto:backup-check)`;
    await field(page).click();
    await page.keyboard.type("What did it find? ");
    await paste(page, link);
    await expect(chip).toContainText("Weekly backup check");
    await expect(field(page)).toHaveValue("What did it find? ");
    await expect(field(page)).toBeFocused();
    await field(page).press("ControlOrMeta+Z");
    await expect(field(page)).toHaveValue(`What did it find? ${link}`);
    await expect(chip).toHaveCount(0);
    await expect(offer).toContainText("Link “Weekly backup check” for");
    await field(page).press("ControlOrMeta+Shift+Z");
    await expect(field(page)).toHaveValue("What did it find? ");
    await expect(chip).toHaveCount(1);
    await expect(offer).toHaveCount(0);
    // Typed on where the link was.
    await page.keyboard.type("Today?");
    await expect(field(page)).toHaveValue("What did it find? Today?");
  });

  test("#7261: among other words it stays, and the chip is offered by mouse and keyboard", async ({
    page,
  }) => {
    await openChat(page);
    await onEngine(page);
    const text = `See [Weekly backup check](clawtrate://thread/${gateway}/agent:otto:backup-check) first`;
    await field(page).click();
    await paste(page, text);
    await expect(field(page)).toHaveValue(text);
    const link = page.getByTestId("link-offer").getByRole("button", { name: "Link chat" });
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("thread-chip")).toContainText("Weekly backup check");
    await expect(field(page)).toHaveValue(text);
    await expect(field(page)).toBeFocused();
    await expect(page.getByTestId("link-offer")).toHaveCount(0);
  });
});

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
    await page.locator(".show-all").click();
    await field(page).fill("Back to this later.");
    await row(page, "Weekly backup check").dragTo(box(page));
    await row(page, "Certificate renewal warning").click();
    await expect(page.getByTestId("thread-chip")).toHaveCount(0);
    await row(page, "Disk almost full on the media box").click();
    await expect(field(page)).toHaveValue("Back to this later.");
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
  });

  test("#6488: Back from the task a draft links goes on typing where the person was", async ({
    page,
  }) => {
    await openChat(page);
    await page.locator(".show-all").click();
    await row(page, "Weekly backup check").dragTo(box(page));
    await field(page).fill("Compare the size of the disk.");
    await field(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(12, 12));
    const open = page.getByRole("button", { name: "Open Weekly backup check" });
    // Reached and pressed with the keyboard alone.
    for (let step = 0; step < 5; step++) {
      if (await open.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("Shift+Tab");
    }
    await expect(open).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("h1.task-line")).toContainText("Weekly backup check");
    await expect(field(page)).toHaveValue("");
    await page.keyboard.press(BACK);
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("current ");
    await expect(field(page)).toHaveValue("Compare the current size of the disk.");
    expect(await sentTexts(page)).toEqual([]);
  });

  test("#6488: after Send is pressed with the keyboard, the next words go in the message box", async ({
    page,
  }) => {
    await openChat(page);
    await field(page).fill("What did it find?");
    await page.getByTestId("send").focus();
    await page.keyboard.press("Enter");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
    await page.keyboard.type("And when?");
    await expect(field(page)).toHaveValue("And when?");
    expect(await sentTexts(page)).toEqual(["What did it find?"]);
  });

  test("a send reads the list again after its wait and links what was there as Send was pressed; a chat added since stays", async ({
    page,
  }) => {
    // A quote behind a command typed by hand: the send first reads the "/" list, held here, and
    // then the message itself is held.
    await openFixture(
      page,
      `gateway=on&scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`,
    );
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
    await dropData(page, link("Weekly backup check", "agent:otto:backup-check"));
    await expect(page.getByTestId("thread-chip")).toHaveCount(2);
    await field(page).fill("/zz Which is it?");
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (c: { type: string; trigger?: string }) => Promise<unknown> };
        release: Record<string, () => void>;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.release = {};
      const hold = (name: string) => new Promise<void>((resolve) => (w.release[name] = resolve));
      const lookup = hold("lookup");
      const message = hold("message");
      w.clawtrateFixture.invoke = async (command) => {
        if (command.type === "readComposerMenu" && command.trigger === "/") await lookup;
        if (command.type === "sendMessage") await message;
        return invoke(command);
      };
    });
    const release = (name: string) =>
      page.evaluate(
        (name) => (window as unknown as { release: Record<string, () => void> }).release[name]!(),
        name,
      );
    await page.keyboard.press("Enter");
    // While the "/" list is read: one more added, and the first one leaves the list.
    await dropData(page, link("Router firmware", "agent:otto:router-firmware"));
    await expect(page.getByTestId("thread-chip")).toHaveCount(3);
    await page.locator(".show-all").click();
    const cert = row(page, "Certificate renewal warning");
    await cert.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").getByRole("menuitem", { name: "Settle" }).click();
    await expect(cert).toHaveCount(0);
    await release("lookup");
    // The message goes with the one still listed; the one added since waits for the next.
    await expect(page.locator('[data-testid="thread-chip"]:not([data-state])')).toHaveText([
      "Router firmware",
    ]);
    await release("message");
    await expect.poll(() => sentTexts(page)).toHaveLength(1);
    const [text] = await sentTexts(page);
    expect(text).toContain(`(clawtrate://thread/${gateway}/agent:otto:backup-check)`);
    expect(text).not.toContain("cert-renewal");
    expect(text).not.toContain("router-firmware");
    await expect(page.getByTestId("thread-chip")).toHaveText([
      "TaskNo longer available",
      "Router firmware",
    ]);
  });

  test("a task whose title carries a held credential can't be added, copied or sent", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=composer&${OTTO_DISK}&panel=closed`);
    await page.locator(".show-all").click();
    const rename = async (from: string, to: string) => {
      await row(page, from).focus();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menu").getByRole("menuitem", { name: "Rename" }).click();
      await page.getByRole("textbox", { name: `Rename ${from}` }).fill(to);
      await page.keyboard.press("Enter");
      await expect(row(page, to)).toHaveCount(1);
    };
    // In the draft before its title takes one, then not sent and left in the draft.
    await field(page).click();
    await mention(page, "cert", "Certificate renewal warning");
    await rename("Weekly backup check", "Weekly held-credential check");
    await rename("Certificate renewal warning", "Cert held-credential");
    // "@" doesn't list it; a drop adds nothing.
    await page.keyboard.type("@weekly");
    await expect(page.getByRole("option").filter({ hasText: "held-credential" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await dropData(page, link("Weekly", "agent:otto:backup-check"));
    await expect(page.getByTestId("thread-chip")).toHaveCount(1);
    // Copy link copies nothing and says so.
    await page.evaluate(() => navigator.clipboard.writeText("before").catch(() => {}));
    await row(page, "Weekly held-credential check").focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").getByRole("menuitem", { name: "Copy link" }).click();
    await expect(page.getByText("Couldn't copy the link.")).toBeAttached();
    await field(page).fill("Just words.");
    await page.keyboard.press("Enter");
    expect(await sentTexts(page)).toEqual(["Just words."]);
    await expect(page.getByTestId("thread-chip")).toHaveCount(1);
  });

  test("a gateway command doesn't take tasks, chosen or typed; a skill does", async ({ page }) => {
    await openFixture(page, `gateway=on&scene=composer&${OTTO_DISK}&panel=closed`);
    await field(page).click();
    await mention(page, "weekly", "Weekly backup check");
    const words = "This command doesn't take chats. Remove the command or the chats to send it.";
    // On Send, as a quote's refusal is; or in the notice when the "/" list wasn't read yet.
    const refused = page
      .getByText(words)
      .or(page.locator(`button[title="${words}"]`))
      .first();
    // Chosen from "/".
    await page.keyboard.type("/status");
    await page.getByRole("option").filter({ hasText: "status" }).first().click();
    await expect(refused).toBeAttached();
    await page.keyboard.press("Enter");
    // Typed by hand, the "/" menu not read.
    await page.getByRole("button", { name: "Remove /status" }).click();
    await page.evaluate(() => {
      const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!;
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(input, "/status now");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.keyboard.press("Escape");
    await field(page).press("Enter");
    await expect(refused).toBeAttached();
    expect(await sentTexts(page)).toEqual([]);
    await expect(page.getByTestId("thread-chip")).toHaveCount(1);
    // A skill takes them.
    await field(page).fill("/weather here");
    await page.keyboard.press("Escape");
    await field(page).press("Enter");
    await expect
      .poll(() => sentTexts(page))
      .toEqual([
        `/weather here\n\n[Weekly backup check](clawtrate://thread/${gateway}/agent:otto:backup-check)`,
      ]);
  });

  test("a task that leaves the list isn't sent, and shows as gone until it comes off", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=composer&${OTTO_DISK}&panel=closed`);
    await field(page).click();
    await mention(page, "weekly", "Weekly backup check");
    await mention(page, "cert", "Certificate renewal warning");
    const task = row(page, "Weekly backup check");
    await task.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").getByRole("menuitem", { name: "Settle" }).click();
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
          .filter({ has: page.locator(".composer-menu-tag", { hasText: /^Chat$/ }) })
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

  test("#7263: the whole chat takes it, says which bot reads it, and a drop on the messages links it", async ({
    page,
  }) => {
    await openChat(page);
    const messages = page.getByTestId("transcript");
    const from = (await row(page, "Weekly backup check").boundingBox())!;
    const to = (await messages.boundingBox())!;
    const over = page.getByTestId("chat-drop");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 8 });
    await page.mouse.move(to.x + to.width / 2 + 4, to.y + 120);
    await expect(over).toHaveText("Let Otto read this chat");
    await expect(page.getByTestId("file-drop")).toHaveCount(0);
    await page.mouse.up();
    await expect(over).toHaveCount(0);
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
    await expect(field(page)).toBeFocused();
  });
});

/** Another of Otto's tasks takes the name of "Weekly backup check". */
const sameNames = (page: Page, tied = false) =>
  page.evaluate((tied) => {
    type Listed = { key: string; botId: string; title: string; updatedAt: number | null };
    type State = { tasksByBot: Record<string, Listed[]> };
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: State) => State): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task) =>
          task.key === "agent:otto:cert-renewal" || task.key === "agent:otto:backup-check"
            ? { ...task, title: "Weekly backup check", ...(tied && { updatedAt: null }) }
            : task,
        ),
      },
    }));
  }, tied);
const options = (page: Page) => page.getByRole("option").filter({ hasText: "Weekly backup check" });
const chipOpens = (page: Page) => page.getByTestId("thread-chip").locator(".thread-link-open");

for (const size of [WIDE, PHONE]) {
  test.describe(`two tasks of one name ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6479: the picker and chip distinguish two undated chats and show how to check one", async ({
      page,
    }) => {
      await openChat(page);
      await sameNames(page, true);
      await field(page).click();
      await page.keyboard.type("Use @weekly");
      const matches = options(page);
      await expect(matches).toHaveCount(2);
      const labels = await matches.locator(".composer-menu-description").allInnerTexts();
      expect([...labels].sort()).toEqual(["Otto · Chat 1 of 2", "Otto · Chat 2 of 2"]);
      await page.keyboard.press("Enter");
      const chip = chipOpens(page);
      await expect(chip.locator(".thread-link-state")).toHaveText(labels[0]!.slice(7));
      await expect(chip.getByText("Open", { exact: true })).toBeVisible();
      await expect(chip).toHaveAccessibleName(/^Open Weekly backup check, Chat [12] of 2$/);
      await chip.click();
      await page.getByTestId("way-back").click();
      await expect(field(page)).toHaveValue("Use ");
      await expect(chip.locator(".thread-link-state")).toHaveText(labels[0]!.slice(7));
      expect(await sentTexts(page)).toEqual([]);
    });

    test("#6479: each is told apart in @ and on its chip, whole", async ({ page }) => {
      await openChat(page);
      await sameNames(page);
      await field(page).click();
      await page.keyboard.type("@weekly");
      await expect(options(page)).toHaveCount(2);
      const told = await options(page).locator(".composer-menu-description").allInnerTexts();
      for (const words of told) expect(words).toMatch(/^Otto · Updated .+/);
      expect(new Set(told).size).toBe(2);
      for (const words of await options(page).locator(".composer-menu-description").all())
        expect(await words.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const title = chipOpens(page).locator("b");
      expect(await title.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      const words = chipOpens(page).locator(".thread-link-state");
      await expect(words).toHaveText(told[1]!.replace("Otto · ", ""));
      expect(await words.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      const face = (await page.locator("[data-testid=thread-chip] .avatar").boundingBox())!;
      expect(face.width).toBeGreaterThan(10);
      const chip = (await page.getByTestId("thread-chip").boundingBox())!;
      const around = (await box(page).boundingBox())!;
      expect(chip.x + chip.width).toBeLessThanOrEqual(around.x + around.width);
      await expect(
        page.getByRole("button", { name: /^Remove Weekly backup check, Updated / }),
      ).toBeVisible();
    });
  });
}

test.describe("looking at a linked task before it is sent", () => {
  test.use(contextFor(WIDE));

  for (const how of ["@", "a drag"] as const)
    test(`#6479: linked with ${how}, the chip opens that very task and Back returns to the draft`, async ({
      page,
    }) => {
      await openChat(page);
      await sameNames(page);
      await field(page).fill("Compare with ");
      if (how === "@") {
        await field(page).press("End");
        await page.keyboard.type("@weekly");
        await expect(options(page)).toHaveCount(2);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
      } else {
        await dropData(page, link("Weekly backup check", "agent:otto:cert-renewal"));
      }
      await expect(field(page)).toBeFocused();
      await expect(chipOpens(page)).toHaveCount(1);
      // By keyboard alone: back past Add and Remove to the chip, then Enter.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(page.getByRole("button", { name: /^Remove Weekly/ })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(chipOpens(page)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("h1.task-line")).toContainText("Weekly backup check");
      await expect(page.getByTestId("transcript")).toBeFocused();
      await expect(page.getByTestId("thread-chip")).toHaveCount(0);
      const back = page.getByTestId("way-back");
      await expect(back).toHaveText("Back to Disk almost full on the media box");
      expect(await sentTexts(page)).toEqual([]);
      await back.focus();
      await page.keyboard.press("Enter");
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toHaveValue("Compare with ");
      await expect(chipOpens(page)).toHaveCount(1);
      await expect(back).toHaveCount(0);
      await page.keyboard.press("Enter");
      expect(await sentTexts(page)).toEqual([
        `Compare with\n\n${link("Weekly backup check", "agent:otto:cert-renewal")}`,
      ]);
    });

  test("#6479: a name no other task has stays as it was, and its chip opens it too", async ({
    page,
  }) => {
    await openChat(page);
    await field(page).click();
    await mention(page, "weekly", "Weekly backup check");
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
    await expect(page.locator(".attachments-reach")).toHaveCount(0);
    await chipOpens(page).click();
    await expect(page.locator("h1.task-line")).toContainText("Weekly backup check");
    await page.getByTestId("way-back").click();
    await expect(page.getByTestId("thread-chip")).toHaveText("Weekly backup check");
  });

  test("#6479: another bot's task says who can read it and until when; the bot's own says nothing", async ({
    page,
  }) => {
    await openChat(page);
    await field(page).click();
    await mention(page, "weekly", "Weekly backup check");
    const reach = page.locator(".attachments-reach");
    await expect(reach).toHaveCount(0);
    await dropData(page, link("Heat pump", "agent:clawtrate-main-bot:heat-pump"));
    await expect(reach).toHaveText(
      /^Sending this link may let Otto read .+'s chat, including later messages\. You can unlink it\.$/,
    );
    await page.getByRole("button", { name: /^Remove Heat pump/ }).click();
    await expect(reach).toHaveCount(0);
  });
});

for (const theme of THEMES)
  for (const size of [WIDE, PHONE])
    test.describe(`tasks of one name ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size), colorScheme: theme });

      test("#6479: the @ list, the chips and what they let the bot read match their records", async ({
        page,
      }) => {
        await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed&theme=${theme}`);
        await sameNames(page);
        await field(page).click();
        await page.keyboard.type("Compare with @weekly");
        await expect(options(page)).toHaveCount(2);
        await settle(page);
        await expect(page).toHaveScreenshot(`thread-same-name-list-${theme}-${size.name}.png`);
        await page.keyboard.press("Enter");
        await dropData(page, link("Weekly backup check", "agent:otto:cert-renewal"));
        await dropData(page, link("Heat pump", "agent:clawtrate-main-bot:heat-pump"));
        await expect(page.getByTestId("thread-chip")).toHaveCount(3);
        await settle(page);
        await expect(page).toHaveScreenshot(`thread-same-name-chips-${theme}-${size.name}.png`);
        await chipOpens(page).nth(1).click();
        await expect(page.getByTestId("way-back")).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`thread-same-name-look-${theme}-${size.name}.png`);
      });
    });

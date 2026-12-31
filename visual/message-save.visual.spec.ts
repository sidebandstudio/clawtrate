// Saving a bot's files from its message's menu (#4313), dark, at 1440 and at phone width: a reply
// with one file and with several, a message with only files, and the line that says how it ended.
// Each item is the engine client's fold of a bot's `send_file` message, one file in each
// (packages/engine-client/src/fold/transcript.ts); the host saves them by their ids, as the
// desktop app's does.
import { test, type Locator, type Page } from "@playwright/test";
import type { ChatFile, ClawtrateState, TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

/** An id the fixture's file read answers with a short Markdown report. */
const REPORT = "artifact_managed_media_2f6c1d0a-7b3e-4c59-8e21-5a9d0b7c3e14";
type Sent = { text?: string; name?: string; picture?: true };

/** The bot's messages of one turn at the end of the task, after a message of the person's. */
async function sent(page: Page, messages: Sent[]) {
  await onEngine(page);
  await page.evaluate(
    ({ task, messages, report }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item = (id: string, text: string): TranscriptItem => ({
          id,
          role: "assistant",
          timestamp: at,
          blocks: [{ kind: "text", text, messageId: id }],
          model: null,
          messageId: id,
        });
        const asked: TranscriptItem = {
          ...item("save-asked", "Send me the plan with its notes."),
          role: "user",
        };
        const items = messages.map(({ text = "", name, picture }, index): TranscriptItem => {
          const id = `save-${index}`;
          const about = { artifactId: index === 0 ? report : id, sentAt: at, messageId: id };
          return {
            ...item(id, text),
            runId: "save-turn",
            ...(picture
              ? {
                  pictures: [
                    {
                      ...about,
                      artifactId: "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9",
                      alt: name ?? "",
                      prompt: null,
                      mimeType: "image/png",
                      width: null,
                      height: null,
                      sizeBytes: 48_213,
                    },
                  ],
                }
              : name === undefined
                ? {}
                : {
                    files: [
                      { ...about, name, mimeType: "text/plain", sizeBytes: 1_208 } as ChatFile,
                    ],
                  }),
          };
        });
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, asked, ...items] },
          },
        };
      });
    },
    { task: TASK, messages, report: REPORT },
  );
}

const THREE: Sent[] = [{ name: "plan.zip" }, { name: "notes.zip" }, { name: "costs.zip" }];
const open = (page: Page) => openFixture(page, `${OPEN}&handed=desktop`);
/** The message with only files, and a reply by its words. */
const files = (page: Page) => page.getByTestId("files-message");
const reply = (page: Page, text: string) =>
  page.getByTestId("message").filter({ has: page.getByText(text, { exact: true }) });
const more = (message: Locator) => message.getByRole("button", { name: /^More for / });
const menu = (page: Page) => page.getByRole("menu", { name: "More" });
const row = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name},`) });
const reader = (page: Page) => page.getByTestId("artifact-reader");
const saved = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { savedFiles: Array<{ fileId?: string }> } }
    ).clawtrateFixture.savedFiles.map((file) => file.fileId),
  );

/** One finger of the browser's own on `target`, so its press ends in the click a real one makes. */
async function finger(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await settle(page);
  const box = (await target.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchEnd") =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: box.x + 40, y: box.y + box.height / 2, id: 1 }],
    });
  await send("touchStart");
  return { lift: () => send("touchEnd") };
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`saving a message's files at ${size.name}`, () => {
    test.use(contextFor(size));

    /** The menu of a reply, by the way in this size has: a mouse over it, or a finger held on it. */
    const openMenu = async (page: Page, message: Locator) => {
      if (size.phone) {
        const held = await finger(page, message.locator(".bubble").last());
        await expect(message.getByTestId("message-actions")).toHaveAttribute("data-open", "true");
        await held.lift();
      } else await message.locator(".bubble").last().hover();
      await more(message).click();
      await expect(menu(page)).toBeVisible();
      await settle(page);
    };

    test("#4313: a reply with one file has Save file in its menu", async ({ page }) => {
      await open(page);
      await sent(page, [{ text: "Here is the plan.", name: "plan.zip" }]);
      await openMenu(page, reply(page, "Here is the plan."));
      await expect(menu(page).getByRole("menuitem")).toHaveText([
        "Copy text",
        "Copy message ID",
        "Save file",
      ]);
      await expect(page).toHaveScreenshot(`message-save-one-dark-${size.name}.png`);
    });

    test("#4313: a reply saves its own file and those under it at once, and says how it ended", async ({
      page,
    }) => {
      await open(page);
      await sent(page, [{ text: "Here is the plan.", name: "plan.zip" }, ...THREE.slice(1)]);
      await openMenu(page, reply(page, "Here is the plan."));
      await expect(page).toHaveScreenshot(`message-save-several-dark-${size.name}.png`);
      await menu(page).getByRole("menuitem", { name: "Save 3 files" }).click();
      await expect(page.getByTestId("files-saved")).toHaveText("Saved 3 filesShow in Finder");
      expect(await saved(page)).toEqual([REPORT, "save-1", "save-2"]);
      await page.getByTestId("files-saved").scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`message-save-saved-dark-${size.name}.png`);
    });

    test("#4313: a message with only files has one menu, with saving them all alone in it", async ({
      page,
    }) => {
      await open(page);
      await sent(page, [...THREE, { name: "chart.png", picture: true }]);
      await expect(files(page)).toHaveCount(1);
      await expect(page.getByTestId("picture").last()).toHaveAttribute("data-state", "shown");
      await expect(files(page).getByTestId("message-actions").getByRole("button")).toHaveCount(1);
      if (size.phone) {
        const held = await finger(page, row(page, "notes.zip"));
        await expect(menu(page)).toBeVisible();
        await held.lift();
      } else {
        await row(page, "notes.zip").hover();
        await more(files(page)).click();
      }
      await expect(menu(page).getByRole("menuitem")).toHaveText(["Save 4 files"]);
      await settle(page);
      await expect(page).toHaveScreenshot(`message-save-only-files-dark-${size.name}.png`);
    });
  });
}

test.describe("saving a message's files with the keyboard", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4313: the arrow keys reach a message with only files, and Tab its menu", async ({
    page,
  }) => {
    await open(page);
    await sent(page, THREE);
    await expect(files(page)).toBeVisible();
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ArrowUp");
    await expect(files(page)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(more(files(page))).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu(page).getByRole("menuitem", { name: "Save 3 files" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("files-saved")).toHaveText("Saved 3 filesShow in Finder");
    await expect(more(files(page))).toBeFocused();
  });

  test("#4313: a reply with no file, and the person's own message, have nothing to save", async ({
    page,
  }) => {
    await open(page);
    await sent(page, [{ text: "Nothing to send yet." }]);
    for (const words of ["Nothing to send yet.", "Send me the plan with its notes."]) {
      await reply(page, words).locator(".bubble").last().hover();
      await more(reply(page, words)).click();
      await expect(menu(page).getByRole("menuitem")).toHaveText(["Copy text", "Copy message ID"]);
      await page.keyboard.press("Escape");
    }
    await expect(files(page)).toHaveCount(0);
  });

  test("#4313: a right click on a file opens no menu of its message", async ({ page }) => {
    await open(page);
    await sent(page, THREE);
    await row(page, "plan.zip").click({ button: "right" });
    await settle(page);
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
});

test.describe("saving a message's files by touch", () => {
  test.use(contextFor(SIZES.find((size) => size.phone)!));

  test("#4313: the press held on a file opens the menu and not the file; the next tap opens the file", async ({
    page,
  }) => {
    await open(page);
    await sent(page, THREE);
    const held = await finger(page, row(page, "plan.zip"));
    await expect(menu(page)).toBeVisible();
    // Neither the finger down nor lifted selects the file's words or leaves the browser's own
    // highlight on it, which is drawn over the menu.
    const marked = () =>
      row(page, "plan.zip").evaluate((file) => ({
        selected: getSelection()?.toString() ?? "",
        highlight: getComputedStyle(file).getPropertyValue("-webkit-tap-highlight-color"),
      }));
    expect(await marked()).toEqual({ selected: "", highlight: "rgba(0, 0, 0, 0)" });
    await held.lift();
    await settle(page);
    expect(await marked()).toEqual({ selected: "", highlight: "rgba(0, 0, 0, 0)" });
    await expect(menu(page)).toBeVisible();
    await expect(reader(page)).toHaveCount(0);
    await menu(page).getByRole("menuitem", { name: "Save 3 files" }).tap();
    await expect(page.getByTestId("files-saved")).toHaveText("Saved 3 filesShow in Finder");
    expect(await saved(page)).toEqual([REPORT, "save-1", "save-2"]);
    await expect(reader(page)).toHaveCount(0);
    await row(page, "plan.zip").tap();
    await expect(reader(page)).toBeVisible();
  });

  test("#4313: a finger held on a picture alone opens its message's menu, and one menu only", async ({
    page,
  }) => {
    await open(page);
    await sent(page, [{ name: "chart.png", picture: true }]);
    const picture = page.getByTestId("picture").last();
    await expect(picture).toHaveAttribute("data-state", "shown");
    const held = await finger(page, picture);
    await expect(menu(page).getByRole("menuitem")).toHaveText(["Save file"]);
    await held.lift();
    await settle(page);
    await expect(page.getByRole("menu")).toHaveCount(1);
    await expect(page.getByTestId("picture-viewer")).toHaveCount(0);
  });
});

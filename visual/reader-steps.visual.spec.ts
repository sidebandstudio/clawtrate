// Previous and Next in the reader of a file a bot handed over (F-633): they move
// through the files handed over in the task's conversation, in the order it shows
// them, and the head says where you are ("File 5 of 8"); files that can't be opened are passed by. Pictures of the head in the
// middle of the list, at the first file and at the last, dark at 1440 and phone
// width, and the middle in light; then the behaviour on the same scene
// (apps/desktop/src/fixture/bot-files.ts, all of it made up).
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressFileRow,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const TASK = "agent:otto:disk-space";

const open = (page: Page, theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, theme);
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const heading = (page: Page) => reader(page).getByRole("heading", { level: 3 });
const steps = (page: Page) => reader(page).getByTestId("reader-steps");
const place = (page: Page) => steps(page).locator(".reader-place");
const previous = (page: Page) => reader(page).getByRole("button", { name: "Previous file" });
const next = (page: Page) => reader(page).getByRole("button", { name: "Next file" });

/** Open `name` in the pane and wait for it to settle. */
async function show(page: Page, name: string) {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(heading(page)).toHaveText(name);
  await expect(reader(page)).not.toHaveAttribute("data-state", "loading");
}

/** Nothing hovered or focused, the body drawn. */
async function rest(page: Page) {
  if ((await reader(page).getAttribute("data-body")) === "pdf")
    await expect(reader(page).locator(".pdf-page[data-drawn]")).toHaveCount(2, {
      timeout: 20_000,
    });
  if ((await reader(page).getAttribute("data-body")) === "markdown")
    await expect(reader(page).locator(".reader-preview")).toBeVisible();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

type Item = { id: string; files?: Array<{ name: string }> };
type Fixture = {
  clawtrateFixture: {
    invoke(command: { type: string; artifactId?: string }): Promise<unknown>;
    setState(change: (state: { transcripts: Record<string, { items: Item[] }> }) => unknown): void;
  };
};

const reportGone = (page: Page, delay = false) =>
  page.evaluateHandle((wait) => {
    const bridge = (window as unknown as Fixture).clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    const report = "artifact_managed_media_2f6c1d0a-7b3e-4c59-8e21-5a9d0b7c3e14";
    const { promise, resolve } = Promise.withResolvers<void>();
    if (!wait) resolve();
    bridge.invoke = (command) =>
      command.type === "readChatFile" && command.artifactId === report
        ? promise.then(() => ({ status: "failed", message: "This file is gone.", gone: true }))
        : invoke(command);
    return resolve;
  }, delay);

/** Change the open task's history as a new message or a reread would. */
const history = (page: Page, change: string, ...names: string[]) =>
  page.evaluate(
    ([task, kind, files]) => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task!]!;
        const items =
          kind === "arrive"
            ? [
                ...transcript.items,
                {
                  id: "reader-steps-new",
                  role: "assistant",
                  timestamp: Date.now(),
                  blocks: [{ type: "text", text: "One more." }],
                  model: null,
                  files: [
                    {
                      artifactId: "artifact_managed_media_reader-steps-new",
                      name: "space-after.txt",
                      mimeType: "text/plain",
                      sizeBytes: 12,
                    },
                  ],
                },
              ]
            : kind === "leave"
              ? transcript.items.map((item) => ({
                  ...item,
                  ...(item.files
                    ? { files: item.files.filter((each) => !files.includes(each.name)) }
                    : {}),
                }))
              : // Keep only the named files.
                transcript.items.map((item) => ({
                  ...item,
                  ...(item.files
                    ? { files: item.files.filter((each) => files.includes(each.name)) }
                    : {}),
                }));
        return {
          ...state,
          transcripts: { ...state.transcripts, [task!]: { ...transcript, items } },
        };
      });
    },
    [TASK, change, names] as const,
  );

for (const size of [WIDE, PHONE]) {
  test.describe(`reader steps ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1501: Next and Previous follow both formats on the report card before the rota", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-document&${OTTO_DISK}&panel=closed`, "dark");
      // The rota arrived between the two formats of the report.
      await page.evaluate((task) => {
        (window as unknown as Fixture).clawtrateFixture.setState((state) => {
          const transcript = state.transcripts[task]!;
          const items = [...transcript.items];
          const word = items.findIndex((item) => item.files?.[0]?.name === "trail-report.docx");
          if (word < 0 || items[word + 1]?.files?.[0]?.name !== "crew-rota.docx")
            throw new Error("Expected the Word report followed by the rota.");
          [items[word], items[word + 1]] = [items[word + 1]!, items[word]!];
          return {
            ...state,
            transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
          };
        });
      }, TASK);
      await pressFileRow(
        page,
        page.getByRole("button", { name: "Preview trail-report.pdf from chat" }),
      );
      await next(page).click();
      await expect(heading(page)).toHaveText("trail-report.docx");
      await expect(place(page)).toHaveText("File 8 of 9");
      await expect(reader(page)).toHaveAttribute("data-state", "content");
      await rest(page);
      await expect(reader(page).locator(".files-head")).toHaveScreenshot(
        `reader-steps-formats-dark-${size.name}.png`,
      );
      await next(page).click();
      await expect(heading(page)).toHaveText("crew-rota.docx");
      await previous(page).click();
      await expect(heading(page)).toHaveText("trail-report.docx");
    });

    for (const [where, name, words] of [
      ["middle", "disk-report.md", "File 5 of 8"],
      ["first", "reviews-draft.pdf", "File 1 of 8"],
      ["last", "cleanup.log", "File 8 of 8"],
    ] as const) {
      test(`F-633: the head ${where === "middle" ? "in the middle of the list" : `at the ${where} file`} matches its baseline`, async ({
        page,
      }) => {
        await open(page);
        await show(page, name);
        await expect(place(page)).toHaveText(words);
        await rest(page);
        await expect(page).toHaveScreenshot(`reader-steps-${where}-dark-${size.name}.png`);
      });
    }
  });
}

test.describe("reader steps light", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-633: the head in the middle of the list, in light, matches its baseline", async ({
    page,
  }) => {
    await open(page, "light");
    await show(page, "disk-report.md");
    await expect(place(page)).toHaveText("File 5 of 8");
    await rest(page);
    await expect(page).toHaveScreenshot("reader-steps-middle-light-1440.png");
  });
});

test.describe("reader steps behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const focus of ["Next", "composer"]) {
    const outcome = focus === "Next" ? "focus moves to the preview" : "focus stays in the composer";
    test(`#1501: when a late reply removes the file buttons, ${outcome}`, async ({ page }) => {
      await open(page);
      const reply = await reportGone(page, true);
      await history(page, "only", "disk-report.md", "disk_sizes.py");
      await opener(page, "disk-report.md").click();
      await expect(reader(page)).toHaveAttribute("data-state", "loading");
      await next(page).click();
      const preview = reader(page).locator(".reader-body");
      await expect(preview).toBeVisible();
      await expect(next(page)).toBeFocused();
      const composer = page.getByTestId("composer-input");
      if (focus === "composer") await composer.focus();
      await reply.evaluate((release) => release());
      await expect(steps(page)).toHaveCount(0);
      await expect(focus === "Next" ? preview : composer).toBeFocused();
    });
  }

  for (const source of ["chat", "Sent in chat"]) {
    test(`#1501: the reader opened from ${source} skips a file found gone during comparison`, async ({
      page,
    }) => {
      const chat = source === "chat";
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=open&tab=files&files=loaded`);
      await reportGone(page);
      if (chat) await show(page, "disk_sizes.py");
      else
        await page
          .getByTestId("sent-in-chat")
          .locator(".file-row")
          .filter({ hasText: "disk_sizes.py" })
          .click();
      await expect(place(page)).toHaveText(chat ? "File 6 of 8" : "File 3 of 8");
      await reader(page).getByTestId("reader-compare").click();
      await reader(page).locator(".compare-choice").filter({ hasText: "disk-report.md" }).click();
      await expect(reader(page).locator(".reader-compare")).toContainText("couldn't be read");
      await expect(place(page)).toHaveText(chat ? "File 5 of 7" : "File 3 of 7");
      await (chat ? previous(page) : next(page)).click();
      await expect(heading(page)).toHaveText("route.csv");
    });
  }

  for (const name of ["disk_sizes.py", "cleanup.log"]) {
    test(`#1501: stepping to ${name} alone focuses its preview or Back and a later arrival leaves focus there`, async ({
      page,
    }) => {
      await open(page);
      await reportGone(page);
      await history(page, "only", "disk-report.md", name);
      await show(page, "disk-report.md");
      await next(page).click();
      await expect(heading(page)).toHaveText(name);
      await expect(steps(page)).toHaveCount(0);
      const target =
        name === "cleanup.log"
          ? reader(page).getByRole("button", { name: "Back to this task's files" })
          : reader(page).locator(".reader-body");
      await expect(target).toBeFocused();
      await history(page, "arrive");
      await expect(place(page)).toHaveText("File 1 of 2");
      await expect(target).toBeFocused();
    });
  }

  test("#1501: leaving a gone file announces the position shown on the new file", async ({
    page,
  }) => {
    await open(page);
    await reportGone(page);
    const announcement = page.getByTestId("work-announcer");
    await show(page, "disk-report.md");
    await expect(reader(page).getByTestId("artifact-failed")).toContainText("This file is gone.");
    await next(page).click();
    await expect(place(page)).toHaveText("File 5 of 7");
    await expect(announcement).toHaveText("disk_sizes.py, File 5 of 7");
    await show(page, "disk-report.md");
    await previous(page).click();
    await expect(place(page)).toHaveText("File 4 of 7");
    await expect(announcement).toHaveText("route.csv, File 4 of 7");
    await next(page).click();
    await expect(heading(page)).toHaveText("disk_sizes.py");
  });

  test("F-633: Next opens the file below in the conversation and the place reads File 2 of 8, passing by files that can't be opened; focus stays on Next and the new file and place are announced", async ({
    page,
  }) => {
    await open(page);
    const names = await page.locator(".transcript .bot-file-name").allTextContents();
    expect(names).toHaveLength(9);
    // The one over the size limit is passed by.
    const opens = names.filter((name) => name !== "trail-photos.zip");
    expect(opens).toHaveLength(8);
    await show(page, opens[0]!);
    await expect(place(page)).toHaveText("File 1 of 8");
    await next(page).click();
    await expect(heading(page)).toHaveText(opens[1]!);
    await expect(place(page)).toHaveText("File 2 of 8");
    await expect(next(page)).toBeFocused();
    await expect(page.getByTestId("work-announcer")).toHaveText(`${opens[1]}, File 2 of 8`);
    // On through the whole list from the keyboard, in the order the conversation shows it.
    for (let at = 2; at < opens.length; at++) {
      await page.keyboard.press("Enter");
      await expect(heading(page)).toHaveText(opens[at]!);
      await expect(place(page)).toHaveText(`File ${at + 1} of 8`);
      await expect(next(page)).toBeFocused();
      // Save and Copy are the open file's.
      if (opens[at] === "disk_sizes.py")
        await expect(
          reader(page).getByRole("button", { name: "Copy the text of disk_sizes.py" }),
        ).toBeVisible();
    }
    // And back up with Previous.
    await previous(page).click();
    await expect(heading(page)).toHaveText(opens[6]!);
    await expect(previous(page)).toBeFocused();
    await expect(page.getByTestId("work-announcer")).toHaveText(`${opens[6]}, File 7 of 8`);
  });

  test("F-633: Previous at the first file and Next at the last are off; pressed, they keep the file and focus", async ({
    page,
  }) => {
    await open(page);
    await show(page, "reviews-draft.pdf");
    await expect(previous(page)).toHaveAttribute("aria-disabled", "true");
    await expect(next(page)).not.toHaveAttribute("aria-disabled", /.*/);
    // Off, it stays in the page and takes focus; pressed, it does nothing.
    await previous(page).focus();
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText("reviews-draft.pdf");
    await expect(previous(page)).toBeFocused();
    await expect(place(page)).toHaveText("File 1 of 8");

    await show(page, "cleanup.log");
    await expect(next(page)).toHaveAttribute("aria-disabled", "true");
    await expect(previous(page)).not.toHaveAttribute("aria-disabled", /.*/);
    // Off, it stays in the page and takes focus; pressed, it does nothing.
    await next(page).focus();
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText("cleanup.log");
    await expect(next(page)).toBeFocused();
    await expect(place(page)).toHaveText("File 8 of 8");
  });

  test("F-633: a file arriving while the reader is open changes the place and not the open file", async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk-report.md");
    await expect(place(page)).toHaveText("File 5 of 8");
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await history(page, "arrive");
    await expect(place(page)).toHaveText("File 5 of 9");
    await expect(heading(page)).toHaveText("disk-report.md");
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await expect(reader(page).locator(".reader-preview")).toBeVisible();
  });

  test("F-633: the open file leaving the list removes the controls and keeps it open; a list of one shows none", async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk-report.md");
    await expect(steps(page)).toBeVisible();
    await history(page, "leave", "disk-report.md");
    await expect(steps(page)).toHaveCount(0);
    await expect(heading(page)).toHaveText("disk-report.md");
    await expect(reader(page).locator(".reader-preview")).toBeVisible();
    // Only one file left in the task: opened, it shows no controls.
    await history(page, "only", "disk_sizes.py");
    await show(page, "disk_sizes.py");
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    await expect(steps(page)).toHaveCount(0);
  });

  test("F-633: the whole window stays the whole window through a move, by the pill's menu or the keys; Escape and Back work as before", async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk-report.md");
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    const pill = page.getByTestId("reading-pill");
    await expect(pill).toHaveAttribute("title", "disk-report.md");
    // In the reading view the steps are in the title pill's menu, with their keys.
    await pill.click();
    await page.getByRole("menuitem", { name: /^Next file/ }).click();
    await expect(pill).toHaveAttribute("title", "disk_sizes.py");
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    await expect(reader(page).locator(".reader-body")).toBeFocused();
    await page.keyboard.press("Alt+ControlOrMeta+ArrowLeft");
    await expect(pill).toHaveAttribute("title", "disk-report.md");
    await page.keyboard.press("Alt+ControlOrMeta+ArrowRight");
    await expect(pill).toHaveAttribute("title", "disk_sizes.py");
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    // Escape gives the window back; the next Escape goes Back to the task's files.
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
    await expect(heading(page)).toHaveText("disk_sizes.py");
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(page.getByTestId("files-fresh")).toBeVisible();
  });

  test("F-633: after a move, Show in chat brings the open file's own row into view", async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk-report.md");
    await next(page).click();
    await expect(heading(page)).toHaveText("disk_sizes.py");
    await reader(page).getByRole("button", { name: "Show in chat" }).click();
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk_sizes.py", { exact: true }) });
    await expect(row).toHaveAttribute("data-flash", "true");
    await expect(row.locator(".bot-file-open")).toBeFocused();
  });

  test("F-633: Previous and Next work in a reader restored with its task, and the file moved to is the one kept open", async ({
    page,
  }) => {
    const away = async () => {
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Weekly backup check/ })
        .click();
      await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Disk almost full/ })
        .click();
      await expect(page.locator(".title-pill")).toContainText("Disk almost full");
    };
    await open(page);
    await show(page, "disk-report.md");
    await away();
    // Restored with the task, with no request in the pane: Next still moves.
    await expect(heading(page)).toHaveText("disk-report.md");
    await expect(place(page)).toHaveText("File 5 of 8");
    await next(page).click();
    await expect(heading(page)).toHaveText("disk_sizes.py");
    await expect(place(page)).toHaveText("File 6 of 8");
    await previous(page).click();
    await expect(heading(page)).toHaveText("disk-report.md");
    await next(page).click();
    await expect(heading(page)).toHaveText("disk_sizes.py");
    // Away and back again: the file moved to is the one that reopens.
    await away();
    await expect(heading(page)).toHaveText("disk_sizes.py");
    await expect(place(page)).toHaveText("File 6 of 8");
  });
});

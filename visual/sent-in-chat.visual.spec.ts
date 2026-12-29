// "Sent in chat" (F-635), the Files tab's first group: what the bot handed over
// in this task, newest first, each opening in the reader. Pictures dark at 1440
// and phone width, and one light: the group above the tab's others; its rows
// with a picture, a document and files that can't be opened; the reader opened
// from it. Then its behaviour. The scenes use apps/desktop/src/fixture/bot-kinds.ts,
// bot-files.ts and bot-compare.ts, all made up. A file not handed over is only a gateway's,
// so the rows that show one open on one (`gateway=on`).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { framesAtOnce, timesSaid, watchLiveRegions } from "./live-regions.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const TASK = "agent:otto:disk-space";

const open = (page: Page, theme: "dark" | "light" = "dark", gateway = false) =>
  openFixture(
    page,
    `${gateway ? "gateway=on&" : ""}scene=artifact-kinds&${OTTO_DISK}&panel=open&tab=files&files=loaded`,
    theme,
  );
const group = (page: Page) => page.getByTestId("sent-in-chat");
// By its whole name: plan.json is listed after draft-plan.json, a later message of the same turn.
const row = (page: Page, name: string) =>
  group(page)
    .locator(".file-row")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
const reader = (page: Page) => page.getByTestId("artifact-reader");

/** Nothing hovered or focused, the pane drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

type Fixture = {
  clawtrateFixture: {
    invoke(command: { type: string; key?: string }): Promise<unknown>;
    getState(): { connection: { gatewayId: string | null } };
    setState(change: (state: Record<string, unknown>) => Record<string, unknown>): void;
  };
};

/** The conversation gets an older part not loaded, and the gateway lists one file from it. */
async function listOld(page: Page) {
  await page.evaluate((task) => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      const answer = await original(command);
      if (command.type !== "listHandedFiles") return answer;
      const list = answer as { files: unknown[]; total: number };
      const old = {
        artifactId: "artifact_managed_media_old-survey",
        name: "old-survey.md",
        mimeType: "text/markdown",
        sizeBytes: 900,
        seq: 1,
      };
      return { files: [...list.files, old], total: list.total + 1 };
    };
    fixture.setState((state) => {
      const transcripts = state.transcripts as Record<string, Record<string, unknown>>;
      return {
        ...state,
        transcripts: { ...transcripts, [task]: { ...transcripts[task], hasMore: true } },
      };
    });
  }, TASK);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`sent in chat ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-635: the Files tab with Sent in chat above its other groups matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await expect(group(page)).toBeVisible();
      // Sent today, so the group is Today.
      await expect(page.locator("#work-tabpanel-files h3").first()).toHaveText("Today");
      await rest(page);
      await expect(page).toHaveScreenshot(`sent-in-chat-dark-${size.name}.png`);
    });

    test("#1540: sent files stay searchable when the other task files fail to load", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=artifact-kinds&${OTTO_DISK}&panel=open&tab=files&files=error`,
        "dark",
      );
      const failed = page.getByTestId("files-failed");
      await expect(failed).toBeVisible();
      const search = page.getByRole("searchbox", { name: "Search file names and folders" });
      await expect(search).toBeVisible();
      await search.fill("loop-map");
      await expect(group(page).locator(".file-name")).toHaveText(["loop-map.svg"]);
      await rest(page);
      const library = page.getByRole("tabpanel", { name: "Library" });
      await expect(library).toHaveScreenshot(`sent-in-chat-search-dark-${size.name}.png`);
      await search.fill("no such file");
      await expect(group(page)).toHaveCount(0);
      await page.evaluate(() => {
        (globalThis as { fileListsHeld?: boolean }).fileListsHeld = true;
      });
      await failed.getByRole("button", { name: "Try again" }).click();
      const loading = library.getByLabel("Loading files");
      await expect(loading).toBeVisible();
      await expect(search).toHaveValue("no such file");
      await search.fill("loop-map");
      await expect(row(page, "loop-map.svg")).toBeVisible();
      await page.evaluate(() => {
        (globalThis as { fileListsHeld?: boolean }).fileListsHeld = false;
      });
      await expect(loading).toHaveCount(0);
      await expect(failed).toHaveCount(0);
      await expect(search).toBeFocused();
      await expect(search).toHaveValue("loop-map");
      await search.clear();
      await expect(row(page, "plan.json")).toBeVisible();
    });

    test("F-635: the group's rows with a picture, a document and files that can't be opened match their baseline", async ({
      page,
    }) => {
      await open(page, "dark", true);
      const picture = row(page, "loop-map.svg");
      await picture.evaluate((file) => file.scrollIntoView({ block: "start" }));
      await expect(row(page, "gps-track.bin")).toContainText(
        "The gateway didn't hand this file over, so it can't be saved.",
      );
      await rest(page);
      await expect(picture.locator(".file-name")).toBeInViewport({ ratio: 1 });
      await expect(row(page, "gps-track.bin")).toBeInViewport({ ratio: 1 });
      await expect(page).toHaveScreenshot(`sent-in-chat-rows-dark-${size.name}.png`);
    });

    test("F-635: the reader opened from the group matches its baseline", async ({ page }) => {
      await open(page);
      await row(page, "plan.json").click();
      await expect(reader(page)).toHaveAttribute("data-body", "json");
      await rest(page);
      await expect(page).toHaveScreenshot(`sent-in-chat-reader-dark-${size.name}.png`);
    });

    test("#1583: Compare offers earlier notes of the same name before their message loads", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=artifact-compare&${OTTO_DISK}&panel=open&tab=files&files=loaded`,
        "dark",
      );
      const name = "trail-notes.md";
      // The engine lists all three copies, but the conversation only holds the last two.
      const reads = await page.evaluateHandle(
        async ({ task, name }) => {
          const fixture = (window as unknown as Fixture).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          const list = await invoke({ type: "listHandedFiles", key: task });
          const asked: string[] = [];
          fixture.invoke = async (command) => {
            if (command.type === "listHandedFiles" || command.type === "readChatFile")
              asked.push(command.type);
            return command.type === "listHandedFiles" ? list : invoke(command);
          };
          fixture.setState((state) => {
            type Item = { files?: { name: string }[] };
            const transcripts = state.transcripts as Record<string, { items: Item[] }>;
            const current = transcripts[task]!;
            const first = current.items.findIndex((item) =>
              item.files?.some((file) => file.name === name),
            );
            const items = current.items.slice(first + 1);
            return {
              ...state,
              transcripts: { ...transcripts, [task]: { ...current, items, hasMore: true } },
            };
          });
          return asked;
        },
        { task: TASK, name },
      );
      await expect(page.getByRole("button", { name: /^\d+ earlier files?$/ })).toBeVisible();
      await row(page, name).click();
      const file = reader(page);
      await expect(file.locator(".reader-preview")).toBeVisible();
      // At phone width the Markdown preview's Outline leaves Compare in More.
      if (size.phone) {
        await file.getByTestId("reader-more").click();
        await page.getByRole("menuitem", { name: "Compare with…" }).click();
      } else await file.getByTestId("reader-compare").click();
      const copies = file.locator(".compare-choice").filter({ hasText: name });
      await expect(copies).toHaveCount(2);
      await rest(page);
      await expect(file).toHaveScreenshot(`sent-in-chat-compare-dark-${size.name}.png`);
      expect(await reads.jsonValue()).toEqual(["listHandedFiles", "readChatFile"]);
      await copies.last().click();
      await expect(
        file.locator('.diff-line[data-kind="del"]', { hasText: "Start before 7:00" }),
      ).toHaveCount(1);
      expect(await reads.jsonValue()).toEqual(["listHandedFiles", "readChatFile", "readChatFile"]);
    });
  });
}

test.describe("sent in chat light", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-635: the Files tab with Sent in chat, in light, matches its baseline", async ({
    page,
  }) => {
    await open(page, "light");
    await expect(group(page)).toBeVisible();
    await rest(page);
    await expect(page).toHaveScreenshot("sent-in-chat-light-1440.png");
  });
});

test.describe("sent in chat behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-635: newest first, as the conversation shows the files bottom to top", async ({
    page,
  }) => {
    await open(page);
    // The conversation's messages bottom to top, each message's files in their order.
    const messages = await page
      .locator(".transcript [data-testid='bot-files']")
      .evaluateAll((all) =>
        all.map((files) =>
          [...files.querySelectorAll(".bot-file-name")].map((name) => name.textContent ?? ""),
        ),
      );
    await expect(group(page).locator(".file-name")).toHaveText(messages.reverse().flat());
  });

  test("F-635: a row opens the reader on that file; Back returns to the list at that row; Show in chat goes to its message", async ({
    page,
  }) => {
    await open(page);
    await row(page, "loop-map.svg").click();
    await expect(reader(page).getByRole("heading", { name: "loop-map.svg" })).toBeVisible();
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(row(page, "loop-map.svg")).toBeFocused();
    await row(page, "loop-map.svg").press("Enter");
    await reader(page).getByRole("button", { name: "Show in chat" }).click();
    const inChat = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("loop-map.svg", { exact: true }) });
    await expect(inChat).toHaveAttribute("data-flash", "true");
  });

  test("F-635: Next from the group opens the row below, the next older file, and files that can't be opened are passed by", async ({
    page,
  }) => {
    await open(page);
    const names = await group(page).locator(".file-name").allTextContents();
    const opens = names.filter((name) => !["gps-track.bin", "trail-photos.zip"].includes(name));
    await row(page, opens[0]!).click();
    await expect(reader(page).getByRole("heading", { level: 3 })).toHaveText(opens[0]!);
    await expect(reader(page).locator(".reader-place")).toHaveText(`File 1 of ${opens.length}`);
    for (let at = 1; at < opens.length; at++) {
      await reader(page).getByRole("button", { name: "Next file" }).click();
      await expect(reader(page).getByRole("heading", { level: 3 })).toHaveText(opens[at]!);
      await expect(reader(page).locator(".reader-place")).toHaveText(
        `File ${at + 1} of ${opens.length}`,
      );
    }
    await expect(reader(page).getByRole("button", { name: "Next file" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  test("#1540: loading an older file's message keeps the reader steps and Back focus", async ({
    page,
  }) => {
    await open(page);
    await listOld(page);
    await page.getByRole("button", { name: /^\d+ earlier files?$/ }).click();
    const old = page
      .getByTestId("sent-earlier")
      .locator(".file-row")
      .filter({ hasText: "old-survey.md" });
    await old.click();
    const previous = reader(page).getByRole("button", { name: "Previous file" });
    await expect(previous).toBeVisible();
    await page.evaluate((task) => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => {
        const transcripts = state.transcripts as Record<string, { items: unknown[] }>;
        const current = transcripts[task]!;
        const message = {
          id: "old-message",
          role: "assistant",
          timestamp: 1,
          blocks: [],
          model: null,
          files: [
            {
              artifactId: "artifact_managed_media_old-survey",
              name: "old-survey.md",
              mimeType: "text/markdown",
              sizeBytes: 900,
              messageId: "old-message",
            },
          ],
        };
        return {
          ...state,
          transcripts: {
            ...transcripts,
            [task]: { ...current, items: [message, ...current.items], hasMore: false },
          },
        };
      });
    }, TASK);
    await settle(page);
    await expect(previous).toBeVisible();
    await previous.click();
    await reader(page).getByRole("button", { name: "Next file" }).click();
    await expect(reader(page).getByRole("heading", { name: "old-survey.md" })).toBeVisible();
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await expect(old).toBeFocused();
  });

  test("#4560: a file that isn't in the chat is said so each time it's asked for, however late the page is drawn", async ({
    page,
  }) => {
    await open(page);
    await listOld(page);
    await page.getByRole("button", { name: /^\d+ earlier files?$/ }).click();
    const old = page.getByTestId("sent-earlier").locator(".file-row");
    await old.filter({ hasText: "old-survey.md" }).click();
    await watchLiveRegions(page);
    for (const times of [1, 2]) {
      if (times === 2) await framesAtOnce(page);
      await reader(page).getByRole("button", { name: "Show in chat" }).click();
      await expect
        .poll(() =>
          timesSaid(page, "This file isn't in the chat: it is not loaded here, or not kept."),
        )
        .toBe(times);
    }
  });

  test("F-635: the conversation's part not loaded comes from the gateway's list, with no time, and is dropped on another gateway", async ({
    page,
  }) => {
    await open(page);
    await listOld(page);
    // With no time, it is folded with the files sent before today.
    await page.getByRole("button", { name: /^\d+ earlier files?$/ }).click();
    const earlier = page.getByTestId("sent-earlier");
    const old = earlier.locator(".file-row").filter({ hasText: "old-survey.md" });
    await expect(earlier.locator(".file-name").last()).toHaveText("old-survey.md");
    await expect(old.locator(".file-time")).toHaveText("");
    await expect(old).toHaveAccessibleName("old-survey.md, Markdown · 900 B");
    // It still opens.
    await old.click();
    await expect(reader(page).getByRole("heading", { name: "old-survey.md" })).toBeVisible();
    // It isn't in the conversation loaded here: Show in chat says so.
    await reader(page).getByRole("button", { name: "Show in chat" }).click();
    await expect(page.getByTestId("chat-link-announcer")).toHaveText(
      "This file isn't in the chat: it is not loaded here, or not kept.",
    );
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    // Another gateway: the list read on the first is never shown under it.
    await page.evaluate(() => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object), gatewayId: "another-gateway" },
      }));
    });
    await expect(old).toHaveCount(0);
  });
});

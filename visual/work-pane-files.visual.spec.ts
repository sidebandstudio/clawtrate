// The Work pane's files with no dead end (F-733): a file in the bot's folder that no view draws
// shows its type in words and saves with Save; the Computer tab of a bot that can use this Mac says
// why it is empty while the connection is away; the whole window reads text in a column under its title, and is not offered for
// a file with nothing to show; a folder past 12 items has a filter. Dark, at 1440 and phone width.
import { readFileSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { FILES, filesPanel, listed } from "./files-helpers.ts";
import { OPEN, onEngine, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const folderRow = (page: Page, name: string) =>
  filesPanel(page).locator(".file-row", { hasText: name }).first();

/** Rested: no pointer over anything, nothing focused. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** A folder of Otto's workspace, from the task's Files; `engine`: on the engine. */
async function inFolder(page: Page, query: string, folder: string, engine = false) {
  await openFixture(page, query, "dark");
  if (engine) await onEngine(page);
  await listed(page);
  await filesPanel(page)
    .getByRole("button", { name: "Otto's workspace, all files, by folder" })
    .click();
  await folderRow(page, folder).click();
  await expect(page.getByRole("heading", { name: folder })).toBeVisible();
}

/** The Computer tab of Otto, who can use this Mac, on the engine with the owner's access. */
async function macTab(page: Page) {
  await openFixture(page, `${OPEN}&panel=open`, "dark");
  await onEngine(page, "reconnecting");
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, canUseMac: true } : bot)),
    }));
  });
  await page.getByRole("tab", { name: "Computer" }).click();
}

/** A file Otto handed over, open in the Work pane. */
async function handed(page: Page, name: string) {
  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, "dark");
  const row = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await row.scrollIntoViewIfNeeded();
  await row.click();
}

for (const size of [WIDE, PHONE])
  test.describe(`the Work pane's files, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-733: a file in the bot's folder that no view draws shows its type in words, and Save keeps its bytes", async ({
      page,
    }) => {
      await inFolder(page, `${FILES}&files=save`, "out", true);
      await folderRow(page, "archive.bin").click();
      const reader = page.getByTestId("file-reader");
      const cannot = reader.getByTestId("reader-cannot");
      await expect(cannot).toContainText("TypeBIN file");
      await expect(cannot).toContainText("Folderout");
      await expect(cannot).not.toContainText("application/octet-stream");
      await expect(cannot).toContainText("There's no preview for this kind of file.");
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-save-dark-${size.name}.png`);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        cannot.getByRole("button", { name: "Save", exact: true }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("archive.bin");
      expect([...readFileSync((await download.path())!)]).toEqual([
        0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0xfe, 0xff, 0x00, 0x2a,
      ]);
      await expect(reader.getByRole("button", { name: "Save archive.bin" })).toBeVisible();
    });

    test("F-320: an unreadable file in the bot's folder uses plain words with no bot id, raw code or Try again", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=save`, "dark");
      await onEngine(page);
      await listed(page);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Invoking };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "readWorkspaceFile")
            return {
              status: "failed",
              message: "The bot isn't allowed to read this file.",
              retryable: false,
            };
          const answer = (await invoke(command)) as {
            path?: string;
            entries?: Array<Record<string, unknown>>;
            totalEntries?: number;
            nextOffset?: number;
          };
          if (command.type === "listWorkspace" && answer.path === "out" && answer.entries) {
            const locked = {
              path: "out/locked.txt",
              name: "locked.txt",
              kind: "file",
              size: 14,
              updatedAt: Date.now() - 60_000,
            };
            return {
              ...answer,
              entries: [locked, ...answer.entries],
              totalEntries: (answer.totalEntries ?? answer.entries.length) + 1,
              nextOffset: (answer.nextOffset ?? answer.entries.length) + 1,
            };
          }
          return answer;
        };
      });
      await filesPanel(page)
        .getByRole("button", { name: "Otto's workspace, all files, by folder" })
        .click();
      await folderRow(page, "out").click();
      await folderRow(page, "locked.txt").click();
      const failed = page.getByTestId("file-reader").getByTestId("reader-failed");
      await expect(failed).toHaveText(
        "Couldn't open locked.txt. The bot isn't allowed to read this file.",
      );
      await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-unreadable-dark-${size.name}.png`);
    });

    test("F-733: a damaged picture in the bot's folder says it couldn't be drawn, with Save", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=save`, "dark");
      await onEngine(page);
      await listed(page);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Invoking };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const answer = (await invoke(command)) as {
            path?: string;
            entries?: Array<Record<string, unknown>>;
            totalEntries?: number;
            nextOffset?: number;
            facts?: Record<string, unknown>;
          };
          if (command.type === "listWorkspace" && answer.path === "out" && answer.entries) {
            const damaged = {
              path: "out/damaged.png",
              name: "damaged.png",
              kind: "file",
              size: 10,
              updatedAt: Date.now() - 60_000,
            };
            return {
              ...answer,
              entries: [damaged, ...answer.entries],
              totalEntries: (answer.totalEntries ?? answer.entries.length) + 1,
              nextOffset: (answer.nextOffset ?? answer.entries.length) + 1,
            };
          }
          if (
            command.type === "readWorkspaceFile" &&
            (command as { path?: string }).path === "out/damaged.png"
          ) {
            const base = (await invoke({
              ...command,
              path: "out/archive.bin",
            } as never)) as Record<string, unknown>;
            const facts = base.facts as Record<string, unknown>;
            return {
              ...base,
              facts: { ...facts, name: "damaged.png", path: "out/damaged.png" },
            };
          }
          return answer;
        };
      });
      await filesPanel(page)
        .getByRole("button", { name: "Otto's workspace, all files, by folder" })
        .click();
      await folderRow(page, "out").click();
      await folderRow(page, "damaged.png").click();
      const cannot = page.getByTestId("file-reader").getByTestId("reader-cannot");
      await expect(cannot).toContainText("TypePicture");
      await expect(cannot).toContainText("This picture couldn't be drawn.");
      await expect(cannot).not.toContainText("There's no preview for this kind of file.");
      await expect(cannot.getByRole("button", { name: "Save", exact: true })).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-damaged-picture-dark-${size.name}.png`);
    });

    test("F-733: the Computer tab says it is reconnecting while the connection is away", async ({
      page,
    }) => {
      await macTab(page);
      const panel = page.locator("#work-tabpanel-computer");
      await expect(panel.getByRole("paragraph")).toHaveText(
        "Reconnecting… This Mac shows here once Clawtrate is back.",
      );
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-mac-reconnecting-dark-${size.name}.png`);
    });

    test("F-733: a folder past 12 items has a filter by name, with how many match", async ({
      page,
    }) => {
      await inFolder(page, `${FILES}&files=loaded`, "logs");
      const filter = filesPanel(page).getByRole("searchbox", {
        name: "Filter this folder by name",
      });
      await filter.fill("transcode");
      await expect(filesPanel(page).locator(".file-list .file-row")).toHaveText([
        /transcode\.log/,
        /^Show more$/,
      ]);
      await expect(filesPanel(page).getByRole("status")).toHaveText("1 of 250 loaded items");
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-folder-filter-dark-${size.name}.png`);
      await filter.press("Escape");
      await expect(filter).toHaveValue("");
    });

    test("F-733: a file with nothing to show is not offered the whole window", async ({ page }) => {
      await handed(page, "voice-note.wav");
      const reader = page.getByTestId("artifact-reader");
      await expect(reader.getByTestId("artifact-cannot")).toBeVisible();
      await expect(reader.getByRole("button", { name: "Save", exact: true })).toBeVisible();
      await expect(reader.getByTestId("artifact-wide")).toHaveCount(0);
    });

    test("F-733: a Markdown file reads in a column centred under its title, as wide as the composer", async ({
      page,
    }) => {
      await handed(page, "disk-report.md");
      const reader = page.getByTestId("artifact-reader");
      await expect(reader.locator(".reader-preview")).toBeVisible();
      await reader.getByTestId("artifact-wide").click();
      await expect(page.getByTestId("reading-bar")).toBeVisible();
      // Where the window is wider than the column; a phone's page keeps its own 32 px sides.
      if (size === WIDE) {
        const body = (await reader.locator(".reader-body").boundingBox())!;
        const composer = (await page.locator(".reading-composer").boundingBox())!;
        expect(body.x).toBe(composer.x);
        expect(body.width).toBe(composer.width);
        // Its views start the column with it.
        expect((await reader.locator(".reader-views").boundingBox())!.x).toBe(body.x);
      }
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-whole-markdown-dark-${size.name}.png`);
    });
  });

/** The fixture, with the host's answers to wrap. */
type Invoking = Fixture & { invoke(command: { type: string }): Promise<unknown> };

test.describe("the Work pane's files as they change", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-733: a filter that matches nothing stays while the folder shrinks to 12 items, and clears", async ({
    page,
  }) => {
    await inFolder(page, `${FILES}&files=loaded`, "logs");
    const filter = filesPanel(page).getByRole("searchbox", { name: "Filter this folder by name" });
    await filter.fill("nothing-like-this");
    await expect(filesPanel(page).locator(".file-list .file-row")).toHaveText([/^Show more$/]);
    // The folder is down to 12 files when it is next read.
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Invoking };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const answer = (await invoke(command)) as { entries?: unknown[]; totalEntries?: number };
        if (command.type !== "listWorkspace" || !answer.entries) return answer;
        const entries = answer.entries.slice(0, 12);
        return { ...answer, entries, totalEntries: 12, nextOffset: 12 };
      };
    });
    await filesPanel(page).getByRole("button", { name: "Refresh the file list" }).click();
    await expect(filesPanel(page).getByRole("status")).toHaveText("0 of 12 items");
    await filter.press("Escape");
    await expect(filesPanel(page).locator(".file-list .file-row")).toHaveCount(12);
    await expect(filter).toHaveCount(0);
  });

  test("F-733: Save gives the bytes of the file as the task's list last saw it, once it changed", async ({
    page,
  }) => {
    await openFixture(page, `${FILES}&files=loaded`, "dark");
    // receipts.pdf as the engine answers it, with its bytes; `newer` once a tool changed it.
    await page.evaluate(() => {
      const host = window as unknown as { clawtrateFixture: Invoking; newer?: boolean };
      const fixture = host.clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      const LATER = 60_000;
      fixture.invoke = async (command) => {
        const answer = (await invoke(command)) as Record<string, unknown>;
        if (command.type === "listTaskFiles" && host.newer)
          return {
            ...answer,
            files: (answer.files as Array<{ path: string; updatedAt: number }>).map((file) =>
              file.path === "notes/receipts.pdf"
                ? { ...file, updatedAt: file.updatedAt + LATER }
                : file,
            ),
          };
        if (command.type !== "readTaskFile" || answer.status !== "cannot-show") return answer;
        const facts = answer.facts as { path: string; updatedAt: number };
        if (facts.path !== "notes/receipts.pdf") return answer;
        const [size, data] = host.newer ? [4, "AgICAg=="] : [3, "AQEB"];
        return {
          ...answer,
          facts: { ...facts, size, updatedAt: facts.updatedAt + (host.newer ? LATER : 0) },
          file: { bytes: size, transfer: { id: null, chunks: 1, data } },
        };
      };
    });
    await listed(page);
    await filesPanel(page).locator(".file-row", { hasText: "receipts.pdf" }).first().click();
    const reader = page.getByTestId("file-reader");
    await expect(reader.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(reader.locator(".reader-meta")).toContainText("3 B");
    // A tool changed it, and the engine's list moved.
    await page.evaluate(() => {
      const host = window as unknown as { clawtrateFixture: Invoking; newer?: boolean };
      host.newer = true;
      host.clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((task) =>
            task.key === "agent:otto:disk-space"
              ? { ...task, filesRev: (task.filesRev ?? 0) + 1 }
              : task,
          ),
        },
      }));
    });
    // Read again for its newer time in the list.
    await expect(reader.locator(".reader-meta")).toContainText("4 B");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      reader.getByRole("button", { name: "Save", exact: true }).click(),
    ]);
    expect([...readFileSync((await download.path())!)]).toEqual([2, 2, 2, 2]);
  });
});

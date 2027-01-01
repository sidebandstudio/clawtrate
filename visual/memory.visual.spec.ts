import { test, type Page } from "@playwright/test";
// A bot's memory on the engine: About you, what the bot remembers and each conversation's notes,
// each item with who saved it and when, edited, forgotten and added from the page, the bot's
// "Uses your profile" switch, and Forget on a "Remembered" row in the chat. The fixture's memory
// is made up (apps/desktop/src/fixture/memory.ts).
import type { ClawtrateState, MemoryItems, Transcript } from "../packages/core/src/index.ts";
import type { Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, TASK, type Fixture } from "./link-chips-helpers.ts";

const PROFILE_ITEM = "Accepted a summer internship in Lisbon, starting in June.";
const BOT_ITEM = "Keep the media box disk under 80% full.";
const OLD_ITEM = "Run the checks before opening a pull request.";

async function openSettings(page: Page, access: "read" | "admin", usesProfile = true) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=${access}`);
  await onEngine(page);
  // Otto's record keeps the switch; a `setBotUsesProfile` the fixture takes is its record's.
  await page.evaluate((usesProfile) => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture })
      .clawtrateFixture as Fixture & {
      invoke(command: { type: string; on?: boolean }): Promise<unknown>;
    };
    const record = (on: boolean) =>
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, usesProfile: on } : bot)),
      }));
    record(usesProfile);
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type !== "setBotUsesProfile") return invoke(command);
      record(command.on!);
    };
  }, usesProfile);
}

async function openMemory(page: Page, access: "read" | "admin" = "admin", usesProfile = true) {
  await openSettings(page, access, usesProfile);
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const memory = page.getByTestId("memory-page");
  await expect(memory.getByText(OLD_ITEM)).toBeVisible();
  return memory;
}

const group = (page: Page, name: string) =>
  page
    .getByTestId("memory-page")
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name, exact: true }),
    });

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    test("#7154: a memory saved before a team joins no longer names the reader", async ({
      page,
    }) => {
      const memory = await openMemory(page);
      await expect(memory.getByText("You · Fri")).toBeVisible();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({ ...state, hasTeam: true }));
      });
      await expect(memory.getByText("A person · Fri")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-team-${size.name}.png`);
    });

    test("F-211: a bot's memory is About you, what it remembers and each conversation's notes, each with who saved it and when", async ({
      page,
    }) => {
      const memory = await openMemory(page);
      const headings = memory.getByRole("heading", { level: 4 });
      await expect(headings).toHaveText([
        "About you",
        "Otto remembers",
        "This conversation",
        "Notes",
      ]);
      await expect(memory.getByText("Shared with every bot that uses your profile.")).toBeVisible();
      const about = group(page, "About you")
        .getByRole("listitem")
        .filter({ hasText: PROFILE_ITEM });
      await expect(about.locator("small")).toHaveText("Pip in Plan the week · 3:10 PM");
      const own = group(page, "Otto remembers").getByRole("listitem");
      await expect(own.filter({ hasText: OLD_ITEM }).locator("small")).toHaveText(/^Earlier · /);
      await expect(own.filter({ hasText: BOT_ITEM }).locator("small")).toHaveText(
        "Otto in Disk almost full on the media box · 5:36 PM",
      );
      const notes = group(page, "This conversation");
      await expect(notes.getByRole("heading", { level: 5 })).toHaveText([
        "Disk almost full on the media box",
        "Weekly backup check",
      ]);
      await expect(memory.getByText(/\.md\b/)).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-items-${size.name}.png`);
    });

    test("#8113: review groups notes by file, selects only new notes and keeps actions in reach", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      await page.evaluate(() => {
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & {
          invoke(command: { type: string }): Promise<unknown>;
        };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const reply = await invoke(command);
          return command.type === "listMemoryItems"
            ? { ...(reply as object), importNotes: true }
            : reply;
        };
      });
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const memory = page.getByTestId("memory-page");
      const open = memory.getByRole("button", { name: "Add from files" });
      await expect(open).toBeVisible();
      const picker = page.waitForEvent("filechooser");
      await open.click();
      await (
        await picker
      ).setFiles([
        {
          name: "weekly.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(`- ${OLD_ITEM}\n- Keep Friday free.\n- Leave early.`),
        },
        {
          name: "plans.txt",
          mimeType: "text/plain",
          buffer: Buffer.from(
            "Leave early.\nMeet by the station.\nTake the morning train so there is enough time to walk from the station to the museum before lunch.",
          ),
        },
      ]);
      const friday = memory.getByRole("checkbox", { name: /Keep Friday free/ });
      await expect(memory.getByRole("button", { name: "Save selected" })).toBeDisabled();
      await expect(memory.getByRole("heading", { name: "weekly.md" })).toBeVisible();
      await expect(memory.getByRole("heading", { name: "plans.txt" })).toBeVisible();
      await memory.getByRole("button", { name: "Select all" }).press("Enter");
      await expect(memory.getByRole("checkbox", { checked: true })).toHaveCount(4);
      await expect(memory.getByText("4 selected")).toBeVisible();
      await memory.getByRole("button", { name: "Clear selection" }).press("Enter");
      await expect(memory.getByRole("checkbox", { checked: true })).toHaveCount(0);
      const arrow = memory.getByRole("button", { name: /Show full note/ }).last();
      await arrow.press("Enter");
      await expect(memory.getByRole("button", { name: /Collapse note/ })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await memory.getByRole("button", { name: /Collapse note/ }).press("Enter");
      await friday.press("Space");
      await expect(friday).toBeChecked();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-import-${size.name}.png`);
      await memory.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
      await expect(open).toBeFocused();

      const again = page.waitForEvent("filechooser");
      await open.click();
      await (
        await again
      ).setFiles({
        name: "long.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(Array.from({ length: 40 }, (_, i) => "Stop " + (i + 1)).join("\n")),
      });
      const save = memory.getByRole("button", { name: "Save selected" });
      await memory.getByRole("button", { name: "Select all" }).click();
      await expect(memory.getByText("40 selected")).toBeInViewport();
      await expect(save).toBeInViewport();
      const top = await save.evaluate((el) => el.getBoundingClientRect().top);
      await memory.getByRole("checkbox", { name: /^Stop 40\b/ }).focus();
      await expect(memory.getByRole("checkbox", { name: /^Stop 1\b/ })).not.toBeInViewport();
      await expect(memory.getByText("40 selected")).toBeInViewport();
      expect(await save.evaluate((el) => el.getBoundingClientRect().top)).toBe(top);
    });

    test("#5249: last are the notes the bot wrote for itself, newest first, and one opens to be read", async ({
      page,
    }) => {
      const memory = await openMemory(page);
      const notes = group(page, "Notes");
      await expect(notes.getByText("Files Otto wrote for itself.")).toBeVisible();
      await expect(notes.getByRole("button")).toHaveText([
        "meeting-notes5:40 PM",
        "Caf\u00e9 & market daysFri",
      ]);
      const row = notes.getByRole("button", { name: "Caf\u00e9 & market days" });
      await row.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-notes-${size.name}.png`);

      await row.click();
      // The reader the bot's other files open in, with nothing that changes the note.
      const note = page.getByTestId("note-page").getByTestId("file-reader");
      await expect(
        note.getByRole("heading", { name: "Caf\u00e9 & market days", exact: true }),
      ).toBeFocused();
      await expect(note.getByRole("listitem")).toHaveText([
        "Bread before nine",
        "Coffee at the corner, cash only",
      ]);
      await expect(note.getByRole("tab")).toHaveText(["Preview", "Source"]);
      await expect(note.getByRole("textbox")).toHaveCount(0);
      await expect(memory).toBeHidden();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-note-${size.name}.png`);
      await note.getByRole("button", { name: "Back to memory" }).click();
      await expect(row).toBeFocused();
      // Its key goes back to memory too, not to the chat before.
      await row.press("Enter");
      await expect(note).toBeVisible();
      await page.keyboard.press("ControlOrMeta+BracketLeft");
      await expect(note).toHaveCount(0);
      await expect(row).toBeFocused();
    });

    test("#6692: what came from OpenClaw says so and when it was brought over, or that it changed since, and names no writer", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      await page.evaluate((old) => {
        type Item = { text: string; source: { by: string } };
        type Listed = { items: Item[]; unread: unknown[] };
        type Notes = { files: Array<{ path: string; modifiedAt: number }> };
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & { invoke(command: { type: string }): Promise<unknown> };
        const invoke = fixture.invoke.bind(fixture);
        const from = { broughtFrom: "openclaw" };
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type === "listMemoryItems") {
            const { items, unread } = answer as Listed;
            // As just after it was brought over: no bot has saved anything here yet.
            const there = items.filter(({ source }) => source.by !== "bot");
            return {
              items: there.map((item) => (item.text === old ? { ...item, ...from } : item)),
              unread,
            };
          }
          if (command.type !== "listMemory") return answer;
          const { files, ...rest } = answer as Notes;
          // One is as it came, and one was written in since.
          return {
            ...rest,
            files: files.map((file) => ({
              ...file,
              ...from,
              ...(file.path.includes("market") && { broughtAt: file.modifiedAt }),
            })),
          };
        };
      }, OLD_ITEM);
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      await expect(group(page, "About you").locator("small")).toHaveText(["You · Fri"]);
      await expect(group(page, "Otto remembers").locator("small")).toHaveText([
        "From OpenClaw · Brought over Nov 4",
      ]);
      const notes = group(page, "Notes");
      await expect(notes.getByText("Files in Otto's memory.")).toBeVisible();
      await expect(notes.locator("small")).toHaveText([
        "From OpenClaw · Changed 5:40 PM",
        "From OpenClaw · Brought over Fri",
      ]);
      await notes.getByRole("button").last().scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-brought-over-${size.name}.png`);
    });

    test("#5249: a note that can't be read says why and is read again, and a bot with none has no Notes", async ({
      page,
    }) => {
      await openMemory(page);
      await page.evaluate(() => {
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & { invoke(command: { type: string }): Promise<unknown> };
        const invoke = fixture.invoke.bind(fixture);
        let refused = false;
        fixture.invoke = async (command) => {
          if (command.type === "listMemory")
            return { files: [], notesError: null, truncated: false };
          if (command.type !== "readWorkspaceFile" || refused) return invoke(command);
          refused = true;
          return { status: "failed", message: "The machine did not answer in time." };
        };
      });
      await group(page, "Notes").getByRole("button", { name: "market days" }).click();
      const note = page.getByTestId("note-page");
      await expect(note.getByText("The machine did not answer in time.")).toBeVisible();
      await note.getByRole("button", { name: "Try again" }).click();
      await expect(note.getByText("Bread before nine")).toBeVisible();

      // Read again after it: with every note gone meanwhile, the page's heading has the focus.
      await note.getByRole("button", { name: "Back to memory" }).click();
      const memory = page.getByTestId("memory-page");
      await expect(memory.getByText(OLD_ITEM)).toBeVisible();
      await expect(group(page, "Notes")).toHaveCount(0);
      await expect(memory.getByRole("heading", { level: 3 })).toBeFocused();
    });

    test("F-211: a file the engine couldn't read says so in its own group, and the others stay usable", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      // The engine lists Otto's MEMORY.md as unread, too large, and the other files' items.
      await page.evaluate(() => {
        type Listed = { items: Array<{ file: string }>; unread: unknown[] };
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & {
          invoke(command: { type: string }): Promise<unknown>;
        };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type !== "listMemoryItems") return answer;
          const { items } = answer as Listed;
          return {
            items: items.filter((item) => item.file !== "MEMORY.md"),
            unread: [{ scope: "bot", file: "MEMORY.md", reason: "The file is too large." }],
          };
        };
      });
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const memory = page.getByTestId("memory-page");
      const remembers = group(page, "Otto remembers");
      await expect(remembers.getByRole("alert")).toHaveText(
        "Couldn't read this. The file is too large. Try again",
      );
      await expect(remembers.getByText("Nothing saved yet.")).toHaveCount(0);
      await expect(memory.getByRole("alert")).toHaveCount(1);
      await expect(group(page, "About you").getByText(PROFILE_ITEM)).toBeVisible();
      await expect(group(page, "This conversation").getByRole("listitem")).toHaveCount(2);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-unread-${size.name}.png`);
    });

    test("#5363: a memory too long for the bot says so at the top, and shows from which memory it reads", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      // Otto's own memory is past the limit: its oldest item is left out.
      await page.evaluate((oldest) => {
        type Listed = { items: Array<{ scope: string; text: string }>; unread: unknown[] };
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & {
          invoke(command: { type: string }): Promise<unknown>;
        };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type !== "listMemoryItems") return answer;
          const { items, unread } = answer as Listed;
          const cut = (item: Listed["items"][number]) => item.text === oldest;
          return {
            items: items.map((item) => (cut(item) ? { ...item, leftOut: true } : item)),
            unread,
          };
        };
      }, OLD_ITEM);
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const memory = page.getByTestId("memory-page");
      await expect(
        memory.getByText(
          "This is too long for Otto to read at once. The lines below show what it reads. Preview context",
        ),
      ).toBeVisible();
      await expect(memory.getByText("Otto reads from here.")).toHaveCount(1);
      const own = group(page, "Otto remembers").getByRole("listitem");
      await expect(own.nth(0)).toContainText(OLD_ITEM);
      await expect(own.nth(1)).toHaveText("Otto reads from here.");
      await expect(own.nth(2)).toContainText(BOT_ITEM);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-too-long-${size.name}.png`);
      await memory.getByRole("button", { name: "Preview context" }).click();
      await expect(page.getByRole("heading", { name: "Preview context" })).toBeFocused();
    });

    test("F-211: a connection that only reads sees the items and no controls", async ({ page }) => {
      const memory = await openMemory(page, "read");
      await expect(memory.getByText(PROFILE_ITEM)).toBeVisible();
      await expect(memory.getByRole("button", { name: /^(Edit|Forget)$/ })).toHaveCount(0);
      await expect(memory.getByRole("button", { name: /^Add/ })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-read-${size.name}.png`);
    });

    test("#8666: an editor without computer access sees why a note cannot open and no update control", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: Fixture & {
              invoke(command: { type: string }): Promise<unknown>;
            };
          }
        ).clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const result = await invoke(command);
          if (command.type !== "listMemoryItems") return result;
          const notes = result as MemoryItems;
          return { ...notes, items: notes.items.map(({ revision: _revision, ...item }) => item) };
        };
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, cantRunComputer: true, serverVersion: "9.0.0" },
          engineUpdate: { phase: "available", current: "9.0.0", newest: "9.1.0" },
        }));
      });
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const memory = page.getByTestId("memory-page");
      const note = memory.getByRole("listitem").filter({ hasText: OLD_ITEM });
      await note.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(note.getByRole("alert")).toHaveText(
        "The engine on this Mac needs an update to edit this note.",
      );
      await expect(memory.getByLabel("Memory text")).toHaveCount(0);
      await expect(note.getByRole("button", { name: /updates/i })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-engine-needed-${size.name}.png`);
    });

    test("F-212: an item is edited in place, and then saved as yours", async ({ page }) => {
      const memory = await openMemory(page);
      await group(page, "Otto remembers")
        .getByRole("listitem")
        .filter({ hasText: OLD_ITEM })
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      const editor = memory.getByLabel("Memory text");
      await expect(editor).toHaveValue(OLD_ITEM);
      await expect(editor).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-edit-${size.name}.png`);
      const revised = "Run the checks before merging a pull request.";
      await editor.fill(revised);
      await memory.getByRole("button", { name: "Save memory" }).click();
      const item = memory.getByRole("listitem").filter({ hasText: revised });
      await expect(item.locator("small")).toHaveText("You · 5:40 PM");
      await expect(memory.getByText(OLD_ITEM, { exact: true })).toHaveCount(0);
    });

    test("#6382: a note opens for editing with its link and code, and a refused edit keeps the text", async ({
      page,
    }) => {
      const memory = await openMemory(page);
      await group(page, "Otto remembers")
        .getByRole("listitem")
        .filter({ hasText: BOT_ITEM })
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      const editor = memory.getByLabel("Memory text");
      await expect(editor).toHaveValue(
        "Keep the [media box](https://example.com/media-box) disk under `80%` full.",
      );
      await expect(editor).toBeFocused();
      await expect(memory.getByRole("button", { name: "Save memory" })).toBeInViewport({
        ratio: 1,
      });
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-edit-source-${size.name}.png`);

      // As tall as its text, up to ten lines; a longer one scrolls.
      const shown = () =>
        editor.evaluate((box) => {
          const line = Number.parseFloat(getComputedStyle(box).lineHeight);
          const lines = Math.round((box.clientHeight - 20) / line);
          return { lines, whole: box.scrollHeight <= box.clientHeight + 1 };
        });
      expect((await shown()).whole).toBe(true);
      const lines = (count: number) =>
        Array.from({ length: count }, (_, at) => `Check disk ${at + 1}.`).join("\n");
      await editor.fill(lines(6));
      expect(await shown()).toEqual({ lines: 6, whole: true });
      await editor.fill(lines(14));
      expect(await shown()).toEqual({ lines: 10, whole: false });

      const two = [
        "Keep the [media box](https://example.com/media-box) disk under `80%` full.",
        "Clear the transcode cache first, then old container images.",
        "- Ask before deleting anything.",
      ].join("\n");
      await editor.fill(two);
      await memory.getByRole("button", { name: "Save memory" }).click();
      await expect(memory.getByRole("alert")).toHaveText(
        "That would become more than one note, so it wasn't saved.",
      );
      for (const part of [
        memory.getByRole("alert"),
        memory.getByRole("button", { name: "Cancel", exact: true }),
        memory.getByRole("button", { name: "Save memory" }),
      ])
        await expect(part).toBeInViewport({ ratio: 1 });
      await expect(editor).toHaveValue(two);
      await expect(editor).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-edit-refused-${size.name}.png`);
      await memory.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(memory.getByText(BOT_ITEM)).toBeVisible();
    });

    test("#6382: a note that can't be edited says so under it, and stays to be read", async ({
      page,
    }) => {
      const memory = await openMemory(page);
      const refusal = "This note can't be edited here. Ask Otto to change it.";
      await page.evaluate((refusal) => {
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & { invoke(command: { type: string }): Promise<unknown> };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "readMemoryItemSource") throw new Error(refusal);
          return invoke(command);
        };
      }, refusal);
      const item = group(page, "Otto remembers")
        .getByRole("listitem")
        .filter({ hasText: BOT_ITEM });
      await item.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(item.getByRole("alert")).toHaveText(refusal);
      await expect(item.getByRole("alert")).toBeInViewport({ ratio: 1 });
      await expect(memory.getByRole("alert")).toHaveCount(1);
      await expect(item.locator("p").first()).toHaveText(BOT_ITEM);
      await expect(memory.getByLabel("Memory text")).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-edit-cant-${size.name}.png`);
    });

    test("F-375: Forget takes an item away at once, and Undo puts it back", async ({ page }) => {
      const memory = await openMemory(page);
      await group(page, "About you")
        .getByRole("listitem")
        .filter({ hasText: PROFILE_ITEM })
        .getByRole("button", { name: "Forget", exact: true })
        .click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(memory.getByRole("listitem").filter({ hasText: PROFILE_ITEM })).toHaveCount(0);
      await expect(memory.getByText(`Forgot “${PROFILE_ITEM}”`)).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-forgot-${size.name}.png`);
      await memory.getByRole("button", { name: "Undo" }).click();
      await expect(
        group(page, "About you").getByRole("listitem").filter({ hasText: PROFILE_ITEM }),
      ).toBeVisible();
    });

    test("#6390: a note too large to forget says so in place of Forget, and names its file", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      await page.evaluate((large) => {
        type Item = { text: string; tooLarge?: true };
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & { invoke(command: { type: string }): Promise<unknown> };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type !== "listMemoryItems") return answer;
          const { items, unread } = answer as { items: Item[]; unread: unknown[] };
          return {
            items: items.map((item) => (item.text === large ? { ...item, tooLarge: true } : item)),
            unread,
          };
        };
      }, BOT_ITEM);
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const item = group(page, "Otto remembers")
        .getByRole("listitem")
        .filter({ hasText: BOT_ITEM });
      await expect(item).toContainText(
        "This note is too large to forget here. Edit the original file to remove it. MEMORY.md",
      );
      // Its source's chat, and no Forget.
      await expect(item.getByRole("button")).toHaveText([
        "Disk almost full on the media box",
        "Edit",
      ]);
      await item.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-too-large-${size.name}.png`);
    });

    test("#6390: an Undo that can't put a note back says why and leaves its words to copy", async ({
      page,
    }) => {
      const memory = await openMemory(page);
      const refusal = "This file changed since it was read.";
      await page.evaluate((refusal) => {
        const fixture = (window as unknown as { clawtrateFixture: Fixture })
          .clawtrateFixture as Fixture & { invoke(command: { type: string }): Promise<unknown> };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "putMemoryItemBack") throw new Error(refusal);
          return invoke(command);
        };
      }, refusal);
      await group(page, "About you")
        .getByRole("listitem")
        .filter({ hasText: PROFILE_ITEM })
        .getByRole("button", { name: "Forget", exact: true })
        .click();
      await memory.getByRole("button", { name: "Undo" }).click();
      const why =
        "Your profile changed in the meantime, so this note wasn't put back. You can still copy it.";
      await expect(memory.getByRole("alert")).toHaveText(why);
      await expect(memory.getByRole("alert")).toBeInViewport({ ratio: 1 });
      await expect(memory.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
      const words = memory.getByLabel("Memory text");
      await expect(words).toHaveValue(PROFILE_ITEM);
      await expect(words).not.toBeEditable();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-undo-refused-${size.name}.png`);
      await memory.getByRole("button", { name: "Dismiss" }).click();
      await expect(words).toHaveCount(0);
      await expect(memory.getByRole("alert")).toHaveCount(0);
    });

    test("F-377 F-454: adds to About you and to what the bot remembers", async ({ page }) => {
      const memory = await openMemory(page);
      await memory.getByRole("button", { name: "Add something about you" }).click();
      const editor = memory.getByLabel("Memory text");
      await expect(editor).toBeFocused();
      await editor.fill("Moving to a new flat in May.");
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-add-${size.name}.png`);
      await memory.getByRole("button", { name: "Save memory" }).click();
      await expect(
        group(page, "About you").getByRole("listitem").filter({ hasText: "Moving to a new flat" }),
      ).toContainText("You · 5:40 PM");
      await memory.getByRole("button", { name: "Add something Otto remembers" }).click();
      await memory.getByLabel("Memory text").fill("The archive drive is the blue one.");
      await memory.getByRole("button", { name: "Save memory" }).click();
      await expect(
        group(page, "Otto remembers").getByRole("listitem").filter({ hasText: "blue one" }),
      ).toBeVisible();
    });

    test("#3546: Uses your profile is a switch beside Memory, and off it hides About you", async ({
      page,
    }) => {
      await openSettings(page, "admin");
      const profile = page.getByTestId("bot-uses-profile");
      await expect(profile.getByRole("switch", { name: "Uses your profile" })).toBeChecked();
      await expect(profile).toContainText("Otto gets what you've shared in About you.");
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-profile-on-${size.name}.png`);
      await profile.getByRole("switch", { name: "Uses your profile" }).click();
      await expect(profile.getByRole("switch", { name: "Uses your profile" })).not.toBeChecked();
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const memory = page.getByTestId("memory-page");
      await expect(memory.getByText(OLD_ITEM)).toBeVisible();
      await expect(
        memory.getByText("Otto doesn't use your profile, so About you isn't shown here."),
      ).toBeVisible();
      await expect(memory.getByRole("heading", { name: "About you" })).toHaveCount(0);
      await expect(memory.getByText(PROFILE_ITEM)).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-profile-off-${size.name}.png`);
    });
  });
}

const AT = NOW.getTime();

/** Otto's turn on its disk task: it remembered one new thing and found one already there. */
function remembered(): TaskRecord {
  const turn: Turn = {
    id: "turn-1",
    taskId: TASK,
    messageId: "asked",
    status: "finished",
    canSteer: false,
    stopRequested: false,
    createdAt: AT - 60_000,
    startedAt: AT - 59_000,
    endedAt: AT - 50_000,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  const call = (id: string, title: string, ordinal: number, existed = false): WorkItem => ({
    id,
    turnId: turn.id,
    taskId: TASK,
    kind: "tool_call",
    status: "completed",
    title: "clawtrate: remember",
    detail: `Remembered in your memory: ${title}`,
    ordinal,
    engineTool: "remember",
    engineTitle: title,
    ...(existed ? { existed: true as const } : {}),
  });
  const message = (id: string, role: "person" | "bot", text: string, ordinal: number) => ({
    id,
    taskId: TASK,
    role,
    text,
    status: "whole" as const,
    turnId: role === "bot" ? turn.id : null,
    fromBot: null,
    commandId: null,
    file: null,
    files: [],
    links: [],
    checkInId: null,
    line: null,
    reactions: [],
    createdAt: AT - 60_000 + ordinal,
    ordinal,
    ...(role === "bot" ? { callsBefore: 2 } : {}),
  });
  return {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [
      message("asked", "person", "Keep the disk under 80% from now on.", 1),
      message("replied", "bot", "Noted. I'll keep it under 80%.", 2),
    ],
    turns: [turn],
    items: [call("new", BOT_ITEM, 1), call("again", OLD_ITEM, 2, true)],
    requests: [],
    earlier: false,
    live: {},
  };
}

/** Otto's disk task as the engine folds `remembered()`, with Show commands as `commands` says. */
async function onRemembered(page: Page, commands = "") {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin${commands}`);
  await onEngine(page);
  const folded = transcriptOf(TASK, remembered(), AT);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: {
            ...state.transcripts[task]!,
            ...folded,
            sessionKey: task,
            runsOn: state.connection.computer,
          } as Transcript,
        },
      }));
    },
    { task: TASK, folded },
  );
  return page.getByTestId("transcript");
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.phone)) {
  test.describe(`Remembered rows at ${size.name}`, () => {
    test.use(contextFor(size));
    test("#3546 #3888: with Show commands off, a Remembered line of its own offers Forget while its item is there; an Already remembered row has no line", async ({
      page,
    }) => {
      const transcript = await onRemembered(page);
      await expect(transcript.getByTestId("run-line")).toHaveCount(0);
      const line = transcript.getByTestId("memory-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(":scope > summary")).toHaveAccessibleName(
        `Remembered “${BOT_ITEM}”`,
      );
      await expect(transcript.getByText(`Already remembered “${OLD_ITEM}”`)).toHaveCount(0);
      await line.locator(":scope > summary").click();
      const forget = line.getByRole("button", { name: `Forget “${BOT_ITEM}”` });
      await expect(forget).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`memory-remembered-row-${size.name}.png`);
      await forget.click();
      await expect(line.getByRole("status")).toHaveText(`Forgot “${BOT_ITEM}”`);
      const sent = await page.evaluate(
        () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent,
      );
      expect(sent).toContainEqual(
        expect.objectContaining({ type: "removeMemoryItem", botId: "otto" }),
      );
      const undo = line.getByRole("button", { name: `Undo: forgot ${BOT_ITEM}` });
      await expect(undo).toBeFocused();
      await undo.click();
      await expect(line.getByRole("status")).toHaveText("Put back.");
      await expect(forget).toBeFocused();
    });

    test("#3888: with Show commands on, a Remembered row shows once, in the run's line, with its Forget", async ({
      page,
    }) => {
      const transcript = await onRemembered(page, "&commands=show");
      await transcript.locator("details.run-line[data-fold] > summary").click();
      await expect(transcript.getByTestId("memory-line")).toHaveCount(0);
      await expect(transcript.getByText(`Remembered “${BOT_ITEM}”`)).toHaveCount(1);
      const row = (id: string) => transcript.locator(`[data-call="${id}"]`);
      await expect(row("new")).toHaveCount(1);
      await expect(row("again").locator("summary")).toContainText(
        `Already remembered “${OLD_ITEM}”`,
      );
      await row("again").locator("summary").click();
      await expect(row("again").getByRole("button", { name: /^Forget/ })).toHaveCount(0);
      await row("new").locator("summary").click();
      await expect(transcript.getByRole("button", { name: `Forget “${BOT_ITEM}”` })).toHaveCount(1);
    });
  });
}

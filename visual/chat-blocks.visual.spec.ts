// A reply's blocks and a reply that arrives whole, on the engine, dark, at 1440 and at phone width:
// text to paste with no name and just Copy; Markdown, asked for, in Source and in Preview; a command
// to run named Terminal; and a reply while it is written (the work live, the words behind dots)
// and once it is done (the whole reply, under the run line). Every name and text is invented.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Run, TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, TASK } from "./link-chips-helpers.ts";

const PLAIN = [
  "Lantern notes",
  "",
  "What went well?",
  "",
  "The restore drill for the Lantern backups (https://example.com/lantern/41) worked on the first try.",
].join("\n");

const MARKDOWN = [
  "## Lantern notes",
  "",
  "### What went well?",
  "",
  "The [restore drill](https://example.com/lantern/41) worked on the first try.",
].join("\n");

const COMMAND = "du -sh /var/lib/lantern-cache";

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

/** The person's message and the bot's reply after it, at the end of the task. */
async function exchange(page: Page, ask: string, reply: string): Promise<void> {
  await page.evaluate(
    ({ task, ask, reply }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item = (id: string, role: "user" | "assistant", text: string, time: number) =>
          ({
            id,
            role,
            timestamp: time,
            blocks: [{ kind: "text", text }],
            model: null,
            messageId: id,
          }) as TranscriptItem;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: {
              ...transcript,
              items: [
                ...transcript.items,
                item("ask-blocks", "user", ask, at),
                item("reply-blocks", "assistant", reply, at + 5_000),
              ],
            },
          },
        };
      });
    },
    { task: TASK, ask, reply },
  );
}

/** Change the fixture's live run, as the engine's next snapshot would. */
async function setRun(page: Page, change: Partial<Run>): Promise<void> {
  await page.evaluate(
    ({ task, change }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: {
              ...transcript,
              runs: transcript.runs.map((run) =>
                run.id === "run-live" ? { ...run, ...change } : run,
              ),
            },
          },
        };
      });
    },
    { task: TASK, change },
  );
}

const fenced = (tag: string, body: string) => `\`\`\`${tag}\n${body}\n\`\`\``;
const block = (page: Page) => page.getByTestId("reply-code").last();

async function shoot(page: Page, name: string): Promise<void> {
  await block(page).scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A reply's blocks on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    const open = async (page: Page, ask: string, reply: string) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await onEngine(page);
      await exchange(page, ask, reply);
      await expect(block(page)).toBeVisible();
    };

    test("text to paste has no name and no line numbers, just Copy", async ({ page }) => {
      await open(page, "make it copyable", fenced("", PLAIN));
      await expect(block(page).locator(".reply-code-head")).toHaveCount(0);
      await shoot(page, `chat-blocks-plain-dark-${size.name}.png`);
    });

    test("Markdown, asked for, shows its source with Source and Preview", async ({ page }) => {
      await open(page, "give me the notes as markdown", fenced("markdown", MARKDOWN));
      await expect(block(page).getByRole("tab", { name: "Source" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await shoot(page, `chat-blocks-markdown-source-dark-${size.name}.png`);
    });

    test("Markdown in Preview is drawn as a reply is", async ({ page }) => {
      await open(page, "give me the notes as markdown", fenced("markdown", MARKDOWN));
      await block(page).getByRole("tab", { name: "Preview" }).click();
      await expect(block(page).getByRole("heading", { name: "Lantern notes" })).toBeVisible();
      await shoot(page, `chat-blocks-markdown-preview-dark-${size.name}.png`);
    });

    test("a command to run is named Terminal", async ({ page }) => {
      await open(
        page,
        "how big is the cache?",
        `Run this, then send me what it prints:\n\n${fenced("sh", COMMAND)}`,
      );
      await expect(block(page).locator(".reply-code-name")).toHaveText("Terminal");
      await shoot(page, `chat-blocks-terminal-dark-${size.name}.png`);
    });
  });

  test.describe(`A reply that arrives whole at ${size.name}`, () => {
    test.use(contextFor(size));

    const open = async (page: Page) => {
      await openFixture(page, `scene=run-streaming&${OTTO_DISK}&panel=closed`);
      await onEngine(page);
    };

    test("while it is written, the work shows live and the words wait", async ({ page }) => {
      await open(page);
      await expect(page.getByTestId("reply-writing")).toBeVisible();
      await expect(page.getByTestId("status-actions")).toHaveText("· 1 action");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`whole-reply-writing-dark-${size.name}.png`);
    });

    test("when it is done, the whole reply takes the dots' place", async ({ page }) => {
      await open(page);
      await setRun(page, {
        state: "completed",
        textComplete: true,
        text: "Done. The backup finished at 02:14 and wrote 41 GB.",
        // The fixture's clock: the run started 42 seconds before it.
        endedAt: NOW.getTime(),
      });
      const turn = page.getByTestId("live-turn");
      await expect(turn).toContainText("wrote 41 GB.");
      await expect(page.getByTestId("reply-writing")).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`whole-reply-done-dark-${size.name}.png`);
    });
  });
}

test.describe("A reply's blocks, pressed", () => {
  test.use({ ...contextFor(SIZES[0]!), permissions: ["clipboard-read", "clipboard-write"] });

  const open = async (page: Page, reply: string) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await onEngine(page);
    await exchange(page, "give me the notes", reply);
    await block(page).scrollIntoViewIfNeeded();
  };

  test("Copy turns into a check for a moment, then back", async ({ page }) => {
    await open(page, fenced("", PLAIN));
    const copy = block(page).getByRole("button", { name: "Copy the text" });
    await copy.click();
    await expect(copy.locator(".copy-face-check")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PLAIN);
    await expect(copy.locator(".copy-face-check")).toHaveCount(0, { timeout: 3_000 });
  });

  test("Markdown's Copy copies the source, in Source or in Preview", async ({ page }) => {
    await open(page, fenced("markdown", MARKDOWN));
    await block(page).getByRole("tab", { name: "Preview" }).click();
    await expect(block(page).locator(".reply-code-preview h2")).toHaveText("Lantern notes");
    await block(page).getByRole("button", { name: "Copy the code" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(MARKDOWN);
    // Back to Source with the arrow key, as the file view's switch does.
    await block(page).getByRole("tab", { name: "Preview" }).press("ArrowLeft");
    await expect(block(page).getByRole("tab", { name: "Source" })).toBeFocused();
    await expect(block(page).locator("pre")).toContainText("## Lantern notes");
  });
});

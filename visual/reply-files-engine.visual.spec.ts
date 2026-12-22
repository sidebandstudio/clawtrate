// Files a bot's reply links on the engine, against approved records at 1440 and at phone width,
// dark, and in light at 1440 too. Otto handed a PDF, then replied with links to it, to a Word file
// in its own folder it never handed, and to a path outside its folder. As the engine saves such a
// reply (packages/engine/src/tools/reply-files.ts), the first two links point at the files in the
// task: the PDF it already handed, with no second card, and the Word file, handed after the reply
// as a card of its own. The path outside keeps its label with the path in code after it, with no
// card and nothing to press. The transcript is the engine client's fold of the task's events.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
const PDF = { id: "pdf-file", name: "Trail report, before and after.pdf", type: "application/pdf" };
const DOCX = { id: "docx-file", name: "Trail report.docx", type: "application/octet-stream" };
const DISK = { ...PDF, name: "Disk usage.pdf" };
const OUTSIDE = "/srv/shared/crew-notes.txt";

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Trail report",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "first-message",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: START,
  updatedAt: START,
  lastSequence: 0,
};

/** Otto's turn as the engine saved it, its links to files in the task by `engineId`. */
function folded(engineId: string, revised: boolean): Transcript {
  let sequence = 0;
  const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: TASK,
    kind,
    occurredAt: START + sequence * 60_000,
    payload,
  });
  const link = (id: string) =>
    "clawtrate://file/" + [engineId, TASK, id].map(encodeURIComponent).join("/");
  const reply =
    "I compared the two drafts. The ridge section is shorter now, and the crew's notes are in.\n\n" +
    `[The before and after](${link(PDF.id)}) · [The Word file](${link(DOCX.id)}) · ` +
    `[The crew's notes](<${OUTSIDE}>)`;
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const handed = (messageId: string, ordinal: number, file: typeof PDF, size: number, text = "") =>
    event("file.sent", { messageId, text, ordinal, file: { ...file, size } });
  const newer = { ...DISK, id: "revision", updates: DISK.id };
  const events = revised
    ? [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "Send me the disk usage report",
          ordinal: 1,
          startsTurn: "u1",
        }),
        event("turn.began", { turnId: "u1", canSteer: false }),
        event("bot.message", {
          messageId: "b1",
          turnId: "u1",
          text: `Here is [the report](${link(DISK.id)}).`,
          status: "whole",
          ordinal: 2,
        }),
        handed("h1", 3, DISK, 48_120),
        event("turn.ended", { turnId: "u1", status: "finished" }),
        event("message.sent", {
          messageId: "m2",
          role: "person",
          text: "Include the backups",
          ordinal: 4,
          startsTurn: "u2",
        }),
        event("turn.began", { turnId: "u2", canSteer: false }),
        event("bot.message", {
          messageId: "b2",
          turnId: "u2",
          text: `I added the backups to [the report](${link(newer.id)}).`,
          status: "whole",
          ordinal: 5,
        }),
        handed("h2", 6, newer, 51_932),
        event("turn.ended", { turnId: "u2", status: "finished" }),
      ]
    : [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "Show me the report before and after",
          ordinal: 1,
          startsTurn: "u1",
        }),
        event("turn.began", { turnId: "u1", canSteer: false }),
        handed("h1", 2, PDF, 125_891, "Page 1 shows the trail changes."),
        event("bot.message", {
          messageId: "b1",
          turnId: "u1",
          text: reply,
          status: "whole",
          ordinal: 3,
        }),
        handed("h2", 4, DOCX, 48_120),
        event("turn.ended", { turnId: "u1", status: "finished" }),
      ];
  const bots = [{ id: "otto", name: "Otto" }];
  return transcriptOf(TASK, applyEvents(empty, events), NOW.getTime(), undefined, bots, {});
}

async function onReply(page: Page, theme: "dark" | "light", revised = false) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  const engineId = await page.evaluate(
    () =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState().connection
        .gatewayId!,
  );
  await page.evaluate(
    ({ key, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: { ...state.transcripts[key]!, ...transcript } },
      }));
    },
    { key: TASK, transcript: folded(engineId, revised) },
  );
}

const transcript = (page: Page) => page.getByTestId("transcript");

/** Two cards, one for each file, links that open them, and the path outside in code beside its label. */
async function filesArrived(page: Page) {
  await expect(transcript(page).getByTestId("bot-file")).toHaveCount(2);
  await expect(transcript(page).getByTestId("bot-file")).toContainText([PDF.name, DOCX.name]);
  const links = transcript(page).locator("button.reply-file-link");
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAccessibleName(PDF.name);
  await expect(links.nth(1)).toHaveAccessibleName(DOCX.name);
  const words = transcript(page).locator("p", { has: page.locator("button.reply-file-link") });
  await expect(words).toContainText(`· The crew's notes (${OUTSIDE})`);
  await expect(words.locator("code")).toHaveText(OUTSIDE);
  await expect(transcript(page).getByRole("button", { name: /crew/ })).toHaveCount(0);
  await expect(transcript(page).getByRole("link")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ask for file" })).toHaveCount(0);
  await expect(transcript(page)).not.toContainText("Path only");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Files a reply links on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-115: only the newer card for a changed file says Updated", async ({ page }) => {
      await onReply(page, "dark", true);
      const cards = transcript(page).getByTestId("bot-file");
      await expect(cards).toContainText([DISK.name, DISK.name]);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-reply-updated-dark-${size.name}.png`);
      await expect(cards.first()).not.toContainText("Updated");
      await expect(cards.last()).toContainText("Updated");
    });

    test("F-115: each file the reply links arrives as a file, once; a path outside keeps its label and path in code", async ({
      page,
    }) => {
      await onReply(page, "dark");
      await filesArrived(page);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-reply-files-dark-${size.name}.png`);
      // The Word file's link opens it, from the reply.
      await transcript(page).locator("button.reply-file-link").nth(1).click();
      const opened = page.getByTestId("artifact-reader");
      await expect(opened).toBeVisible();
      // Focus goes to its preview, or Back when it has none to show, never to its name.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const at = document.activeElement;
            if (!at?.closest('[data-testid="artifact-reader"]')) return "elsewhere";
            return at.matches(".reader-body") ? "preview" : at.tagName;
          }),
        )
        .toMatch(/^(preview|BUTTON)$/);
      await expect(opened.locator(".files-head h3")).not.toBeFocused();
    });
  });
}

test.describe("Files a reply links on the engine at 1440, light", () => {
  test.use(contextFor(SIZES[0]!, "light"));

  test("F-115: in light, the same two cards and words", async ({ page }) => {
    await onReply(page, "light");
    await filesArrived(page);
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("engine-reply-files-light-1440.png");
  });
});

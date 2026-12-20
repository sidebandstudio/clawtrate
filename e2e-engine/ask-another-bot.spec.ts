// One bot asking another, on the engine, in the real app (#3844): Pip's `message_bot` call shows
// the bot it asked and the exact words, as a receipt until the answer comes back, then the answer,
// which reads differently; the line goes to the other bot's task and back to where the person was.
// A bot that can't be reached gets nothing, and asking again gets one result. What the other bot's
// agent is given is pinned: the words, and nothing of Pip's conversation, memory or files.

import { expect, test, type Page } from "@playwright/test";
import { briefTurnText } from "../packages/engine/src/turns/handoff.ts";
import { briefWords } from "./brief-words.ts";
import { ASKED, startGapsEngine, type GapsEngine } from "./gaps-engine.ts";
import { seedBot, seedCommand, seedWriteMemory } from "./seed.ts";
import { openMain as viewMain, openViewer, sendFrom, type Viewer } from "./viewer.ts";

let own: GapsEngine;

test.beforeEach(async () => {
  own = await startGapsEngine();
});

test.afterEach(async () => own?.stop());

/** Something the person told Pip, which is Pip's conversation alone. */
const TOLD = "Note for later: the side gate code is 2958.";
/** A line of Pip's own memory. */
const REMEMBERED = "Pip keeps the spare key list.";

const transcript = (page: Page) => page.getByTestId("transcript");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const lines = (page: Page) => transcript(page).getByTestId("messaged-card");

/** The bot's main conversation, opened from its row. */
async function openMain(page: Page, bot: string): Promise<void> {
  await page.goto(own.url);
  await botRow(page, bot).click();
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("main-task")
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

/** June's tasks but its main conversation, as the engine lists them. */
async function junesTasks(june: string): Promise<number> {
  const viewer = await openViewer(own.url);
  try {
    return (viewer.state().tasksByBot[june] ?? []).filter((task) => task.isMain !== true).length;
  } finally {
    viewer.close();
  }
}

/** How the engine's `read_task` call in the task `key` ended, as `viewer`'s fold has it. */
const readIn = (viewer: Viewer, key: string) =>
  viewer
    .state()
    .transcripts[key]?.runs.flatMap((run) => run.steps)
    .find((step) => step.engineTool === "read_task")?.status;

/** The turns June's agent was given the words as a brief, as the agent got them. */
const briefs = () =>
  own.turns.filter((turn) => turn.text === briefTurnText && briefWords(turn) === ASKED.request);

const sentLabel = `Messaged June: ${ASKED.request} Sent.`;
const repliedLabel = `Messaged June: ${ASKED.request} Replied.`;

test("#3844: Pip asks June about the brief: June and the exact words, a receipt until June answers, then the answer; followed to June and back to Pip; June is given the words alone and can't read Pip's task, which Pip can read back", async ({
  page,
}) => {
  const pip = await seedBot(own.url, "Pip");
  const june = await seedBot(own.url, "June");
  await seedWriteMemory(own.url, pip, "MEMORY.md", `${REMEMBERED}\n`);
  await openMain(page, "Pip");
  await send(page, TOLD);
  await expect(transcript(page).locator('.msg[data-role="assistant"]')).toHaveCount(1);
  await send(page, `ask June: ${ASKED.request}`);

  const line = lines(page);
  await expect(line).toHaveCount(1);
  const summary = line.locator(":scope > summary");
  // June's turn is held: the request went, and no answer came back.
  await expect.poll(() => own.pausing()).toBe(1);
  await expect(summary).toHaveAttribute("aria-label", sentLabel);
  await expect(summary).toContainText("June");
  await expect(summary).toContainText(ASKED.request);
  await summary.click();
  await expect(line.locator(".exchange-text")).toHaveText([ASKED.request]);
  await expect(line).toContainText("Received. No reply yet.");
  await expect(line).not.toContainText(ASKED.answer);
  await expect(line).not.toContainText("replied");

  own.release();
  await expect(summary).toHaveAttribute("aria-label", repliedLabel);
  // The answer, under the words, as June's reply: never the receipt's words.
  await expect(line.locator(".exchange-text")).toHaveText([ASKED.request, ASKED.answer]);
  await expect(line.locator(".exchange-meta").nth(1)).toContainText("June");
  await expect(line.locator(".exchange-meta").nth(1)).toContainText("replied");
  await expect(line).not.toContainText("No reply yet");
  // The reply came back once, as a message from June.
  await expect(transcript(page).getByTestId("received-card")).toHaveCount(1);

  // The same from the record.
  await page.reload();
  await botRow(page, "Pip").click();
  await expect(summary).toHaveAttribute("aria-label", repliedLabel);
  await summary.click();
  await expect(line.locator(".exchange-text")).toHaveText([ASKED.request, ASKED.answer]);

  // Follow it to June's task, where June answered, and back to Pip where the person was.
  const scroller = transcript(page);
  const before = await scroller.evaluate((element) => element.scrollTop);
  await line.getByRole("button", { name: "Open this message in June's task" }).click();
  const received = page.getByTestId("received-card");
  await expect(received).toHaveCount(1);
  await expect(received).toContainText(ASKED.request);
  await expect(transcript(page).getByText(ASKED.answer, { exact: true })).toBeVisible();
  await received.getByRole("button", { name: "Open this message in Pip's task" }).click();
  await expect(line).toHaveAttribute("open", "");
  await expect(line).toBeInViewport();
  await expect(summary).toHaveAttribute("aria-label", repliedLabel);
  await expect
    .poll(async () => Math.abs((await scroller.evaluate((element) => element.scrollTop)) - before))
    .toBeLessThan(2);

  // What June's agent was given: the words, once, as Pip's brief; nothing of Pip's conversation,
  // memory, files or links.
  expect(briefs()).toHaveLength(1);
  const [given] = briefs();
  expect(given!.files).toEqual([]);
  expect(given!.links ?? []).toEqual([]);
  expect(given!.history).toBeUndefined();
  expect(given!.context).toContain("You are not given its conversation.");
  expect(given!.context).not.toContain("2958");
  expect(given!.context).not.toContain(REMEMBERED);
  // One entry in the handoff: the brief itself.
  expect(given!.context!.match(/^\[[^\]\n]+\]$/gm)).toHaveLength(1);
  expect(await junesTasks(june)).toBe(1);

  // Only the request travels: June can't read Pip's task, even from the task Pip's call started;
  // Pip reads that task, the way back.
  expect(given!.context).not.toContain("read_task");
  const viewer = await openViewer(own.url);
  try {
    const pipTask = await viewMain(viewer, pip);
    const junesTask = viewer.state().tasksByBot[june]!.find((task) => task.isMain !== true)!.key;
    await viewer.call({ type: "openSession", key: junesTask });
    await sendFrom(viewer, junesTask, `read task ${pipTask}`);
    await expect.poll(() => readIn(viewer, junesTask)).toBe("failed");
    await sendFrom(viewer, pipTask, `read task ${junesTask}`);
    await expect.poll(() => readIn(viewer, pipTask)).toBe("done");
  } finally {
    viewer.close();
  }
});

test("#3844: June can't be reached: nothing reaches June and the line says so; asked again, one request gets one result", async ({
  page,
}) => {
  const pip = await seedBot(own.url, "Pip");
  const june = await seedBot(own.url, "June");
  // As "Messages from other bots" sets it, once the engine's state says so.
  const closed = async (closedTo: string[] | null) => {
    await seedCommand(own.url, (stamp) => ({
      type: "setBotClosedTo",
      botId: june,
      closedTo,
      stamp,
    }));
    const viewer = await openViewer(own.url);
    try {
      await expect
        .poll(() => viewer.state().bots.find((bot) => bot.id === june)?.closedTo ?? null)
        .toEqual(closedTo);
    } finally {
      viewer.close();
    }
  };
  await closed([pip]);
  await openMain(page, "Pip");
  await send(page, `ask June: ${ASKED.request}`);

  const first = lines(page).first();
  const firstSummary = first.locator(":scope > summary");
  await expect(firstSummary).toHaveAttribute(
    "aria-label",
    `Messaged June: ${ASKED.request} Not sent.`,
  );
  await firstSummary.click();
  await expect(first.locator(".exchange-text")).toHaveText([ASKED.request]);
  await expect(first).toContainText("asked to send");
  await expect(first).toContainText("Nothing reached June.");
  // The engine's words are written to the bot: the line doesn't show them.
  await expect(first).not.toContainText("You can't message June.");
  await expect(first.locator(":scope > summary .state")).toHaveAttribute("data-tone", "warn");
  await expect(first.getByRole("button", { name: /Open/ })).toHaveCount(0);
  expect(await junesTasks(june)).toBe(0);
  expect(briefs()).toHaveLength(0);

  // June takes messages from Pip again, and Pip asks again.
  await closed(null);
  await send(page, `ask June: ${ASKED.request}`);
  await expect(lines(page)).toHaveCount(2);
  const second = lines(page).nth(1).locator(":scope > summary");
  await expect.poll(() => own.pausing()).toBe(1);
  await expect(second).toHaveAttribute("aria-label", sentLabel);
  own.release();
  await expect(second).toHaveAttribute("aria-label", repliedLabel);

  // One result: the refused request never turns into an answer, the second has the one reply.
  for (const reload of [false, true]) {
    if (reload) {
      await page.reload();
      await botRow(page, "Pip").click();
    }
    await expect(lines(page)).toHaveCount(2);
    await expect(lines(page).first().locator(":scope > summary")).toHaveAttribute(
      "aria-label",
      `Messaged June: ${ASKED.request} Not sent.`,
    );
    await expect(second).toHaveAttribute("aria-label", repliedLabel);
    await expect(transcript(page).getByTestId("received-card")).toHaveCount(1);
  }
  expect(await junesTasks(june)).toBe(1);
  expect(briefs()).toHaveLength(1);
});

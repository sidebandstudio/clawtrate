// Tool calls an agent really makes, on the engine: one that never returns, stopped; the engine's
// ask_question past the agent's wait, answered late from two windows; and the engine's read_task
// on a task the person linked, answered from what it read. This file's engine (gaps-engine.ts)
// puts a stand-in tool server in front of the engine's, which passes each call through and keeps
// what it was and what it returned; state is read back from the engine through a viewer.

import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { ClawtrateState, TranscriptItem } from "../packages/core/src/index.ts";
import {
  NEEDED,
  NEVER_ANSWERS,
  planning,
  startGapsEngine,
  type GapsEngine,
  type RelayedCall,
} from "./gaps-engine.ts";
import { dragFromSearch } from "./drag-from-search.ts";
import { seedBot, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";
import { settingsPage } from "./settings-page.ts";
import { answeredAs } from "./answers.ts";

let own: GapsEngine;
test.beforeAll(async () => {
  own = await startGapsEngine({ relay: true });
});
test.afterAll(async () => {
  await own?.stop();
});

const HELLO = "Hello from the scripted bot.";
const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const taskRow = (page: Page, bot: string, title: string) =>
  page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: title });
const said = (page: Page, text: string) => transcript(page).getByText(text, { exact: true });
/** The words of a transcript item's text blocks. */
const textOf = (item: TranscriptItem) =>
  item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n");
const userRows = (page: Page) =>
  transcript(page).locator('[data-testid="transcript-turn"][data-role="user"]');
/** The calls of `tool` the agent made through the stand-in tool server, in order. */
const callsOf = (tool: string): RelayedCall[] =>
  own.relay!.calls.filter((call) => call.tool === tool);

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

/** A thread's link dropped on the composer under the app's own drag type, as a row's drag does. */
async function dropThread(page: Page, link: string): Promise<void> {
  await page.evaluate((data) => {
    const transfer = new DataTransfer();
    transfer.setData("application/x-clawtrate-thread", data);
    transfer.setData("text/plain", data);
    const box = document.querySelector(".composer-box")!;
    for (const name of ["dragover", "drop"])
      box.dispatchEvent(
        new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
  }, link);
}

/** The bot's task named `title` open, from the rail. */
async function openTask(page: Page, bot: string, title: string): Promise<void> {
  await page.goto(own.url);
  const row = botRow(page, bot);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await taskRow(page, bot, title).click();
  await expect(page.getByRole("button", { name: `${bot}, ${title}. Show details.` })).toBeVisible();
  await expect(field(page)).toBeVisible();
}

/** A bot of its own with a task named `title`, open. */
async function botWithTask(page: Page, bot: string, title: string) {
  const botId = await seedBot(own.url, bot);
  const key = await seedTask(own.url, botId, title);
  await openTask(page, bot, title);
  return { botId, key };
}

/** The engine's record of the task `key`, as another viewer holds it once it has opened it. */
async function recorded<T>(key: string, read: (state: ClawtrateState) => T): Promise<T> {
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key });
    await expect.poll(() => viewer.state().transcripts[key]?.status).toBe("ready");
    return read(viewer.state());
  } finally {
    viewer.close();
  }
}

/** Turns on Show commands, this device's setting in General: each action is a card of its own. */
async function showCommands(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  const commands = settings.getByRole("switch", { name: "Show commands" });
  await commands.click();
  await expect(commands).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

/** The host's result for one command a page sent on its bridge. */
type Result = { ok: boolean; error?: string };

/**
 * The page's bridge socket, tapped before it opens: each answer to a question it sends, with the
 * host's result once it comes, and a hold on everything the host says to the page, so a window
 * doesn't learn of another's answer before it has pressed.
 */
async function tapBridge(page: Page) {
  const answers: { id: string; result?: Result }[] = [];
  let holding = false;
  let held: (() => void)[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: string; command?: { type: string } };
      if (request.command?.type === "answerQuestion") answers.push({ id: request.id });
      server.send(message);
    });
    server.onMessage((message) => {
      const response = JSON.parse(String(message)) as Result & { type: string; id?: string };
      const answer = answers.find((each) => each.id === response.id);
      if (response.type === "result" && answer !== undefined)
        answer.result = { ok: response.ok, ...(response.ok ? {} : { error: response.error }) };
      if (holding) held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  return {
    answers,
    hold: () => void (holding = true),
    /** What was held goes to the page, in order, and the host speaks to it freely again. */
    letGo() {
      for (const send of held) send();
      held = [];
      holding = false;
    },
  };
}

test("F-099: a run stuck on a tool call that never returns reaches stopped within 30 seconds of Stop, and the call is ended", async ({
  page,
}) => {
  const { key } = await botWithTask(page, "Dotterel", "Stuck tool");
  await showCommands(page);
  await send(page, "Make a never-ending call");
  // The agent's call is in flight on the stand-in tool server, which never answers it.
  const card = transcript(page).locator('details.card.action[data-call="watch"]');
  await expect(card).toHaveAttribute("data-status", "running");
  await expect.poll(() => callsOf(NEVER_ANSWERS).length).toBe(1);
  const [call] = callsOf(NEVER_ANSWERS);
  expect(call!.input).toEqual({ build: "nightly" });
  expect(call!.closedAt).toBeUndefined();
  const before = own.interrupts();
  const pressed = Date.now();
  await page.getByRole("button", { name: "Stop Dotterel" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId("stop-note")).toContainText("Completed actions are not undone.");
  expect(Date.now() - pressed).toBeLessThan(30_000);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(transcript(page).locator('details.card.action[data-status="running"]')).toHaveCount(
    0,
  );
  // The call itself is ended by the agent, never answered, inside the same 30 seconds.
  await expect.poll(() => call!.closedAt).toBeDefined();
  expect(call!.answered).toBe(false);
  expect(call!.closedAt!).toBeGreaterThanOrEqual(pressed);
  expect(call!.closedAt! - pressed).toBeLessThan(30_000);
  expect(own.interrupts()).toBe(before + 1);
  const run = await recorded(key, (state) => state.transcripts[key]!.runs.at(-1)!);
  expect(run.state).toBe("stopped");
  expect(run.steps.filter((step) => step.status === "running")).toEqual([]);
  expect(JSON.stringify(run.steps)).toContain("watch_build");
  // The next run in the same task starts at once and finishes with its reply.
  const runs = await recorded(key, (state) => state.transcripts[key]!.runs.length);
  const turns = own.turns.length;
  await send(page, "Say hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  expect(own.turns.slice(turns).map((turn) => turn.text)).toEqual(["Say hello"]);
  const next = await recorded(key, (state) => state.transcripts[key]!.runs);
  expect(next).toHaveLength(runs + 1);
  expect(next.at(-1)!.state).toBe("completed");
  await expect(page.getByTestId("status-line")).toHaveCount(0);
});

test("F-672: a question the bot can't go on without stays open past its wait, keeps its task waiting, keeps waiting after a message that doesn't answer it, takes one late answer from two windows, and a dismissed one no longer waits", async ({
  page,
}) => {
  const mine = await tapBridge(page);
  const { botId, key } = await botWithTask(page, "Greenshank", "Needs me");
  /** The task's status on the engine, as its bot's list there has it. */
  const status = (task: string) =>
    recorded(task, (state) => state.tasksByBot[botId]?.find((each) => each.key === task)?.status);
  await send(page, "A needed question for you");
  const card = page.getByTestId("question-card");
  await expect(card).toContainText(NEEDED.question);
  // The engine's own ask_question holds the agent's call while nobody answers.
  await expect.poll(() => callsOf("ask_question").length).toBe(1);
  // The agent's wait runs out: its call to the engine is dropped, and its turn goes on to end.
  expect(own.relay!.stopWaiting("ask_question")).toBe(1);
  await expect(said(page, NEEDED.waiting)).toBeVisible();
  await expect
    .poll(() => recorded(key, (state) => state.transcripts[key]?.runs.at(-1)?.state))
    .toBe("completed");
  // Past the wait the card stays open, with its options, and its task still waits.
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(card.getByRole("radio", { name: /Lake loop/ })).toBeEnabled();
  await expect(transcript(page)).not.toContainText("Expired");
  await expect(taskRow(page, "Greenshank", "Needs me")).toHaveAccessibleName(/, needs you$/);
  expect(await status(key)).toBe("waiting");
  // Opened again from nothing: drawn from the engine's record, still open, still waiting.
  await page.reload();
  await botRow(page, "Greenshank").click();
  await taskRow(page, "Greenshank", "Needs me").click();
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(taskRow(page, "Greenshank", "Needs me")).toHaveAccessibleName(/, needs you$/);
  // A message of the person's that doesn't answer it runs as a turn of its own: while it works the
  // task shows that turn, and once it has finished the question is still open and the task needs
  // you again. Only an answer or Dismiss settles the question.
  await send(page, "Make a slow call");
  await expect.poll(() => own.pausing()).toBe(1);
  await expect(taskRow(page, "Greenshank", "Needs me")).toHaveAccessibleName(/, (working|queued)$/);
  expect(await status(key)).toMatch(/^(running|queued)$/);
  await expect(card).toHaveAttribute("data-state", "pending");
  own.release();
  await expect(said(page, "The checks passed.")).toBeVisible();
  await expect
    .poll(() => recorded(key, (state) => state.transcripts[key]?.runs.at(-1)?.state))
    .toBe("completed");
  await expect(taskRow(page, "Greenshank", "Needs me")).toHaveAccessibleName(/, needs you$/);
  await expect.poll(() => status(key)).toBe("waiting");
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(card.getByRole("radio", { name: /Lake loop/ })).toBeEnabled();
  await page.reload();
  await botRow(page, "Greenshank").click();
  await taskRow(page, "Greenshank", "Needs me").click();
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(card.getByRole("radio", { name: /Lake loop/ })).toBeEnabled();
  await expect(taskRow(page, "Greenshank", "Needs me")).toHaveAccessibleName(/, needs you$/);
  // A second window shows the same open card.
  const other = await page.context().newPage();
  const yours = await tapBridge(other);
  await openTask(other, "Greenshank", "Needs me");
  const theirs = other.getByTestId("question-card");
  await expect(theirs).toHaveAttribute("data-state", "pending");
  const turns = own.turns.length;
  // Both press before either hears from the host: each sends its answer, and the engine takes one
  // and refuses the other.
  mine.hold();
  yours.hold();
  await card.getByRole("radio", { name: /Lake loop/ }).click();
  await theirs.getByRole("radio", { name: /Ridge trail/ }).click();
  await expect.poll(() => [mine.answers.length, yours.answers.length]).toEqual([1, 1]);
  await expect
    .poll(() => [mine.answers[0]!.result !== undefined, yours.answers[0]!.result !== undefined])
    .toEqual([true, true]);
  mine.letGo();
  yours.letGo();
  const results = [mine.answers[0]!.result!, yours.answers[0]!.result!];
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results.filter((result) => !result.ok)).toEqual([
    { ok: false, error: "That question is no longer open." },
  ]);
  const answered =
    /^Answer to "Which route should I plan for Saturday\?": (Lake loop|Ridge trail)$/;
  await expect.poll(() => own.turns.length).toBe(turns + 1);
  const late = own.turns.at(-1)!.text;
  expect(late).toMatch(answered);
  const choice = answered.exec(late)![1]!;
  // Both windows see it settled: the card gone, the one answer the person's own message in their
  // words under its question, and the bot's reply to it once.
  for (const on of [page, other]) {
    await answeredAs(on, NEEDED.question, choice);
    await expect(said(on, planning(choice))).toHaveCount(1);
    await expect(userRows(on).filter({ hasText: "Answer to" })).toHaveCount(0);
  }
  const record = await recorded(key, (state) => state.transcripts[key]!);
  expect(
    record.items
      .filter((item) => item.role === "user" && item.answers !== undefined)
      .map((item) => [item.answers!.question, textOf(item)]),
  ).toEqual([[NEEDED.question, choice]]);
  expect(own.turns.slice(turns).map((turn) => turn.text)).toEqual([late]);
  await expect(taskRow(page, "Greenshank", "Needs me")).not.toHaveAccessibleName(/, needs you$/);
  await expect.poll(() => status(key)).toBe("done");
  await expect(taskRow(other, "Greenshank", "Needs me")).not.toHaveAccessibleName(/, needs you$/);
  await other.close();

  // Another task waits the same way past its wait. Dismissed, its question is settled: the task no
  // longer waits, and nothing goes to the bot.
  const againKey = await seedTask(own.url, botId, "Needs me again");
  await openTask(page, "Greenshank", "Needs me again");
  await send(page, "Another needed question for you");
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect.poll(() => callsOf("ask_question").length).toBe(2);
  expect(own.relay!.stopWaiting("ask_question")).toBe(1);
  await expect(said(page, NEEDED.waiting)).toBeVisible();
  await expect
    .poll(() => recorded(againKey, (state) => state.transcripts[againKey]?.runs.at(-1)?.state))
    .toBe("completed");
  const again = taskRow(page, "Greenshank", "Needs me again");
  await expect(again).toHaveAccessibleName(/, needs you$/);
  const before = own.turns.length;
  await card.getByRole("button", { name: "Dismiss Greenshank's question" }).click();
  // Dismissed, it leaves nothing.
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("question-quote")).toHaveCount(0);
  await expect(again).not.toHaveAccessibleName(/, needs you$/);
  await expect.poll(() => status(againKey)).toBe("done");
  expect(own.turns.length).toBe(before);
});

test("F-113: an answer after the agent stops waiting but before its turn ends appears once", async ({
  page,
}) => {
  await botWithTask(page, "Redshank", "Route");
  await send(page, "Ask a needed question and keep working");
  const card = page.getByTestId("question-card");
  await expect(card).toContainText(NEEDED.question);
  expect(own.relay!.stopWaiting("ask_question")).toBe(1);
  await expect.poll(() => own.pausing()).toBe(1);
  try {
    await card.getByRole("radio", { name: /Lake loop/ }).click();
    await expect(card).toHaveCount(0);
  } finally {
    own.release();
  }
  await expect(said(page, planning("Lake loop"))).toBeVisible();
  await answeredAs(page, NEEDED.question, "Lake loop");
  await openTask(page, "Redshank", "Route");
  await expect(said(page, planning("Lake loop"))).toBeVisible();
  await answeredAs(page, NEEDED.question, "Lake loop");
});

test("F-649: a task dragged into another bot's chat goes with the message, the bot reads it with the engine's read_task and answers from its contents, and a drop for a task the list doesn't hold adds nothing", async ({
  page,
}) => {
  // The task to link, holding words of this run's own.
  const level = `${randomUUID().slice(0, 8)}cm`;
  const stilt = await seedBot(own.url, "Stilt");
  const pond = await seedTask(own.url, stilt, "Pond log");
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key: pond });
    await sendFrom(viewer, pond, `Note the pond level ${level}`);
    await expect.poll(() => viewer.state().transcripts[pond]?.runs.at(-1)?.state).toBe("completed");
  } finally {
    viewer.close();
  }
  const answer = `The pond is at ${level}.`;
  const { key } = await botWithTask(page, "Phalarope", "Reader");
  await showCommands(page);
  // The rail lists the open bot's tasks only: Stilt's task is dragged from its Search result.
  await dragFromSearch(page, "Pond log");
  await expect(page.getByTestId("thread-chip")).toHaveText("Pond log");
  await send(page, "Please read the linked task. What happened in it?");
  await expect(page.getByTestId("thread-chip")).toHaveCount(0);
  // The task goes with the message as a link; its contents don't.
  await expect.poll(() => own.turns.at(-1)?.links).toEqual([{ taskId: pond, name: "Pond log" }]);
  expect(JSON.stringify(own.turns.at(-1))).not.toContain(level);
  // The bot reads it with the engine's read_task, which returns the task's own words.
  const reply = `That task's last answer: ${answer}`;
  await expect(said(page, reply)).toBeVisible();
  const reads = callsOf("read_task");
  expect(reads.map((call) => call.input)).toEqual([{ task_id: pond }]);
  const contents = JSON.parse(reads[0]!.result!) as {
    id: string;
    title: string;
    messages: { role: string; text: string }[];
  };
  expect(contents).toMatchObject({ id: pond, title: "Pond log" });
  expect(contents.messages.map((message) => message.text)).toEqual([
    `Note the pond level ${level}`,
    answer,
  ]);
  // The run called a Clawtrate tool: its one action is folded under its finished row, which opens
  // to it, named by the task's title as the engine's record kept it.
  const fold = transcript(page).locator("details.run-line[data-fold]").last();
  await expect(fold.locator(":scope > summary")).toHaveAccessibleName(
    /^Read task “Pond log” · Clawtrate( · \d+:\d\d)?$/,
  );
  const read = transcript(page).locator('details.card.action[data-call="read"]');
  await expect(read).toBeHidden();
  await fold.locator(":scope > summary").click();
  await expect(fold).toHaveAttribute("open", "");
  // Its name is its status alone; its state is said after it, as its description (#3376).
  await expect(read.locator(":scope > summary")).toHaveAccessibleName(
    "Read task “Pond log” · Clawtrate",
  );
  await expect(read.locator(":scope > summary")).toHaveAccessibleDescription(
    /(^|, )(done|\S+ seconds)$/,
  );
  // The engine keeps the reply written from what was read, and no step of the run failed.
  const run = await recorded(key, (state) => {
    const task = state.transcripts[key]!;
    return {
      replies: task.items.filter((item) => item.role === "assistant").map(textOf),
      failed: task.runs.at(-1)!.steps.filter((step) => step.status === "failed"),
    };
  });
  expect(run).toEqual({ replies: [reply], failed: [] });
  // The person's message shows the thread, never its address.
  const mine = userRows(page).filter({ hasText: "What happened in it?" });
  await expect(mine.locator(".thread-link")).toHaveText("Pond log");
  await expect(mine).not.toContainText("clawtrate:");
  // A drop for a task the list doesn't hold, under the app's own drag type: no chip, nothing sent.
  const engineId = await recorded(key, (state) => state.connection.gatewayId);
  const sent = await userRows(page).count();
  const turns = own.turns.length;
  await dropThread(page, `[Not listed](clawtrate://thread/${engineId}/${randomUUID()})`);
  await expect(page.getByTestId("thread-chip")).toHaveCount(0);
  await send(page, "Say hello with nothing linked");
  await expect.poll(() => own.turns.length).toBe(turns + 1);
  expect(own.turns.at(-1)!.links ?? []).toEqual([]);
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(userRows(page)).toHaveCount(sent + 1);
  await expect(
    userRows(page).filter({ hasText: "Say hello with nothing linked" }).locator(".thread-link"),
  ).toHaveCount(0);
});

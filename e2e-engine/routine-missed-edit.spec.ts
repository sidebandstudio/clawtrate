import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fieldsOf, type Routine, type RoutineRuns } from "../packages/core/src/index.ts";
import { openRecord, type CheckIn } from "../packages/engine/src/index.ts";
import { startScriptEngine, type ScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand } from "./seed.ts";

const name = "Opening stock";
const blue = "Count blue pots only.";
const green = "Count green pots only.";
const hour = 3_600_000;
// A daily UTC slot five hours ago keeps the next slot well ahead of the live scheduler.
const due = Math.floor(Date.now() / hour) * hour - 5 * hour;
const nextRunAt = due + 24 * hour;
const missed = { status: "skipped", skip: "missed", dueAt: due };

let own: ScriptEngine;
let id: string;

test.beforeEach(async () => {
  own = await startScriptEngine();
  const botId = await seedBot(own.url, "Plover");
  await own.drop();
  const record = openRecord(join(own.home, "record.sqlite"));
  try {
    const expression = `0 ${new Date(due).getUTCHours()} * * *`;
    const made = record.commit({
      id: "stock",
      kind: "checkin.create",
      at: due - 60_000,
      payload: { botId, name, text: blue, schedule: { kind: "cron", expression, timeZone: "UTC" } },
    });
    expect(made.receipt.error).toBeNull();
    id = (made.events[0]!.payload.checkIn as CheckIn).id;
    const late = record.commit({
      id: "late",
      kind: "checkin.fire",
      at: due + 5 * hour,
      payload: { checkInId: id, slot: due },
    });
    expect(late.receipt.error).toBeNull();
  } finally {
    record.close();
  }
  await own.back();
});

test.afterEach(async () => own?.stop());

const read = () => seedCommand<Routine>(own.url, () => ({ type: "readRoutine", id }));
async function runs() {
  const history = await seedCommand<RoutineRuns>(own.url, () => ({
    type: "readRoutineRuns",
    id,
    offset: 0,
  }));
  return history.runs;
}

// Another viewer saves the edit while the missed chat stays open.
async function change(text: string) {
  const original = fieldsOf(await read());
  const saved = await seedCommand<{ status: string }>(own.url, (stamp) => ({
    type: "updateRoutine",
    id,
    original,
    edit: { ...original, text },
    expected: { ...original, updatedAt: null },
    stamp,
  }));
  expect(saved.status).toBe("saved");
}

async function reviewGreen(page: Page) {
  await page.goto(own.url);
  await page.getByTestId("bot-list").getByTestId("bot").filter({ hasText: "Plover" }).click();
  await page.getByTestId("routine-runs").filter({ hasText: name }).click();
  await page.locator("li[data-run]").getByTestId("task").click();
  const chat = page.getByTestId("transcript");
  await expect(chat.getByTestId("engine-line")).toContainText(name);
  const review = chat.getByTestId("run-review");
  const text = review.getByTestId("run-review-text");
  await expect(text).toHaveText(blue);
  expect(await read()).toMatchObject({ text: blue, nextRunAt });
  const run = review.getByRole("button", { name: `Run now: ${name}`, exact: true });
  async function reviewEdit(current: string) {
    const reveal = review.getByRole("button", { name: "Review" });
    await expect(reveal).toBeVisible();
    await expect(run).toHaveCount(0);
    await expect(text).toHaveCount(0);
    await reveal.click();
    await expect(text).toHaveText(current);
    await expect(text).toBeVisible();
    await expect(review).not.toContainText(blue);
    await expect(run).toBeEnabled();
    expect(await runs()).toMatchObject([missed]);
    expect(own.turns).toHaveLength(0);
  }
  await change(green);
  await reviewEdit(green);
  return { chat, run, reviewEdit };
}

test("#6501: a missed routine previews the edit and runs it once on request without moving the next slot", async ({
  page,
}) => {
  const { chat, run } = await reviewGreen(page);
  await run.click();
  await expect.poll(runs).toMatchObject([{ status: "ok", turn: "done" }, missed]);
  await expect(run).toHaveCount(0);
  await chat.getByRole("button", { name: `Open chat: ${name}` }).click();
  await expect(chat).toContainText(green);
  await expect(chat).not.toContainText(blue);
  expect(own.turns.map((turn) => turn.text)).toEqual([green]);
  expect(await read()).toMatchObject({ enabled: true, text: green, nextRunAt });
});

test("#6501: another edit after pressing Run now leaves the new instruction waiting for review", async ({
  page,
}) => {
  await changeDuringRun(page, "pointer");
});

test("#6501: Return after a refused run leaves the chat draft unsent and Review within reach", async ({
  page,
}) => {
  await changeDuringRun(page, "keyboard");
});

test("#6501: a late refusal preserves focus when the person went back to the draft", async ({
  page,
}) => {
  await changeDuringRun(page, "moved");
});

async function changeDuringRun(page: Page, how: "pointer" | "keyboard" | "moved") {
  // Hold the first press on its way to the host, and from then on each read for the review until
  // the test lets it go, so that what the person does and what is read never race.
  const held = Promise.withResolvers<() => void>();
  let holds = false;
  const reads: (() => void)[] = [];
  let presses = 0;
  let sent = 0;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { command } = JSON.parse(String(message)) as {
        command?: { type: string; review?: true };
      };
      if (command?.type === "sendMessage") sent++;
      if (command?.type === "runRoutineNow" && ++presses === 1) {
        held.resolve(() => server.send(message));
      } else if (holds && command?.type === "readRoutine" && command.review) {
        reads.push(() => server.send(message));
      } else server.send(message);
    });
  });
  /** Once so many reads for the review wait, the last of them included, they go on. */
  const readsGo = async (count: number) => {
    await expect.poll(() => reads.length).toBe(count);
    for (const go of reads.splice(0)) go();
  };
  const { chat, run, reviewEdit } = await reviewGreen(page);
  expect(presses).toBe(0);
  const draft = page.getByTestId("composer-input");
  const words = "Keep this note in the box.";
  await draft.fill(words);
  if (how === "keyboard") await run.press("Enter");
  else await run.click();
  const forward = await held.promise;
  holds = true;
  const red = "Count red pots only.";
  await change(red);
  // The page has heard of the change before the press is answered.
  await expect.poll(() => reads.length).toBe(1);
  if (how === "moved") {
    await draft.focus();
    await expect(draft).toBeFocused();
  }
  forward();
  // The refusal reads it once more.
  await readsGo(2);
  await expect(chat.getByTestId("run-note")).toHaveAttribute("data-tone", "danger");
  const review = chat.getByRole("button", { name: "Review", exact: true });
  await expect(review).toBeVisible();
  if (how === "moved") {
    await expect(draft).toBeFocused();
  } else {
    await page.keyboard.press("Enter");
    await expect(draft).toHaveValue(words);
    await expect(review).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(review).toBeFocused();
  }
  // It changes once more, and is read again: Review goes, and comes back with the keyboard on it.
  const card = chat.getByTestId("run-review");
  const last = "Count pink pots only.";
  await change(last);
  await expect(card).toHaveAttribute("data-status", "checking");
  await expect(review).toHaveCount(0);
  await expect(how === "moved" ? draft : card).toBeFocused();
  await readsGo(1);
  await expect(review).toBeVisible();
  await expect(how === "moved" ? draft : review).toBeFocused();
  holds = false;
  await reviewEdit(last);
  await expect(card).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(draft).toHaveValue(words);
  expect(sent).toBe(0);
  expect(presses).toBe(1);
  expect(await read()).toMatchObject({ enabled: true, text: last, nextRunAt });
}

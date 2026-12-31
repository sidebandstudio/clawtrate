// The line one bot's message to another leaves in the conversation (#3844), on the engine in the
// real app: what was asked, the other bot's work followed there and back, and a message that no
// bot was given. The engine and its scripted agents are stop-handoffs-engine.ts's: a recipient
// told to "hold" works until the check lets it go, so nothing here waits on a clock.

import { expect, test, type Page } from "@playwright/test";
import {
  firstTurn,
  LET_GO,
  openMain,
  send,
  startedTask,
  startStopEngine,
  type StopEngine,
} from "./stop-handoffs-engine.ts";

let e: StopEngine;

test.beforeEach(async () => {
  e = await startStopEngine();
});

test.afterEach(async () => e?.remove());

const lines = (page: Page) => page.getByTestId("transcript").getByTestId("messaged-card");
const said = (page: Page, words: string) =>
  page.getByTestId("transcript").getByText(words, { exact: true });

/** The tasks of `botId` that the task `from` started. */
const startedFrom = (from: string, botId: string) =>
  e.wire.shell()!.tasks.filter((task) => task.botId === botId && task.startedBy?.taskId === from);

test("#3844: Pip asks June: the line names June and the exact request while June works, opens June's answer and comes back, with one request and none of Pip's conversation in it", async ({
  page,
}) => {
  const REQUEST = "hold the harbour gate and tell me its code";
  const pip = await e.bot("Pip");
  const june = await e.bot("June");
  await openMain(page, e, "Pip");
  const source = e.mainTask(pip);
  await send(page, `Steps: message June and wait about ${REQUEST}; reply June has it.`);
  const recipient = await startedTask(e, source, june);
  await firstTurn(e, recipient, "running");

  const line = lines(page);
  const summary = line.locator(":scope > summary");
  await expect(line).toHaveCount(1);
  await expect(summary).toHaveAccessibleName(`Messaging June: ${REQUEST}. Call started.`);
  await summary.click();
  await expect(line).toContainText("No answer from June yet.");
  await line.getByRole("button", { name: "Open this message in June's task" }).click();
  const received = page.getByTestId("received-card");
  await expect(received).toContainText(REQUEST);
  await received.getByRole("button", { name: "Open this message in Pip's task" }).click();
  await expect(line).toHaveAttribute("open", "");

  await expect.poll(() => e.waiting("run")).toBe(1);
  e.letGo("run");
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(said(page, "June has it.")).toHaveCount(1);
    await expect(line).toHaveCount(1);
    await expect(summary).toHaveAccessibleName(`Messaged June: ${REQUEST}. Replied.`);
  }
  if ((await line.getAttribute("open")) === null) await summary.click();
  await line.getByRole("button", { name: "Open this message in June's task" }).click();
  await expect(said(page, LET_GO)).toHaveCount(1);

  // One request, one answer, and nothing of what the person said to Pip.
  expect(startedFrom(source, june).map((task) => task.id)).toEqual([recipient]);
  const read = await e.wire.read(recipient);
  expect(read.messages.filter((each) => each.role === "person").map((each) => each.text)).toEqual([
    REQUEST,
  ]);
  expect(read.turns).toHaveLength(1);
  const given = e.turns.find((turn) => turn.turnId === read.turns[0]!.id)!;
  expect(`${given.text}\n${given.context ?? ""}`).not.toContain("Steps:");
});

test("#4887: Open in June shows a message longer than the chat drawn, from its own line at the top", async ({
  page,
}) => {
  const pip = await e.bot("Pip");
  const june = await e.bot("June");
  await openMain(page, e, "Pip");
  const berths = Array.from({ length: 60 }, (_, at) => `| ${at + 1} | free |`).join("\n");
  const list = `these berths:\n\n| Berth | Tonight |\n| --- | --- |\n${berths}`;
  await send(page, `Steps: message June and wait about ${list}; reply June has them.`);
  await expect(said(page, "June has them.")).toHaveCount(1);
  await firstTurn(e, await startedTask(e, e.mainTask(pip), june), "finished");

  await lines(page).locator(":scope > summary").click();
  await lines(page).getByRole("button", { name: "Open this message in June's task" }).click();
  const received = page.getByTestId("received-card");
  await expect(received.locator("table")).toBeVisible();
  const summary = received.locator(":scope > summary");
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport({ ratio: 1 });
  // Put at the top again now, it stays where it is, with nothing over its line.
  const placed = await received.evaluate((card) => {
    const scroller = card.closest('[data-testid="transcript"]')!;
    const top = scroller.scrollTop;
    card.scrollIntoView({ block: "start" });
    const line = card.querySelector("summary")!;
    const { left, right, top: from, bottom } = line.getBoundingClientRect();
    return {
      taller: card.clientHeight > scroller.clientHeight,
      stays: Math.abs(scroller.scrollTop - top) <= 1,
      inSight: line.contains(document.elementFromPoint((left + right) / 2, (from + bottom) / 2)),
    };
  });
  expect(placed).toEqual({ taller: true, stays: true, inSight: true });
});

test("#3844: words Pip says before it asks June never take the line away: it shows while June works, once June answered and after a reload", async ({
  page,
}) => {
  const REQUEST = "hold the harbour gate";
  const pip = await e.bot("Pip");
  const june = await e.bot("June");
  await openMain(page, e, "Pip");
  await send(
    page,
    `Steps: reply I'll ask June.; message June and wait about ${REQUEST}; reply June has it.`,
  );
  await firstTurn(e, await startedTask(e, e.mainTask(pip), june), "running");
  const line = lines(page);
  const summary = line.locator(":scope > summary");
  await expect(summary).toHaveAccessibleName(`Messaging June: ${REQUEST}. Call started.`);

  await expect.poll(() => e.waiting("run")).toBe(1);
  e.letGo("run");
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(said(page, "June has it.")).toHaveCount(1);
    await expect(line).toHaveCount(1);
    await expect(summary).toHaveAccessibleName(`Messaged June: ${REQUEST}. Replied.`);
  }
});

test("#3844: a message no bot was given says Couldn't message and why, live and after a reload, and asking again once June takes messages goes through", async ({
  page,
}) => {
  const REQUEST = "the harbour gate";
  const pip = await e.bot("Pip");
  const june = await e.bot("June");
  await openMain(page, e, "Pip");
  const source = e.mainTask(pip);
  const closed = async (closedTo: "all" | null) => {
    expect((await e.wire.command("bot.update", { botId: june, closedTo })).ok).toBe(true);
    await expect
      .poll(() => e.wire.shell()?.bots.find((bot) => bot.id === june)?.closedTo ?? null)
      .toBe(closedTo);
  };
  await closed("all");
  const ask = (reply: string) => send(page, `Steps: message June about ${REQUEST}; reply ${reply}`);
  await ask("June is closed.");

  const first = lines(page).first();
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(said(page, "June is closed.")).toHaveCount(1);
    await expect(lines(page)).toHaveCount(1);
    await expect(first.locator(":scope > summary")).toHaveAccessibleName(
      `Couldn't message June: ${REQUEST}. Not sent.`,
    );
    await first.locator(":scope > summary").click();
    await expect(first).toContainText("June didn't allow messages from Pip.");
    await expect(first.getByRole("button", { name: /^Open this message/ })).toHaveCount(0);
  }
  expect(startedFrom(source, june)).toEqual([]);

  const settings = first.getByRole("button", { name: "Open Messages from other bots for June" });
  await expect(settings).toBeVisible();
  await closed(null);
  await expect(settings).toHaveCount(0);
  await ask("June was asked.");
  await expect(lines(page)).toHaveCount(2);
  await expect(lines(page).last().locator(":scope > summary")).toHaveAccessibleName(
    `Messaged June: ${REQUEST}. Replied.`,
  );
  await expect(first.locator(":scope > summary")).toHaveAccessibleName(
    `Couldn't message June: ${REQUEST}. Not sent.`,
  );
  expect(startedFrom(source, june)).toHaveLength(1);

  // Removed, June is told apart from a bot that never was.
  expect((await e.wire.command("bot.remove", { botId: june, stopWork: true })).ok).toBe(true);
  await expect
    .poll(() => e.wire.shell()?.bots.find((bot) => bot.id === june)?.status)
    .toBe("removed");
  await ask("June is gone.");
  await expect(lines(page)).toHaveCount(3);
  const last = lines(page).last();
  await expect(last.locator(":scope > summary")).toHaveAccessibleName(
    `Couldn't message June: ${REQUEST}. Not sent.`,
  );
  await last.locator(":scope > summary").click();
  await expect(last).toContainText("June was removed.");
});

test("#4355: search names Pip as the sender of its message to June and of the brief of a task it started, and the person's own message as theirs", async ({
  page,
}) => {
  const pip = await e.bot("Pip");
  const june = await e.bot("June");
  await openMain(page, e, "Pip");
  const source = e.mainTask(pip);
  await send(
    page,
    "Steps: message June about the kestrel nest count; start a task about the kestrel feeder; reply Both asked.",
  );
  await expect(said(page, "Both asked.")).toHaveCount(1);
  for (const botId of [june, pip]) await startedTask(e, source, botId);

  const palette = page.getByTestId("search-palette");
  await page.keyboard.press("ControlOrMeta+K");
  await palette.getByRole("combobox", { name: "Search" }).fill("kestrel");
  await expect(palette.getByTestId("search-announcer")).not.toHaveText("");
  const found = palette.getByTestId("search-group-messages").getByRole("option");
  const row = (name: RegExp) => found.and(page.getByRole("option", { name }));
  await expect(found).toHaveCount(3);
  await expect(row(/^Message in .+, from Pip to June, .+: the kestrel nest count$/)).toHaveCount(1);
  await expect(row(/^Message in .+, from Pip, .+: the kestrel feeder$/)).toHaveCount(1);
  await expect(row(/^Message in Main, from you to Pip, .+: Steps: message June/)).toHaveCount(1);
});

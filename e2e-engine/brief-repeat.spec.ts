// Repeat this brief on the engine: a bot asked for a brief in its chat writes one with no routine
// behind it, and under it the person turns it into a brief routine that names this chat. The page
// is a viewer of a web host on an engine of this file's own (own-engine.ts). The web host's
// scripted agent writes the brief when asked for one.

import { expect, test } from "@playwright/test";
import { ASKED_BRIEF_TITLE } from "../apps/desktop/src/engine/scripted-agents.ts";
import type {
  BotRoutines,
  BridgeClientMessage,
  BridgeServerMessage,
  RoutineWrite,
} from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { schedule, seedBot, seedCommand, seedTask } from "./seed.ts";

const url = ownEngine();

test.use({ timezoneId: "America/New_York", locale: "en-US" });

test("#3604: a brief asked for in a chat is repeated there: one brief routine that names the chat, then paused", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Lapwing");
  const chat = await seedTask(url(), botId, "Morning catch-up");
  await openTask(page, url(), "Lapwing", "Morning catch-up");
  const field = page.getByTestId("composer-input");
  await field.fill("Write me a brief");
  await field.press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE })).toBeVisible();
  const repeat = transcript.getByTestId("message").getByTestId("repeat");
  await repeat.getByRole("button", { name: "Repeat this brief" }).click();
  const card = repeat.getByTestId("repeat-card");
  await expect(card.getByText("This chat", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(repeat.getByTestId("repeat-on")).toContainText("Lapwing sends this brief weekdays");
  await expect(card).toHaveCount(0);
  // As the engine keeps it: one brief routine, its runs in this chat, the phone told.
  const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(kept.routines).toHaveLength(1);
  expect(kept.routines[0]).toMatchObject({
    name: "Lapwing's brief",
    text: "Write my brief.",
    purpose: "brief",
    sharedSessionKey: chat,
    deliver: { chat: true, phone: true },
    enabled: true,
  });
  // No other is offered under it. Edit, then Turn off: paused, never deleted.
  await expect(repeat.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
  await repeat.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
  await repeat.getByTestId("repeat-card").getByRole("button", { name: "Turn off" }).click();
  await expect(repeat.getByTestId("repeat-paused")).toHaveText("Lapwing's brief is paused.Turn on");
  const paused = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(paused.routines).toHaveLength(1);
  expect(paused.routines[0]!.enabled).toBe(false);
});

test("#5962: Skip when nothing's new starts off, survives phone and schedule edits and can be turned off", async ({
  page,
}) => {
  const edits: unknown[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (command.type === "updateBriefRoutine") edits.push(command.edit);
      server.send(message);
    });
  });
  const botId = await seedBot(url(), "Plover");
  await seedTask(url(), botId, "Morning catch-up");
  await openTask(page, url(), "Plover", "Morning catch-up");
  const field = page.getByTestId("composer-input");
  await field.fill("Write me a brief");
  await field.press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE })).toBeVisible();
  const repeat = transcript.getByTestId("message").getByTestId("repeat");
  await repeat.getByRole("button", { name: "Repeat this brief" }).click();
  const card = repeat.getByTestId("repeat-card");
  await expect(card.getByText("This chat", { exact: true })).toBeVisible();
  const skip = card.getByRole("button", { name: "Skip when nothing's new" });
  await expect(skip).toBeVisible();
  await expect(skip).toHaveAccessibleDescription(
    "The first brief always comes. So does any brief Clawtrate can't check first.",
  );
  await expect(skip).toHaveAttribute("aria-pressed", "false");
  await skip.click();
  await card.getByRole("button", { name: "Turn on" }).click();
  const edit = repeat.getByTestId("repeat-on").getByRole("button", { name: "Edit" });
  const save = card.getByRole("button", { name: "Save" });
  await edit.click();
  await expect(skip).toHaveAttribute("aria-pressed", "true");
  const phone = card.getByRole("button", { name: "Phone notification" });
  await phone.click();
  await save.click();
  await expect(repeat).toContainText("Saved “Plover's brief”");
  await repeat.getByRole("button", { name: "Undo" }).click();
  await expect
    .poll(() => edits)
    .toEqual([{ deliver: { chat: true, phone: false } }, { deliver: { chat: true, phone: true } }]);
  await edit.click();
  await expect(phone).toHaveAttribute("aria-pressed", "true");
  await phone.click();
  await save.click();
  await edit.click();
  await expect(skip).toHaveAttribute("aria-pressed", "true");
  const changed = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(changed.routines[0]!.deliver).toEqual({ chat: true, phone: false, skipEmpty: true });
  await card.getByRole("button", { name: "Saturday" }).click();
  await save.click();
  await edit.click();
  await expect(skip).toHaveAttribute("aria-pressed", "true");
  await skip.click();
  await save.click();
  await edit.click();
  await expect(skip).toHaveAttribute("aria-pressed", "false");
  const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(kept.routines[0]!.deliver).toEqual({ chat: true, phone: false });
});

test("#3606: Undo of Turn on leaves a later edit in place on the engine", async () => {
  const botId = await seedBot(url(), "Warbler");
  const made = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "createBriefRoutine",
    stamp,
    commandId: "repeat-warble",
    input: {
      botId,
      name: "Morning",
      text: "Write my brief.",
      target: "other",
      schedule: schedule({ kind: "cron", expr: "30 7 * * 1-5", tz: "America/New_York" }),
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: true },
    },
  }));
  if (made.status !== "saved") throw new Error("Expected a saved routine");
  const { id } = made.routine;
  expect(made.change).toBe(id);
  const edit = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "updateBriefRoutine",
    id,
    stamp,
    edit: { name: "Weekdays" },
  }));
  if (edit.status !== "saved") throw new Error("Expected the later edit to be saved");
  expect(edit.change).toBeTruthy();
  expect(edit.change).not.toBe(made.change);
  expect(
    await seedCommand(url(), (stamp) => ({
      type: "readRoutineCreate",
      stamp,
      commandId: "repeat-warble",
    })),
  ).toBe(id);
  const undo = await seedCommand(url(), (stamp, state) => ({
    type: "removeRoutine",
    stamp,
    id,
    listedOn: state.connection.hello,
    ifChange: made.change,
  }));
  expect(undo).toEqual({ status: "refused", error: "the routine has changed since." });
  const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(kept.routines).toMatchObject([{ id, name: "Weekdays", change: edit.change }]);
});

// The first create reaches the engine after the card's receipt read, just before the
// retry arrives. Both answers come from the host, but the card sees only the second.
for (const [name, outcome, result] of [
  ["Heron", "same", "gets the same create receipt and writes nothing more"],
  ["Robin", "edit", "returns the first routine before a guarded edit"],
  ["Kestrel", "pause", "leaves a newer pause in place without promising a repeat"],
  ["Wren", "once", "leaves a one-time brief holding its chat"],
  ["Swift", "remove", "starts fresh once after a confirmed deletion"],
] as const)
  test(`#3606: retrying Turn on ${result}`, async ({ page }) => {
    const edit = outcome === "edit";
    const botId = await seedBot(url(), name);
    await seedTask(url(), botId, "Daily notes");
    const ids: (string | undefined)[] = [];
    const answers: RoutineWrite[] = [];
    const guards: (string | undefined)[] = [];
    const held: (() => void)[] = [];
    let delayList = false;
    await page.clock.setFixedTime(new Date());
    await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
      const server = ws.connectToServer();
      let first: BridgeClientMessage | undefined;
      let retry: BridgeClientMessage | undefined;
      ws.onMessage((message) => {
        const request = JSON.parse(String(message)) as BridgeClientMessage;
        const { command } = request;
        if (command.type === "updateBriefRoutine") guards.push(command.ifChange);
        if (command.type !== "createBriefRoutine") return server.send(message);
        ids.push(command.commandId);
        if (!first) {
          first = request;
          return ws.send(
            JSON.stringify({
              type: "result",
              id: request.id,
              ok: true,
              value: { status: "unknown", error: "The engine didn't answer." },
            }),
          );
        }
        // Deliver the fresh create's answer ahead of the list containing it.
        if (ids.length === 3) delayList = true;
        const replay = !retry;
        retry = request;
        server.send(replay ? JSON.stringify(first) : message);
      });
      server.onMessage(async (message) => {
        const answer = JSON.parse(String(message)) as BridgeServerMessage;
        if (delayList && answer.type !== "result") {
          held.push(() => ws.send(message));
          return;
        }
        if (
          answer.type === "result" &&
          answer.ok &&
          retry &&
          (answer.id === first?.id || answer.id === retry.id)
        ) {
          answers.push(answer.value as RoutineWrite);
          if (answer.id === first?.id) {
            if (outcome === "pause" || outcome === "remove" || outcome === "once") {
              // Another viewer acts after the original create and before its replay.
              const initial = answers[0];
              if (initial?.status !== "saved") throw new Error("Expected a saved routine");
              const at = new Date(Date.now() + 86_400_000).toISOString();
              const action = {
                pause: { type: "setRoutineEnabled", enabled: false },
                once: {
                  type: "updateBriefRoutine",
                  edit: { schedule: schedule({ kind: "at", at }) },
                },
                remove: { type: "removeRoutine" },
              }[outcome];
              const other = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
                ...action,
                id: initial.routine.id,
                listedOn: state.connection.hello,
                stamp,
              }));
              expect(other.status).toBe(outcome === "remove" ? "removed" : "saved");
            }
            return server.send(JSON.stringify(retry));
          }
        }
        ws.send(message);
      });
    });
    await openTask(page, url(), name, "Daily notes");
    const field = page.getByTestId("composer-input");
    await field.fill("Write me a brief");
    await field.press("Enter");
    // Start from the saved message. The live reply is replaced when the turn finishes.
    const repeat = page.getByTestId("message").getByTestId("repeat");
    await repeat.getByRole("button", { name: "Repeat this brief" }).click();
    const button = repeat.getByRole("button", { name: "Turn on" });
    await button.click();
    await expect(repeat.getByTestId("repeat-first")).toContainText("Not confirmed.");
    expect(ids).toEqual([expect.any(String)]);
    if (edit) await repeat.getByRole("button", { name: "Phone notification" }).click();
    await button.click();
    await expect.poll(() => answers.length).toBe(outcome === "remove" ? 3 : 2);
    expect(ids.slice(0, 2)).toEqual([ids[0], ids[0]]);
    const [first, again, fresh] = answers;
    if (first?.status !== "saved") throw new Error("Expected the first create to be saved");
    const { id } = first.routine;
    expect(
      await seedCommand(url(), (stamp) => ({
        type: "readRoutineCreate",
        stamp,
        commandId: ids[0],
      })),
    ).toBe(id);
    if (outcome === "pause" || outcome === "once") {
      const kept = await seedCommand<BotRoutines>(url(), () => ({
        type: "readBotRoutines",
        botId,
      }));
      if (outcome === "pause") {
        expect(kept.routines).toMatchObject([{ id, enabled: false }]);
        await expect(repeat).toContainText("Kestrel's brief is paused.");
      } else {
        expect(kept.routines).toMatchObject([{ id, schedule: { kind: "at" } }]);
        await expect(repeat).toContainText("Couldn't turn it on: it changed meanwhile.");
        await expect(repeat.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
      }
      expect(guards).toEqual([]);
      await expect(repeat).not.toContainText("Repeats ");
      await expect(repeat.getByRole("button", { name: "Undo" })).toHaveCount(0);
      return;
    }
    if (outcome === "remove") {
      expect(again?.status).toBe("deleted");
      expect(ids[2]).toBeTruthy();
      expect(ids[2]).not.toBe(ids[0]);
      if (fresh?.status !== "saved") throw new Error("Expected one fresh routine");
      expect(fresh.routine.id).not.toBe(id);
      await expect(repeat.getByRole("button", { name: "Undo" })).toBeVisible();
      delayList = false;
      for (const send of held) send();
    } else expect(again).toEqual(first);
    await expect(repeat.getByTestId("repeat-on")).toBeVisible();
    await expect(repeat.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(guards).toEqual(edit ? [id] : []);
    const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
    if (edit) expect(kept.routines).toMatchObject([{ id, deliver: { phone: false } }]);
    else expect(kept.routines).toEqual([fresh?.status === "saved" ? fresh.routine : first.routine]);
  });

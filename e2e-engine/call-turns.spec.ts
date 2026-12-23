// Calls on the scripted engine, both through the owner's commands and from the composer, and
// Dictate beside Call. The owner, listener, voice and agent use only this check's data. No device
// audio is involved.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type NameTaskInput,
  type ScriptStep,
  type TurnInput,
} from "../packages/agents/src/index.ts";
import {
  createEngineClient,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { SPOKEN_NOTE } from "../packages/engine/src/situation.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";

const SECRET = "owner-secret-e2e-call-turns-made-up-3d9b";
const BOT = "Brannock";
const ASKED = "What's on today?";
const REPLY = "You have two meetings today, at ten and at three.";
const SUBJECT = "Today's meetings";

/** An engine of this check's own with a scripted agent of every kind, its owner connected. */
async function callEngine(
  holdFailure?: Promise<void>,
  first?: ScriptStep[],
  second?: ScriptStep[],
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "call-turns-engine-")));
  const path = join(dir, "path");
  mkdirSync(path);
  const given: TurnInput[] = [];
  const named: NameTaskInput[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    look: async () => ({ found: true, signedIn: true }),
    async nameTask(input) {
      named.push(input);
      return SUBJECT;
    },
    async openSession(input) {
      // The call's reply first; any turn after it, a plain "Noted."
      const turns: ScriptStep[][] = [REPLY, "Noted.", "Noted.", "Noted."].map((words) => [
        { type: "say" as const, pieces: [words] },
      ]);
      if (first) turns[0] = first;
      if (second) turns[1] = second;
      if (holdFailure)
        turns[0] = [
          { type: "pause", ms: 1 },
          { type: "end", outcome: "failed", failure: { kind: "other" } },
        ];
      const session = await new ScriptedAgent({
        turns,
        ...(holdFailure && { clock: { sleep: () => holdFailure } }),
      }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          given.push(turn);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const stops: (() => Promise<unknown>)[] = [];
  const engine = await startEngine({
    home: join(dir, "engine"),
    ownerSecret: SECRET,
    agents: new Map(AGENTS.map((kind) => [kind, adapter])),
    env: { PATH: path },
    // No build has calls yet (`CALLS`).
    calls: true,
  });
  stops.push(() => engine.close());
  const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
  const owner = createEngineClient({
    credential: SECRET,
    open,
    readsProgress: true,
  }) as EngineClient;
  stops.unshift(async () => owner.stop());
  await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => owner.state.connection.status).toBe("connected");
  return {
    owner,
    given,
    named,
    /** The page, served by a web host on this engine as its owner's own app. */
    async openAsOwner(page: Page, holdStart = false) {
      const runtime = (await startHostRuntime({
        // Only a desktop window can hide while still following the task for its badge.
        kind: holdFailure ? "desktop" : "web",
        displayName: "Clawtrate Web",
        version: "0.2.0",
        engine: { port: engine.port, ownerSecret: SECRET, engineId: engine.engineId, dropped() {} },
      })) as EngineHostRuntime;
      stops.unshift(() => runtime.stop());
      // Hold only delivery to the page. The engine and host have already accepted the start.
      const answer = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      let started = false;
      if (holdStart) {
        const session = runtime.session.bind(runtime);
        runtime.session = (...args) => {
          const view = session(...args);
          const apply = view.apply.bind(view);
          view.apply = async (command) => {
            const result = await apply(command);
            if (command.type === "startCall") {
              started = true;
              await answer.promise;
            }
            if (started && command.type === "closeSession") closed.resolve();
            return result;
          };
          return view;
        };
      }
      const token = createAccessToken();
      const host = startWebHost({
        runtime,
        staticDir: process.env.CLAWTRATE_E2E_STATIC!,
        host: "127.0.0.1",
        port: 0,
        accessToken: token,
      });
      stops.unshift(() => host.close());
      await new Promise((listening) => host.server.once("listening", listening));
      const { port } = host.server.address() as AddressInfo;
      await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
      return {
        release: answer.resolve,
        closed: closed.promise,
        started: () => started,
        detach: () => runtime.detach(),
        reconnect: () =>
          runtime.reattach({ port: engine.port, ownerSecret: SECRET, engineId: engine.engineId }),
      };
    },
    async remove() {
      for (const stop of stops) await stop().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("#3340: words said on a call run a turn told they were spoken, fold under the call's row, and the call keeps what was heard and its subject", async ({
  page,
}) => {
  const engine = await callEngine();
  try {
    const { owner } = engine;
    const made = await owner.command("bot.create", {
      name: BOT,
      job: "Keeps the day's plan.",
      agent: "codex",
    });
    const botId = made.made[0]!;
    await expect.poll(() => owner.bot(botId)?.status, { timeout: 20_000 }).toBe("ready");
    const taskId = (await owner.command("task.create", { botId, title: "Today" })).made[0]!;
    const callId = (await owner.command("call.start", { taskId, speech: "local" })).made[0]!;
    await owner.command("message.send", { taskId, text: ASKED, call: { id: callId } });

    // The turn ran, its agent told the words were spoken and the reply will be read aloud.
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(1);
    expect(engine.given[0]).toMatchObject({ text: ASKED });
    expect(engine.given[0]!.context).toContain(SPOKEN_NOTE);

    // The app folds the exchange under the call's row: the call is on, and its words are not in
    // the chat as messages.
    await engine.openAsOwner(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
      .click();
    await page
      .getByRole("list", { name: `${BOT}'s tasks` })
      .getByTestId("task")
      .filter({ hasText: "Today" })
      .click();
    const transcript = page.getByTestId("transcript");
    const row = transcript.getByTestId("call-row");
    await expect(row).toHaveCount(1, { timeout: 20_000 });
    await expect(row).toContainText(`On a call with ${BOT}`);
    await expect(transcript.locator(".call-line").filter({ hasText: REPLY })).toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(transcript.locator(".turn").filter({ hasText: ASKED })).toHaveCount(0);
    await expect(transcript.locator(".turn").filter({ hasText: REPLY })).toHaveCount(0);

    // The person hung up partway through the reply: what they heard is kept, the reply stays
    // whole, the call is incomplete, and its subject is asked of the bot's agent.
    owner.follow(taskId);
    const replyOf = () =>
      owner
        .record(taskId)
        ?.messages.find((message) => message.role === "bot" && message.text === REPLY);
    await expect.poll(() => replyOf()?.id, { timeout: 20_000 }).toBeDefined();
    const reply = replyOf()!;
    await owner.command("call.heard", { callId, messageId: reply!.id, upTo: 18 });
    await owner.command("call.end", { callId });
    await expect.poll(() => engine.named.length, { timeout: 20_000 }).toBe(1);
    expect(engine.named[0]!.text).toContain(ASKED);
    expect(engine.named[0]!.text).toContain(REPLY);
    // The task as the engine serves it, read past its last message: the reply with what was heard
    // of it, and the call with its subject, incomplete.
    const served = async () => {
      const later = (await owner.command("message.send", {
        taskId,
        text: "Thanks, in writing",
      })) as { made: string[] };
      return later.made[0]!;
    };
    const typed = await served();
    const read = async () =>
      (await owner.read("task.history", { taskId, before: typed })) as {
        messages: { id: string; text: string; heardUpTo?: number }[];
        calls: { subject: string | null; incomplete: boolean }[];
      };
    await expect
      .poll(async () => (await read()).calls[0] ?? null, { timeout: 20_000 })
      .toMatchObject({ subject: SUBJECT, incomplete: true });
    const kept = (await read()).messages.find((message) => message.id === reply.id);
    expect(kept).toMatchObject({ text: REPLY, heardUpTo: 18 });
    // The page shows the ended call as one row with its subject and length; opened, who said what,
    // the reply up to where it was heard, and the call's facts. What was typed after it stays a
    // message in the chat.
    await expect(row).toContainText(`Call with ${BOT}`, { timeout: 20_000 });
    await expect(row.getByTestId("call-row-subject")).toHaveText(` · ${SUBJECT}`, {
      timeout: 20_000,
    });
    await expect(row.getByTestId("call-row-time")).toHaveText(/^\d+:\d\d$/);
    await expect(transcript.locator(".turn").filter({ hasText: "Thanks, in writing" })).toHaveCount(
      1,
    );
    await row.locator(".call-row-toggle").click();
    const body = row.getByTestId("call-row-body");
    await expect(body).toBeVisible();
    const lines = body.locator(".call-line");
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText("You");
    await expect(lines.nth(0)).toContainText(ASKED);
    await expect(lines.nth(1)).toContainText(BOT);
    await expect(lines.nth(1)).toContainText(REPLY.slice(0, 18).trimEnd());
    await expect(lines.nth(1)).not.toContainText(REPLY);
    await expect(lines.nth(1).getByTestId("call-line-cut")).toHaveText(" · cut off");
    await expect(body).toContainText("System voice");
    await expect(body).toContainText("Audio not saved");
    await expect(body).toContainText("Transcript kept in this task");
    await expect(body).toContainText("Incomplete: the call ended mid-sentence");
  } finally {
    await engine.remove();
  }
});

test("#3535: a call made from the screen on scripted listening and voice: Call, say something, hear the reply, hang up", async ({
  page,
}) => {
  const engine = await callEngine();
  try {
    const { owner } = engine;
    const made = await owner.command("bot.create", {
      name: BOT,
      job: "Keeps the day's plan.",
      agent: "codex",
    });
    const botId = made.made[0]!;
    await expect.poll(() => owner.bot(botId)?.status, { timeout: 20_000 }).toBe("ready");
    const taskId = (await owner.command("task.create", { botId, title: "Today" })).made[0]!;
    // The page gets the core's scripted listener and voice: no microphone, recognizer or voice.
    await page.addInitScript(() => {
      Object.assign(window, { clawtrateScriptedCall: "on" });
    });
    await engine.openAsOwner(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
      .click();
    await page
      .getByRole("list", { name: `${BOT}'s tasks` })
      .getByTestId("task")
      .filter({ hasText: "Today" })
      .click();
    const composer = page.getByTestId("composer");
    const call = composer.getByTestId("call");
    await expect(call).toHaveAttribute("title", `Call ${BOT}`, { timeout: 20_000 });
    await call.click();
    const state = page.getByTestId("call-state");
    await expect(state).toContainText("Listening", { timeout: 20_000 });
    await expect(page.getByTestId("call-hears")).toHaveText(`Mic on · only ${BOT} hears you`);
    // Said on the scripted listener: it goes to the engine as the task's message, in the call.
    const said = await page.evaluate(
      (words) =>
        (
          window as unknown as { clawtrateScriptedCall: { speech: { say(t: string): boolean } } }
        ).clawtrateScriptedCall.speech.say(words),
      ASKED,
    );
    expect(said).toBe(true);
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(1);
    expect(engine.given[0]).toMatchObject({ text: ASKED });
    expect(engine.given[0]!.context).toContain(SPOKEN_NOTE);
    // The reply is read aloud by the scripted voice, whole, then the call listens again.
    await expect(state).toContainText("Speaking", { timeout: 20_000 });
    const spoken = () =>
      page.evaluate(
        () =>
          (window as unknown as { clawtrateScriptedCall: { voice: { spoken: string[] } } })
            .clawtrateScriptedCall.voice.spoken,
      );
    expect(await spoken()).toEqual([REPLY]);
    await expect(state).toContainText("Listening", { timeout: 20_000 });
    // A reply to a typed message during this call stays in the chat and out of the voice.
    await composer.getByTestId("composer-input").fill("Also save the agenda");
    await composer.getByTestId("send").click();
    await expect(page.getByTestId("transcript").getByText("Noted.", { exact: true })).toBeVisible();
    expect(await spoken()).toEqual([REPLY]);
    expect(engine.given[1]!.context).not.toContain(SPOKEN_NOTE);
    await page.getByTestId("call-strip").getByRole("button", { name: "Hang up" }).click();
    await expect(composer.getByTestId("call-line")).toHaveText(
      "Call ended. The microphone is off.",
    );
    // The engine ended the call, whole, and its row is in the chat with what was said.
    owner.follow(taskId);
    await expect
      .poll(() => owner.record(taskId)?.calls?.[0]?.ended ?? null, { timeout: 20_000 })
      .toBe("hung-up");
    expect(owner.record(taskId)!.calls![0]!.incomplete).toBe(false);
    const row = page.getByTestId("transcript").getByTestId("call-row");
    await expect(row).toContainText(`Call with ${BOT}`, { timeout: 20_000 });
    await row.locator(".call-row-toggle").click();
    const lines = row.locator(".call-line");
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText(ASKED);
    await expect(lines.nth(1)).toContainText(REPLY);
    await expect(row.getByTestId("call-line-cut")).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});

for (const exit of ["reconnect", "task switch", "reload", "renderer loss"] as const) {
  for (const pending of [false, true]) {
    test(`#3535: ${exit} releases the device's call ${pending ? "with the start answer delayed" : "while listening"}`, async ({
      page,
    }) => {
      const engine = await callEngine();
      try {
        const { owner } = engine;
        const botId = (
          await owner.command("bot.create", {
            name: BOT,
            job: "Keeps the day's plan.",
            agent: "codex",
          })
        ).made[0]!;
        await expect.poll(() => owner.bot(botId)?.status, { timeout: 20_000 }).toBe("ready");
        const task = async (title: string) =>
          (await owner.command("task.create", { botId, title })).made[0]!;
        const today = await task("Today");
        const tomorrow = await task("Tomorrow");
        owner.follow(today);
        const record = () => owner.record(today)?.calls?.[0];
        await page.addInitScript((abrupt) => {
          Object.assign(window, { clawtrateScriptedCall: "on" });
          if (abrupt)
            window.addEventListener("pagehide", (event) => event.stopImmediatePropagation(), true);
        }, exit === "renderer loss");
        const host = await engine.openAsOwner(page, pending);
        await page
          .getByTestId("bot-list")
          .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
          .click();
        const choose = (title: string) =>
          page
            .getByRole("list", { name: `${BOT}'s tasks` })
            .getByTestId("task")
            .filter({ hasText: title })
            .click();
        await choose("Today");
        await page.getByTestId("composer").getByTestId("call").click();
        if (pending) await expect.poll(host.started).toBe(true);
        else await expect(page.getByTestId("call-state")).toContainText("Listening");
        await expect.poll(() => record()?.ended).toBe(null);
        const id = record()!.id;
        if (exit === "reconnect") {
          // This observer keeps the device connected so the engine's drop timer cannot end it.
          host.detach();
          await expect(page.getByTestId(pending ? "call-calling" : "call-strip")).toHaveCount(0);
          expect(record()?.ended).toBeNull();
          await host.reconnect();
        } else if (exit === "task switch") {
          await choose("Tomorrow");
          if (pending) await host.closed;
        } else if (exit === "reload") await page.reload();
        else await page.close();
        host.release();
        await expect.poll(() => record()?.ended).toBe("hung-up");
        expect(record()?.id).toBe(id);
        const next = await owner.command("call.start", { taskId: tomorrow, speech: "local" });
        expect(next.made).toHaveLength(1);
      } finally {
        await engine.remove();
      }
    });
  }
}

test("#3535: a hidden call leaves my words off the badge while the bot works, then counts a failure", async ({
  page,
}) => {
  const reply = Promise.withResolvers<void>();
  const engine = await callEngine(reply.promise);
  try {
    const { owner } = engine;
    const botId = (
      await owner.command("bot.create", {
        name: BOT,
        job: "Keeps the day's plan.",
        agent: "codex",
      })
    ).made[0]!;
    await expect.poll(() => owner.bot(botId)?.status, { timeout: 20_000 }).toBe("ready");
    await owner.command("task.create", { botId, title: "Today" });
    await page.addInitScript(() => {
      Object.assign(window, {
        clawtrateScriptedCall: "on",
        clawtrateTestBadge: (count: number) => Object.assign(window, { badge: count }),
      });
    });
    await engine.openAsOwner(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${BOT}(,|$)`) })
      .click();
    const task = page
      .getByRole("list", { name: `${BOT}'s tasks` })
      .getByTestId("task")
      .filter({ hasText: "Today" });
    await task.click();
    await page.getByTestId("composer").getByTestId("call").click();
    await expect(page.getByTestId("call-state")).toContainText("Listening");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const badge = () => page.evaluate(() => (window as unknown as { badge: number }).badge);
    await expect.poll(badge).toBe(0);
    expect(
      await page.evaluate(
        (words) =>
          (
            window as unknown as { clawtrateScriptedCall: { speech: { say(t: string): boolean } } }
          ).clawtrateScriptedCall.speech.say(words),
        ASKED,
      ),
    ).toBe(true);
    await expect.poll(() => engine.given.length).toBe(1);
    await expect(page.getByTestId("call-state")).toContainText("working");
    await expect(task).toHaveAttribute("data-status", "running");
    expect.soft(await badge()).toBe(0);
    reply.resolve();
    await expect(task).toHaveAttribute("data-status", "failed");
    await expect.poll(badge).toBe(1);
    await page.getByTestId("call-strip").getByRole("button", { name: "Hang up" }).click();
    await expect(page.getByTestId("call-strip")).toHaveCount(0);
    expect(await badge()).toBe(1);
  } finally {
    reply.resolve();
    await engine.remove();
  }
});

// #3878: Dictate and Call apart, on the same scripted listener. Each check has a bot of its own.
type ScriptedPage = {
  clawtrateScriptedCall: {
    speech: { say(text: string): boolean; readonly microphoneOn: boolean };
  };
};
const sayOnPage = (page: Page, words: string) =>
  page.evaluate(
    (words) => (window as unknown as ScriptedPage).clawtrateScriptedCall.speech.say(words),
    words,
  );
const microphoneOn = (page: Page) =>
  page.evaluate(
    () => (window as unknown as ScriptedPage).clawtrateScriptedCall.speech.microphoneOn,
  );

/** A bot named `name` with a task "Today", and the page on it with the scripted listener `scene`. */
async function openToday(
  engine: Awaited<ReturnType<typeof callEngine>>,
  page: Page,
  name: string,
  scene: "on" | "refused" = "on",
) {
  const { owner } = engine;
  const botId = (
    await owner.command("bot.create", { name, job: "Keeps the day's plan.", agent: "codex" })
  ).made[0]!;
  await expect.poll(() => owner.bot(botId)?.status, { timeout: 20_000 }).toBe("ready");
  const taskId = (await owner.command("task.create", { botId, title: "Today" })).made[0]!;
  owner.follow(taskId);
  await page.addInitScript((scene) => {
    Object.assign(window, { clawtrateScriptedCall: scene });
  }, scene);
  await engine.openAsOwner(page);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await page
    .getByRole("list", { name: `${name}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: "Today" })
    .click();
  return { taskId, calls: () => owner.record(taskId)?.calls ?? [] };
}

test("#3878: Dictate fills the box with words to edit and sends nothing; the person sends, and no call starts", async ({
  page,
}) => {
  const engine = await callEngine();
  try {
    const bot = "Halloran";
    const today = await openToday(engine, page, bot);
    const composer = page.getByTestId("composer");
    const field = composer.getByTestId("composer-input");
    await expect(composer.getByTestId("call")).toHaveAttribute("title", `Call ${bot}`, {
      timeout: 20_000,
    });
    await composer.getByRole("button", { name: "Dictate", exact: true }).click();
    const bar = composer.getByRole("group", { name: "Dictation" });
    await expect(bar).toContainText("Dictating");
    // The line above the bar says where the words go, and the bar is described by it.
    const local = composer.getByTestId("dictation-local");
    await expect(local).toHaveText(
      "Speech becomes text on this Mac. Nothing is sent until you send it.",
    );
    await expect(bar).toHaveAccessibleDescription(
      "Speech becomes text on this Mac. Nothing is sent until you send it.",
    );
    // The bar stands in for the row: Call can't be pressed during a dictation.
    await expect(composer.getByTestId("call")).toBeHidden();
    expect(await sayOnPage(page, "Move the review to Thursday")).toBe(true);
    await expect(composer.getByTestId("dictation-words")).toHaveText("Move the review to Thursday");
    await bar.getByRole("button", { name: "Done", exact: true }).click();
    await expect(field).toHaveValue("Move the review to Thursday");
    await expect(local).toHaveCount(0);
    expect(await microphoneOn(page)).toBe(false);
    // The words are the person's to edit; only Send sends them, once, as typed words.
    await field.press("End");
    await field.pressSequentially(" at noon");
    expect(engine.given).toEqual([]);
    await composer.getByTestId("send").click();
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(1);
    expect(engine.given[0]).toMatchObject({ text: "Move the review to Thursday at noon" });
    expect(engine.given[0]!.context).not.toContain(SPOKEN_NOTE);
    await expect(field).toHaveValue("");
    expect(today.calls()).toEqual([]);
  } finally {
    await engine.remove();
  }
});

test("#3878: a call is muted, unmuted and ended at once; a phrase cut off by Mute or by Hang up is never sent", async ({
  page,
}) => {
  const engine = await callEngine();
  try {
    const bot = "Ostrander";
    const today = await openToday(engine, page, bot);
    const composer = page.getByTestId("composer");
    await composer.getByTestId("call").click();
    const strip = page.getByTestId("call-strip");
    const state = page.getByTestId("call-state");
    const hears = page.getByTestId("call-hears");
    await expect(state).toContainText("Listening", { timeout: 20_000 });
    // While the call has the microphone, Dictate is not offered, and typing still is.
    await expect(composer.getByTestId("dictate")).toHaveCount(0);
    await expect(composer.getByTestId("composer-input")).toBeEditable();
    await strip.getByRole("button", { name: "Transcript" }).click();
    const hearing = page.getByTestId("call-sheet").getByTestId("call-hearing");

    // Muted part-way through a phrase: the microphone is off and the strip says so at once, and
    // the words heard so far are dropped.
    expect(await sayOnPage(page, "Book the small room for the design review")).toBe(true);
    await expect(hearing).toContainText("Book the");
    const mute = strip.getByRole("button", { name: "Mute" });
    await mute.click();
    expect(await microphoneOn(page)).toBe(false);
    await expect(state).toContainText("Muted");
    await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
    await expect(mute).toHaveAttribute("aria-pressed", "true");
    await expect(hearing).toHaveCount(0);
    expect(await sayOnPage(page, "Not heard")).toBe(false);

    // Unmuted: it listens again, and what is said now is sent, alone.
    await mute.click();
    await expect(state).toContainText("Listening");
    await expect(hears).toHaveText(`Mic on · only ${bot} hears you`);
    // The listener says it is ready a moment after it is asked again.
    await expect.poll(() => microphoneOn(page)).toBe(true);
    expect(await sayOnPage(page, ASKED)).toBe(true);
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(1);
    expect(engine.given[0]).toMatchObject({ text: ASKED });
    await expect(state).toContainText("Speaking", { timeout: 20_000 });
    await expect(state).toContainText("Listening", { timeout: 20_000 });

    // Hung up part-way through a phrase: the microphone is off and the call is over at once.
    expect(await sayOnPage(page, "Cancel the dentist on Friday morning")).toBe(true);
    await expect(hearing).toContainText("Cancel the");
    await strip.getByRole("button", { name: "Hang up" }).click();
    expect(await microphoneOn(page)).toBe(false);
    await expect(strip).toHaveCount(0);
    await expect(composer.getByTestId("call-line")).toHaveText(
      "Call ended. The microphone is off.",
    );
    await expect(composer.getByTestId("dictate")).toBeVisible();
    await expect.poll(() => today.calls()[0]?.ended ?? null, { timeout: 20_000 }).toBe("hung-up");
    expect(today.calls()[0]!.incomplete).toBe(true);

    // A typed message after it is the next thing the bot gets: neither cut phrase was ever sent.
    await composer.getByTestId("composer-input").fill("Thanks, that's all");
    await composer.getByTestId("send").click();
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(2);
    expect(engine.given.map((turn) => turn.text)).toEqual([ASKED, "Thanks, that's all"]);

    // The finished call is one row in the chat, which opens its transcript.
    const row = page.getByTestId("transcript").getByTestId("call-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(`Call with ${bot}`, { timeout: 20_000 });
    await row.locator(".call-row-toggle").click();
    const lines = row.locator(".call-line");
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText(ASKED);
    await expect(lines.nth(1)).toContainText(REPLY);
    await expect(row).not.toContainText("Book the");
    await expect(row).not.toContainText("Cancel the");
  } finally {
    await engine.remove();
  }
});

test("#3878: with the microphone refused, Dictate and Call say so, start nothing, and typing works", async ({
  page,
}) => {
  const engine = await callEngine();
  try {
    const bot = "Wickham";
    const today = await openToday(engine, page, bot, "refused");
    const composer = page.getByTestId("composer");
    const field = composer.getByTestId("composer-input");
    const line = composer.getByTestId("dictation-line");
    await expect(composer.getByTestId("call")).toHaveAttribute("title", `Call ${bot}`, {
      timeout: 20_000,
    });
    await composer.getByRole("button", { name: "Dictate", exact: true }).click();
    await expect(line).toHaveText("Clawtrate can’t use the microphone.");
    await expect(composer.getByRole("group", { name: "Dictation" })).toHaveCount(0);
    await expect(field).toBeFocused();
    await composer.getByTestId("call").click();
    await expect(line).toHaveText("Clawtrate can’t use the microphone.");
    await expect(page.getByTestId("call-strip")).toHaveCount(0);
    await expect(page.getByTestId("call-calling")).toHaveCount(0);
    expect(await microphoneOn(page)).toBe(false);
    // Typing is untouched: typed words go as an ordinary message.
    await field.fill("Typing instead");
    await composer.getByTestId("send").click();
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(1);
    expect(engine.given[0]).toMatchObject({ text: "Typing instead" });
    expect(engine.given[0]!.context).not.toContain(SPOKEN_NOTE);
    expect(today.calls()).toEqual([]);
  } finally {
    await engine.remove();
  }
});

test("#3878: muted while a typed message's turn runs, the strip says the bot can still answer, and once the turn ends that it waits", async ({
  page,
}) => {
  const reply = Promise.withResolvers<void>();
  const engine = await callEngine(reply.promise);
  try {
    const bot = "Penhallow";
    await openToday(engine, page, bot);
    const composer = page.getByTestId("composer");
    const state = page.getByTestId("call-state");
    const hears = page.getByTestId("call-hears");
    await composer.getByTestId("call").click();
    await expect(state).toContainText("Listening", { timeout: 20_000 });
    await page.getByTestId("call-strip").getByRole("button", { name: "Mute" }).click();
    await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
    // A typed message starts the bot's turn, which the engine holds: the bot is working on it.
    await composer.getByTestId("composer-input").fill("Check the gutters before the rain");
    await composer.getByTestId("send").click();
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(1);
    const stop = composer.getByRole("button", { name: `Stop ${bot}` });
    await expect(stop).toBeVisible();
    await expect(state).toContainText("Muted");
    await expect(hears).toHaveText(`You're muted · ${bot} can still answer`);
    expect(await microphoneOn(page)).toBe(false);
    // The turn ends: the bot is no longer working, and waits for the person.
    reply.resolve();
    await expect(stop).toHaveCount(0, { timeout: 20_000 });
    await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
    expect(await microphoneOn(page)).toBe(false);
    await page.getByTestId("call-strip").getByRole("button", { name: "Hang up" }).click();
    await expect(page.getByTestId("call-strip")).toHaveCount(0);
  } finally {
    reply.resolve();
    await engine.remove();
  }
});

for (const width of [1440, 390]) {
  test(`#3878 review: muted, a question the bot waits on holds a message sent for when it's done: the bot waits for you, at ${width}`, async ({
    page,
  }) => {
    const asked: ScriptStep[] = [
      {
        type: "ask",
        id: "gutter",
        kind: "question",
        prompt: "Which gutter first?",
        options: [
          { id: "front", label: "The front one" },
          { id: "back", label: "The back one" },
        ],
      },
      { type: "say", pieces: ["Cleared the one you chose."] },
    ];
    const engine = await callEngine(undefined, asked);
    try {
      const bot = `Trewint ${width}`;
      await openToday(engine, page, bot);
      // Opened from the sidebar, then at the width under test.
      await page.setViewportSize({ width, height: 900 });
      const composer = page.getByTestId("composer");
      const hears = page.getByTestId("call-hears");
      await composer.getByTestId("call").click();
      await expect(page.getByTestId("call-state")).toContainText("Listening", { timeout: 20_000 });
      await page.getByTestId("call-strip").getByRole("button", { name: "Mute" }).click();
      await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
      // A typed message: the bot asks a question and waits on it.
      await composer.getByTestId("composer-input").fill("Clear the gutters");
      await composer.getByTestId("send").click();
      await expect(page.getByRole("heading", { name: "Which gutter first?" })).toBeVisible({
        timeout: 20_000,
      });
      await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
      // Another, sent for when it's done: queued behind the question, which still holds both.
      const question = page.getByTestId("question-card");
      await expect(question).toHaveAttribute("data-state", "pending");
      await composer.getByTestId("composer-input").fill("Then sweep the path");
      await page.getByRole("button", { name: "How to send: Answer" }).click();
      const item = page.getByRole("menuitemradio", { name: "Send when it's done" });
      await (
        width < 500 ? item.or(page.getByRole("radio", { name: "Send when it's done" })) : item
      ).click();
      await composer.getByTestId("composer-input").press("Enter");
      await expect(page.getByTestId("shelf-row")).toContainText("Sends when it's done");
      await expect(question).toHaveAttribute("data-state", "pending");
      await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
      expect(await microphoneOn(page)).toBe(false);
      await page.getByTestId("call-strip").getByRole("button", { name: "Hang up" }).click();
      await expect(page.getByTestId("call-strip")).toHaveCount(0);
    } finally {
      await engine.remove();
    }
  });
}

for (const width of [1440, 390]) {
  test(`#3878 review: muted while a long reply is read aloud, a typed message that asks a question: the bot waits for you, at ${width}`, async ({
    page,
  }) => {
    const long: ScriptStep[] = [{ type: "say", pieces: [REPLY.repeat(8)] }];
    const asks: ScriptStep[] = [
      {
        type: "ask",
        id: "next-room",
        kind: "question",
        prompt: "Which room should I do next?",
        options: [
          { id: "hall", label: "The hall" },
          { id: "study", label: "The study" },
        ],
      },
      { type: "say", pieces: ["Done with that room."] },
    ];
    const engine = await callEngine(undefined, long, asks);
    try {
      const bot = `Carnelly ${width}`;
      const { taskId } = await openToday(engine, page, bot);
      // Opened from the sidebar, then at the width under test.
      await page.setViewportSize({ width, height: 900 });
      const composer = page.getByTestId("composer");
      const strip = page.getByTestId("call-strip");
      const hears = page.getByTestId("call-hears");
      await composer.getByTestId("call").click();
      await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
      // A long spoken reply, muted while it is read aloud.
      expect(await sayOnPage(page, ASKED)).toBe(true);
      await expect(strip).toHaveAttribute("data-phase", "speaking", { timeout: 20_000 });
      await strip.getByRole("button", { name: "Mute" }).click();
      await expect(hears).toHaveText(`You're muted · ${bot} can still answer`);
      // A typed follow-up: the bot asks a question and waits on it, the reply still read aloud.
      await composer.getByTestId("composer-input").fill("Check the other rooms too");
      await composer.getByTestId("send").click();
      await expect(page.getByRole("heading", { name: "Which room should I do next?" })).toBeVisible(
        { timeout: 20_000 },
      );
      await expect(page.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
      await expect
        .poll(() => engine.owner.record(taskId)?.requests[0]?.status, { timeout: 20_000 })
        .toBe("open");
      // The question comes first, while the earlier reply is still read aloud (about 27 seconds).
      await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
      await expect(strip).toHaveAttribute("data-phase", "speaking");
      expect(await microphoneOn(page)).toBe(false);
      await strip.getByRole("button", { name: "Hang up" }).click();
      await expect(strip).toHaveCount(0);
    } finally {
      await engine.remove();
    }
  });
}

for (const width of [1440, 390]) {
  test(`#3878 review: a question still open after Stop, while an earlier reply is read aloud: the bot waits for you, at ${width}`, async ({
    page,
  }) => {
    const long: ScriptStep[] = [{ type: "say", pieces: [REPLY.repeat(8)] }];
    const asks: ScriptStep[] = [
      {
        type: "ask",
        id: "next-shelf",
        kind: "question",
        prompt: "Which shelf should I clear first?",
        options: [
          { id: "top", label: "The top one" },
          { id: "low", label: "The low one" },
        ],
      },
      { type: "say", pieces: ["Cleared it."] },
    ];
    const engine = await callEngine(undefined, long, asks);
    try {
      const bot = `Tregony ${width}`;
      const { taskId } = await openToday(engine, page, bot);
      await page.setViewportSize({ width, height: 900 });
      const composer = page.getByTestId("composer");
      const strip = page.getByTestId("call-strip");
      const hears = page.getByTestId("call-hears");
      await composer.getByTestId("call").click();
      await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
      expect(await sayOnPage(page, ASKED)).toBe(true);
      await expect(strip).toHaveAttribute("data-phase", "speaking", { timeout: 20_000 });
      await strip.getByRole("button", { name: "Mute" }).click();
      await composer.getByTestId("composer-input").fill("Check the shelves too");
      await composer.getByTestId("send").click();
      await expect(
        page.getByRole("heading", { name: "Which shelf should I clear first?" }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
      // Stopped while the earlier reply is still read aloud: the question stays open.
      await composer.getByRole("button", { name: `Stop ${bot}` }).click();
      await expect
        .poll(() => engine.owner.record(taskId)?.turns.at(-1)?.status, { timeout: 20_000 })
        .toBe("stopped");
      await expect.poll(() => engine.owner.record(taskId)?.requests[0]?.status).toBe("open");
      await expect(page.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
      // Once this window has the stop too: it shows no Stop any more.
      await expect(composer.getByRole("button", { name: `Stop ${bot}` })).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(hears).toHaveText(`You're muted · ${bot} waits for you`);
      await expect(strip).toHaveAttribute("data-phase", "speaking");
      expect(await microphoneOn(page)).toBe(false);
      await strip.getByRole("button", { name: "Hang up" }).click();
      await expect(strip).toHaveCount(0);
    } finally {
      await engine.remove();
    }
  });
}

test("#3665: an open question lets the microphone go and says so; it is answered on its card, and then the call listens again", async ({
  page,
}) => {
  const asks: ScriptStep[] = [
    {
      type: "ask",
      id: "next-shelf",
      kind: "question",
      prompt: "Which shelf should I clear?",
      options: [
        { id: "top", label: "The top shelf" },
        { id: "low", label: "The low shelf" },
      ],
    },
    { type: "say", pieces: ["It is clear."] },
  ];
  const engine = await callEngine(undefined, asks);
  try {
    const { taskId } = await openToday(engine, page, "Penmarth");
    const strip = page.getByTestId("call-strip");
    const card = page.getByTestId("question-card");
    const hears = page.getByTestId("call-hears");
    await page.getByTestId("composer").getByTestId("call").click();
    await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
    expect(await sayOnPage(page, ASKED)).toBe(true);
    await expect(card).toHaveAttribute("data-state", "pending", { timeout: 20_000 });
    await expect.poll(() => engine.owner.record(taskId)?.requests[0]?.status).toBe("open");
    await expect(hears).toHaveText("Not listening · answer on the card");
    await expect(page.getByTestId("call-state")).toContainText("Waiting for you");
    expect(await microphoneOn(page)).toBe(false);
    // Naming an option aloud reaches nothing.
    const said = "The top shelf";
    expect(await sayOnPage(page, said)).toBe(false);
    await expect(card).toHaveAttribute("data-state", "pending");
    // Answered on its card, the turn goes on and ends; what was said was never sent.
    const request = engine.owner.record(taskId)!.requests[0]!;
    await engine.owner.command("request.answer", {
      requestId: request.id,
      turnId: request.turnId,
      answer: { optionId: "top" },
    });
    await expect
      .poll(() => engine.owner.record(taskId)?.turns.at(-1)?.status, { timeout: 20_000 })
      .toBe("finished");
    // The reply to what was said on the call is read, and the microphone comes back by itself.
    await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
    await expect(hears).toHaveText("Mic on · only Penmarth hears you");
    await expect.poll(() => microphoneOn(page)).toBe(true);
    expect(engine.given).toHaveLength(1);
    await strip.getByRole("button", { name: "Hang up" }).click();
    await expect(strip).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});

test("#3665: a call reads the bot's answer once its run is over, and never its note on the way to it", async ({
  page,
}) => {
  const note = "Let me look at your calendar.";
  const engine = await callEngine(undefined, [
    { type: "say", pieces: [note] },
    { type: "work", id: "look", kind: "command", title: "cat calendar.txt", status: "completed" },
    { type: "say", pieces: [REPLY] },
  ]);
  try {
    const { taskId } = await openToday(engine, page, "Lanyon");
    const strip = page.getByTestId("call-strip");
    await page.getByTestId("composer").getByTestId("call").click();
    await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
    expect(await sayOnPage(page, ASKED)).toBe(true);
    await expect(strip).toHaveAttribute("data-phase", "speaking", { timeout: 20_000 });
    await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
    // The engine keeps both as said on the call, the first as a note.
    const kept = engine.owner.record(taskId)!.messages.filter((each) => each.role === "bot");
    expect(kept.map((each) => [each.text, each.progress ?? false])).toEqual([
      [note, true],
      [REPLY, false],
    ]);
    const spoken = await page.evaluate(
      () =>
        (window as unknown as { clawtrateScriptedCall: { voice: { spoken: string[] } } })
          .clawtrateScriptedCall.voice.spoken,
    );
    expect(spoken).toEqual([REPLY]);
    await strip.getByRole("button", { name: "Hang up" }).click();
    await expect(strip).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});

test("#3665: while the bot answers the call says it isn't listening, and Stop reading stops the voice and listens again", async ({
  page,
}) => {
  const engine = await callEngine(undefined, [{ type: "say", pieces: [REPLY.repeat(8)] }]);
  try {
    const bot = "Tamsyn";
    const { taskId } = await openToday(engine, page, bot);
    const strip = page.getByTestId("call-strip");
    const hears = page.getByTestId("call-hears");
    const stop = page.getByRole("button", { name: "Stop reading" });
    await page.getByTestId("composer").getByTestId("call").click();
    await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
    await expect(stop).toHaveCount(0);
    expect(await sayOnPage(page, ASKED)).toBe(true);
    await expect(strip).toHaveAttribute("data-phase", "speaking", { timeout: 20_000 });
    await expect(hears).toHaveText(`Not listening · ${bot} is answering`);
    // The microphone stays open for the next turn, and hears nothing meanwhile.
    expect(await microphoneOn(page)).toBe(true);
    expect(await sayOnPage(page, "Talking over it")).toBe(false);
    await stop.click();
    await expect(strip).toHaveAttribute("data-phase", "listening", { timeout: 20_000 });
    await expect(stop).toHaveCount(0);
    await expect(strip.getByRole("button", { name: "Transcript" })).toBeFocused();
    // The engine keeps how far it was heard, and the call goes on to the next turn.
    await expect
      .poll(() => {
        const reply = engine.owner.record(taskId)?.messages.find((each) => each.role === "bot");
        return reply?.heardUpTo !== undefined && reply.heardUpTo < reply.text.length;
      })
      .toBe(true);
    expect(await sayOnPage(page, "And tomorrow?")).toBe(true);
    await expect.poll(() => engine.given.length, { timeout: 20_000 }).toBe(2);
    expect(engine.given[1]).toMatchObject({ text: "And tomorrow?" });
    await strip.getByRole("button", { name: "Hang up" }).click();
    await expect(strip).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});

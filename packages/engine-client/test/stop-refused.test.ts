// A Stop that didn't go through, as each app is told it: on the run it was for, in the refusal's own
// words, while that run goes on. The engine is real, and refuses a Stop of a turn it doesn't have.
import { describe, expect, it, vi } from "vitest";
import type { ScriptStep } from "@clawtrate/agents";
import { NOT_OPEN_IN_VIEW } from "@clawtrate/core";
import { MAX_STOP_ERRORS } from "../src/client.ts";
import { PING_AFTER_MS } from "../src/clock.ts";
import { OutcomeUnknownError } from "../src/errors.ts";
import { NOT_CONNECTED } from "../src/requests.ts";
import { WRITE_AGAIN_MS } from "../../engine/src/turns/runner.ts";
import { refuse } from "../../engine/test/full-disk.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";

const REFUSED = "That turn does not exist.";
const UNKNOWN =
  "Your bots' computer didn't confirm this. Check whether it changed before you try again.";

/**
 * Ada at work on a chat until `ends` or a Stop, and an app that has it open; each run ends with
 * `last`.
 */
async function atWork(last: ScriptStep = { type: "say", pieces: ["Done."] }) {
  const waits: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => waits.push(resolve));
  const turn = [{ type: "pause", ms: 1 } as const, last];
  const turns = Array.from({ length: MAX_STOP_ERRORS + 1 }, () => turn);
  const { address, clock: engineClock } = await engine(turns, { agent: { clock: { sleep } } });
  const wrong = { turn: false, silent: false, older: false };
  const me = await peer(address, {
    liveness: true,
    // A silent engine gets neither the Stop nor what asks whether it is there.
    withhold: (frame) => wrong.silent && (frame.kind === "turn.stop" || frame.t === "ping"),
    rewrite: (frame) => {
      if (wrong.turn && frame.kind === "turn.stop")
        (frame.payload as { turnId: string }).turnId = "gone";
    },
    // An older engine says it took a Stop it hasn't saved, which is nowhere in its record.
    reshape: (frame) => {
      if (!wrong.older || frame.t !== "result" || frame.kind !== "unconfirmed") return;
      delete frame.reason;
      delete frame.kind;
      Object.assign(frame, { ok: true, committed: false, sequence: 0, made: [] });
    },
  });
  const ada = await bot(me, "Ada");
  /** A chat with its run going on, or, with `waiting`, one that may wait for the runs before it. */
  const start = async (text: string, waiting = false) => {
    const { key } = await me.apply({ type: "createTask", botId: ada, text, label: null });
    await me.apply({ type: "openSession", key });
    const run = await until(me.client, (state) => {
      const last = state.transcripts[key]?.runs.at(-1);
      return (last?.state === "running" || (waiting && last?.state === "queued")) && last;
    });
    return { key, runId: run.id };
  };
  const one = await start("Water the ferns");
  const runOf = ({ key, runId }: typeof one) =>
    me.client.state.transcripts[key]?.runs.find((run) => run.id === runId);
  const stop = ({ key, runId }: typeof one) => me.apply({ type: "stopRun", key, runId });
  return {
    ...{ address, engineClock, me, wrong, start, one, runOf, stop },
    ends: () => waits.splice(0).forEach((resolve) => resolve()),
    /** A Stop the engine never gets, given up on; then the engine is back and the chat caught up. */
    async unanswered(it: typeof one) {
      wrong.silent = true;
      let answered = false;
      const unknown = expect(stop(it).finally(() => (answered = true))).rejects.toThrow(UNKNOWN);
      // Each connection is let go for its silence; the Stop is sent once more on the next one.
      while (!answered) {
        me.clock.advance(PING_AFTER_MS);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await unknown;
      wrong.silent = false;
      me.clock.advance(60_000);
      await connected(me.client);
      await until(me.client, (state) => state.transcripts[it.key]?.behind !== true);
    },
    ended: ({ key, runId }: typeof one) =>
      until(me.client, (state) => {
        const run = state.transcripts[key]?.runs.find((each) => each.id === runId);
        return run !== undefined && run.endedAt !== null && run;
      }),
  };
}

describe("a Stop that didn't go through", () => {
  it("#8250: outside an open chat, Stop takes only a run shown in that chat's transcript", async () => {
    const { me, one, stop, runOf, ended } = await atWork();
    await me.apply({ type: "closeSession", key: one.key });
    await expect(stop(one)).rejects.toThrow(NOT_OPEN_IN_VIEW);

    me.client.follow(one.key, true);
    await until(me.client, () => runOf(one));
    await expect(stop({ ...one, runId: "other" })).rejects.toThrow(NOT_OPEN_IN_VIEW);
    await expect(stop({ ...one, key: "other" })).rejects.toThrow(NOT_OPEN_IN_VIEW);
    await stop(one);
    expect((await ended(one)).state).toBe("stopped");
    me.client.unfollow(one.key, true);
  });

  it("#1313: is told on its run in the engine's words, each time anew, until a Stop takes", async () => {
    const { me, wrong, one, runOf, stop, ended } = await atWork();
    wrong.turn = true;
    await expect(stop(one)).rejects.toThrow(REFUSED);
    expect(runOf(one)).toMatchObject({
      state: "running",
      stopRequestedAt: null,
      stopError: REFUSED,
    });
    expect(runOf(one)).not.toHaveProperty("stopUnconfirmed");

    // Pressed again, the old words go before the new ones come.
    const at = runOf(one)!.stopErrorAt!;
    me.clock.advance(1_000);
    const told: (string | null | undefined)[] = [];
    const unsubscribe = me.client.store.subscribe(() => told.push(runOf(one)?.stopError));
    await expect(stop(one)).rejects.toThrow(REFUSED);
    unsubscribe();
    expect(told[0]).toBeNull();
    expect(told.at(-1)).toBe(REFUSED);
    // The same words, and another refusal: who dismissed the first is told of this one.
    expect(runOf(one)!.stopErrorAt).toBe(at + 1_000);

    wrong.turn = false;
    await stop(one);
    expect(await ended(one)).toMatchObject({ state: "stopped", stopError: null });
  });

  it("#1313: is told of its own chat, also while another one is open, and is over once the run ends by itself", async () => {
    const { me, wrong, start, one, runOf, stop, ends, ended } = await atWork();
    const two = await start("Sweep the shed");
    wrong.turn = true;
    // The person goes to the other chat before the engine has answered.
    me.hold.when = (frame) => frame.t === "result" && frame.ok === false;
    const refused = expect(stop(one)).rejects.toThrow(REFUSED);
    await vi.waitFor(() => expect(me.hold.frames).toHaveLength(1));
    await me.apply({ type: "closeSession", key: one.key });
    me.hold.when = null;
    me.hold.frames.forEach((frame) => frame.deliver());
    await refused;
    expect(runOf(two)!.stopError).toBeNull();
    await me.apply({ type: "openSession", key: one.key });
    await until(me.client, () => runOf(one)?.stopError === REFUSED);
    expect(runOf(two)!.stopError).toBeNull();
    ends();
    expect(await ended(one)).toMatchObject({ state: "completed", stopError: null });

    // A Stop pressed just as the run ended is no refusal, whatever the answer is.
    await expect(stop(one)).rejects.toThrow(REFUSED);
    expect(runOf(one)!.stopError).toBeNull();
    wrong.turn = false;
    await stop(one);
    expect(runOf(one)!.stopError).toBeNull();

    // The chat's next run has nothing of it.
    await me.apply({
      ...{ type: "sendMessage", key: one.key, text: "And the mint", mode: "auto" },
      attachmentIds: [],
    });
    const next = await until(me.client, (state) => state.transcripts[one.key]?.runs[1]);
    expect(next.stopError).toBeNull();
  });

  it("#1313: is told with no connection, and not when only its answer was lost and it stopped the run after all", async () => {
    const { me, one, runOf, stop, ended } = await atWork();
    me.cut.after = (frame) => frame.kind === "turn.stop";
    const cut = stop(one);
    await until(me.client, (state) => state.connection.status === "reconnecting");
    // Never sent: there is no engine to take it.
    await expect(stop(one)).rejects.toThrow(NOT_CONNECTED);
    expect(runOf(one)!.stopError).toBe(NOT_CONNECTED);
    me.clock.advance(60_000);
    await connected(me.client);
    await cut;
    expect(await ended(one)).toMatchObject({ state: "stopped", stopError: null });
  });

  it("#1313: isn't told of one the engine took, though the connection went before what it did came", async () => {
    const { me, one, runOf, stop } = await atWork();
    let answers = 0;
    me.hold.when = (frame) => {
      if (frame.t === "result") answers += 1;
      return frame.t !== "result";
    };
    const taken = expect(stop(one)).rejects.toThrow(UNKNOWN);
    await vi.waitFor(() => expect(answers).toBe(1));
    // The answer is handed over on the loop's next turn; the shell that shows the Stop never is.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise(setImmediate);
    me.client.suspend();
    await taken;
    expect(runOf(one)).toMatchObject({ state: "running", stopError: null });
  });

  it("#1313: isn't told of one given up because the person left the engine, once they are back", async () => {
    const { address, me, wrong, one, runOf, stop } = await atWork();
    wrong.silent = true;
    const left = expect(stop(one)).rejects.toThrow();
    const isStop = (frame: Record<string, unknown>) => frame.kind === "turn.stop";
    await vi.waitFor(() => expect(me.sockets.at(-1)!.sent.some(isStop)).toBe(true));
    // Away and back in one step: the Stop is given up on only after both.
    me.client.disconnect();
    const back = me.client.connect({ url: address });
    await left;
    wrong.silent = false;
    await back;
    await connected(me.client);
    await me.apply({ type: "openSession", key: one.key });
    await until(me.client, () => runOf(one));
    expect(runOf(one)).toMatchObject({ state: "running", stopError: null });
  });

  it("#1313: is kept for a few runs at once, the latest ones", async () => {
    const { me, wrong, start, one, runOf, stop } = await atWork();
    wrong.turn = true;
    const refused = async (each: typeof one) => {
      await expect(stop(each)).rejects.toThrow(REFUSED);
      await me.apply({ type: "closeSession", key: each.key });
      return each;
    };
    const all = [await refused(one)];
    while (all.length <= MAX_STOP_ERRORS) all.push(await refused(await start("A chore", true)));
    // Opened again, each chat shows what is kept.
    const kept: (string | null)[] = [];
    for (const each of all) {
      await me.apply({ type: "openSession", key: each.key });
      kept.push((await until(me.client, () => runOf(each))).stopError);
      await me.apply({ type: "closeSession", key: each.key });
    }
    expect(kept).toEqual([null, ...Array.from({ length: MAX_STOP_ERRORS }, () => REFUSED)]);
  });

  it("#1313: is marked as unconfirmed where no answer came, and stays on the run that is still going", async () => {
    const { me, wrong, one, runOf, stop, unanswered } = await atWork();
    await unanswered(one);
    expect(runOf(one)).toMatchObject({
      ...{ state: "running", stopError: UNKNOWN, stopUnconfirmed: true },
    });

    // The next one is refused outright: the run is known to go on.
    wrong.turn = true;
    await expect(stop(one)).rejects.toThrow(REFUSED);
    expect(runOf(one)!.stopError).toBe(REFUSED);
    expect(runOf(one)).not.toHaveProperty("stopUnconfirmed");
    expect(me.client.state.connection.status).toBe("connected");
  });

  const over = (run: unknown) => {
    expect(run).toMatchObject({ stopError: null });
    expect(run).not.toHaveProperty("stopUnconfirmed");
  };

  it.each([
    ["", false],
    [", also where an older engine says that it took it", true],
  ])(
    "#8691: is unconfirmed until the engine has saved it, and can be pressed again%s",
    async (_, older) => {
      const { engineClock, me, wrong, one, runOf, stop, ended } = await atWork();
      wrong.older = older;
      const room = refuse((command) => command !== undefined);
      for (let press = 0; press < 2; press += 1) {
        await expect(stop(one)).rejects.toThrow(OutcomeUnknownError);
        expect(runOf(one)).toMatchObject({
          ...{ state: "running", stopError: UNKNOWN, stopUnconfirmed: true },
        });
      }
      room();
      engineClock.advance(WRITE_AGAIN_MS);
      const run = await ended(one);
      expect(run.state).toBe("stopped");
      over(run);
      expect(me.client.state.connection.status).toBe("connected");
    },
  );

  it("#1313: is over with an unconfirmed run that then finished, and a Stop of it again leaves the run that started since", async () => {
    const { me, one, runOf, stop, unanswered, ends, ended } = await atWork();
    await unanswered(one);
    ends();
    const run = await ended(one);
    expect(run.state).toBe("completed");
    over(run);

    await me.apply({
      ...{ type: "sendMessage", key: one.key, text: "And the mint", mode: "auto" },
      attachmentIds: [],
    });
    const next = await until(me.client, (state) => {
      const last = state.transcripts[one.key]?.runs[1];
      return last?.state === "running" && last;
    });
    // As a Try again pressed before the app heard of the end sends it.
    await stop(one);
    // The engine has answered another call since, and the newer run goes on.
    await me.client.read("bot.commands", { botId: me.client.state.bots[0]!.id });
    expect(runOf({ key: one.key, runId: next.id })).toMatchObject({
      ...{ state: "running", stopRequestedAt: null, stopError: null },
    });
    ends();
    expect(await ended({ key: one.key, runId: next.id })).toMatchObject({ state: "completed" });
  });

  it("#1313: is over with an unconfirmed run that then failed", async () => {
    const failure = { kind: "other", message: "The disk is full." } as const;
    const { one, unanswered, ends, ended } = await atWork({
      ...{ type: "end", outcome: "failed", failure },
    });
    await unanswered(one);
    ends();
    const run = await ended(one);
    expect(run.state).toBe("failed");
    over(run);
  });

  it("#1313: is over with an unconfirmed run that another device stopped", async () => {
    const { address, one, unanswered, ended } = await atWork();
    await unanswered(one);
    const other = await peer(address);
    await connected(other.client);
    await other.client.command("turn.stop", { turnId: one.runId });
    const run = await ended(one);
    expect(run.state).toBe("stopped");
    over(run);
  });

  it("#1313: is over with an unconfirmed run that ended while the app was away", async () => {
    const { address, me, one, runOf, unanswered, ends, ended } = await atWork();
    await unanswered(one);
    me.client.pause();
    const other = await peer(address);
    await connected(other.client);
    await other.apply({ type: "openSession", key: one.key });
    ends();
    await until(other.client, (state) => state.transcripts[one.key]?.runs[0]?.endedAt != null);
    expect(runOf(one)).toMatchObject({ state: "running", stopUnconfirmed: true });
    me.client.retry();
    const run = await ended(one);
    expect(run.state).toBe("completed");
    over(run);
  });
});

it("#6218: a Stop of a run that only waits leaves its message in the chat, on each device and after a reconnect", async () => {
  const { address, me, one, stop, ended } = await atWork();
  const { key } = one;
  const text = "And the roses";
  await me.apply({ type: "sendMessage", key, text, mode: "queue", attachmentIds: [] });
  const waits = await until(me.client, (state) =>
    state.transcripts[key]?.runs.find((run) => run.state === "queued"),
  );
  const other = await peer(address);
  await connected(other.client);
  await other.apply({ type: "openSession", key });
  await until(other.client, (state) => state.transcripts[key]?.runs.length === 2);

  // As two apps that still show it at work.
  const it = { key, runId: waits.id };
  await Promise.all([stop(it), other.apply({ type: "stopRun", ...it })]);
  expect(await ended(it)).toMatchObject({ state: "stopped" });
  other.client.pause();
  other.client.retry();
  await connected(other.client);
  for (const { client } of [me, other]) {
    const { items, outbox } = await until(client, (state) => {
      const chat = state.transcripts[key];
      return chat?.runs[1]?.state === "stopped" && chat;
    });
    expect(outbox).toEqual([]);
    const said = items.flatMap((item) =>
      item.role === "user"
        ? item.blocks.map((block) => (block.kind === "text" ? block.text : block.kind))
        : [],
    );
    expect(said).toEqual(["Water the ferns", text]);
  }
});

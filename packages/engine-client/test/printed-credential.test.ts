// A bot that prints this device's own token for the engine, against a real engine in this process
// with its scripted agent (#1993). The client holds that token to reconnect, so it hides it as
// "•••" in what it hands the screens: an action's output, its Raw, the task's preview, a search
// snippet, the message itself and a routine run's conversation. Anything else that looks like a key
// stays as printed.
import type { ScriptStep } from "@clawtrate/agents";
import { HELD_MARK } from "@clawtrate/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { createEngineClient, type EngineSocket, type PairedDevice } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until } from "./engine.ts";

/** Made up: a key in a config file, which this device doesn't hold. */
const FAKE = "sk-test-FAKE0000000000000000";

/** A paired device's client, its bot, and the token its bot's next turn prints beside `FAKE`. */
async function printing() {
  const turn: ScriptStep[] = [];
  const e = await engine([turn]);
  const owner = await peer(e.address);
  await connected(owner.client);
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const { token } = await new Promise<PairedDevice>((resolve) => {
    const phone = createEngineClient({
      pair: { code, name: "Phone" },
      onPaired: resolve,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => phone.stop());
    void phone.connect({ url: e.address });
  });
  turn.push(
    {
      type: "work",
      id: "w1",
      kind: "command",
      title: `cat config.toml # ${token}`,
      input: { command: "cat config.toml" },
      detail: `token = "${token}"\napi_key = "${FAKE}"`,
      status: "completed",
    },
    { type: "say", pieces: [`Your token is ${token} and the key is ${FAKE}.`] },
  );
  const me = await peer(e.address, { credential: token });
  const botId = await bot(me);
  return { me, botId, token };
}

/** A task on a paired device whose bot printed the device's own token beside `FAKE`. */
async function printed() {
  const { me, botId, token } = await printing();
  const { key } = await me.apply({ type: "newTask", botId, label: "Config" });
  await me.apply({ type: "openSession", key });
  await me.apply({
    type: "sendMessage",
    key,
    text: "Read the config",
    mode: "auto",
    attachmentIds: [],
  });
  const step = await until(me.client, (state) =>
    state.transcripts[key]?.runs
      .flatMap((run) => run.steps)
      .find((each) => each.kind === "tool" && each.status === "done"),
  );
  return { me, botId, key, step, token };
}

const SAID = `Your token is ${HELD_MARK} and the key is ${FAKE}.`;

describe("F-689: a bot that prints this device's own token for the engine", () => {
  it("F-689: shows it as ••• in the action's title and output, and an unrelated key as printed", async () => {
    const { step } = await printed();
    expect(step.title).toBe(`cat config.toml # ${HELD_MARK}`);
    expect(step.result?.text).toBe(`token = "${HELD_MARK}"\napi_key = "${FAKE}"`);
  });

  it("F-689: shows it as ••• in the action's Raw", async () => {
    const { me, key, step, token } = await printed();
    const read = await me.apply({ type: "readStepRaw", key, stepId: step.id });
    expect(read?.status).toBe("available");
    const raw = JSON.stringify(read);
    expect(raw).not.toContain(token);
    expect(raw).toContain(`token = \\"${HELD_MARK}\\"`);
    expect(raw).toContain(FAKE);
  });

  it("F-689: shows it as ••• in the bot's message and the task's preview", async () => {
    const { me, botId, key } = await printed();
    const preview = await until(
      me.client,
      (state) =>
        state.tasksByBot[botId]?.find(
          (task) => task.key === key && task.preview?.startsWith("Your token"),
        )?.preview,
    );
    expect(preview).toBe(SAID);
    const said = me.client.state.transcripts[key]!.items.flatMap((item) =>
      item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
    );
    expect(said).toContain(SAID);
  });

  it("F-689: shows it as ••• in a search snippet, also when the token is what was searched", async () => {
    const { me, key, token } = await printed();
    await until(me.client, (state) => state.transcripts[key]?.items.some((item) => item.runId));
    for (const query of ["the key", token]) {
      const found = await me.apply({ type: "searchMessages", query, botId: null });
      expect(found.hits.map((hit) => hit.snippet)).toEqual([SAID]);
    }
  });

  it("F-689: shows it as ••• in a routine run's conversation", async () => {
    const { me, botId } = await printing();
    await until(me.client, (state) => state.routines.status === "loaded");
    const made = await me.apply({
      type: "createRoutine",
      input: {
        botId,
        name: "Config check",
        text: "Read the config",
        schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
        target: "isolated",
        delivery: "none",
      },
      key: "draft-1",
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    const { id } = made.routine;
    const listedOn = me.client.state.routines.listedOn;
    await me.apply({ type: "runRoutineNow", id, listedOn, stamp: stamp(me.client) });
    const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
    const { sessionKey, runId, runAt } = runs[0]!;
    // Followed until the turn is done, so the run's conversation holds the bot's answer.
    await me.apply({ type: "openSession", key: sessionKey! });
    await until(me.client, (state) =>
      state.transcripts[sessionKey!]?.items.some((item) => item.role === "assistant"),
    );
    await me.apply({ type: "closeSession", key: sessionKey! });
    const read = await me.apply({ type: "readRunConversation", id, runId, runAt, sessionKey });
    if (read.status !== "kept") throw new Error(`not kept: ${JSON.stringify(read)}`);
    const said = read.items.flatMap((item) =>
      item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])),
    );
    expect(said).toEqual([SAID]);
  });
});

// A bot that prints this device's own token for the engine, against a real engine in this process
// with its scripted agent (#1993). The client holds that token to reconnect, so it hides it as
// "•••" in what it hands the screens: an action's output, its Raw, the task's preview, a search
// snippet and the message itself. Anything else that looks like a key stays as printed.
import type { ScriptStep } from "@clawtrate/agents";
import { HELD_MARK } from "@clawtrate/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { createEngineClient, type EngineSocket, type PairedDevice } from "../src/index.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";

/** Made up: a key in a config file, which this device doesn't hold. */
const FAKE = "sk-test-FAKE0000000000000000";

/** A task on a paired device whose bot printed the device's own token beside `FAKE`. */
async function printed() {
  const turn: ScriptStep[] = [];
  const e = await engine([turn]);
  const owner = await peer(e.address);
  await connected(owner.client);
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const { token } = await new Promise<PairedDevice>((resolve) => {
    const pairing = createEngineClient({
      pair: { code, name: "Phone" },
      onPaired: resolve,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => pairing.stop());
    void pairing.connect({ url: e.address });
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
});

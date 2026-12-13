// Where a credential a bot prints shows on the engine, against a real engine in this process with
// its scripted agent (#1993). The client holds only its own credential for the engine, never one a
// bot reads from its folder, so it has nothing to hide this one with: each place shows it as the
// engine recorded it.
import type { ScriptStep } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, SECRET, until } from "./engine.ts";

/** Made up: a key in a config file the bot prints. */
const FAKE = "sk-test-FAKE0000000000000000";

const TURN: ScriptStep[] = [
  {
    type: "work",
    id: "w1",
    kind: "command",
    title: "cat config.toml",
    input: { command: "cat config.toml" },
    detail: `api_key = "${FAKE}"`,
    status: "completed",
  },
  { type: "say", pieces: [`The key in config.toml is ${FAKE}.`] },
];

async function printed() {
  const e = await engine([TURN]);
  const me = await peer(e.address);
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
  return { me, botId, key, step };
}

describe("a credential a bot prints, on the engine", () => {
  it("the client holds only its own credential for the engine", async () => {
    const { me } = await printed();
    const sent = me.sockets.flatMap((socket) => socket.sent);
    expect(JSON.stringify(sent)).toContain(SECRET);
    expect(JSON.stringify(sent)).not.toContain(FAKE);
  });

  it("shows in an action's tool output as recorded", async () => {
    const { step } = await printed();
    expect(step.result?.text).toBe(`api_key = "${FAKE}"`);
  });

  it("shows in an action's raw view as recorded", async () => {
    const { me, key, step } = await printed();
    const read = await me.apply({ type: "readStepRaw", key, stepId: step.id });
    expect(read?.status).toBe("available");
    expect(JSON.stringify(read)).toContain(FAKE);
  });

  it("shows in the task's preview once the bot repeats it in a message", async () => {
    const { me, botId, key } = await printed();
    const preview = await until(
      me.client,
      (state) =>
        state.tasksByBot[botId]?.find((task) => task.key === key && task.preview?.includes(FAKE))
          ?.preview,
    );
    expect(preview).toContain(FAKE);
  });

  it("shows in a search result for a message that repeats it; tool output is not searched", async () => {
    const { me, key } = await printed();
    await until(me.client, (state) =>
      state.transcripts[key]?.items.some((item) =>
        item.blocks.some((block) => block.kind === "text" && block.text.includes(FAKE)),
      ),
    );
    const found = await me.apply({ type: "searchMessages", query: FAKE, botId: null });
    expect(found.hits.map((hit) => hit.snippet)).toEqual([
      expect.stringContaining(FAKE) as unknown as string,
    ]);
    const output = await me.apply({ type: "searchMessages", query: "api_key", botId: null });
    expect(output.hits).toEqual([]);
  });
});

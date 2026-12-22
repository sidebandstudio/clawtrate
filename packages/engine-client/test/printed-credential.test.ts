// A bot that prints this device's own token for the engine, against a real engine in this process
// with its scripted agent (#1993). The client holds that token to reconnect, so it hides it as
// "•••" in what it hands the screens: an action's output, its Raw, the task's preview, a search
// snippet, the message itself and a routine run's conversation; in a preview or a snippet the
// engine cut, a piece of it at the cut too. Anything else that looks like a key stays as printed.
// Every check is a yes or no, so no token is ever printed in a test's output.
import type { ScriptStep } from "@clawtrate/agents";
import { HELD_MARK } from "@clawtrate/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { EngineRefusal } from "../src/requests.ts";
import { WebSocket } from "ws";
import { excerptWithoutOwn, OWN_PIECE_CHARS } from "../src/fold/record.ts";
import { createEngineClient, type EngineSocket, type PairedDevice } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until } from "./engine.ts";

/** Made up: a key in a config file, which this device doesn't hold. */
const FAKE = "sk-test-FAKE0000000000000000";

/** What the bot says about the config: the token whole, beside `FAKE`. */
const said = (token: string) => `Your token is ${token} and the key is ${FAKE}.`;
const SAID = said(HELD_MARK);
/**
 * A message the engine's search window of 120 characters, centred on "needle", cuts through the
 * token twice: it starts 22 characters before the first one ends, and ends 22 characters into the
 * second.
 */
const twice = (token: string) =>
  `${token} ${"x".repeat(33)} needle ${"y".repeat(33)} ${token} tail of the message`;
/** A last message the preview's 120 characters cut 23 characters into the token. */
const saved = (token: string) => `Saved ${"path/".repeat(18)}${token} done`;

/** Whether `text` shows a piece of `token` at least `OWN_PIECE_CHARS` long, from its start or end. */
const showsPiece = (text: string, token: string) => {
  for (let length = OWN_PIECE_CHARS; length <= token.length; length += 1)
    if (text.includes(token.slice(0, length)) || text.includes(token.slice(-length))) return true;
  return false;
};

const texts = (item: { blocks: readonly { kind: string; text?: string }[] }) =>
  item.blocks.flatMap((block) => (block.kind === "text" ? [block.text!] : []));

/** A paired device's client, its bot, and the token its bot's next turn prints beside `FAKE`. */
async function printing(shortened = false) {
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
  const printedToken = shortened ? `${token.slice(0, 6)}…${token.slice(-4)}` : token;
  turn.push(
    {
      type: "work",
      id: "w1",
      kind: "command",
      title: `cat config.toml # ${printedToken}`,
      input: { command: `cat config.toml # ${printedToken}` },
      detail: `token = "${printedToken}"\napi_key = "${FAKE}"`,
      status: "completed",
    },
    { type: "say", pieces: [said(token)] },
    { type: "say", pieces: [twice(token)] },
    { type: "say", pieces: [shortened ? `Saved ${printedToken} here` : saved(token)] },
  );
  const me = await peer(e.address, { credential: token });
  const botId = await bot(me);
  return { me, botId, token };
}

/** A task on a paired device whose bot printed the device's own token beside `FAKE`. */
async function printed(shortened = false) {
  const { me, botId, token } = await printing(shortened);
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
  // The turn is over once its last message is in.
  await until(me.client, (state) =>
    state.transcripts[key]?.items.some((item) =>
      texts(item).some((text) => text.startsWith("Saved")),
    ),
  );
  return { me, botId, key, step, token };
}

describe("F-689: a bot that prints this device's own token for the engine", () => {
  it("F-689: shows it as ••• in the action's title and output, and an unrelated key as printed", async () => {
    const { step } = await printed();
    expect(step.title === `cat config.toml # ${HELD_MARK}`).toBe(true);
    expect(step.result?.text === `token = "${HELD_MARK}"\napi_key = "${FAKE}"`).toBe(true);
  });

  it("F-689: shows it as ••• in the action's Raw", async () => {
    const { me, key, step, token } = await printed();
    const read = await me.apply({ type: "readStepRaw", key, stepId: step.id });
    expect(read?.status === "available").toBe(true);
    const raw = JSON.stringify(read);
    expect(raw.includes(token)).toBe(false);
    expect(raw.includes(`token = \\"${HELD_MARK}\\"`)).toBe(true);
    expect(raw.includes(FAKE)).toBe(true);
  });

  it("F-689: hides a shortened token in tool output", async () => {
    const { step } = await printed(true);
    expect(step.result?.text === `token = "${HELD_MARK}"\napi_key = "${FAKE}"`).toBe(true);
  });

  it("F-689: hides a shortened token in the raw call's input", async () => {
    const { me, key, step } = await printed(true);
    const read = await me.apply({ type: "readStepRaw", key, stepId: step.id });
    expect(JSON.stringify(read).includes(`"command":"cat config.toml # ${HELD_MARK}"`)).toBe(true);
  });

  it("F-689: hides a shortened token inside a task preview", async () => {
    const { me, botId, key } = await printed(true);
    const preview = await until(
      me.client,
      (state) =>
        state.tasksByBot[botId]?.find(
          (task) => task.key === key && task.preview?.startsWith("Saved"),
        )?.preview,
    );
    expect(preview === `Saved ${HELD_MARK} here`).toBe(true);
  });

  it("F-689: hides a shortened token inside a search snippet", async () => {
    const { me } = await printed(true);
    const { hits } = await me.apply({ type: "searchMessages", query: "Saved", botId: null });
    expect(hits[0]?.snippet === `Saved ${HELD_MARK} here`).toBe(true);
  });

  it("F-689: shows it as ••• in the bot's messages, which Copy takes as they are", async () => {
    const { me, key, token } = await printed();
    const shown = me.client.state.transcripts[key]!.items.flatMap(texts);
    expect(shown.includes(SAID)).toBe(true);
    expect(shown.includes(twice(HELD_MARK))).toBe(true);
    expect(shown.includes(saved(HELD_MARK))).toBe(true);
    expect(shown.some((text) => text.includes(token))).toBe(false);
  });

  it("F-689: shows a piece of it as ••• where the task's preview is cut through it", async () => {
    const { me, botId, key, token } = await printed();
    const preview = await until(
      me.client,
      (state) =>
        state.tasksByBot[botId]?.find(
          (task) => task.key === key && task.preview?.startsWith("Saved"),
        )?.preview,
    );
    expect(preview.endsWith(`${HELD_MARK}…`)).toBe(true);
    expect(preview.includes(token.slice(0, 23))).toBe(false);
    expect(showsPiece(preview, token)).toBe(false);
  });

  it("F-689: shows it as ••• in a search snippet, and a piece of it where the snippet starts or ends in it", async () => {
    const { me, token } = await printed();
    const search = (query: string) => me.apply({ type: "searchMessages", query, botId: null });
    const plain = await search("the key");
    expect(plain.hits.length === 1 && plain.hits[0]!.snippet === SAID).toBe(true);
    const cut = await search("needle");
    const snippet = cut.hits[0]?.snippet ?? "";
    expect(cut.hits.length).toBe(1);
    expect(snippet.startsWith(`…${HELD_MARK} `)).toBe(true);
    expect(snippet.endsWith(` ${HELD_MARK}…`)).toBe(true);
    expect(snippet.includes(token.slice(21)) || snippet.includes(token.slice(0, 22))).toBe(false);
    expect(showsPiece(snippet, token)).toBe(false);
    // Searching the token itself finds each message that holds it, and none shows any of it.
    const found = await search(token);
    expect(found.hits.length).toBe(3);
    expect(found.hits.some((hit) => showsPiece(hit.snippet, token))).toBe(false);
  });

  it("F-689: shows it as ••• in a routine run's conversation", async () => {
    const { me, botId, token } = await printing();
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
    if (made.status !== "saved") throw new Error("The routine wasn't saved.");
    const { id } = made.routine;
    const listedOn = me.client.state.routines.listedOn;
    await me.apply({ type: "runRoutineNow", id, listedOn, stamp: stamp(me.client) });
    const { runs } = await me.apply({ type: "readRoutineRuns", id, offset: 0 });
    const { sessionKey, runId, runAt } = runs[0]!;
    // Followed until the turn is done, so the run's conversation holds the bot's answer.
    await me.apply({ type: "openSession", key: sessionKey! });
    await until(me.client, (state) =>
      state.transcripts[sessionKey!]?.items.some((item) =>
        texts(item).some((text) => text.startsWith("Saved")),
      ),
    );
    await me.apply({ type: "closeSession", key: sessionKey! });
    const read = await me.apply({ type: "readRunConversation", id, runId, runAt, sessionKey });
    if (read.status !== "kept") throw new Error("The run's conversation wasn't kept.");
    const shown = read.items.flatMap(texts);
    expect(shown.includes(SAID)).toBe(true);
    expect(shown.some((text) => text.includes(token))).toBe(false);
  });
});

describe("F-689: an excerpt the engine cut, with this device's own token", () => {
  /** Made up, a device token's length: 43 characters. */
  const OWN = "qX7pZm-test-token-0000-made-up-ABCDEFGHIJKL";

  it("F-689: hides a piece of it where the excerpt starts or ends in it", () => {
    const ends = excerptWithoutOwn(`Saved to ${OWN.slice(0, 20)}…`, OWN);
    expect(ends === `Saved to ${HELD_MARK}…`).toBe(true);
    const starts = excerptWithoutOwn(`…${OWN.slice(-15)} was the token`, OWN);
    expect(starts === `…${HELD_MARK} was the token`).toBe(true);
    const both = excerptWithoutOwn(`…${OWN.slice(-9)} and ${OWN.slice(0, 9)}…`, OWN);
    expect(both === `…${HELD_MARK} and ${HELD_MARK}…`).toBe(true);
    const whole = excerptWithoutOwn(`…it is ${OWN} now…`, OWN);
    expect(whole === `…it is ${HELD_MARK} now…`).toBe(true);
    const shortest = excerptWithoutOwn(`Saved ${OWN.slice(0, OWN_PIECE_CHARS)}…`, OWN);
    expect(shortest === `Saved ${HELD_MARK}…`).toBe(true);
  });

  it("F-689: leaves ordinary text, and text that shares only a few characters with it, as it is", () => {
    const kept = [
      "…the disks are fine, and the backup ran at noon…",
      `Saved as ${OWN.slice(0, OWN_PIECE_CHARS - 1)}…`,
      `…${OWN.slice(1 - OWN_PIECE_CHARS)} and more`,
      // A piece of it in the middle is no cut: only the excerpt's edges are.
      `…the ${OWN.slice(0, 8)} folder…`,
      `The key ${FAKE} stays.`,
    ];
    expect(kept.every((text) => excerptWithoutOwn(text, OWN) === text)).toBe(true);
    const cut = `Saved ${OWN.slice(0, 20)}…`;
    expect(excerptWithoutOwn(cut, null) === cut).toBe(true);
  });
});

describe("F-689: an engine refusal that quotes this device's own token", () => {
  /** Made up, a device token's length: 43 characters. */
  const OWN = "qX7pZm-test-token-0000-made-up-ABCDEFGHIJKL";

  it("F-689: shows it as ••• in the refusal's words", async () => {
    let socket: EngineSocket & { onopen?: () => void; onmessage?: (e: { data: string }) => void };
    const sent: { id: string }[] = [];
    const client = createEngineClient({
      credential: OWN,
      reconnect: false,
      clock: { now: () => 100, after: () => () => {} },
      open: () =>
        (socket = {
          readyState: 1,
          send: (data: string) => sent.push(JSON.parse(data) as { id: string }),
          close() {},
        } as unknown as typeof socket),
    });
    const give = (frame: object) => socket.onmessage!({ data: JSON.stringify(frame) });
    await client.connect({ url: "ws://engine.invalid/ws", token: OWN });
    socket!.onopen!();
    give({
      t: "welcome",
      engineId: "engine-1",
      startId: "start-1",
      version: "example",
      protocol: 1,
      scopes: ["owner", "operate", "manage"],
    });
    const answer = client.call("device.code.create", {}).catch((error: unknown) => error);
    const { id } = sent.at(-1)!;
    give({ t: "answer", id, ok: false, reason: `No device has the token ${OWN}.` });
    const refused = (await answer) as EngineRefusal;
    expect(refused instanceof EngineRefusal).toBe(true);
    expect(refused.reason === `No device has the token ${HELD_MARK}.`).toBe(true);
    expect(refused.message.includes(OWN)).toBe(false);
  });
});

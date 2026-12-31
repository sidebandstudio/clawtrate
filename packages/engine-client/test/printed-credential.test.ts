// A bot that prints this device's own token for the engine, against a real engine in this process
// with its scripted agent (#1993). The client holds that token to reconnect, so it hides it as
// "•••" in what it hands the screens: an action's output, its Raw, the task's preview, a search
// snippet, the message itself and a routine run's conversation; in a preview or a snippet the
// engine cut, a piece of it at the cut too. Anything else that looks like a key stays as printed.
// Every check is a yes or no, so no token is ever printed in a test's output.
import type { ScriptStep } from "@clawtrate/agents";
import { HELD_MARK, initialState, type ClawtrateState } from "@clawtrate/core";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { EngineRefusal } from "../src/requests.ts";
import { WebSocket } from "ws";
import { excerptWithoutOwn, OWN_PIECE_CHARS } from "../src/fold/record.ts";
import { createEngineClient, type EngineSocket, type PairedDevice } from "../src/index.ts";
import { addDevice, createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { serve } from "../../engine/test/socket.ts";
import { AllowedList } from "../../ui/src/bots/AllowedList.tsx";
import { bot, connected, engine, peer, stamp, until } from "./engine.ts";

// The list is called for its rows, on no page.
vi.mock("../../ui/src/bridge.tsx", async (original) => ({
  ...(await original<object>()),
  useClawtrateSelector: <T>(select: (state: ClawtrateState) => T) => select(initialState),
}));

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

  it("#8460: Search hides the whole token beside emphasis, also when searching for a piece", async () => {
    const token = "_X7pZm-_test_-token-0000-made-up-ABCDEFGHI_";
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const text = `${token} Try _pear_ today. \`and\` ${token}`;
    record.commit({ id: "send", kind: "message.send", payload: { taskId, text }, at: 2000 });
    const { port } = await serve(record, { ownerSecret: token });
    const me = await peer(`ws://127.0.0.1:${port}/ws`, { credential: token });
    await until(me.client, (state) => state.tasksByBot["bot-1"]?.length);
    const search = (query: string) => me.apply({ type: "searchMessages", query, botId: null });
    const phrase = await search("Try pear today");
    expect(phrase.hits.map((hit) => hit.snippet)).toEqual([
      `${HELD_MARK} Try pear today. and ${HELD_MARK}`,
    ]);
    const piece = await search("test_-token");
    expect(piece.hits).toHaveLength(1);
    expect(showsPiece(JSON.stringify(piece), token)).toBe(false);
    expect((await search("test-token")).hits).toHaveLength(0);
  });

  it("#6512: a long saved answer keeps its spacing around hidden text at both edges", () => {
    const gap = "\t".repeat(16_384);
    const page = ` …${OWN.slice(-9)}A${gap}B${OWN.slice(0, 9)}… \n`;
    expect(excerptWithoutOwn(page, OWN)).toBe(` …${HELD_MARK}A${gap}B${HELD_MARK}… \n`);
  });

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

/**
 * A paired device's client whose bot may run the commands `runs` gives for its token without
 * asking, and whose folder has the entries `kept` gives. `older`: the engine takes no edit.
 */
async function allowing(
  runs: (token: string) => string[],
  kept: (token: string) => string[] = () => [],
  older = false,
) {
  const first = await engine([]);
  const maker = await peer(first.address);
  const botId = await bot(maker);
  maker.client.stop();
  await first.close();
  const path = join(first.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  const token = addDevice(record, db, null, ["read", "operate", "manage"]);
  const actions = runs(token).map((command) => ({ kind: "command", command }));
  db.prepare(
    `UPDATE bots SET allowed_json = ?, allowed_at_json = ?, kept_always_json = '["claude"]'
     WHERE id = ?`,
  ).run(JSON.stringify(actions), JSON.stringify(actions.map((_, at) => at + 1)), botId);
  db.close();
  record.close();
  const folder = join(first.home, "bots", botId, ".claude");
  mkdirSync(folder, { recursive: true });
  const settings = { permissions: { allow: kept(token) } };
  writeFileSync(join(folder, "settings.local.json"), JSON.stringify(settings));
  const { address } = await engine([], { home: first.home });
  const me = await peer(address, {
    credential: token,
    reshape(frame) {
      if (older && frame.t === "welcome") delete frame.botEdits;
    },
  });
  await connected(me.client);
  const allowed = () => me.client.state.bots.find((each) => each.id === botId)?.allowed;
  await until(me.client, allowed);
  return { me, token, allowed, at: { botId, stamp: stamp(me.client) } };
}

describe("#4443: a command a bot may run without asking that holds this device's own token", () => {
  it("#4443: shows it as ••• in both lists as a card does, an unrelated key as it is, and Remove still takes the command away", async () => {
    const command = (held: string) => `curl -H "Bearer ${held}" -H "Key ${FAKE}"`;
    const { me, token, allowed, at } = await allowing(
      (own) => ["git status", command(own)],
      (own) => [`Bash(${command(own)})`, "Bash(npm test)", `Bash(echo ${own})`],
    );
    const [status, curl] = allowed()!;
    const shown = { kind: "command", command: command(HELD_MARK) };
    expect(JSON.stringify([status, curl]).includes(token)).toBe(false);
    expect([status, curl]).toEqual([{ kind: "command", command: "git status" }, shown]);

    const listed = (await me.apply({ type: "listKeptRules", botId: at.botId }))!;
    expect(JSON.stringify(listed).includes(token)).toBe(false);
    const hidden = [`Bash(${command(HELD_MARK)})`, "Bash(npm test)", `Bash(echo ${HELD_MARK})`];
    expect(listed.rules).toEqual(hidden);
    const { hash } = listed;
    const left = await me.apply({ type: "removeKeptRule", index: 1, hash, ...at });
    expect(JSON.stringify(left).includes(token)).toBe(false);
    expect(left?.rules).toEqual([hidden[0], hidden[2]]);

    // What is pressed is the row as it is shown.
    await me.apply({ type: "removeAllowedAction", action: curl!, ...at });
    await until(me.client, () => allowed()?.length === 1);
    expect(allowed()).toEqual([{ kind: "command", command: "git status" }]);
  });

  it.each([false, true])(
    "#4443: two that read the same once it is hidden are two rows, and Remove on either takes both away (an engine from before: %s)",
    async (older) => {
      const short = (token: string) => `${token.slice(0, 6)}…${token.slice(-4)}`;
      const { me, allowed, at } = await allowing(
        (own) => [`echo ${own}`, "git status", `echo ${short(own)}`],
        undefined,
        older,
      );
      const same = { kind: "command", command: `echo ${HELD_MARK}` } as const;
      const other = { kind: "command", command: "git status" };
      expect(allowed()).toEqual([same, other, same]);
      const list = AllowedList({
        ...{ bot: { allowed: allowed()! }, label: "", className: "", testId: "", off: false },
        onRemove: () => {},
      });
      const rows = (list.props.children as [unknown, { key: string }[]])[1];
      expect(new Set(rows.map((row) => row.key)).size).toBe(3);
      await me.apply({ type: "removeAllowedAction", action: same, ...at });
      await until(me.client, () => allowed()?.length !== 3);
      expect(allowed()).toEqual([other]);
    },
  );
});

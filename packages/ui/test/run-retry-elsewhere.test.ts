// Try again on the card of a run that another computer couldn't start, its agent missing or signed
// out there, pressed against a real engine in this process with two other computers joined to it
// after the bot may have moved. Every person, agent, plan, computer, question and file is a stand-in.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { AttachmentStore, validateAttachmentMeta } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { createEngineSession } from "../../engine-client/src/index.ts";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { otherComputer, SIGNED_IN } from "../../engine-client/test/other-computer.ts";
import { addDevice, addPerson, testRecord } from "../../engine/test/helpers.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, bridgeFor, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const ANSWER = [{ type: "say" as const, pieces: ["Done."] }];
const QUESTION = "Which bed is dry?";
const NOTE = "Bed 3 is dry.\n";
const CHANGED = "This bot's setup changed since that run, so it wasn't tried again.";
const UPDATE = "Update the engine to try this again.";
const WHYS = ["not_signed_in", "not_found"] as const;

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/** An engine's home that has Sam, a Member, and the credential of Sam's device. */
async function withMember() {
  const first = await engine([]);
  await first.close();
  const path = join(first.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  addPerson(db, "sam", "member");
  const credential = addDevice(record, db, "sam", ["read", "operate"]);
  db.close();
  record.close();
  return { home: first.home, credential };
}

/**
 * The card of a run whose question, with a note, the computer "Old mill" couldn't start for `why`.
 * The person at it is the owner or, with `member`, Sam. An `older` engine can't hold a retry.
 */
async function failedThere(
  why: (typeof WHYS)[number],
  { older = false, member = false }: { older?: boolean; member?: boolean } = {},
) {
  const sam = member ? await withMember() : undefined;
  const capabilities = { asksEveryTime: true as const };
  const here = Object.assign(new ScriptedAgent({ turns: [ANSWER], capabilities }), {
    look: SIGNED_IN,
  });
  const kiro = Object.assign(new ScriptedAgent({ turns: [ANSWER], capabilities }), {
    look: SIGNED_IN,
  });
  const agents = new Map([
    ["codex", here],
    ["kiro", kiro],
  ]);
  const e = await engine([], { ...(sam && { home: sam.home }), remoteTurns: true, agents });
  const owner = await peer(e.address);
  const botId = await bot(owner, "Ada", "Helps with the garden.", "full");
  const home = join(e.home, "..", "work-plan");
  mkdirSync(home);
  const plan = { agent: "codex", name: "Work", home };
  const work = (await owner.client.command("subscription.add", plan)).made[0]!;
  // The engine moves a bot only onto a plan its own look found signed in.
  await owner.client.call("agents.look", { subscription: work });
  const failure = { kind: why, message: "It didn't start." };
  const mill = await otherComputer(e, owner, [
    [{ type: "end", outcome: "failed", failure }],
    ANSWER,
  ]);
  const barn = await otherComputer(e, owner, [ANSWER], "Barn");
  await mill.move(botId);
  const me = await peer(e.address, {
    ...(sam && { credential: sam.credential }),
    reshape(frame) {
      if (older && frame.t === "welcome") delete frame.sendsAsRun;
    },
  });
  await connected(me.client);
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  await session.apply({ type: "openSession", key });
  const bytes = Buffer.from(NOTE);
  const meta = { fileName: "beds.txt", mimeType: "text/plain" };
  const file = store.add(meta, bytes.byteLength, () => bytes.toString("base64")).id;
  await session.apply({
    ...{ type: "sendMessage", key, text: QUESTION, mode: "auto", attachmentIds: [file] },
  } as never);
  const run = await until(me.client, (state) => {
    const first = state.transcripts[key]?.runs[0];
    return first?.state === "failed" && first;
  });
  expect(run.error).toMatchObject({ kind: why.replaceAll("_", "-"), worksOn: mill.machineId });
  expect(mill.agent.started).toHaveLength(1);

  function Card() {
    const { bots, connection, transcripts } = useClawtrateState();
    const transcript = transcripts[key]!;
    const on = { bot: bots.find((each) => each.id === botId)!, taskKey: key, connection };
    return createElement(RunEnding, { run: transcript.runs[0]!, transcript, ...on } as never);
  }
  const invoke = (command: unknown) => session.apply(command as never);
  const bridge = { ...bridgeFor(me), invoke } as ReturnType<typeof bridgeFor>;
  let shown!: ReturnType<typeof create>;
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: createElement(Card) }));
  });
  type Drawn = Instance & { children: (Drawn | string)[] };
  const textOf = (node: Drawn | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const text = () => textOf(shown.root as Drawn);
  /** What each agent was given since the run that failed: the words, and each file as it reads it. */
  const given = () => {
    const of = (agent: ScriptedAgent, skip = 0) =>
      agent.started.slice(skip).map(({ text: words, files }) => ({
        words,
        files: files.map(({ name, path }) => [name, readFileSync(path, "utf8")]),
      }));
    return { mill: of(mill.agent, 1), here: [...of(here), ...of(kiro)], barn: of(barn.agent) };
  };
  return {
    ...{ e, owner, me, botId, work, mill, barn, given, text },
    /** The bot moved by its owner; this app is told of it, unless `late`. */
    async move(how: () => Promise<unknown>, late = false) {
      if (late) me.hold.when = (frame) => frame.t === "shell";
      await act(async () => {
        await how();
        await owner.client.command("bot.rename", { botId, name: "Moved" });
        if (!late) await until(me.client, ({ bots }) => bots.some((each) => each.name === "Moved"));
      });
    },
    /** Presses Try again, then waits until the card says why not, or the new run ended. */
    press: () =>
      act(async () => {
        const buttons = shown.root.findAll((node) => node.type === "button") as Drawn[];
        const button = buttons.find((node) => textOf(node) === "Try again")!;
        (button.props.onClick as (event: object) => void)({});
        const ended = () => {
          const turns = me.client.record(key)!.turns;
          return (
            turns.length === 2 && turns[1]!.status !== "queued" && turns[1]!.status !== "running"
          );
        };
        await expect
          .poll(() => ended() || text().includes(CHANGED) || text().includes(UPDATE), {
            timeout: 4_000,
          })
          .toBe(true);
      }),
    /** The person's messages and the turns the engine holds. */
    counts: () => {
      const { messages, turns } = me.client.record(key)!;
      return [messages.filter(({ role }) => role === "person").length, turns.length];
    },
  };
}
type At = Awaited<ReturnType<typeof failedThere>>;

const NOTHING = { mill: [], here: [], barn: [] };
const ONCE = { words: expect.stringContaining(QUESTION), files: [["beds.txt", NOTE]] };
const MOVES: [string, (at: At) => Promise<unknown>][] = [
  ["the engine's computer, on another plan", (at) => at.mill.back(at.botId, at.work)],
  ["the engine's computer, on its default", (at) => at.mill.back(at.botId, "codex")],
  [
    "the engine's computer, on another agent",
    async (at) => {
      await at.mill.back(at.botId, "kiro");
      // This agent runs only on a model the person chose.
      await at.owner.client.command("bot.update", { botId: at.botId, model: "made-up-model" });
    },
  ],
  ["a third computer", (at) => at.barn.move(at.botId)],
];

for (const why of WHYS) {
  const run = `a run ${why === "not_found" ? "whose agent wasn't found" : "that ended signed out"} on another computer`;

  it.each([false, true])(
    `#6697: Try again on ${run} goes once, with its file, to that computer while its bot works there (Member: %s)`,
    async (member) => {
      const at = await failedThere(why, { member });
      await at.press();
      expect(at.given()).toEqual({ ...NOTHING, mill: [ONCE] });
    },
  );

  it.each(MOVES)(
    `#6697: Try again on ${run} gives nothing to any agent once its bot moved to %s, and says why`,
    async (_, move) => {
      const at = await failedThere(why);
      await at.move(() => move(at));
      await at.press();
      expect(at.given()).toEqual(NOTHING);
      expect(at.counts()).toEqual([1, 1]);
      expect(at.text()).toContain(CHANGED);
    },
  );

  it.each([false, true])(
    `#6697: Try again on ${run} gives nothing to any agent when pressed before the app hears of the move (Member: %s)`,
    async (member) => {
      const at = await failedThere(why, { member });
      await at.move(() => at.mill.back(at.botId, at.work), true);
      expect(at.me.client.state.bots.find(({ id }) => id === at.botId)!.name).toBe("Ada");
      await at.press();
      expect(at.given()).toEqual(NOTHING);
      expect(at.counts()).toEqual([1, 1]);
      expect(at.text()).toContain(CHANGED);
    },
  );

  it.each([false, true])(
    `#6697: Try again on ${run} sends nothing to an engine that can't hold it there, and asks for an update (moved: %s)`,
    async (moved) => {
      const at = await failedThere(why, { older: true });
      if (moved) await at.move(() => at.mill.back(at.botId, at.work));
      await at.press();
      expect(at.given()).toEqual(NOTHING);
      expect(at.counts()).toEqual([1, 1]);
      const sent = at.me.sockets.flatMap((socket) => socket.sent);
      expect(sent.filter(({ kind }) => kind === "message.send")).toHaveLength(1);
      expect(at.text()).toContain(UPDATE);
    },
  );
}

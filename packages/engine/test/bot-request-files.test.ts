// A file one bot calls attached in its request to another (#6632), on a whole engine with scripted
// agents. The bot that is asked does as it is told: it reads slip.csv when it came with the request,
// asks for it when it is told that only what came counts, and else takes the one it has from before.
// This shows what a bot is told, not that a real model follows it.
import {
  type AgentAdapter,
  ScriptedAgent,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { requestFilesText } from "../src/turns/request-files.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const OLD = "tag,boxes\nHERON-14,3\n";
const NEW = "tag,boxes\nPLOVER-88,5\n";
const COVER = "Two pallets.";
const SLIP = { "slip.csv": NEW };
const NONE_CAME = requestFilesText({ file: null, files: [] });
const SOME_CAME = requestFilesText({
  file: null,
  files: [{ id: "f", name: "slip.csv", type: "text/csv", size: 1 }],
});
const MISSING = "slip.csv didn't come with your message. Please send it.";

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** An agent whose every turn plays what `plays` makes of what it was given; each turn it got. */
function agent(plays: (turn: TurnInput, cwd: string) => ScriptStep[]) {
  const turns: TurnInput[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const scripts: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns: scripts }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          turns.push(turn);
          scripts.push(plays(turn, input.cwd));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return { adapter, turns };
}

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

type Ask = { message: string; files?: string[]; wait?: boolean };

/** An engine with Nova, who asks what the next of `asks` makes of its turn, and Fern. */
async function engine() {
  const home = join(tempDir("engine-request-files-"), "home");
  const asks: ((turn: TurnInput) => Ask)[] = [];
  const nova = agent((turn) => {
    const ask = asks.shift()?.(turn);
    const input = { bot: "Fern", ...ask };
    return [
      ...(ask ? [{ type: "tool" as const, id: "ask", tool: "message_bot", input }] : []),
      say("Noted."),
    ];
  });
  const said: string[] = [];
  const answer = ({ files = [], context = "" }: TurnInput, cwd: string): string => {
    if (!context.includes("slip")) return "Forty-two.";
    const came = files.find(({ name }) => name === "slip.csv");
    if (came !== undefined) return readFileSync(came.path, "utf8");
    const told = context.includes(NONE_CAME) || context.includes(SOME_CAME);
    if (told && !context.includes("from last week")) return MISSING;
    return readFileSync(join(cwd, "received", "slip.csv"), "utf8");
  };
  const fern = agent((turn, cwd) => {
    said.push(answer(turn, cwd).trim());
    return [say(said.at(-1)!)];
  });
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", nova.adapter],
      ["claude", fern.adapter],
    ]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  const peer = await owner(started.port);
  let ids = 0;
  const ask = async (t: "command" | "call", kind: string, payload: Frame): Promise<Frame> => {
    const id = `n-${++ids}`;
    peer.send({ t, id, kind, payload });
    const back = await until(peer, (frame) => frame.id === id);
    expect(back.ok, `${kind}: ${JSON.stringify(back)}`).toBe(true);
    return back;
  };
  const made = async (kind: string, payload: Frame) =>
    ((await ask("command", kind, payload)).made as string[])[0]!;
  const bot = (name: string, kind: string) =>
    made("bot.create", { name, job: "", agent: kind, permissions: "full" });
  const novaId = await bot("Nova", "codex");
  const fernId = await bot("Fern", "claude");
  peer.send({ t: "follow", stream: "shell" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" && (frame.bots as Frame[]).every((each) => each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });

  /** The task once it has `count` turns, all ended. */
  const settled = async (taskId: string, count: number): Promise<Frame> => {
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId });
      const now = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
      peer.send({ t: "unfollow", stream: "task", taskId });
      const turns = now.turns as Frame[];
      const over = turns.every(({ status }) => status !== "queued" && status !== "running");
      if (turns.length >= count && over) return now;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  /** A new chat of Nova's, where the person sends `given`: what Fern answered to each of `next`. */
  const chat = async (given: Record<string, string>, ...next: ((turn: TurnInput) => Ask)[]) => {
    asks.push(...next);
    const taskId = await made("task.create", { botId: novaId });
    const files: string[] = [];
    for (const [name, text] of Object.entries(given)) {
      const bytes = Buffer.from(text);
      const file = { taskId, name, size: bytes.length };
      const { uploadId } = (await ask("call", "file.put.begin", file)).value as Frame;
      const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
      await ask("call", "file.put.piece", piece);
      const { fileId } = (await ask("call", "file.put.end", { uploadId })).value as Frame;
      files.push(String(fileId));
    }
    const text = "Ask Fern to count this.";
    // The first answer starts a turn here. A next one is asked for in that turn, which waits for it.
    const before = said.length;
    await ask("command", "message.send", { taskId, text, ...(files.length > 0 && { files }) });
    const after = await settled(taskId, 2);
    const back = (after.messages as Frame[]).find((each) => each.fromBot === fernId);
    expect(back?.text).toBe(said[before]);
    return said.slice(before);
  };
  const received = () => {
    const at = join(home, "bots", fernId, "received");
    if (!existsSync(at)) return {};
    return Object.fromEntries(readdirSync(at).map((n) => [n, readFileSync(join(at, n), "utf8")]));
  };
  return { nova, fern, chat, received };
}

/** Nova sends the files the person gave it with this turn, those `named` alone when given. */
const sends =
  (...named: string[]) =>
  (turn: TurnInput): Ask => ({
    message: "Count the boxes in the attached slip.csv.",
    files: turn
      .files!.filter(({ name }) => named.length === 0 || named.includes(name!))
      .map(({ path }) => path),
  });

describe("#6632: a file of a request is one that came with it, or is asked for", () => {
  it("#6632: a file that is sent is the one that is read, with an earlier one of its name there", async () => {
    const e = await engine();
    expect(await e.chat({ "slip.csv": OLD }, sends())).toEqual([OLD.trim()]);
    expect(await e.chat(SLIP, sends())).toEqual([NEW.trim()]);
    expect(e.received()).toEqual({ "slip.csv": OLD, "slip (2).csv": NEW });
    const { files, context } = e.fern.turns[1]!;
    expect(files).toMatchObject([{ name: "slip.csv", fromBot: true }]);
    expect(files![0]!.path.endsWith(join("received", "slip (2).csv"))).toBe(true);
    expect(context).toContain(SOME_CAME);
    expect(context).not.toContain(NONE_CAME);
  });

  it("#6632: a file called attached and not sent is asked for, never taken from before, and then read", async () => {
    const e = await engine();
    await e.chat({ "slip.csv": OLD }, sends());
    let path = "";
    const forgets = (turn: TurnInput): Ask => {
      path = turn.files![0]!.path;
      return { message: "Count the boxes in the attached slip.csv." };
    };
    const again = (): Ask => ({ message: "Here is slip.csv.", files: [path], wait: true });
    // The answer asks for that one file, and the next request brings it.
    expect(await e.chat(SLIP, forgets, again)).toEqual([MISSING, NEW.trim()]);
    expect(e.fern.turns[1]!.files ?? []).toEqual([]);
    expect(e.fern.turns[1]!.context).toContain(NONE_CAME);
    // Nothing was put in its folder by the name alone.
    expect(e.received()).toEqual({ "slip.csv": OLD, "slip (2).csv": NEW });
  });

  it("#6632: a file left out of those sent is asked for too", async () => {
    const e = await engine();
    await e.chat({ "slip.csv": OLD }, sends());
    const given = { "cover.txt": COVER, ...SLIP };
    expect(await e.chat(given, sends("cover.txt"))).toEqual([MISSING]);
    expect(e.fern.turns[1]!.files).toMatchObject([{ name: "cover.txt" }]);
    expect(e.fern.turns[1]!.context).toContain(SOME_CAME);
    expect(e.received()).toEqual({ "slip.csv": OLD, "cover.txt": COVER });
  });

  it("#6632: a bot is told the same whatever the asking bot's chat holds, and nothing of it", async () => {
    const e = await engine();
    const asks = () => ({ message: "Count the boxes on the attached slip." });
    await e.chat({ "slip.csv": OLD }, sends());
    for (const given of [{}, { "ledger-private.csv": NEW }])
      expect(await e.chat(given, asks)).toEqual([MISSING]);
    const [, without, withFile] = e.fern.turns.map(({ context }) => context!);
    for (const context of [without!, withFile!]) {
      expect(context).toContain(NONE_CAME);
      expect(context).not.toContain("ledger-private");
      expect(context).not.toContain("slip.csv");
    }
  });

  it("#6632: a request can still ask for the earlier file, or need none, and an answer is told nothing", async () => {
    const e = await engine();
    await e.chat({ "slip.csv": OLD }, sends());
    const earlier = () => ({ message: "Count the slip.csv from last week again." });
    expect(await e.chat(SLIP, earlier)).toEqual([OLD.trim()]);
    expect(await e.chat({}, () => ({ message: "What is six times seven?" }))).toEqual([
      "Forty-two.",
    ]);
    // The person's own messages to Nova, and the answers that came back to it.
    expect(e.nova.turns).toHaveLength(6);
    for (const { context } of e.nova.turns) expect(context).not.toContain("this request");
  });
});

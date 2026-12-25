// One harmless message from an engine to one of OpenCode's own free models, on a throwaway computer
// with no account and no key, in a home made for it: does it answer, and if not, what does it say?
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { WebSocket } from "ws";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { realAgents, thisComputer } from "../src/real.ts";
import type { ShellAgent } from "../src/index.ts";

type Frame = Record<string, any>;
const { HOME, PATH, WORK } = process.env as Record<string, string>;
const TEXT = "Say hello in one word.";

/** A program's words for a public log: no home path, no address, no long run of letters and digits. */
const plain = (words: unknown) =>
  String(words)
    .replaceAll(HOME!, "~")
    .replaceAll(/https?:\/\/([^/\s?#@:]+)\S*/gu, "<address on $1>")
    .replaceAll(/[A-Za-z0-9_-]{25,}/gu, "<cut>")
    .replaceAll(/\s+/gu, " ")
    .slice(0, 300);

const secret = `${randomUUID()}${randomUUID()}`;
mkdirSync(WORK!, { recursive: true });
const { host: _host, ...system } = thisComputer();
const engine = await startEngine({
  home: join(WORK!, "engine"),
  ownerSecret: secret,
  agents: new Map([["opencode", realAgents().get("opencode")!]]),
  env: { HOME: HOME!, PATH: PATH!, LANG: "en_US.UTF-8", TMPDIR: WORK! },
  computer: { host: "throwaway", ...system },
});
const socket = new WebSocket(`ws://127.0.0.1:${engine.port}/ws`);
await new Promise((open) => socket.once("open", open));
const kept: Frame[] = [];
socket.on("message", (data) => kept.push(JSON.parse(String(data)) as Frame));
const send = (frame: Frame) => socket.send(JSON.stringify(frame));
/** The first frame kept that `match` takes, now or within `seconds`; undefined when none comes. */
async function until(
  match: (frame: Frame) => unknown,
  seconds: number,
): Promise<Frame | undefined> {
  for (const end = Date.now() + seconds * 1000; ; await wait(100)) {
    const found = kept.find(match);
    if (found !== undefined || Date.now() > end) return found;
  }
}
async function ask(t: "command" | "call", kind: string, payload: Frame): Promise<Frame> {
  const id = randomUUID();
  send({ t, id, kind, payload });
  const got = await until((frame) => frame.id === id && ["result", "answer"].includes(frame.t), 60);
  if (got?.ok !== true) throw new Error(`${kind}: ${plain(got?.reason ?? "no answer")}`);
  return got;
}

/** Where the engine's run failed: the same message by the program's own command, for its own words. */
function itself(model: string) {
  const env = { HOME: HOME!, PATH: PATH!, LANG: "en_US.UTF-8", TMPDIR: WORK! };
  const { status, stdout, stderr } = spawnSync("opencode", ["run", "--model", model, TEXT], {
    ...{ cwd: WORK!, env, timeout: 90_000, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
  });
  console.log(`   opencode run by itself ended with ${status}:`);
  // eslint-disable-next-line no-control-regex
  const lines = `${stdout}\n${stderr}`.replaceAll(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "").split("\n");
  for (const line of lines.filter((each) => each.trim() !== "").slice(0, 15))
    console.log(`   | ${plain(line)}`);
}

const row = (frame: Frame) =>
  (frame.agents as ShellAgent[] | undefined)?.find((each) => each.agent === "opencode");

let answered = false;
try {
  send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: secret });
  if (!(await until((frame) => frame.t === "welcome", 20))) throw new Error("no welcome");
  await ask("call", "connection.understands", { agents: ["opencode"] });
  send({ t: "follow", stream: "shell" });
  const looked = await until((frame) => {
    const state = frame.t === "shell" ? row(frame)?.state : undefined;
    return state !== undefined && state !== "looking";
  }, 90);
  const found = looked && row(looked);
  if (!found) throw new Error("the look didn't end");
  console.log(`the look: ${found.state}, version ${found.version}, ${found.models.length} models`);
  for (const model of found.models.slice(0, 20))
    console.log(
      `   | ${plain(model.id)}${model.isDefault ? " (its own pick)" : ""}: ${model.note ?? "no line"}`,
    );
  const others = found.models.filter(({ id }) => !id.startsWith("opencode/"));
  console.log(`models that aren't OpenCode's own: ${others.length}`);
  // OpenCode's own pick, else the first of its own; a second one only when the first doesn't answer.
  const free = found.models
    .filter(({ id, note }) => id.startsWith("opencode/") && note?.startsWith("Free"))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  if (free.length === 0) console.log("no free model is listed, so nothing is sent");
  for (const [index, { id: model }] of free.slice(0, 2).entries()) {
    const name = `Try ${index + 1}`;
    const made = await ask("command", "bot.create", {
      ...{ name, job: "Answers in one word.", agent: "opencode", model, permissions: "ask" },
    });
    const botId = made.made[0] as string;
    const ready = await until(
      (frame) =>
        frame.t === "shell" &&
        frame.bots?.some((bot: Frame) => bot.id === botId && bot.status === "ready"),
      30,
    );
    if (!ready) throw new Error("the bot wasn't made");
    const task = await ask("command", "task.create", { botId, title: "One word" });
    const taskId = task.made[0] as string;
    send({ t: "follow", stream: "task", taskId });
    const began = Date.now();
    await ask("command", "message.send", { taskId, text: TEXT });
    const ended = (frame: Frame): Frame | undefined =>
      frame.t === "task.events" && frame.taskId === taskId
        ? frame.events.find((event: Frame) => event.kind === "turn.ended")
        : undefined;
    const last = await until(ended, 150);
    const took = Math.round((Date.now() - began) / 1000);
    console.log(`== one message to ${plain(model)}, after ${took} s`);
    if (!last) {
      console.log("   no end within 150 s");
      continue;
    }
    const { status, failureKind, failureMessage, failureDetail } = ended(last)!.payload as Frame;
    console.log(`   the run: ${status}`);
    if (failureKind) console.log(`   it says (${failureKind}): ${plain(failureMessage)}`);
    if (failureDetail) console.log(`   in the program's own words: ${plain(failureDetail)}`);
    // The task as the engine kept it, read again now that the run is over.
    kept.length = 0;
    send({ t: "follow", stream: "task", taskId });
    const read = await until((frame) => frame.t === "task.snapshot" && frame.taskId === taskId, 20);
    const messages: Frame[] = read?.messages ?? [];
    const said = messages
      .filter((each: Frame) => each.role === "bot")
      .map((each: Frame) => each.text);
    console.log(`   it answered: ${said.length === 0 ? "nothing" : plain(said.join(" / "))}`);
    answered = status === "finished" && said.join("").trim() !== "";
    if (answered) break;
    if (index === 0) itself(model);
  }
} catch (error) {
  console.log(`stopped: ${plain(error instanceof Error ? error.message : error)}`);
} finally {
  socket.terminate();
  await engine.close();
}
console.log(`answered with no account: ${answered ? "yes" : "NO"}`);
console.log(`in the home made for it: ${readdirSync(HOME!).sort().join(", ")}`);
process.exit(answered ? 0 : 1);

// A Kiro installed on a real Windows disk while the engine runs (#3056): the engine's PATH is from
// before the install and has none. No real Kiro is there. Node itself, linked under Kiro's name
// where its installer puts it, stands in for it, and a script loaded before anything else runs the
// adapter's made-up Kiro in it. Elsewhere these cases are skipped; the same rules are checked with a
// made-up computer in kiro.test.ts, here and in packages/agents/test/acp.
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AcpAdapter, KIRO } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { findAcpProgram } from "../../agents/src/acp/launch.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ownEnvironment } from "../src/real.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const FAKE = fileURLToPath(new URL("../../agents/test/acp/fake-kiro.mjs", import.meta.url));
/** A hosted runner can stand still for some seconds, and each case starts programs. */
const CASE_MS = 60_000;

/** Node at `path`, linked where the disk allows it, else copied. */
function standIn(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  try {
    linkSync(process.execPath, path);
  } catch {
    copyFileSync(process.execPath, path);
  }
  return path;
}

/** Whether the process `pid` still runs. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a stand-in runs before anything else: it writes down how it was started, then is the made-up
 * Kiro. Node takes its first argument for a script's name, so that is put back, and it never gets
 * to look for that script.
 */
const PRELOAD = `
import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const [node, first, ...rest] = process.argv;
const args = [basename(first), ...rest];
const { execPath: program, pid } = process;
appendFileSync(process.env.STAND_IN_LOG, JSON.stringify({ program, args, path: process.env.Path, pid }) + "\\n");
process.argv = [node, "kiro", ...args];
await import(process.env.STAND_IN_KIRO);
await new Promise(() => {});
`;

type Start = { program: string; args: string[]; path: string; pid: number };

/** A Windows profile with no Kiro in it, and the environment of an engine started there. */
function profile() {
  const root = realpathSync.native(tempDir("win-kiro-"));
  const local = join(root, "Zoë & Ünal", "AppData", "Local");
  const tools = join(root, "tools");
  for (const folder of [local, tools]) mkdirSync(folder, { recursive: true });
  const preload = join(root, "preload.mjs");
  writeFileSync(preload, PRELOAD);
  const log = join(root, "starts.jsonl");
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const env = ownEnvironment(
    {
      Path: `${tools};${join(systemRoot, "System32")}`,
      SystemRoot: systemRoot,
      LocalAppData: local,
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
      STAND_IN_LOG: log,
      STAND_IN_KIRO: pathToFileURL(FAKE).href,
    },
    "win32",
    join(root, "person"),
  );
  /** Each start of a stand-in so far. */
  const starts = (): Start[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Start)
      : [];
  return { root, local, tools, env, starts, installed: join(local, "Kiro-Cli", "kiro-cli.exe") };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** An engine in that profile with the real adapter for Kiro, its first look done. */
async function engineIn({ root, env, starts }: ReturnType<typeof profile>) {
  const engine = await startEngine({
    home: join(root, "engine"),
    ownerSecret: SECRET,
    agents: new Map([["kiro", new AcpAdapter({ agent: KIRO, version: "0.0.0-test" })]]),
    env,
    clock: manualClock(),
    setUp: {
      start: () => {
        throw new Error("nothing is installed or signed in to here");
      },
      platform: "win32",
      home: join(root, "person"),
    },
  });
  // Before the folders go: Windows keeps a running program's file and its working folder. A process
  // id can be another program's by now, so a wait that runs out says nothing: a stand-in that
  // still runs makes the folders' removal fail.
  onTestFinished(async () => {
    await engine.close();
    const ended = () => expect(starts().filter(({ pid }) => running(pid))).toEqual([]);
    await vi.waitFor(ended, { timeout: 5_000, interval: 20 }).catch(() => {});
  });
  const peer = await owner(engine.port);
  let ids = 0;
  const send = async (t: "command" | "call", kind: string, payload: Frame) => {
    const id = `kiro-${++ids}`;
    peer.send({ t, id, kind, payload });
    const answer = await until(
      peer,
      (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id,
    );
    expect(answer, kind).toMatchObject({ ok: true });
    return answer;
  };
  /** Kiro's row after Check again. */
  const checkAgain = async () => {
    const { value } = await send("call", "agents.look", { fresh: true });
    return ((value as Frame).agents as ShellAgent[]).find(({ agent }) => agent === "kiro");
  };
  return { peer, send, checkAgain };
}

const real = (path: string) => realpathSync.native(path).toLowerCase();

describe.runIf(process.platform === "win32")("Kiro on a Windows disk", () => {
  it(
    "#3056: Check again finds a kiro-cli.exe installed since the engine started and starts it itself, with the PATH as it was",
    async () => {
      const at = profile();
      const { checkAgain } = await engineIn(at);
      expect(await checkAgain()).toMatchObject({ state: "not-found" });
      expect(at.starts()).toEqual([]);
      standIn(at.installed);
      expect(await checkAgain()).toMatchObject({ state: "ready", modelsListed: true });
      const starts = at.starts();
      expect(starts.map(({ args }) => args)).toEqual([["whoami"], ["acp", "--agent-engine=v3"]]);
      for (const { program, path } of starts) {
        expect(real(program)).toBe(real(at.installed));
        expect(path).toBe(at.env.Path);
      }
    },
    CASE_MS,
  );

  it(
    "#3056: a task runs on a kiro-cli.exe installed since the engine started, and its next run can be stopped",
    async () => {
      const at = profile();
      const { peer, send, checkAgain } = await engineIn(at);
      expect(await checkAgain()).toMatchObject({ state: "not-found" });
      standIn(at.installed);
      expect(await checkAgain()).toMatchObject({ state: "ready" });
      const looked = at.starts().length;

      const [botId] = (
        await send("command", "bot.create", { name: "Kira", job: "Helps.", agent: "kiro" })
      ).made as string[];
      peer.send({ t: "follow", stream: "shell" });
      await until(peer, (frame) =>
        ((frame.bots ?? []) as Frame[]).some(
          ({ id, status }) => id === botId && status === "ready",
        ),
      );
      const [taskId] = (await send("command", "task.create", { botId, title: "Plan" }))
        .made as string[];
      peer.send({ t: "follow", stream: "task", taskId });
      /** The first event of this kind from now on that `match` takes. */
      const event = async (kind: string, match: (payload: Frame) => boolean = () => true) => {
        type Event = { kind: string; payload: Frame };
        const found = (frame: Frame) =>
          ((frame.events ?? []) as Event[]).find(
            (each) => each.kind === kind && match(each.payload),
          );
        return found(await until(peer, (frame) => found(frame) !== undefined))!.payload;
      };
      await send("command", "message.send", { taskId, text: "Hello" });
      expect(await event("turn.ended")).toMatchObject({ status: "finished" });
      await send("command", "message.send", { taskId, text: "Ask before running the shell" });
      const { turnId } = await event("request.changed", ({ status }) => status === "open");
      await send("command", "turn.stop", { turnId });
      expect(await event("turn.ended")).toMatchObject({ turnId, status: "stopped" });

      const [start, ...more] = at.starts().slice(looked);
      expect(more).toEqual([]);
      expect(start).toMatchObject({ args: ["acp", "--agent-engine=v3"], path: at.env.Path });
      expect(real(start!.program)).toBe(real(at.installed));
    },
    CASE_MS,
  );

  it("#3056: only the .exe at that place is taken, in any letter case, and a Kiro on the PATH comes first", async () => {
    const { env, local, tools, installed } = profile();
    const find = async (more: Record<string, string> = {}) =>
      (await findAcpProgram(KIRO, { ...env, ...more }))?.toLowerCase();
    mkdirSync(dirname(installed));
    writeFileSync(installed.replace(/exe$/u, "cmd"), "@exit /b 1\r\n");
    expect(await find()).toBeUndefined();
    standIn(installed);
    expect(await find()).toBe(installed.toLowerCase());
    expect(await find({ LocalAppData: local.toUpperCase() })).toBe(installed.toLowerCase());
    const first = standIn(join(tools, "kiro-cli.exe"));
    expect(await find()).toBe(first.toLowerCase());
    rmSync(first);
    expect(await find()).toBe(installed.toLowerCase());
  });
});

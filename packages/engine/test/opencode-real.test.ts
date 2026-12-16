// Real OpenCode with a scripted model and no account. It runs in a throwaway profile with its
// own home and XDG folders. macOS also restricts network and writes with sandbox-exec. Windows
// uses a separate npm prefix and only enables the scripted provider. The scripted provider
// answers on loopback. Through the engine's socket, as the app drives it: OpenCode is found signed
// in, with its models and its own default; a bot made on it naming no model starts on that one; a
// message gets one streamed answer; a second turn is stopped; and after the engine starts again
// the task reads back the same history and its next turn carries on the same conversation.
//
// Off by default and in CI: it needs the program installed. Run it with
// `CLAWTRATE_REAL_OPENCODE=1 pnpm exec vitest run packages/engine/test/opencode-real.test.ts`.
// On Windows also set CLAWTRATE_OPENCODE_NPM_PREFIX to a test install on the temporary drive.

import { spawn, type SpawnOptions } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { AcpAdapter, OPENCODE, type AgentAdapter } from "@clawtrate/agents";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findAcpProgram } from "../../agents/src/acp/launch.ts";
import { spawnCodex } from "../../agents/src/codex/transport.ts";
import { programStarter } from "../../agents/src/name.ts";
import { startEngine, type Engine, type ShellAgent } from "../src/index.ts";
import { offerUnreleased } from "../src/wire/frames.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

const REQUESTED = process.env.CLAWTRATE_REAL_OPENCODE === "1";
const WINDOWS = process.platform === "win32";
const PREFIX = process.env.CLAWTRATE_OPENCODE_NPM_PREFIX;
const PROGRAM =
  REQUESTED && process.platform === "darwin"
    ? await findAcpProgram(OPENCODE, { PATH: process.env.PATH ?? "" })
    : undefined;
const ENABLED = REQUESTED && (PROGRAM !== undefined || (WINDOWS && PREFIX !== undefined));

const CHOSEN = "bravo/small";
const FIRST = ["Hello ", "from ", "the scripted ", "model."];

/** One reply of the scripted model: words, a held answer or a request to write a file. */
type Reply =
  | { readonly say: readonly string[] }
  | { readonly hold: string }
  | { readonly write: string };

const chunk = (delta: unknown, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/**
 * One OpenAI-style provider on loopback, at /bravo/v1. A request for a person's turn plays the
 * next reply; any other (a title) gets a fixed one. Each turn's request is kept.
 */
class ScriptedProvider {
  readonly replies: Reply[] = [];
  /** The first answer cannot finish until the engine sends its first words to the client. */
  readonly streamed = Promise.withResolvers<void>();
  /** Each conversation sent for a person's turn, as JSON text, with the model it named. */
  readonly turns: { model: string; body: string }[] = [];
  /** Every model a request named, a title's included. */
  readonly models: string[] = [];
  /** Ends a held reply. */
  release: () => void = () => {};
  /** Whether a held reply's request was cut by its caller. */
  cut = false;
  readonly server = createServer((req, res) => void this.#handle(req, res));

  async #handle(req: IncomingMessage, res: ServerResponse) {
    let raw = "";
    for await (const piece of req) raw += String(piece);
    if (req.url !== "/bravo/v1/chat/completions") return void res.writeHead(404).end();
    const body = JSON.parse(raw) as {
      model?: string;
      messages?: { role?: string; content?: unknown }[];
    };
    this.models.push(`bravo/${body.model}`);
    const system = body.messages?.find((message) => message.role === "system")?.content;
    const words = typeof system === "string" ? system : JSON.stringify(system ?? "");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const end = (finish: string) => res.end(`${chunk({}, finish)}data: [DONE]\n\n`);
    if (!words.startsWith("You are opencode")) {
      res.write(chunk({ role: "assistant", content: "Scripted" }));
      return end("stop");
    }
    this.turns.push({ model: `bravo/${body.model}`, body: raw });
    const reply = this.replies.shift() ?? { say: ["(no script)"] };
    if ("say" in reply) {
      for (const piece of reply.say) {
        res.write(chunk({ content: piece }));
        if (reply.say === FIRST && piece === FIRST[0]) await this.streamed.promise;
      }
      return end("stop");
    }
    if ("write" in reply) {
      const call = {
        index: 0,
        id: "call_write",
        type: "function",
        function: {
          name: "write",
          arguments: JSON.stringify({ filePath: reply.write, content: "Hello" }),
        },
      };
      res.write(chunk({ role: "assistant", tool_calls: [call] }));
      return end("tool_calls");
    }
    res.write(chunk({ role: "assistant", content: reply.hold }));
    res.on("close", () => (this.cut = !res.writableEnded));
    await new Promise<void>((resolve) => (this.release = resolve));
    if (!res.destroyed) {
      res.write(chunk({ content: "Late reply" }));
      end("stop");
    }
  }
}

const listen = (server: ReturnType<typeof createServer>) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
  );

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** Waits until `done` holds, looking every 50 ms. */
async function poll(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 50));
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame) {
  const id = `real-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result, kind).toMatchObject({ ok: true });
  return result;
}

type Event = { kind: string; payload: Frame };
const eventsOf = (frame: Frame) =>
  frame.t === "task.events" ? (frame.events as Event[]) : ([] as Event[]);

interface Shown {
  messages: { role: string; text: string }[];
  turns: { id: string; status: string; stopReason?: string | null }[];
}

async function snapshot(peer: Peer, taskId: string): Promise<Shown> {
  peer.send({ t: "follow", stream: "task", taskId });
  return (await until(
    peer,
    (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
  )) as unknown as Shown;
}

describe.skipIf(!ENABLED)("real OpenCode on the engine, scripted model, no account", () => {
  const provider = new ScriptedProvider();
  let root = "";
  let home = "";
  let env: Record<string, string> = {};
  let policy = "";
  let profile = "";
  let config = "";

  /** Runs a program under the sandbox: loopback only, nothing under /Users read, writes in the profile. */
  const sandboxed = (command: string, args: readonly string[]) => ({
    command: "/usr/bin/sandbox-exec",
    args: ["-p", policy, command, ...args],
  });

  const adapter = (): AgentAdapter =>
    WINDOWS
      ? new AcpAdapter({ agent: OPENCODE, version: "0.0.0-test" })
      : new AcpAdapter({
          agent: OPENCODE,
          version: "0.0.0-test",
          programPath: PROGRAM!,
          start: (launch) =>
            spawnCodex({ ...launch, ...sandboxed(launch.command, launch.args) }, spawn),
          // The look's `opencode models`, in the same sandbox.
          startProgram: programStarter(((
            command: string,
            args: string[],
            options: SpawnOptions,
          ) => {
            const run = sandboxed(command, args);
            return spawn(run.command, run.args, options);
          }) as typeof spawn),
        });

  let engine: Engine | undefined;
  const start = async () => {
    engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["opencode", adapter()]]),
      env,
      setUp: {
        start: () => {
          throw new Error("nothing is installed or signed in here");
        },
        platform: process.platform,
        home: join(root, "home"),
      },
    });
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    return peer;
  };

  beforeAll(async () => {
    offerUnreleased(true);
    root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-engine-opencode-")));
    for (const name of ["home", "cache", "config/opencode", "data", "state", "tmp"])
      mkdirSync(join(root, name), { recursive: true });
    home = join(root, "engine");
    const port = await listen(provider.server);
    config = join(root, "config/opencode/opencode.json");
    profile = JSON.stringify({
      ...(WINDOWS ? { enabled_providers: ["bravo"] } : {}),
      provider: {
        bravo: {
          npm: "@ai-sdk/openai-compatible",
          name: "Bravo",
          options: { baseURL: `http://127.0.0.1:${port}/bravo/v1`, apiKey: "none" },
          models: { small: { name: "Small" }, large: { name: "Large" } },
        },
      },
      // OpenCode's own default, as the profile's settings name it.
      model: CHOSEN,
      autoupdate: false,
      share: "disabled",
    });
    if (!WINDOWS) writeFileSync(config, profile);
    env = {
      HOME: join(root, "home"),
      TMPDIR: `${join(root, "tmp")}/`,
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
      LANG: "en_US.UTF-8",
      // A provider's key in its environment: OpenCode lists it as a sign-in. Made up, and never
      // used, since every call is held to the scripted provider.
      ...(WINDOWS ? {} : { ANTHROPIC_API_KEY: "not-a-real-key" }),
    };
    for (const name of ["cache", "config", "data", "state"])
      env[`XDG_${name.toUpperCase()}_HOME`] = join(root, name);
    if (WINDOWS) {
      if (!PREFIX || !isAbsolute(PREFIX))
        throw new Error("Give the absolute path of a test npm prefix");
      const user = join(root, "home");
      Object.assign(env, {
        PATH: join(root, "npm"),
        USERPROFILE: user,
        HOMEDRIVE: user.slice(0, 2),
        HOMEPATH: user.slice(2),
        APPDATA: join(user, "AppData", "Roaming"),
        LOCALAPPDATA: join(user, "AppData", "Local"),
        TEMP: join(root, "tmp"),
        TMP: join(root, "tmp"),
        OPENCODE_TEST_MANAGED_CONFIG_DIR: join(root, "managed"),
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "127.0.0.1,localhost",
        DO_NOT_TRACK: "1",
      });
      // With no credentials OpenCode can still list free models. Here there are none.
      writeFileSync(config, JSON.stringify({ enabled_providers: ["bravo"], autoupdate: false }));
    }
    policy = `(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:*"))(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))(deny file-read* (subpath "/Users"))(deny file-write*)(allow file-write* (subpath "${root}") (literal "/dev/null"))`;
  });

  afterAll(async () => {
    provider.streamed.resolve();
    provider.release();
    await engine?.close();
    provider.server.close();
    offerUnreleased(false);
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it("F-754: chooses OpenCode, streams an answer, stops, reopens and refuses a write", async () => {
    let peer = await start();

    // Found, signed in, with its models and its own default.
    const shell = await until(peer, (frame) => {
      const row = (frame.agents as ShellAgent[] | undefined)?.find(
        (each) => each.agent === "opencode",
      );
      return frame.t === "shell" && row !== undefined && row.state !== "looking";
    });
    let row = (shell.agents as ShellAgent[]).find((each) => each.agent === "opencode")!;
    if (WINDOWS) {
      const checkAgain = async () => {
        const id = `look-${++ids}`;
        peer.send({ t: "call", id, kind: "agents.look", payload: { fresh: true } });
        const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
        expect(answer).toMatchObject({ ok: true });
        return (answer.value as { agents: ShellAgent[] }).agents.find(
          (each) => each.agent === "opencode",
        )!;
      };
      expect(row.state).toBe("not-found");
      expect(row.installCommand).toBe("npm.cmd install -g opencode-ai@1");
      const prefix = join(root, "npm");
      const bin = join("node_modules", "opencode-ai", "bin");
      mkdirSync(join(prefix, bin), { recursive: true });
      copyFileSync(join(PREFIX!, "opencode.cmd"), join(prefix, "opencode.cmd"));
      const executable = join(prefix, bin, "opencode.exe");
      linkSync(join(PREFIX!, bin, "opencode.exe"), executable);
      expect(await findAcpProgram(OPENCODE, env)).toBe(executable);
      expect(await checkAgain()).toMatchObject({
        state: "not-signed-in",
        signInCommand: "opencode.cmd auth login",
      });
      writeFileSync(config, profile);
      // A usable model with no credential makes no claim about sign-in.
      expect((await checkAgain()).state).toBe("unknown");
      writeFileSync(
        join(root, "data/opencode/auth.json"),
        JSON.stringify({ bravo: { type: "api", key: "scripted" } }),
      );
      row = await checkAgain();
    }
    expect(row.state).toBe("ready");
    expect(row.models.map((model) => model.id)).toEqual(
      expect.arrayContaining(["bravo/small", "bravo/large"]),
    );
    expect(row.models.filter((model) => model.isDefault).map((model) => model.id)).toEqual([
      CHOSEN,
    ]);

    // A bot on OpenCode, naming no model: it starts on OpenCode's own.
    const made = await command(peer, "bot.create", {
      name: "Pip",
      job: "Says hello.",
      agent: "opencode",
      permissions: "ask",
    });
    const botId = (made.made as string[])[0]!;
    const ready = await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
    );
    expect((ready.bots as Frame[]).find((bot) => bot.id === botId)!.model).toBe(CHOSEN);
    const task = await command(peer, "task.create", { botId, title: "Hello" });
    const taskId = (task.made as string[])[0]!;
    await snapshot(peer, taskId);

    // One streamed answer.
    provider.replies.push({ say: FIRST });
    await command(peer, "message.send", { taskId, text: "Say hello" });
    const live: string[] = [];
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "task.live" && frame.taskId === taskId && frame.text) {
        live.push(String(frame.text));
        provider.streamed.resolve();
      }
      const ended = eventsOf(frame).find((event) => event.kind === "turn.ended");
      if (ended !== undefined) {
        expect(ended.payload).toMatchObject({ status: "finished" });
        break;
      }
    }
    expect(live[0]?.trim()).toBe(FIRST[0]!.trim());
    expect(FIRST.join("")).toContain(live.at(-1)!.trim().split(" ")[0]!);
    let shown = await snapshot(peer, taskId);
    expect(shown.messages.filter((each) => each.role === "bot").map((each) => each.text)).toEqual([
      FIRST.join(""),
    ]);
    // Its instructions and the engine's tools reached it, and every call was on the chosen model.
    expect(provider.turns[0]!.body).toContain("<bot-instructions>");
    expect(provider.turns[0]!.body).toContain("Says hello.");
    expect(provider.turns[0]!.body).toContain("rename_bot");
    expect(new Set(provider.models)).toEqual(new Set([CHOSEN]));

    // A second turn, stopped while it answers.
    provider.replies.push({ hold: "Thinking about" });
    await command(peer, "message.send", { taskId, text: "Count to a thousand" });
    await until(
      peer,
      (frame) =>
        frame.t === "task.live" &&
        frame.taskId === taskId &&
        String(frame.text).includes("Thinking"),
    );
    const turnId = (await snapshot(peer, taskId)).turns.at(-1)!.id;
    await command(peer, "turn.stop", { turnId });
    const stopped = await until(peer, (frame) =>
      eventsOf(frame).some((event) => event.kind === "turn.ended"),
    );
    expect(eventsOf(stopped).find((event) => event.kind === "turn.ended")!.payload).toMatchObject({
      turnId,
      status: "stopped",
    });
    // The request the stopped turn was waiting on was cut.
    await poll(() => provider.cut);
    provider.release();
    shown = await snapshot(peer, taskId);
    expect(shown.turns.map((each) => each.status)).toEqual(["finished", "stopped"]);

    // The engine starts again: the task reads back the same, and its next turn carries on the
    // conversation OpenCode keeps.
    const before = shown.messages.map(({ role, text }) => ({ role, text }));
    peer.socket.terminate();
    await engine!.close();
    peer = await start();
    shown = await snapshot(peer, taskId);
    expect(shown.messages.map(({ role, text }) => ({ role, text }))).toEqual(before);
    expect(shown.turns.map((each) => each.status)).toEqual(["finished", "stopped"]);
    expect(before.filter((each) => each.role === "person").map((each) => each.text)).toEqual([
      "Say hello",
      "Count to a thousand",
    ]);

    provider.replies.push({ say: ["Welcome back."] });
    await command(peer, "message.send", { taskId, text: "Are you still there?" });
    await until(peer, (frame) =>
      eventsOf(frame).some(
        (event) => event.kind === "turn.ended" && event.payload.status === "finished",
      ),
    );
    const third = provider.turns.at(-1)!;
    expect(third.model).toBe(CHOSEN);
    expect(third.body).toContain("Say hello");
    expect(third.body).toContain(FIRST.join(""));
    // OpenCode's own conversation, opened again: the engine handed it no history of its own.
    expect(third.body).not.toContain("<task-history>");
    shown = await snapshot(peer, taskId);
    expect(shown.messages.filter((each) => each.role === "bot").map((each) => each.text)).toEqual(
      expect.arrayContaining([FIRST.join(""), "Welcome back."]),
    );
    expect(JSON.stringify(shown.messages)).not.toContain("Late reply");

    const file = join(root, "refused.txt");
    provider.replies.push({ write: file }, { say: ["No change."] });
    await command(peer, "message.send", { taskId, text: "Write the file" });
    const asking = await until(peer, (frame) =>
      eventsOf(frame).some(
        (event) => event.kind === "request.changed" || event.kind === "turn.ended",
      ),
    );
    const ask = eventsOf(asking).find(
      (event) => event.kind === "request.changed" && event.payload.status === "open",
    )?.payload;
    expect(ask).toBeDefined();
    const no = (ask!.options as { id: string; label: string }[]).find((option) =>
      /reject|deny/i.test(option.id + option.label),
    );
    expect(no).toBeDefined();
    expect(existsSync(file)).toBe(false);
    await command(peer, "request.answer", {
      turnId: ask!.turnId,
      requestId: ask!.requestId,
      answer: { optionId: no!.id },
    });
    const last = await until(peer, (frame) =>
      eventsOf(frame).some((event) => event.kind === "turn.ended"),
    );
    expect(eventsOf(last).find((event) => event.kind === "turn.ended")!.payload.status).toBe(
      "finished",
    );
    expect(existsSync(file)).toBe(false);
    expect(new Set(provider.models)).toEqual(new Set([CHOSEN]));
    peer.socket.terminate();
    await engine!.close();
    engine = undefined;
    expect(existsSync(file)).toBe(false);
  }, 90_000);
});

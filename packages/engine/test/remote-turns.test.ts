// A bot's turn on the machine it works on: the home runs it through a remote adapter, the machine
// runs its own program with its own sign-in, and what it reports lands in the home's record. A home
// engine and the machine's `work`, each in a temporary home of its own on one computer, with the
// scripted agent.
import type * as nodeFs from "node:fs";
import { readdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { createMachineHub, NO_FILES_THERE } from "../src/remote.ts";
import type { Payload } from "../src/types.ts";
import {
  joinHome,
  NO_SUCH_SUBSCRIPTION,
  readWork,
  setWork,
  startWork,
  SWITCH_OFF,
} from "../src/work.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// The switch is read again as each of the home's frames comes, as well as when the machine's home
// folder changes. With no watcher, the frame is all that reads it, which these tests need.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof nodeFs>()),
  watch: () => {
    throw new Error("no watcher here");
  },
}));

const MACHINE_ENV = { PATH: "/usr/bin", HOME: "/machine/own" };
let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  const frame = await until(peer, (each) => each.t === "answer" && each.id === id);
  return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
}

async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

async function snapshot(peer: Peer, taskId: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  const shown = await until(
    peer,
    (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
  );
  peer.send({ t: "unfollow", stream: "task", taskId });
  return shown as Frame & { turns: Frame[]; messages: Frame[]; requests: Frame[] };
}

/** What the home's record holds on disk, its write-ahead log included. */
const kept = (engineHome: string): string[] =>
  readdirSync(engineHome)
    .filter((name) => name.startsWith("record.sqlite"))
    .map((name) => readFileSync(join(engineHome, name)).toString("latin1"));

/** The home's own agent, which never runs a turn bound to a machine: every session is kept. */
function homeAgent(opened: OpenSessionInput[]): AgentAdapter {
  return {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    look: async () => ({ found: true, signedIn: true }),
    openSession: (input) => {
      opened.push(input);
      return new ScriptedAgent({ turns: [[{ type: "say", pieces: ["At home"] }]] }).openSession(
        input,
      );
    },
  };
}

/**
 * A home with Pip, which works on a machine that joined it, and that machine's `work` running with
 * `machineAgent` as its own Codex. `set` is written to Pip's row while the home is stopped.
 */
async function machineAndHome(machineAgent: AgentAdapter, set = "subscription_chosen = 1") {
  const engineHome = join(tempDir("engine-home-"), "home");
  const atHome: OpenSessionInput[] = [];
  const start = async () => {
    const running = await startEngine({
      home: engineHome,
      ownerSecret: SECRET,
      agents: new Map([["codex", homeAgent(atHome)]]),
      env: { ONLY_AT_HOME: "home-value" },
      clock: manualClock(),
    });
    onTestFinished(() => running.close());
    return { running, me: await owner(running.port) };
  };
  const first = await start();
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  const code = await ask(first.me, "call", "machine.code.create");
  const address = `ws://127.0.0.1:${first.running.port}`;
  const engineId = first.running.engineId;
  await joinHome(
    work,
    { address, engineId },
    (code.value as { code: string }).code,
    "Spare laptop",
  );
  const machineId = readWork(work).home!.id;
  const made = await command(first.me, "bot.create", {
    name: "Pip",
    job: "Helps.",
    agent: "codex",
  });
  const botId = (made.made as string[])[0]!;
  await vi.waitFor(async () => {
    first.me.send({ t: "follow", stream: "shell" });
    const shell = await until(first.me, (frame) => frame.t === "shell");
    first.me.send({ t: "unfollow", stream: "shell" });
    expect(shell.bots).toContainEqual(expect.objectContaining({ id: botId, status: "ready" }));
  });
  const task = await command(first.me, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0]!;
  await first.running.close();
  const db = new DatabaseSync(join(engineHome, "record.sqlite"));
  db.prepare(`UPDATE bots SET works_on = ?, ${set} WHERE id = ?`).run(machineId, botId);
  db.close();

  const home = await start();
  const stop = new AbortController();
  const running = startWork({
    home: work,
    agents: new Map([["codex", machineAgent]]),
    env: MACHINE_ENV,
    signal: stop.signal,
  });
  onTestFinished(async () => {
    stop.abort();
    await running.done;
  });
  await vi.waitFor(async () =>
    expect((await ask(home.me, "read", "machines.list")).value).toMatchObject([
      { connected: true },
    ]),
  );
  const send = (text: string) => command(home.me, "message.send", { taskId, text });
  const turns = async () => (await snapshot(home.me, taskId)).turns;
  return { ...home, engineHome, work, botId, taskId, machineId, atHome, send, turns };
}

const scripted = (...turns: ScriptStep[][]) =>
  new ScriptedAgent({
    turns,
    capabilities: {
      canSteer: true,
      permissionModes: ["read-only", "ask", "auto-edit", "full-access"],
    },
  });

describe("a turn on the machine a bot works on", () => {
  it("F-274 runs there, on that machine's own program and sign-in, and its events land at home", async () => {
    // It names the file it made by its whole path on the machine, as a program does.
    const opened: OpenSessionInput[] = [];
    const programs: ScriptedAgent[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async (input) => {
        opened.push(input);
        const made = { path: join(input.cwd, "notes.md"), kind: "made" as const };
        const script: ScriptStep[] = [
          {
            type: "work",
            id: "w1",
            kind: "file_change",
            title: "Edit",
            status: "completed",
            changes: [made],
          },
          { type: "say", pieces: ["Planned ", "on the laptop."] },
        ];
        const program = new ScriptedAgent({ turns: [script] });
        programs.push(program);
        return program.openSession(input);
      },
    };
    const at = await machineAndHome(agent);
    expect(await at.send("Plan the launch.")).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Planned on the laptop." });
    expect(shown.turns[0]).toMatchObject({ worksOn: at.machineId, subscriptionId: "codex" });
    expect(programs.flatMap((program) => program.started.map((turn) => turn.text))).toEqual([
      expect.stringContaining("Plan the launch."),
    ]);
    const item = await ask(at.me, "read", "task.item", {
      taskId: at.taskId,
      turnId: shown.turns[0]!.id,
      itemId: "w1",
    });
    // Named in the bot's folder there, not as a file outside it.
    const { changes } = (item.value as { item: { changes: unknown[] } }).item;
    expect(changes).toEqual([{ path: "notes.md", kind: "made" }]);

    // The machine's own folder, environment and sign-in: nothing of the home's.
    const [first] = opened;
    expect(first!.cwd).toBe(join(at.work, "bots", at.botId));
    expect(first!.env).toEqual(MACHINE_ENV);
    expect(first!.home).toBeUndefined();
    expect(first!.instructions).not.toContain(at.engineHome);
    expect(first!.instructions).toContain("Every turn starts in your folder.");
    expect(new URL(first!.toolServer!.url).host).not.toBe(`127.0.0.1:${at.running.port}`);
    expect(at.atHome).toEqual([]);
    // And nothing of the machine's is kept at home: neither its folder nor its environment.
    for (const bytes of kept(at.engineHome)) {
      expect(bytes).not.toContain(at.work);
      expect(bytes).not.toContain(MACHINE_ENV.HOME);
    }
  });

  it("F-274 Stop ends a turn running there", async () => {
    const agent = scripted([
      { type: "say", pieces: ["Starting"] },
      { type: "ask", id: "q1", kind: "question", prompt: "Which day?" },
      { type: "say", pieces: ["Never said"] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "stopped" }]));
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.messages.map((message) => message.text)).not.toContain("Never said");
  });

  it("F-274 an approval waits for the person there, and their answer reaches the machine", async () => {
    const agent = scripted([
      {
        type: "ask",
        id: "a1",
        kind: "approval",
        prompt: "Run the tests?",
        options: [
          { id: "allow", label: "Allow" },
          { id: "deny", label: "Deny" },
        ],
      },
      { type: "say", pieces: ["Ran them."] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Check it.");
    await vi.waitFor(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([
        { id: "a1", kind: "approval", status: "open" },
      ]),
    );
    // It waits for the person.
    expect(await at.turns()).toMatchObject([{ status: "running" }]);
    const [turn] = await at.turns();
    const answered = await command(at.me, "request.answer", {
      turnId: turn!.id,
      requestId: "a1",
      answer: { optionId: "allow" },
    });
    expect(answered).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect((await snapshot(at.me, at.taskId)).messages.at(-1)).toMatchObject({ text: "Ran them." });
  });

  it("F-274 the bot's tools reach the home through the machine's loopback proxy", async () => {
    const agent = scripted([
      { type: "tool", id: "t1", tool: "rename_bot", input: { name: "Pip the Second" } },
      { type: "say", pieces: ["Renamed."] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Take a new name.");
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.bots).toContainEqual(
      expect.objectContaining({ id: at.botId, name: "Pip the Second" }),
    );
    expect((await snapshot(at.me, at.taskId)).messages.at(-1)).toMatchObject({ text: "Renamed." });
  });

  it("F-274 the proxy takes only its session's secret, by its own loopback host, while the turn it serves runs", async () => {
    const agent = scripted([
      { type: "ask", id: "q1", kind: "question", prompt: "Which day?" },
      { type: "say", pieces: ["Done."] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const server = agent.opened[0]!.toolServer!;
    const url = new URL(server.url);
    expect(url.hostname).toBe("127.0.0.1");
    // Nothing answers at the same port on this computer's other addresses.
    const outside = Object.values(networkInterfaces())
      .flat()
      .filter((each) => each !== undefined && !each.internal && each.family === "IPv4");
    for (const { address } of outside.slice(0, 1) as { address: string }[]) {
      await expect(
        fetch(`http://${address}:${url.port}/mcp`, { method: "POST" }),
      ).rejects.toThrow();
    }
    const initialize = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    });
    const post = (token: string, headers: Record<string, string> = {}) =>
      fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...headers,
        },
        body: initialize,
      }).then((response) => response.status);
    expect(await post(server.bearerToken)).toBe(200);
    expect(await post(`${server.bearerToken}x`)).toBe(401);
    expect(await post(server.bearerToken, { origin: "http://example.invalid" })).toBe(401);
    // The secret is the machine's own: the home neither keeps nor sees it.
    expect(kept(at.engineHome).some((bytes) => bytes.includes(server.bearerToken))).toBe(false);

    const [turn] = await at.turns();
    await command(at.me, "request.answer", {
      turnId: turn!.id,
      requestId: "q1",
      answer: { text: "Friday" },
    });
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    // No turn runs now, so nothing is taken, whatever the secret.
    await vi.waitFor(async () => expect(await post(server.bearerToken)).toBe(403));
  });

  it("F-274 runs only on the subscription it was sent for, which the machine must have: the home picks none", async () => {
    const agent = scripted([{ type: "say", pieces: ["Never"] }]);
    const at = await machineAndHome(agent, "subscription_chosen = 1, subscription = 'codex-work'");
    await at.send("Plan the launch.");
    await vi.waitFor(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", subscriptionId: "codex-work", failureMessage: NO_SUCH_SUBSCRIPTION },
      ]),
    );
    expect(agent.opened).toEqual([]);
    expect(at.atHome).toEqual([]);
  });

  it("F-274 the machine's own subscription's limits and usage mark none of the home's", async () => {
    const agent = scripted([
      { type: "limits", limits: { windows: [{ id: "five-hour", usedPercent: 100 }] } },
      { type: "end", outcome: "failed", failure: { kind: "usage_limit" } },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.subscriptions).toContainEqual(
      expect.objectContaining({ id: "codex", limits: null, out: null }),
    );
  });

  it("F-274 nothing runs on a machine whose own switch is off, whatever the home asks", async () => {
    const agent = scripted(
      [{ type: "say", pieces: ["First"] }],
      [{ type: "say", pieces: ["Never"] }],
    );
    const at = await machineAndHome(agent);
    await at.send("One.");
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    setWork(at.work, { on: false });
    // The session the home keeps for the task is refused a turn.
    await at.send("Two.");
    await vi.waitFor(async () =>
      expect((await at.turns()).at(-1)).toMatchObject({
        status: "failed",
        failureMessage: SWITCH_OFF,
      }),
    );
    expect(agent.started).toHaveLength(1);
    expect(at.atHome).toEqual([]);
  });

  it("F-274 a machine that loses its home ends the turn it ran for it", async () => {
    const program = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const ended: string[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        session.subscribe((event) => {
          if (event.type === "session" && event.status === "closed") ended.push("closed");
        });
        return session;
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await vi.waitFor(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    expect(ended).toEqual([]);
    await at.running.close();
    await vi.waitFor(() => expect(ended).toEqual(["closed"]));
  });

  it("F-274 only a machine's own session sends `work` frames", async () => {
    const at = await machineAndHome(scripted());
    at.me.send({ t: "work", body: { kind: "agents", agents: {} } });
    expect(await at.me.next()).toEqual({ t: "refused", reason: "credential" });
    // A device that paired with the home is refused the same.
    const code = await ask(await owner(at.running.port), "call", "device.code.create");
    const device = await connect(at.running.port);
    device.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: (code.value as { code: string }).code, name: "Ada's phone" },
    });
    expect(await device.next()).toMatchObject({ t: "welcome" });
    device.send({ t: "work", body: { kind: "agents", agents: {} } });
    expect(await until(device, (frame) => frame.t === "refused")).toEqual({
      t: "refused",
      reason: "credential",
    });
  });
});

describe("the home's remote adapter", () => {
  /** A hub linked to one machine, with every frame it sent kept. */
  const linked = () => {
    const hub = createMachineHub({ names: () => [{ id: "pip", name: "Pip" }] });
    const sent: Payload[] = [];
    const link = hub.link("machine-1", (body) => sent.push(body));
    const adapter = hub.adapter("machine-1", {
      botId: "pip",
      agent: "codex",
      subscription: "codex",
    })!;
    return { hub, sent, link, adapter };
  };
  const input: OpenSessionInput = {
    cwd: "/home-engine/bots/pip",
    instructions: "You are Pip.",
    env: { HOME_ONLY: "home-secret-value" },
    home: "/home-engine/subscriptions/codex-work",
    toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "home-token-value" },
    secrets: ["home-token-value"],
    filesFolder: "/home-engine/task-files/t1",
    engineToolCard: () => "card",
    model: "gpt",
  };

  it("F-274 sends the machine no folder, environment, program home or token of the home's", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const [open] = sent;
    expect(Object.keys(open!).sort()).toEqual(
      [
        "agent",
        "botId",
        "id",
        "instructions",
        "kind",
        "model",
        "names",
        "sid",
        "subscription",
      ].sort(),
    );
    const text = JSON.stringify(open);
    for (const value of ["/home-engine", "home-secret-value", "home-token-value"]) {
      expect(text).not.toContain(value);
    }
    link.receive({ kind: "answer", id: open!.id, ok: true });
    const session = await opening;
    await expect(
      session.startTurn({
        turnId: "t1",
        text: "Hi",
        files: [{ path: "/home-engine/task-files/t1/a.txt" }],
      }),
    ).rejects.toThrow(NO_FILES_THERE);
  });

  it("F-274 answers a tool request only for a session it opened there, in the turn it runs", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    await opening;
    const answered = (id: string) =>
      sent.find((body) => body.kind === "tool.answer" && body.id === id);
    link.receive({
      kind: "tool",
      id: "x1",
      sid: "not-opened",
      turnId: "t1",
      headers: {},
      body: "{}",
    });
    link.receive({ kind: "tool", id: "x2", sid: open.sid, turnId: "t1", headers: {}, body: "{}" });
    await vi.waitFor(() => {
      expect(answered("x1")).toMatchObject({ status: 401 });
      expect(answered("x2")).toMatchObject({ status: 403 });
    });
    // An event for a session it didn't open is dropped, and one that doesn't fit too.
    link.receive({
      kind: "event",
      sid: "not-opened",
      event: { type: "turn_started", turnId: "t1" },
    });
    link.receive({ kind: "event", sid: open.sid, event: { type: "message", turnId: 1 } });
  });

  it("F-274 a machine that disconnects closes its sessions, and opens none until it is back", async () => {
    const { hub, sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    link.receive({ kind: "answer", id: sent[0]!.id, ok: true });
    const session = await opening;
    const seen: string[] = [];
    session.subscribe((event) => event.type === "session" && seen.push(event.status));
    expect(hub.linked("machine-1")).toBe(true);
    link.close();
    expect(seen.at(-1)).toBe("closed");
    expect(hub.linked("machine-1")).toBe(false);
    expect(
      hub.adapter("machine-1", { botId: "pip", agent: "codex", subscription: "codex" }),
    ).toBeUndefined();
  });
});

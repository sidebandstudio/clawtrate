// This device marked as the owner's own, on the desktop host (`host/owner-mark.ts`): on a real
// engine in this process, with a stand-in for `sudo`'s answer there and for this Mac's Terminal.
import { parseBridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { createEngineClient, type EngineSocket, type PairedDevice } from "@clawtrate/engine-client";
import { markLine } from "@clawtrate/machines";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { CODE_LASTS_MS, ownMarkHost, type OwnMarkOptions } from "../src/host/owner-mark.ts";
import type { DevicesOn } from "../src/host/paired-devices.ts";
import { answerOwnMarkCommand, isOwnMarkCommand } from "../src/main/own-mark-commands.ts";
import { machineName } from "../../../packages/ui/src/format.ts";
import { othersChatWords } from "../../../packages/ui/src/others-chat-words.ts";
import { engineBox, seedBox, until } from "./machines/engine-box.ts";

const PROGRAM = "/opt/clawtrate/bin/clawtrate-engine";
const page = () => true;

/** A device of the box's, connected, and its id. */
async function deviceOn(box: Awaited<ReturnType<typeof engineBox>>, name = "MacBook") {
  const { code } = (await box.owner.call("device.code.create", { host: null })) as { code: string };
  let paired: PairedDevice | undefined;
  let socket: WebSocket;
  const client = createEngineClient({
    open: (url) => (socket = new WebSocket(url)) as unknown as EngineSocket,
    reconnect: false,
    pair: { code, name },
    onPaired: (device) => (paired = device),
  });
  onTestFinished(() => client.stop());
  const connect = async () => {
    void client.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
    await until(client.store, (state) => state.connection.status === "connected");
  };
  await connect();
  /** The connection drops, and comes back to the same engine. */
  const reconnected = async () => {
    socket.terminate();
    await until(client.store, (state) => state.connection.status !== "connected");
    await connect();
  };
  return { client, id: paired!.id, reconnected };
}

async function setup(
  terminal: "yes" | "unconfirmable" | "no" = "yes",
  { program = PROGRAM, ...options }: OwnMarkOptions & { program?: string } = {},
) {
  const box = await engineBox({ markTerminal: async () => terminal, markProgram: program });
  const { client, id, reconnected } = await deviceOn(box);
  const opened: string[] = [];
  const ssh = { homeId: "home-1", name: "studio" };
  let at: DevicesOn | null = { client, self: id, ssh };
  const host = ownMarkHost(() => at, {
    openTerminal: async (line) => {
      opened.push(line);
      return true;
    },
    ...options,
  });
  const code = async () => {
    const made = await host.code(page);
    if (made.kind !== "made") throw new Error("no code");
    return made;
  };
  const use = (code: string, ownerDevice = true) =>
    box.owner.call("device.owner.set", { deviceId: id, ownerDevice, ...(ownerDevice && { code }) });
  return {
    box,
    client,
    id,
    ssh,
    host,
    opened,
    code,
    use,
    reconnected,
    on: (next: DevicesOn | null) => (at = next),
  };
}

describe("#4146: this device's own mark on the host", () => {
  it.each([
    ["yes", { kind: "offered", by: "terminal" }],
    // The owner's app is open there, and takes the code itself.
    ["unconfirmable", { kind: "offered", by: "app" }],
    ["no", { kind: "offered", by: "app" }],
  ] as const)(
    "#4146: with the Terminal there at %s, the mark is offered so",
    async (way, offered) => {
      const { host, box } = await setup(way);
      expect(await host.read(page)).toEqual(offered);
      if (way === "yes") return;
      box.owner.stop();
      await expect
        .poll(() => host.read(page))
        .toEqual({ kind: way === "unconfirmable" ? "unconfirmable" : "none" });
    },
  );

  it.each([
    ["not-administrator", "not-administrator"],
    // An answer this app doesn't know yet: nothing is offered.
    ["something-newer", "none"],
  ])(
    "#4146: with the Terminal there at %s, the owner's app takes the code while it is open, else it is %s",
    async (terminal, kind) => {
      const { host, client } = await setup();
      const { call } = client;
      let now = { terminal, app: true };
      client.call = async (asked, payload) => ({
        ...((await call(asked, payload)) as object),
        ...now,
      });
      expect(await host.read(page)).toEqual({ kind: "offered", by: "app" });
      expect(await host.code(page)).toMatchObject({ kind: "made", by: "app", command: null });
      now = { terminal, app: false };
      expect(await host.read(page)).toEqual({ kind });
      expect(await host.code(page)).toEqual({ kind: "failed" });
    },
  );

  it("#4146: nothing is offered on this Mac's own engine, on none, to another page, or by an engine without it", async () => {
    const { box, host, client, id, on } = await setup();
    expect(await host.read(() => false)).toEqual({ kind: "none" });
    const { call } = client;
    // The engine couldn't be asked: that much is said, and nothing else is known.
    client.call = () => Promise.reject(new Error("anything"));
    expect(await host.read(page)).toEqual({ kind: "none", unread: true });
    client.call = call;
    on({ client: box.owner, self: null });
    expect(await host.read(page)).toEqual({ kind: "none" });
    expect(await host.code(page)).toEqual({ kind: "failed" });
    expect(await host.drop(page)).toEqual({ kind: "failed", reason: "other" });
    on(null);
    expect(await host.read(page)).toEqual({ kind: "none" });
    on({ client, self: id });
    expect((await host.read(page)).kind).toBe("offered");
  });

  it("#4146: the code is made with its line, its end is told, and the mark can be taken back", async () => {
    const { host, code, use, opened, ssh } = await setup();
    const made = await code();
    // The owner's app is open there, and takes it too.
    expect(made).toMatchObject({ by: "terminal", app: true, name: "MacBook", opens: true });
    expect(made.code).toMatch(/^[A-Z2-7]{8}$/);
    expect(made.expiresAt).toBeGreaterThan(Date.now());
    // The app's own line, with only the program's path from the engine, and never the code.
    const line = markLine(PROGRAM, "studio")!;
    expect(made.command).toEqual({ line, reaches: true });
    expect(line).not.toContain(made.code);
    expect(await host.terminal(ssh.homeId, page)).toBe(true);
    expect(opened).toEqual([line]);
    const end = host.ended(made.id);
    await use(made.code);
    expect(await end).toBe("marked");
    // Read again by its id, once it ended.
    expect(await host.ended(made.id)).toBe("marked");
    expect(await host.read(page)).toEqual({ kind: "mine" });
    expect(await host.terminal(ssh.homeId, page)).toBe(false);
    expect(await host.drop(page)).toEqual({ kind: "done" });
    expect((await host.read(page)).kind).toBe("offered");
  });

  it("#4146: Terminal opens only for the code waiting now, on the computer asked for, from the app's own page", async () => {
    const { host, code, client, id, ssh, opened, on } = await setup();
    expect(await host.terminal(ssh.homeId, page)).toBe(false);
    await code();
    expect(await host.terminal("another", page)).toBe(false);
    expect(await host.terminal(ssh.homeId, () => false)).toBe(false);
    on({ client, self: id, ssh: { homeId: "home-2", name: "studio" } });
    expect(await host.terminal(ssh.homeId, page)).toBe(false);
    expect(await host.terminal("home-2", page)).toBe(false);
    expect(opened).toEqual([]);
  });

  it("#4146: a newer code ends the one before it, and three wrong ones end it", async () => {
    const { host, code, use } = await setup();
    const first = await code();
    const end = host.ended(first.id);
    const second = await code();
    expect(await end).toBe("replaced");
    const wrong = second.code === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA";
    for (let i = 0; i < 3; i++) await expect(use(wrong)).rejects.toThrow();
    expect(await host.ended(second.id)).toBe("wrong");
  });

  it("#4146: a lost connection ends it, and an unknown code is lost", async () => {
    const { box, host, code, ssh } = await setup();
    const made = await code();
    const end = host.ended(made.id);
    await box.engine.close();
    expect(await end).toBe("lost");
    expect(await host.ended("code-99")).toBe("lost");
    expect(await host.terminal(ssh.homeId, page)).toBe(false);
  });

  it("#4146: a yes after the connection is back is told, and the mark read again says so", async () => {
    const { host, code, use, client, reconnected } = await setup();
    const made = await code();
    await reconnected();
    expect(await host.ended(made.id)).toBe("lost");
    expect((await host.read(page)).kind).toBe("offered");
    const { marksTold = 0 } = client.state.connection;
    await use(made.code);
    await until(client.store, ({ connection }) => (connection.marksTold ?? 0) > marksTold);
    expect(await host.read(page)).toEqual({ kind: "mine" });
    expect(await host.code(page)).toEqual({ kind: "failed" });
  });

  it("#4146: where the code is typed goes by the answer it came in, and with nowhere there is none", async () => {
    const { host, client } = await setup();
    expect(await host.read(page)).toEqual({ kind: "offered", by: "terminal" });
    const { call } = client;
    let now = { terminal: "unconfirmable", app: true };
    client.call = async (kind, payload) => ({ ...((await call(kind, payload)) as object), ...now });
    const inApp = await host.code(page);
    expect(inApp).toMatchObject({ kind: "made", by: "app", command: null });
    expect(inApp).not.toHaveProperty("app");
    now = { terminal: "unconfirmable", app: false };
    expect(await host.code(page)).toEqual({ kind: "failed" });
    now = { terminal: "yes", app: false };
    const inTerminal = await host.code(page);
    expect(inTerminal).toMatchObject({ kind: "made", by: "terminal" });
    expect(inTerminal).not.toHaveProperty("app");
  });

  it.each([
    "/tmp/$(id)/clawtrate-engine",
    "/tmp/other",
    "clawtrate-engine",
    "/a\n/clawtrate-engine",
  ])("#4146: with a program at %j, no line is offered and nothing opens", async (program) => {
    const { host, code, ssh, opened } = await setup("yes", { program });
    expect(await code()).toMatchObject({ by: "terminal", command: null, opens: false });
    expect(await host.terminal(ssh.homeId, page)).toBe(false);
    expect(opened).toEqual([]);
  });

  it("#4146: without SSH the line is the one to run there, only copied, and so on a computer with no Terminal to open", async () => {
    const { host, code, client, id, on, ssh } = await setup();
    on({ client, self: id });
    expect(await code()).toMatchObject({
      command: { line: markLine(PROGRAM, null), reaches: false },
      opens: false,
    });
    const elsewhere = ownMarkHost(() => ({ client, self: id, ssh }), { windows: true });
    expect(await elsewhere.code(page)).toMatchObject({
      command: { line: markLine(PROGRAM, "studio", true), reaches: true },
      opens: false,
    });
    expect(await host.terminal(ssh.homeId, page)).toBe(false);
  });

  it("#4146: this Mac's background engine opens its own line in Terminal, without ssh, by that computer's id", async () => {
    const { host, code, client, id, on, opened } = await setup();
    on({ client, self: id, thisMac: { homeId: "home-here" } });
    const line = markLine(PROGRAM, null)!;
    expect(line).not.toContain("ssh");
    expect(await code()).toMatchObject({ command: { line, reaches: true }, opens: true });
    expect(await host.terminal("home-1", page)).toBe(false);
    expect(await host.terminal("home-here", page)).toBe(true);
    expect(opened).toEqual([line]);
    // No longer known as this Mac's: nothing opens.
    on({ client, self: id });
    expect(await host.terminal("home-here", page)).toBe(false);
  });

  it("#4146: a time from a clock set differently there isn't shown", async () => {
    const day = 86_400_000;
    for (const off of [-day, day]) {
      const now = () => Date.now() + off;
      const { code } = await setup("yes", { now });
      const { expiresAt } = await code();
      expect(expiresAt).toBeGreaterThan(now() - 60_000);
      expect(expiresAt).toBeLessThanOrEqual(now() + CODE_LASTS_MS);
    }
  });

  it("#4146: an answer that comes after the computer in use changed gives no code, and leaves the mark unread", async () => {
    const { host, client, id, on } = await setup();
    const { call } = client;
    client.call = async (kind, payload) => {
      const value = await call(kind, payload);
      on(null);
      return value;
    };
    expect(await host.code(page)).toEqual({ kind: "failed" });
    on({ client, self: id });
    expect(await host.read(page)).toEqual({ kind: "none", unread: true });
  });
});

describe("#3617: a device nobody marked, once the owner is alone again", () => {
  it("#3617: its chat says where to mark it and the mark is offered, and once marked it writes there again", async () => {
    const { box, host, client, code, use, reconnected } = await setup();
    await seedBox(box.owner);
    const taskOf = ({ bots, tasksByBot }: ClawtrateState) => tasksByBot[bots[0]?.id ?? ""]?.[0];
    const { key } = await until(client.store, taskOf);
    expect(taskOf(client.state)).not.toHaveProperty("cantWrite");
    const { hello } = box.owner.state.connection;
    // Someone joined since, and was removed. A running engine keeps its record to itself.
    await box.restart(() => {
      const db = new DatabaseSync(join(box.home, "record.sqlite"));
      const joined = Date.now();
      db.prepare(
        "INSERT INTO people (id, name, role, added_at, removed_at) VALUES ('sam', 'Sam', 'member', ?, ?)",
      ).run(joined, joined + 1);
      db.close();
    });
    // Connected again, not still: the owner's app may not have seen the old connection close yet.
    await until(
      box.owner.store,
      ({ connection }) => connection.status === "connected" && connection.hello !== hello,
    );
    await reconnected();
    const task = await until(client.store, (state) => {
      const now = taskOf(state);
      return now?.cantWrite && now;
    });
    const message = { taskId: key, text: "Hello" };
    await expect(client.command("message.send", message)).rejects.toThrow("isn't marked as yours");

    // What the bar there draws its sentence and its button from (`OthersChat`).
    const { connection } = client.state;
    const at = machineName(connection);
    expect(othersChatWords(task.whose, connection)).toBe(
      `This device isn't marked as yours, so it can't write here. Mark it in Settings › Computers on ${at}.`,
    );
    expect((await host.read(page)).kind).toBe("offered");

    const made = await code();
    const end = host.ended(made.id);
    await use(made.code);
    expect(await end).toBe("marked");
    await until(client.store, (state) => taskOf(state) && !taskOf(state)!.cantWrite);
    await client.command("message.send", message);
  });
});

describe("#4146: the commands of this device's own mark", () => {
  it("#4146: each is taken only whole, and Terminal's takes an id and never a command", () => {
    for (const type of ["ownMark", "ownMarkCode", "ownMarkDrop"] as const) {
      expect(parseBridgeCommand({ type, code: "ABCD2345" })).toEqual({ type });
      expect(isOwnMarkCommand({ type })).toBe(true);
    }
    expect(
      parseBridgeCommand({ type: "ownMarkTerminal", homeId: "home-1", line: "anything" }),
    ).toEqual({ type: "ownMarkTerminal", homeId: "home-1" });
    expect(parseBridgeCommand({ type: "ownMarkEnd", id: "code-1" })).toEqual({
      type: "ownMarkEnd",
      id: "code-1",
    });
    for (const bad of [
      { type: "ownMarkEnd" },
      { type: "ownMarkTerminal" },
      { type: "ownMarkTerminal", homeId: 7 },
      { type: "dismissDeviceMarked", id: "" },
    ])
      expect(() => parseBridgeCommand(bad), JSON.stringify(bad)).toThrow();
    expect(isOwnMarkCommand({ type: "pairedDevices" })).toBe(false);
  });

  it("#4146: a page that is gone is told nothing, and one that goes while it waits neither", async () => {
    const { host, code, use } = await setup();
    const made = await code();
    const wait = { type: "ownMarkEnd", id: made.id } as const;
    expect(await answerOwnMarkCommand(wait, host, () => false)).toBe("lost");
    let there = true;
    const end = answerOwnMarkCommand(wait, host, () => there);
    const stays = answerOwnMarkCommand(wait, host, page);
    there = false;
    await use(made.code);
    expect(await end).toBe("lost");
    expect(await stays).toBe("marked");
    expect(await answerOwnMarkCommand({ type: "ownMark" }, host, page)).toEqual({ kind: "mine" });
    expect(await answerOwnMarkCommand({ type: "ownMarkDrop" }, host, () => false)).toEqual({
      kind: "failed",
      reason: "other",
    });
  });
});

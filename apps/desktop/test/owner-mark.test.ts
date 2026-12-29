// This device marked as the owner's own, on the desktop host (`host/owner-mark.ts`): on a real
// engine in this process, with a stand-in for `sudo`'s answer there and for this Mac's Terminal.
import { parseBridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { createEngineClient, type EngineSocket, type PairedDevice } from "@clawtrate/engine-client";
import { proveMark } from "@clawtrate/engine/mark-proof";
import { MARK_WORDS } from "@clawtrate/engine/mark-words";
import {
  MARK_CODE_QUESTION,
  markLine,
  type Answer,
  type Talks,
  type Transport,
} from "@clawtrate/machines";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import {
  administratorSteps,
  WRONG_REST_MS,
  WRONG_TRIES,
  type AdministratorSteps,
} from "../src/host/administrator-steps.ts";
import { CODE_LASTS_MS, ownMarkHost, type OwnMarkOptions } from "../src/host/owner-mark.ts";
import type { DevicesOn } from "../src/host/paired-devices.ts";
import { answerOwnMarkCommand, isOwnMarkCommand } from "../src/main/own-mark-commands.ts";
import { machineName } from "../../../packages/ui/src/format.ts";
import { pinOf } from "../../../packages/engine/src/lan/key.ts";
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
  const dropped = async () => {
    socket.terminate();
    await until(client.store, (state) => state.connection.status !== "connected");
  };
  /** The connection drops, and comes back to the same engine. */
  const reconnected = async () => {
    await dropped();
    await connect();
  };
  return { client, id: paired!.id, connect, dropped, reconnected };
}

const newKey = () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  return { key, pin: pinOf(privateKey) };
};
/** The engine's key, and its pin as the app keeps it. */
const ENGINE = newKey();
const KEY = ENGINE.pin;
/** Another engine's. */
const OTHER = newKey();
/** The SSH key Studio shows, as `ssh` here knows it. */
const HOST_KEY = "ssh-ed25519 AAAAC3Nzastudio";

async function setup(
  terminal: "yes" | "unconfirmable" | "no" = "yes",
  { program = PROGRAM, ...options }: OwnMarkOptions & { program?: string } = {},
  name = "studio",
) {
  const box = await engineBox({ markTerminal: async () => terminal, markProgram: program });
  const { client, id, ...connection } = await deviceOn(box);
  const opened: string[] = [];
  const ssh = { homeId: "home-1", name, key: KEY };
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
    ...connection,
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

const PASSWORD = "open sesame";

/** What answers at one name: a look, and a step. */
type Way = { ssh: Talks; transport: Transport };

/**
 * A made-up computer over SSH, whose engine is the box's: `sudo` there takes `PASSWORD`, and the yes
 * marks the device as the program there would. `meet` is told each thing said to it before it is
 * answered; `cut`: the connection ends once the yes went. Every byte it was given is kept.
 */
async function overSsh({
  asked = () => {},
  meet = () => {},
  use,
  cut = false,
  first = () => false,
  more = () => false,
  terminal = "yes",
  looking = () => {},
  now,
  beside,
}: {
  /** Before it asks for the password. */
  asked?: () => unknown;
  meet?: (said: string) => unknown;
  /** The mark given there with the code; by default the engine's own. */
  use?: (code: string) => Promise<unknown>;
  cut?: boolean;
  /** Whether `sudo` there asks for something else before the password. */
  first?: () => boolean;
  /** Whether it does after the password. */
  more?: () => boolean;
  terminal?: "yes" | "no";
  /** While it is looked at, before it answers. */
  looking?: () => unknown;
  now?: () => number;
  /** Another computer the same app reaches, by its own name. */
  beside?: { name: string; ways: Map<string, Way>; steps: AdministratorSteps };
} = {}) {
  /** Who it says is there, and each time it was asked before any password was. */
  const there = {
    account: "maria",
    program: "ours",
    engineId: "",
    key: "",
    /** Whose key signs there, and the SSH key that computer shows. */
    signs: ENGINE.key,
    hostKey: HOST_KEY,
  };
  const looks: string[] = [];
  /** The words it was given: each is good for one connection. */
  const words: string[] = [];
  const who = (command: string) => {
    const { account, program, engineId, key, signs, hostKey } = there;
    const [, word, deviceId] = / '(clawtrate-[0-9a-f-]{36})' '([^']+)'/.exec(command)!;
    words.push(word!);
    const text = { engineId, deviceId: deviceId!, word: word!, hostKeys: [hostKey] };
    const status = { running: true, engineId, key, proof: proveMark(signs, text) };
    return `account=${account}\nprogram=${program}\nengine=${JSON.stringify(status)}\n`;
  };
  const commands: string[] = [];
  const said: string[] = [];
  const bytes: Uint8Array[] = [];
  const at: { use?: (code: string) => Promise<unknown>; id?: string } = {};
  const ssh: Talks = {
    async talk(name, command, { hears, keys, signal }) {
      commands.push(`${name}: ${command}`);
      expect(keys).toEqual([`studio ${HOST_KEY}`]);
      let [stdout, stderr] = ["", ""];
      const over = (): Answer => ({ code: 1, stdout, stderr, timedOut: false, cut: false });
      const waits = (): Answer => ({ ...over(), code: null, timedOut: true });
      const prints = async (more: { out?: string; err?: string }) => {
        if (signal?.aborted) throw signal.reason;
        stdout += more.out ?? "";
        stderr += more.err ?? "";
        const now = hears({ stdout, stderr });
        // Nothing more comes: it is asked again.
        const { send } = now.quietMs === undefined ? now : hears({ stdout, stderr, quiet: true });
        if (send === undefined) return null;
        const text = typeof send === "string" ? send : new TextDecoder().decode(send);
        if (typeof send !== "string") bytes.push(send);
        if (text === `${words.at(-1)}\n`) return text;
        said.push(text);
        await meet(text);
        if (signal?.aborted) throw signal.reason;
        return text;
      };
      await asked();
      if ((await prints({ out: who(command) })) === null) return over();
      if (first()) {
        await prints({ err: "\nVerification code: " });
        return waits();
      }
      const given = await prints({ err: "\nPassword:" });
      if (given === null) return over();
      if (given !== `${PASSWORD}\n`) {
        await prints({ err: "Sorry, try again.\nPassword:" });
        return over();
      }
      if (more()) {
        await prints({ err: "Verification code: " });
        return waits();
      }
      const { code, device } = JSON.parse((await prints({ out: MARK_CODE_QUESTION }))!) as Record<
        string,
        string
      >;
      const named = { id: device, name: "MacBook", joinedAt: 1, sends: false };
      if ((await prints({ out: `${JSON.stringify({ device: named })}\n` })) === null) return over();
      if (cut) return over();
      await at.use!(code!);
      await prints({ out: '{"marked":true}\n' });
      return over();
    },
  };
  const answers = (stdout: string): Answer => ({
    ...{ code: 0, stdout, stderr: "", timedOut: false, cut: false },
  });
  const transport = {
    resolve: async () =>
      answers("user maria\nhostname studio\nport 22\nuserknownhostsfile ~/.ssh/known_hosts\n"),
    known: async () => answers(`studio ${HOST_KEY}\n`),
    run: async (name: string, command: string) => {
      looks.push(name);
      const said = who(command);
      await looking();
      return answers(said);
    },
  } as unknown as Transport;
  const name = beside?.name ?? "studio";
  const ways = beside?.ways ?? new Map<string, Way>();
  ways.set(name, { ssh, transport });
  const wayTo = (name: string) => ways.get(name) ?? ways.get("studio")!;
  const steps =
    beside?.steps ??
    administratorSteps({
      ssh: { talk: (name, ...rest) => wayTo(name).ssh.talk(name, ...rest) },
      transport: {
        ...transport,
        run: (name, ...rest) => wayTo(name).transport.run(name, ...rest),
      },
      ...(now && { now }),
    });
  const made = await setup(terminal, { steps }, name);
  const { gatewayId } = made.client.state.connection;
  Object.assign(there, { engineId: gatewayId, key: KEY });
  Object.assign(at, { use: use ?? made.use, id: made.id });
  const asks = () => made.host.ask(made.ssh.homeId, page);
  /** The sheet opened by a press, then a try in it. */
  const tries = async (password = PASSWORD, caller = page) => {
    await asks();
    return made.host.password(made.ssh.homeId, password, caller);
  };
  return { ...made, ways, steps, there, looks, words, asks, tries, commands, said, bytes };
}

describe("#4146: marked with that computer's password", () => {
  it("#4146: over SSH the password is asked for here, and this device is marked with it", async () => {
    // The question the app waits for before it gives the code is the engine's own.
    expect(MARK_CODE_QUESTION).toBe(MARK_WORDS.typeCode);
    const { host, id, tries, commands, said, bytes } = await overSsh();
    expect(await host.read(page)).toEqual({ kind: "offered", by: "password" });
    expect(await tries()).toEqual({ kind: "marked" });
    expect(await host.read(page)).toEqual({ kind: "mine" });
    expect(said).toEqual([
      `${PASSWORD}\n`,
      expect.stringMatching(new RegExp(`^\\{"code":"[A-Z2-7]{8}","device":"${id}"\\}\n$`)),
      '{"yes":true}\n',
    ]);
    // Only the program's path is the engine's, and neither the password nor the code is in the line.
    expect(commands).toEqual([expect.stringMatching(` sh '${PROGRAM}' .* 'pair' '--mine'$`)]);
    expect(commands[0]).toMatch(/^studio: sh -c '.*exec .* \/usr\/bin\/sudo -k -S \S+ "\$@"' sh /);
    expect(commands[0]).not.toContain(PASSWORD);
    expect(commands[0]).not.toContain(JSON.parse(said[1]!).code);
    // Its bytes are cleared once it ended.
    expect(bytes.map((each) => each.every((byte) => byte === 0))).toEqual([true]);
  });

  it("#4146: the engine is never told the password, and no error or answer has it", async () => {
    const { client, tries } = await overSsh({
      meet: (told) => {
        if (told.includes("code")) throw new Error(`ssh broke at ${PASSWORD}`);
      },
    });
    const calls: unknown[] = [];
    const { call } = client;
    client.call = (kind, payload) => {
      calls.push([kind, payload]);
      return call(kind, payload);
    };
    const answer = await tries();
    expect(answer).toEqual({ kind: "failed" });
    expect(calls).toEqual([
      // The press that opened the sheet, then the try.
      ["device.owner.get", {}],
      ["device.owner.ask", {}],
      ["device.owner.get", {}],
    ]);
    expect(JSON.stringify([answer, client.state])).not.toContain(PASSWORD);
  });

  it("#4146: no password is taken before the computer was found to be the one known, for its page in use", async () => {
    const { host, ssh, asks, looks, commands, there } = await overSsh();
    const given = () => host.password(ssh.homeId, PASSWORD, page);
    expect(await given()).toEqual({ kind: "failed" });
    // Reading the mark, as a page does by itself, looks at nothing and opens nothing.
    await host.read(page);
    expect(looks).toEqual([]);
    expect(await given()).toEqual({ kind: "failed" });
    expect(await host.ask("home-2", page)).toEqual({ kind: "failed" });
    expect(await host.ask(ssh.homeId, () => false)).toEqual({ kind: "failed" });
    expect(looks).toEqual([]);
    // Another engine answers at that name.
    there.key = OTHER.pin;
    expect(await asks()).toEqual({ kind: "key-changed" });
    expect(await given()).toEqual({ kind: "failed" });
    expect(commands).toEqual([]);
    there.key = KEY;
    expect(await asks()).toEqual({ kind: "asks", id: expect.any(String), account: "maria" });
    // It is another by the time the password is given: it isn't sent.
    there.account = "sam";
    expect(await given()).toEqual({ kind: "key-changed" });
    there.account = "maria";
    // The program isn't the one the app installs there: nothing is asked for, and nothing sent.
    there.program = "other";
    expect(await given()).toEqual({ kind: "other-program" });
    host.stop();
    expect(await asks()).toEqual({ kind: "other-program" });
    expect(await given()).toEqual({ kind: "failed" });
    there.program = "ours";
    await asks();
    expect(await given()).toEqual({ kind: "marked" });
  });

  it("#4146: an engine that names no program, as the Mac app's own, isn't looked at for one", async () => {
    const { host, client, asks, looks, commands } = await overSsh({ terminal: "no" });
    expect(await client.call("device.owner.get", {})).not.toHaveProperty("program");
    expect(await host.read(page)).toEqual({ kind: "offered", by: "app" });
    expect(await asks()).toEqual({ kind: "failed" });
    expect([looks, commands]).toEqual([[], []]);
  });

  it("#4146: once the sheet is over, as when this Mac sleeps, is locked or quits the app, no password is taken", async () => {
    const { host, ssh, asks, commands, reconnected } = await overSsh();
    const asked = (await asks()) as { id: string };
    // The same sheet goes on when it is looked at again.
    expect(await asks()).toMatchObject({ id: asked.id });
    host.stop();
    expect(await host.ended(asked.id)).toBe("replaced");
    expect(await host.password(ssh.homeId, PASSWORD, page)).toEqual({ kind: "failed" });
    // And when the connection it was looked at on is gone.
    const next = (await asks()) as { id: string };
    expect(next.id).not.toBe(asked.id);
    await reconnected();
    expect(await host.ended(next.id)).toBe("lost");
    expect(await host.password(ssh.homeId, PASSWORD, page)).toEqual({ kind: "failed" });
    expect(commands).toEqual([]);
  });

  it("#4146: a wrong password can be tried again, and after three that computer gets none for a while", async () => {
    let time = Date.now();
    const { tries, said } = await overSsh({ now: () => time });
    for (let i = 0; i < WRONG_TRIES; i++) expect(await tries("not it")).toEqual({ kind: "wrong" });
    expect(await tries()).toEqual({ kind: "locked" });
    expect(said).toHaveLength(WRONG_TRIES);
    time += WRONG_REST_MS;
    expect(await tries()).toEqual({ kind: "marked" });
  });

  it("#4146: once a computer took a password and then asked for something else, it gets none for a while", async () => {
    let [time, more] = [Date.now(), true];
    const { host, client, id, ssh, on, tries, said } = await overSsh({
      now: () => time,
      more: () => more,
    });
    expect(await tries()).toEqual({ kind: "asks-more" });
    more = false;
    time += WRONG_REST_MS - 1;
    expect(await tries()).toEqual({ kind: "locked" });
    expect(said).toEqual([`${PASSWORD}\n`]);
    // Under another name it is the same computer, by its engine.
    on({ client, self: id, ssh: { ...ssh, homeId: "home-2", name: "homelab" } });
    await host.ask("home-2", page);
    expect(await host.password("home-2", PASSWORD, page)).toEqual({ kind: "locked" });
    on({ client, self: id, ssh });
    expect(await tries()).toEqual({ kind: "locked" });
    time += 1;
    expect(await tries()).toEqual({ kind: "marked" });
  });

  it("#4146: another engine's computer is given one meanwhile", async () => {
    let more = true;
    const one = await overSsh({ more: () => more });
    expect(await one.tries()).toEqual({ kind: "asks-more" });
    more = false;
    // Another engine, and the same app: what it counts is one.
    const other = await overSsh({ beside: { ...one, name: "homelab" } });
    expect(await one.tries()).toEqual({ kind: "locked" });
    expect(await other.tries()).toEqual({ kind: "marked" });
    expect(await one.tries()).toEqual({ kind: "locked" });
  });

  it("#4146: a password counts from when it goes, also for a sheet closed before its answer", async () => {
    const at: { stop?: () => void } = {};
    const made = await overSsh({ meet: (told) => told === "not it\n" && at.stop!() });
    at.stop = made.host.stop;
    for (let i = 0; i < WRONG_TRIES; i++)
      expect(await made.tries("not it")).toEqual({ kind: "stopped" });
    expect(await made.tries()).toEqual({ kind: "locked" });
    expect(made.said).toHaveLength(WRONG_TRIES);
  });

  it("#4146: one that was taken there starts the count anew", async () => {
    let cut = true;
    const made = await overSsh({
      meet: (told) => cut && told.includes("code") && made.host.stop(),
    });
    for (let i = 1; i < WRONG_TRIES; i++)
      expect(await made.tries("not it")).toEqual({ kind: "wrong" });
    // `sudo` took it, and the sheet was closed before the device was marked.
    expect(await made.tries()).toEqual({ kind: "stopped" });
    cut = false;
    for (let i = 1; i < WRONG_TRIES; i++)
      expect(await made.tries("not it")).toEqual({ kind: "wrong" });
    expect(await made.tries()).toEqual({ kind: "marked" });
  });

  it.each([
    ["another engine's signature under this one's id and key", { signs: OTHER.key }],
    ["the engine's own, passed on by a computer in between", { hostKey: "ssh-ed25519 AAAAother" }],
  ])("#4146: with %s no password is asked for, and none is sent", async (_what, says) => {
    const { host, ssh, asks, there, said } = await overSsh();
    const { signs, hostKey } = there;
    Object.assign(there, says);
    expect(await asks()).toEqual({ kind: "unproven" });
    expect(await host.password(ssh.homeId, PASSWORD, page)).toEqual({ kind: "failed" });
    Object.assign(there, { signs, hostKey });
    await asks();
    // It is so only by the time the password is given.
    Object.assign(there, says);
    expect(await host.password(ssh.homeId, PASSWORD, page)).toEqual({ kind: "unproven" });
    expect(said).toEqual([]);
  });

  it("#4146: each connection has a word of its own", async () => {
    const { tries, words } = await overSsh();
    await tries("not it");
    await tries();
    expect(words).toHaveLength(4);
    expect(new Set(words).size).toBe(4);
  });

  it("#4146: a sheet called off while the computer is looked at asks for nothing", async () => {
    const at: { stop?: () => void } = {};
    const made = await overSsh({ looking: () => at.stop?.() });
    // The window was closed, or this Mac locked, before it answered.
    at.stop = made.host.stop;
    expect(await made.asks()).toEqual({ kind: "failed" });
    expect(await made.host.password(made.ssh.homeId, PASSWORD, page)).toEqual({ kind: "failed" });
    delete at.stop;
    expect(await made.asks()).toMatchObject({ kind: "asks" });
    expect(made.commands).toEqual([]);
  });

  it("#4146: called off before sudo asks, no password goes", async () => {
    const at: { stop?: () => void } = {};
    const made = await overSsh({ asked: () => at.stop!() });
    at.stop = made.host.stop;
    expect(await made.tries()).toEqual({ kind: "stopped" });
    expect(made.said).toEqual([]);
  });

  it("#4146: where something else is asked for first, no password was sent, and none is held back", async () => {
    let first = true;
    const { tries, said } = await overSsh({ first: () => first });
    for (let i = 0; i <= WRONG_TRIES; i++) expect(await tries()).toEqual({ kind: "asks-more" });
    expect(said).toEqual([]);
    first = false;
    expect(await tries()).toEqual({ kind: "marked" });
  });

  it("#4146: a second press while one runs sends nothing", async () => {
    const second: unknown[] = [];
    const at: { tries?: () => Promise<unknown> } = {};
    const made = await overSsh({
      meet: async (told) => {
        if (told === `${PASSWORD}\n`) second.push(await at.tries!());
      },
    });
    at.tries = made.tries;
    expect(await made.tries()).toEqual({ kind: "marked" });
    expect(second).toEqual([{ kind: "failed" }]);
    expect(made.commands).toHaveLength(1);
  });

  it("#4146: closing the sheet stops it before the yes, and after the yes it is marked all the same", async () => {
    const at: { stop?: () => void; when: string } = { when: '"code"' };
    const made = await overSsh({ meet: (told) => told.includes(at.when) && at.stop!() });
    at.stop = made.host.stop;
    expect(await made.tries()).toEqual({ kind: "stopped" });
    expect(made.said.join("")).not.toContain("yes");
    expect((await made.host.read(page)).kind).toBe("offered");
    at.when = '"yes"';
    expect(await made.tries()).toEqual({ kind: "marked" });
    // With nothing running it does nothing.
    made.host.stop();
  });

  it("#4146: a connection cut after the yes is unknown, unless the engine says it here", async () => {
    const cut = await overSsh({ cut: true });
    expect(await cut.tries()).toEqual({ kind: "unknown" });
    const at: { use?: (code: string) => Promise<unknown>; code?: string } = {};
    const heard = await overSsh({
      cut: true,
      meet: async (told) => {
        if (told.includes("code")) at.code = JSON.parse(told).code;
        if (told.includes("yes")) await at.use!(at.code!);
      },
    });
    at.use = heard.use;
    expect(await heard.tries()).toEqual({ kind: "marked" });
  });

  it("#4146: the engine closes the connection once it marked the device, and the answer that comes later still counts", async () => {
    const at: { made?: Awaited<ReturnType<typeof overSsh>>; code?: string } = {};
    const gone = Promise.withResolvers<void>();
    const answers = Promise.withResolvers<void>();
    const made = (at.made = await overSsh({
      use: async (code) => {
        await at.made!.use(code);
        await at.made!.dropped();
        gone.resolve();
        await answers.promise;
      },
    }));
    const ended = made.tries();
    await gone.promise;
    // No word of it while that computer hasn't answered.
    const first = await Promise.race([ended, new Promise((next) => setImmediate(next, "waits"))]);
    expect(first).toBe("waits");
    answers.resolve();
    expect(await ended).toEqual({ kind: "marked" });
  });

  it("#4146: marked, and the way there broke before it said so, the engine's own word of it counts", async () => {
    const at: { made?: Awaited<ReturnType<typeof overSsh>> } = {};
    const made = (at.made = await overSsh({
      use: async (code) => {
        await at.made!.use(code);
        await at.made!.reconnected();
        throw new Error("the way there broke");
      },
    }));
    expect(await made.tries()).toEqual({ kind: "marked" });
  });

  it.each(["before the password is sent", "after it, before the code", "as the yes would go"])(
    "#4146: a connection lost %s marks nothing, and that is said",
    async (when) => {
      const at: { made?: Awaited<ReturnType<typeof overSsh>> } = {};
      const before = when.startsWith("before");
      const last = when.startsWith("after") ? PASSWORD : '"code"';
      const made = (at.made = await overSsh({
        asked: async () => before && (await at.made!.dropped()),
        meet: async (told) => !before && told.includes(last) && (await at.made!.dropped()),
      }));
      expect(await made.tries()).toEqual({ kind: "lost" });
      expect(made.said.length).toBe(before ? 0 : when.startsWith("after") ? 1 : 2);
      expect(made.said.join("")).not.toContain('"yes"');
      await made.connect();
      expect((await made.host.read(page)).kind).toBe("offered");
    },
  );

  it("#4146: only the app's own page, on the computer in use, with an engine that takes it", async () => {
    const { host, client, id, ssh, on, tries, commands } = await overSsh();
    expect(await tries(PASSWORD, () => false)).toEqual({ kind: "failed" });
    expect(await host.password("home-2", PASSWORD, page)).toEqual({ kind: "failed" });
    on({ client, self: id });
    expect(await tries()).toEqual({ kind: "failed" });
    on({ client, self: id, ssh });
    const { call } = client;
    // An engine from before it: its Terminal takes the code, as it always did.
    client.call = async (kind, payload) => {
      const { program: _one, ...value } = (await call(kind, payload)) as Record<string, unknown>;
      return value;
    };
    expect(await host.read(page)).toEqual({ kind: "offered", by: "terminal" });
    expect(commands).toEqual([]);
  });

  it.each([undefined, "/tmp/other"])(
    "#4146: an engine that says %s for its program is given no password, and keeps the way it had",
    async (program) => {
      const { host, client, ssh, commands, said } = await overSsh();
      const { call } = client;
      client.call = async (kind, payload) => ({
        ...((await call(kind, payload)) as object),
        program,
      });
      expect(await host.read(page)).toEqual({ kind: "offered", by: "terminal" });
      expect(await host.password(ssh.homeId, PASSWORD, page)).toEqual({ kind: "failed" });
      expect([commands, said]).toEqual([[], []]);
    },
  );

  it("#4146: this Mac's own background engine is marked the way it was, with no password asked here", async () => {
    const { host, client, id, on, commands } = await overSsh();
    on({ client, self: id, thisMac: { homeId: "home-here" } });
    expect(await host.read(page)).toEqual({ kind: "offered", by: "terminal" });
    expect(await host.password("home-here", PASSWORD, page)).toEqual({ kind: "failed" });
    expect(commands).toEqual([]);
  });

  it("#4146: that sending turns off is said before any password is given", async () => {
    const { host, client, ssh, asks, tries, commands } = await overSsh();
    const first = await asks();
    const { call } = client;
    client.call = async (kind, payload) => ({
      ...((await call(kind, payload)) as object),
      sends: true,
    });
    // Turned on while the sheet was open: nothing is given until it was said there.
    expect(await host.password(ssh.homeId, PASSWORD, page)).toEqual({ kind: "failed" });
    expect(commands).toEqual([]);
    const { id } = first as { id: string };
    expect(await asks()).toEqual({ kind: "asks", id, account: "maria", sends: true });
    expect(await tries()).toEqual({ kind: "marked" });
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

  it("#4146: a password is taken as one line that sudo can read, and refused without a word of it", () => {
    const type = "ownMarkPassword";
    const homeId = "home-1";
    expect(parseBridgeCommand({ type, homeId, password: " päss ", more: 1 })).toEqual({
      ...{ type, homeId, password: " päss " },
    });
    for (const password of [
      "",
      "two\nlines",
      "two\rlines",
      "nul\0",
      "x".repeat(1025),
      7,
      undefined,
    ])
      expect(() => parseBridgeCommand({ type, homeId, password })).toThrow(/^Invalid password\.$/);
    expect(() => parseBridgeCommand({ type, homeId: "", password: "sesame" })).not.toThrow(
      /sesame/,
    );
    const ask = { type: "ownMarkAsk", homeId };
    expect(parseBridgeCommand({ ...ask, more: 1 })).toEqual(ask);
    expect(parseBridgeCommand({ type: "ownMarkStop", more: 1 })).toEqual({ type: "ownMarkStop" });
  });

  it("#4146: the password and closing the sheet are answered for the app's own page", async () => {
    const { host, ssh, commands } = await overSsh();
    const given = { type: "ownMarkPassword", homeId: ssh.homeId, password: PASSWORD } as const;
    expect(await answerOwnMarkCommand(given, host, () => false)).toEqual({ kind: "failed" });
    expect(await answerOwnMarkCommand({ type: "ownMarkStop" }, host, page)).toBeUndefined();
    expect(commands).toEqual([]);
    const ask = { type: "ownMarkAsk", homeId: ssh.homeId } as const;
    expect(await answerOwnMarkCommand(ask, host, () => false)).toEqual({ kind: "failed" });
    expect(await answerOwnMarkCommand(ask, host, page)).toMatchObject({ kind: "asks" });
    expect(await answerOwnMarkCommand(given, host, page)).toEqual({ kind: "marked" });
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

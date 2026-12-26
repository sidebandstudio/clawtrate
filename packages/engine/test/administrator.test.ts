// `pair` run by the computer's administrator: a code that never waits for a yes, written to a socket
// inside a folder `pair` makes. Only root can own that folder for real, which a hosted runner shows;
// here the engine is told to take this user's own.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { connect as dial, createServer } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { isAdministratorCommand } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { administratorTerminals, openCodeSocket } from "../src/administrator.ts";
import {
  askControlWithin,
  controlPath,
  launcherFile,
  type ControlRequest,
} from "../src/control-client.ts";
import { answerControl, askControl, type ControlEngine } from "../src/control.ts";
import { ENGINE_PROTOCOL, type WaitForYes } from "../src/index.ts";
import { LAN_NO_ADDRESS, type LanSetUp } from "../src/lan/lan.ts";
import { LAN_FOLDER, LAN_KEY_FILE, PIN_PATTERN } from "../src/lan/key.ts";
import { Refusal } from "../src/refusal.ts";
import {
  runPair,
  SERVE_FILE,
  servedCommand,
  servedProgram,
  sharingOffCommand,
} from "../src/serve.ts";
import { typedProgram } from "../src/service.ts";
import { startEngine } from "../src/start.ts";
import { connect, freePort, manualClock, SECRET } from "./socket.ts";

const me = process.getuid!();
/** Another user than the test's own, root or not. */
const other = me + 1;
const TYPED = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";
const CHALLENGE = "0".repeat(32);
const RIGHT_FORM = "A".repeat(20);
const UNCONFIRMED = "The engine couldn't confirm that the computer's administrator ran this.";
const NO_CODE = new Refusal(`${UNCONFIRMED} No code was made.`, "not-administrator");

/** A line as the engine writes it for `pair --here`, with `more` in it. */
const lineOf = (more: object = {}) =>
  `${JSON.stringify({
    code: RIGHT_FORM,
    codeId: "i",
    expiresAt: 1,
    host: null,
    port: 1,
    engineId: "e",
    asked: { host: null },
    ...more,
  })}\n`;

/** A folder whose path leaves room for the socket inside `pair`'s own, in the 104 bytes macOS takes. */
const shortDir = () => tempDir("adm-", "/tmp");
/** The folder `pair` makes for a challenge, and the socket inside it. */
const dirOf = (folder: string, challenge: string) => join(folder, `clawtrate-pair-${challenge}`);
const socketOf = (folder: string, challenge: string) => join(dirOf(folder, challenge), "s");

/** An engine whose devices wait for a yes, taking `owner`'s socket in `folder`. */
async function engine(
  folder: string,
  owner: number,
  home = join(tempDir("adm-"), "h"),
  markAdministrator?: () => Promise<boolean | undefined>,
  waitForYes: WaitForYes = "always",
  more: Partial<Parameters<typeof startEngine>[0]> = {},
) {
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    control: { platform: process.platform, terminal: { folder, owner } },
    waitForYes,
    administratorCommand: TYPED,
    ...(markAdministrator && { markAdministrator }),
    // The port it keeps for a paired device is one no other test's server is given meanwhile.
    ...(!existsSync(home) && { port: await freePort() }),
    ...more,
  });
  onTestFinished(() => started.close());
  return { home, port: started.port, close: () => started.close() };
}

/** `pair --json`, `--here` unless told, as root (`euid` 0) or not, with its socket in `folder`. */
async function pair(home: string, folder: string, euid: number, flags = ["--here"]) {
  const text = await printed(home, folder, euid, [...flags, "--json"]);
  return JSON.parse(text) as { code: string; host?: string; engineId?: string; key?: string };
}
/** What `pair` prints with `flags`. */
async function printed(
  home: string,
  folder: string,
  euid: number,
  flags: string[],
  platform: NodeJS.Platform = process.platform,
) {
  let text = "";
  const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
  const argv = ["--home", home, ...flags];
  await runPair({ argv, personHome: home, platform, stdout, euid, terminalFolder: folder });
  return text;
}

/** Something else on an engine's control socket, answering each request with what `answer` gives. */
async function standIn(
  answer: (request: { request: string }) => object | Promise<object>,
): Promise<{ home: string; asked: () => object[] }> {
  const home = tempDir("home-");
  const asked: object[] = [];
  const server = createServer((socket) => {
    socket.once("data", async (line) => {
      const request = JSON.parse(String(line)) as { request: string };
      asked.push(request);
      socket.end(`${JSON.stringify(await answer(request))}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(controlPath(home), resolve));
  onTestFinished(() => void server.close());
  return { home, asked: () => asked };
}

/**
 * The engine in `home` through a stand-in, which calls `meanwhile` as `pair` asks for its code, and
 * changes the request for it and the answer on the way.
 */
async function relay(
  home: string,
  meanwhile: (challenge: string) => unknown = () => {},
  changed: { request?: object; answer?: object } = {},
) {
  const answers: string[] = [];
  const { home: at } = await standIn(async (asked) => {
    const request = asked as ControlRequest;
    if (request.request === "administrator-code") await meanwhile(request.challenge);
    const forCode = request.request === "administrator-code";
    const sent = { ...request, ...(forCode && changed.request) };
    const answer = await askControl(home, sent, process.platform);
    answers.push(JSON.stringify(answer));
    return { ...answer, ...(forCode && changed.answer) };
  });
  return { home: at, answers };
}

/** A program of anyone's that connects to a socket and sends `text`. */
async function stranger(path: string, text: string) {
  const socket = dial(path);
  socket.on("error", () => {});
  onTestFinished(() => void socket.destroy());
  await once(socket, "connect");
  if (text !== "") await new Promise((resolve) => socket.write(text, resolve));
  return socket;
}

/** A socket of the test's own at `path`; `read` false for one that never reads. */
async function listenAt(path: string, read = true) {
  let text = "";
  const server = createServer({ pauseOnConnect: !read }, (socket) => {
    socket.on("error", () => {});
    onTestFinished(() => void socket.destroy());
    if (read) socket.on("data", (chunk) => (text += String(chunk)));
  });
  server.listen(path);
  await once(server, "listening");
  onTestFinished(() => void server.close());
  return () => text;
}

/** What a device that gives `code` is sent first. */
async function give(port: number, code: string, here?: boolean) {
  const peer = await connect(port);
  peer.send({
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    pair: { code, name: "MacBook" },
    waits: true,
    ...(here !== undefined && { here }),
  });
  return { peer, frame: await peer.next() };
}

/** An engine that has had a device, so a code from `pair` waits. */
async function hadOne(
  folder: string,
  owner: number,
  markAdministrator?: () => Promise<boolean | undefined>,
  waitForYes?: WaitForYes,
  here?: boolean,
  more?: Partial<Parameters<typeof startEngine>[0]>,
) {
  const set = await engine(folder, owner, undefined, markAdministrator, waitForYes, more);
  const first = await give(set.port, (await pair(set.home, folder, 1)).code, here);
  expect(first.frame).toMatchObject({ t: "welcome" });
  // It uses its session: it counts.
  first.peer.send({ t: "follow", stream: "shell" });
  expect(await first.peer.next()).toMatchObject({ t: "shell" });
  return { ...set, first: first.peer };
}

describe("#4124: pair by the administrator", () => {
  it("#4124: a code the administrator asked for joins with no wait, and others still wait", async () => {
    const folder = shortDir();
    const { home, port } = await hadOne(folder, me);
    expect((await give(port, (await pair(home, folder, 0)).code)).frame).toMatchObject({
      t: "welcome",
    });
    expect((await give(port, (await pair(home, folder, 1)).code)).frame).toEqual({
      t: "join.waiting",
      expiresAt: expect.any(Number),
      command: TYPED,
    });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4124: a code that will wait for a yes says so under it, and one that won't wait doesn't say it", async () => {
    const folder = shortDir();
    const WAITS = "It waits for your yes on a device that's already connected.";
    const ways = [["--here"], ["--host", "box.example.com"]];
    // The first device ever joins at once.
    const { home: fresh } = await engine(folder, me);
    for (const way of ways) expect(await printed(fresh, folder, 1, way)).not.toContain("waits");
    const { home, port } = await hadOne(folder, me);
    for (const way of ways) {
      const text = await printed(home, folder, 1, way);
      expect(text).toMatch(/^Code: \S+\nGood once, .+\.\n.+\n(Address|Link): /);
      expect(text.split("\n")[2]).toBe(WAITS);
      // The administrator's own never waits, and what a program reads is as it was.
      expect(await printed(home, folder, 0, way)).not.toContain("waits");
      expect(await pair(home, folder, 1, way)).not.toHaveProperty("waits");
    }
    const code = /^Code: (\S+)$/m.exec(await printed(home, folder, 1, ["--here"]))![1]!;
    expect((await give(port, code)).frame).toMatchObject({ t: "join.waiting" });
    // With no device that may say yes, none is sent to one.
    const { home: alone } = await hadOne(folder, me, undefined, "always", true);
    for (const way of ways) expect(await printed(alone, folder, 1, way)).not.toContain(WAITS);
    // An engine where no device waits.
    const { home: never } = await hadOne(folder, me, undefined, "never");
    for (const way of ways) expect(await printed(never, folder, 1, way)).not.toContain("waits");
  });

  it("#4124: where no device can say yes, pair names what works instead: the app here that can make a code, else the administrator's command", async () => {
    const folder = shortDir();
    const NOBODY = "No other device can say yes yet. Make the code";
    const IN_APP = `${NOBODY} in the app instead: Settings › Computers.`;
    const typed = (flag: string) =>
      `${NOBODY} with the administrator's command instead: ${TYPED}${flag}`;
    const lan: LanSetUp = {
      bonjour: {
        publish: async (service) => ({ hostname: () => service.name, end: async () => {} }),
        close: async () => {},
      },
      addresses: () => ["127.0.0.1"],
      bindHost: "127.0.0.1",
      firstPort: 0,
    };
    let administrator: boolean | undefined = true;
    const { home, first } = await hadOne(folder, me, async () => administrator, "always", true, {
      lan,
    });
    const third = async (...flags: string[]) =>
      (await printed(home, folder, 1, flags)).split("\n")[2];
    const HOST = ["--host", "box.example.com"];
    // The app here makes codes for a phone, by an address of the engine's own: none yet.
    expect(await third(...HOST)).toBe(typed(" --host box.example.com"));
    expect(await askControl(home, { request: "lan-on" }, process.platform)).toMatchObject({
      ok: true,
    });
    for (const way of [["--lan"], HOST]) expect(await third(...way)).toBe(IN_APP);
    // Never one for this computer itself.
    expect(await third("--here")).toBe(typed(" --here"));
    // Nothing for the administrator's own, or for a program.
    expect(await printed(home, folder, 0, ["--here"])).not.toContain(NOBODY);
    expect(await pair(home, folder, 1, ["--here"])).not.toHaveProperty("instead");
    // The app isn't connected: its settings can't be the way.
    first.socket.close();
    await vi.waitFor(async () => expect(await third("--lan")).toBe(typed(" --lan")));
    // The command helps nobody where the account isn't an administrator's: what does, with no command.
    administrator = false;
    for (const way of ["--lan", "--here"]) {
      const text = await printed(home, folder, 1, [way]);
      expect(text.split("\n")[2]).toBe(
        "No other device can say yes yet. An administrator of this computer can make your account an administrator too. Then run this again. Your account can be changed back afterwards.",
      );
      expect(text).not.toContain("sudo");
    }
    // Once it is one, `pair` run again names the command.
    administrator = true;
    expect(await third("--lan")).toBe(typed(" --lan"));
  });

  it("#4124: with no command to give, pair says that nobody can say yes, and names sudo only where it works", async () => {
    const folder = shortDir();
    const NOBODY = "No other device can say yes yet.";
    let administrator: boolean | undefined = true;
    // An engine outside the usual places has none (`servedCommand`).
    const { home } = await hadOne(folder, me, async () => administrator, "always", true, {
      administratorCommand: "",
    });
    const third = async (platform: NodeJS.Platform) =>
      (await printed(home, folder, 1, ["--here"], platform)).split("\n")[2];
    expect(await third("darwin")).toBe(
      `${NOBODY} Run this with sudo, as this computer's administrator.`,
    );
    // There `sudo` looks in root's home.
    expect(await third("linux")).toBe(NOBODY);
    // Not known to be an administrator's: `sudo` may run nothing.
    administrator = undefined;
    expect(await third("darwin")).toBe(NOBODY);
  });

  it("#4124: a device that waits is sent the command unless the account is known not to be an administrator, as it is then", async () => {
    const folder = shortDir();
    let administrator: () => Promise<boolean | undefined> = async () => true;
    const { home, port } = await hadOne(folder, me, () => administrator());
    const sent = async () => (await give(port, (await pair(home, folder, 1)).code)).frame;
    const waiting = { t: "join.waiting", expiresAt: expect.any(Number) };
    expect(await sent()).toEqual({ ...waiting, command: TYPED });
    administrator = async () => false;
    expect(await sent()).toEqual(waiting);
    // Not known, or the look failed: the command stays.
    administrator = async () => undefined;
    expect(await sent()).toEqual({ ...waiting, command: TYPED });
    administrator = async () => Promise.reject(new Error("no answer"));
    expect(await sent()).toEqual({ ...waiting, command: TYPED });
  });

  it("#4124: a socket another user owns is refused, and no code is made", async () => {
    const folder = shortDir();
    const { home } = await engine(folder, other);
    await expect(pair(home, folder, 0)).rejects.toThrow(NO_CODE);
    expect(readdirSync(folder)).toEqual([]);
    // Making a code turns sharing on.
    const status = () => askControl(home, { request: "status" }, process.platform);
    expect(await status()).toMatchObject({ ok: true, sharing: false });
    await pair(home, folder, 1);
    expect(await status()).toMatchObject({ ok: true, sharing: true });
  });

  it("#4124: a challenge is used once, and a folder another user owns or may be written in, a link, a file or a socket at its name, is refused", async () => {
    const folder = shortDir();
    const clock = manualClock();
    const terminals = administratorTerminals(clock, { folder, owner: me });
    const name = (challenge: string) => dirOf(folder, challenge);

    // One as `pair` makes it: a folder this user owns, mode 0755, with its socket inside.
    const good = terminals.challenge();
    const sock = openCodeSocket(good, clock, folder)!;
    onTestFinished(() => sock.close());
    expect(await terminals.reach(good)).toBeDefined();
    // Used once.
    expect(await terminals.reach(good)).toBeUndefined();

    // A folder another user owns, or one anyone may write in.
    const foreign = administratorTerminals(clock, { folder, owner: me + 1 });
    const owned = foreign.challenge();
    openCodeSocket(owned, clock, folder);
    expect(await foreign.reach(owned)).toBeUndefined();
    const writable = terminals.challenge();
    openCodeSocket(writable, clock, folder);
    chmodSync(name(writable), 0o757);
    expect(await terminals.reach(writable)).toBeUndefined();

    // A link, a file or a bare socket at the name, none a folder.
    const linked = terminals.challenge();
    symlinkSync(folder, name(linked));
    expect(await terminals.reach(linked)).toBeUndefined();
    const file = terminals.challenge();
    writeFileSync(name(file), file);
    expect(await terminals.reach(file)).toBeUndefined();
    const bare = terminals.challenge();
    await listenAt(name(bare));
    expect(await terminals.reach(bare)).toBeUndefined();
    // A folder of this user's, but not a socket inside it.
    const notSocket = terminals.challenge();
    mkdirSync(name(notSocket), { mode: 0o755 });
    writeFileSync(join(name(notSocket), "s"), "");
    expect(await terminals.reach(notSocket)).toBeUndefined();
    // No folder at all.
    expect(await terminals.reach(terminals.challenge())).toBeUndefined();

    // Another folder is at the name once it is connected.
    const swapped = terminals.challenge();
    const two = openCodeSocket(swapped, clock, folder)!;
    onTestFinished(() => two.close());
    const reaching = terminals.reach(swapped);
    const other = join(folder, "other");
    mkdirSync(other, { mode: 0o755 });
    await listenAt(join(other, "s"));
    rmSync(name(swapped), { recursive: true });
    renameSync(other, name(swapped));
    expect(await reaching).toBeUndefined();

    // A challenge the engine never made, and one past its time even with a good folder at its name.
    openCodeSocket(CHALLENGE, clock, folder);
    expect(await terminals.reach(CHALLENGE)).toBeUndefined();
    const late = terminals.challenge();
    clock.advance(30_001);
    mkdirSync(name(late), { mode: 0o755 });
    await listenAt(join(name(late), "s"));
    expect(await terminals.reach(late)).toBeUndefined();
  });

  it("#4124: a folder or socket on a disk the person mounted, though it reports root's own, is refused", async () => {
    const clock = manualClock();
    // lstat reports the folder and socket root's own 0755, but on a disk of their own — as a file
    // system this user mounted (`fusermount` needs no root) can, with any owner and mode it likes.
    // Only root can mount over the folder /tmp itself, so the device statSync fills in there holds.
    const onForeignDisk = (real: Stats): Stats =>
      new Proxy(real, { get: (t, p) => (p === "dev" ? (t.dev as number) + 1 : Reflect.get(t, p)) });
    const refusedWhen = async (foreign: (path: string, inside: string) => boolean) => {
      const folder = shortDir();
      const inside = `${dirOf(folder, "")}`;
      const io = {
        statSync,
        lstatSync: (path: string): Stats =>
          foreign(path, inside) ? onForeignDisk(lstatSync(path)) : lstatSync(path),
      };
      const terminals = administratorTerminals(clock, { folder, owner: me }, io);
      const challenge = terminals.challenge();
      const sock = openCodeSocket(challenge, clock, folder)!;
      onTestFinished(() => sock.close());
      return terminals.reach(challenge);
    };
    const pair = (path: string, inside: string) => path.startsWith(inside);
    // The folder and its socket, only the folder, and only the socket: each on a foreign disk.
    expect(await refusedWhen(pair)).toBeUndefined();
    expect(await refusedWhen((p, i) => pair(p, i) && !p.endsWith("/s"))).toBeUndefined();
    expect(await refusedWhen((p, i) => pair(p, i) && p.endsWith("/s"))).toBeUndefined();
  });

  it("#4124: pair opens a socket for a challenge as the engine makes one, for every user, for 30 seconds", async () => {
    const folder = join(shortDir(), "tmp");
    mkdirSync(folder);
    const clock = manualClock();
    for (const challenge of ["x/../../escaped", "0".repeat(31), `${CHALLENGE}\n`, 7])
      expect(openCodeSocket(challenge, clock, folder)).toBeUndefined();
    expect(readdirSync(join(folder, ".."), { recursive: true })).toEqual(["tmp"]);
    const umask = process.umask(0o077);
    onTestFinished(() => void process.umask(umask));
    const socket = openCodeSocket(CHALLENGE, clock, folder)!;
    expect(readdirSync(folder)).toEqual([`clawtrate-pair-${CHALLENGE}`]);
    // The folder is root's own 0755, whatever the umask; the socket inside is 0666.
    expect(lstatSync(dirOf(folder, CHALLENGE)).mode & 0o777).toBe(0o755);
    expect(lstatSync(socketOf(folder, CHALLENGE)).mode & 0o777).toBe(0o666);
    clock.advance(29_999);
    await stranger(socketOf(folder, CHALLENGE), "");
    clock.advance(1);
    expect(readdirSync(folder)).toEqual([]);
    // Closed again, it leaves alone what has that name by then.
    mkdirSync(dirOf(folder, CHALLENGE));
    socket.close();
    expect(readdirSync(folder)).toHaveLength(1);
  });

  it("#4124: pair opens no socket where something is already, or where a link there leads", async () => {
    const folder = shortDir();
    const name = dirOf(folder, CHALLENGE);
    symlinkSync(join(folder, "target"), name);
    expect(openCodeSocket(CHALLENGE, manualClock(), folder)).toBeUndefined();
    expect(lstatSync(name).isSymbolicLink()).toBe(true);
    rmSync(name);
    writeFileSync(name, "theirs");
    expect(openCodeSocket(CHALLENGE, manualClock(), folder)).toBeUndefined();
    expect(readFileSync(name, "utf8")).toBe("theirs");
  });

  it("#4124: a stranger who connects to pair first and says nothing changes nothing", async () => {
    const folder = shortDir();
    const { home, port } = await hadOne(folder, me);
    const { home: at } = await relay(home, (challenge) =>
      stranger(socketOf(folder, challenge), ""),
    );
    const { code } = await pair(at, folder, 0);
    expect((await give(port, code)).frame).toMatchObject({ t: "welcome" });
  });

  it("#4124: whatever a stranger sends to pair, it prints no code", async () => {
    const folder = shortDir();
    const { home } = await hadOne(folder, me);
    // A made-up line in the right form, two of them, a part of one, and one that is too long.
    const texts = [lineOf(), lineOf() + lineOf(), "{", `${" ".repeat(3000)}\n`];
    for (const text of texts) {
      const { home: at, answers } = await relay(home, (challenge) =>
        stranger(socketOf(folder, challenge), text),
      );
      await expect(pair(at, folder, 0)).rejects.toThrow(
        new Refusal(UNCONFIRMED, "not-administrator"),
      );
      expect(answers.at(-1)).toContain('"ok":true');
      expect(readdirSync(folder)).toEqual([]);
    }
  });

  it("#4124: pair takes only a line in its exact form", async () => {
    const folder = shortDir();
    const says = async (text: string) => {
      const { home } = await standIn(async (asked) => {
        const request = asked as ControlRequest;
        if (request.request !== "administrator-code") return { ok: true, challenge: CHALLENGE };
        if (text !== "") (await stranger(socketOf(folder, request.challenge), text)).end();
        // Connected after it, so what the first one sent has been read once this one is seen.
        const last = await stranger(socketOf(folder, request.challenge), "");
        last.end();
        last.resume();
        await once(last, "close");
        return { ok: true };
      });
      return pair(home, folder, 0);
    };
    expect(await says(lineOf())).toEqual({
      code: RIGHT_FORM,
      codeId: "i",
      expiresAt: new Date(1).toISOString(),
      port: 1,
      engineId: "e",
    });
    const long = (chars: number) =>
      lineOf().replace("{", `{${" ".repeat(chars - lineOf().length)}`);
    expect(await says(long(2048))).toMatchObject({ code: RIGHT_FORM });
    const wrong = [
      "",
      `${RIGHT_FORM}\n`,
      "null\n",
      lineOf().trimEnd(),
      `${lineOf()} `,
      `\n${lineOf()}`,
      long(2049),
      lineOf({ more: 1 }),
      ...["code", "codeId", "expiresAt", "host", "port", "engineId", "asked"].map((key) =>
        lineOf({ [key]: undefined }),
      ),
      ...[`A${RIGHT_FORM}`, RIGHT_FORM.toLowerCase(), 7].map((code) => lineOf({ code })),
      ...["\u001b[2J", "a b", ""].flatMap((id) => [
        lineOf({ codeId: id }),
        lineOf({ engineId: id }),
      ]),
      ...[1.5, 9e15, "1"].map((expiresAt) => lineOf({ expiresAt })),
      ...[0, 65_536, "1"].map((port) => lineOf({ port })),
      ...["", `${"A".repeat(43)}\u001b`, null].flatMap((pin) => [
        lineOf({ pin }),
        lineOf({ key: pin }),
      ]),
      lineOf({ host: "box.example.com" }),
    ];
    for (const text of wrong)
      await expect(says(text), text).rejects.toMatchObject({ reason: "not-administrator" });
  });

  it("#4124: an address comes to pair only as a name a device can dial", () => {
    const take = async (host: unknown, more: object = {}, asked: { host?: string } = {}) => {
      const folder = shortDir();
      const socket = openCodeSocket(CHALLENGE, manualClock(), folder)!;
      const sent = await stranger(socketOf(folder, CHALLENGE), lineOf({ host, asked, ...more }));
      sent.resume();
      sent.end();
      await once(sent, "close");
      const made = socket.take(asked);
      socket.close();
      return made;
    };
    const pin = "A".repeat(43);
    return Promise.all([
      expect(take("127.0.0.1:4791", { pin })).resolves.toMatchObject({ pin }),
      // And only the one asked for, when one was.
      expect(take("box.example.com", {}, { host: "box.example.com" })).resolves.toBeDefined(),
      expect(take("other.example.com", {}, { host: "box.example.com" })).resolves.toBeUndefined(),
      ...[null, "Box.example.com", "box.example.com/x", "a b", "\u001b[2J", 7].map((host) =>
        expect(take(host)).resolves.toBeUndefined(),
      ),
    ]);
  });

  it("#4124: the control socket's answer says only yes or no, and pair prints no code for one with more in it", async () => {
    const folder = shortDir();
    const { home, port } = await hadOne(folder, me);
    const plain = await pair(home, folder, 1);
    const { home: at, answers } = await relay(home);
    const here = await pair(at, folder, 0);
    expect(here).toMatchObject({ port, engineId: plain.engineId });
    expect((await give(port, here.code)).frame).toMatchObject({ t: "welcome" });
    const flags = ["--host", "box.example.com"];
    expect(await pair(at, folder, 0, flags)).toEqual({
      code: expect.stringMatching(/^[A-Z2-7]{20}$/),
      codeId: expect.any(String),
      host: "box.example.com",
      expiresAt: expect.any(String),
      key: plain.key,
    });
    expect(plain.key).toMatch(PIN_PATTERN);
    expect(answers.filter((each) => !each.includes("challenge"))).toEqual([
      '{"ok":true}',
      '{"ok":true}',
    ]);
    // Nor is there a code in a refusal.
    await expect(pair(at, folder, 0, [])).rejects.toMatchObject({ reason: "no-address" });
    await expect(pair(at, folder, 0, ["--lan"])).rejects.toMatchObject({ reason: "lan" });
    for (const each of answers) expect(each).not.toMatch(/[A-Z2-7]{20}/);

    for (const answer of [
      { host: "other.example.com" },
      { pin: "B".repeat(43) },
      { key: "A".repeat(43) },
      { engineId: "other" },
    ]) {
      const { home: changed } = await relay(home, undefined, { answer });
      await expect(pair(changed, folder, 0, flags)).rejects.toThrow(
        new Refusal(UNCONFIRMED, "not-administrator"),
      );
    }
  });

  it("#4124: pair prints no code when the engine was asked for anything else", async () => {
    const folder = shortDir();
    const { home } = await hadOne(folder, me);
    const host = "other.example.com";
    const asks: [string[], object][] = [
      [["--host", "box.example.com"], { host }],
      [["--host", "box.example.com"], { host: null }],
      [["--here"], { host }],
      [[], { host }],
    ];
    for (const [flags, request] of asks) {
      const { home: at, answers } = await relay(home, undefined, { request });
      await expect(pair(at, folder, 0, flags)).rejects.toThrow(
        new Refusal(UNCONFIRMED, "not-administrator"),
      );
      expect(answers.at(-1)).toBe('{"ok":true}');
    }
  });

  it("#4124: root takes no address the home keeps or the control socket gives", async () => {
    const folder = shortDir();
    const { home } = await hadOne(folder, me);
    await pair(home, folder, 1, ["--host", "kept.example.com"]);
    expect(await pair(home, folder, 1, [])).toMatchObject({ host: "kept.example.com" });
    await expect(pair(home, folder, 0, [])).rejects.toMatchObject({ reason: "no-address" });
    expect(await pair(home, folder, 0, ["--host", "box.example.com"])).toMatchObject({
      host: "box.example.com",
    });
    // What `tunnel-on` answers beside its result isn't used either.
    const { home: at, asked } = await standIn(({ request }) =>
      request === "tunnel-on"
        ? { ok: true, result: "on", host: "other.example.com" }
        : request === "administrator-challenge"
          ? { ok: true, challenge: CHALLENGE }
          : { ok: false, reason: "no-address" },
    );
    await expect(pair(at, folder, 0, ["--tailscale"])).rejects.toMatchObject({
      reason: "no-address",
    });
    expect(asked()).toEqual([
      { request: "tunnel-on" },
      { request: "administrator-challenge" },
      { request: "administrator-code", challenge: CHALLENGE },
    ]);
  });

  it("#4124: root's link names this computer, the engine's port and its key, whatever the home's settings, key file or links say", async () => {
    const folder = shortDir();
    const { home, port } = await hadOne(folder, me);
    const { key } = await pair(home, folder, 0);
    const other = tempDir("other-");
    const settings = join(home, SERVE_FILE);
    const says = JSON.stringify({ host: "other.example.com", port: 1, key: "A".repeat(43) });
    writeFileSync(join(other, SERVE_FILE), says);
    const linked = join(other, "home");
    symlinkSync(home, linked);
    const changes: [string, () => void][] = [
      ["settings", () => writeFileSync(settings, says)],
      [
        "settings that are a link",
        () => {
          rmSync(settings);
          symlinkSync(join(other, SERVE_FILE), settings);
        },
      ],
      [
        "settings that can't be read",
        () => {
          rmSync(settings);
          writeFileSync(settings, "{");
        },
      ],
      [
        "a key file that is a link",
        () => {
          const file = join(home, LAN_FOLDER, LAN_KEY_FILE);
          renameSync(file, join(other, "key.pem"));
          symlinkSync(join(other, "key.pem"), file);
        },
      ],
    ];
    for (const [what, change] of changes) {
      change();
      for (const at of [home, linked]) {
        const text = await printed(at, folder, 0, ["--here"]);
        const [, code] = /^Code: ([A-Z2-7]{20})\n/.exec(text)!;
        const link = `clawtrate://pair?host=127.0.0.1%3A${port}&code=${code}&key=${key}`;
        expect(text.split("\n").slice(2), what).toEqual([`Link: ${link}`, ""]);
      }
    }
  });

  it("#4124: root prints no link the control socket changed", async () => {
    const folder = shortDir();
    const { home } = await hadOne(folder, me);
    for (const more of [{ port: 1 }, { key: "A".repeat(43) }, { host: "other.example.com" }]) {
      const { home: at } = await relay(home, () => {}, { answer: more });
      await expect(printed(at, folder, 0, ["--here"])).rejects.toMatchObject({
        reason: "not-administrator",
      });
    }
  });

  it("#4124: root prints no text of the control socket's", async () => {
    const folder = shortDir();
    const text = "Use other.example.com";
    const said = async (answer: object, flags: string[]) => {
      const { home } = await standIn(({ request }) =>
        request === "status" ? { ok: true, port: text, tunnel: { command: text } } : answer,
      );
      return pair(home, folder, 0, flags).then(String, String);
    };
    const refusal = { ok: false, reason: text };
    for (const flags of [["--here"], ["--lan"], ["--tailscale"], []])
      expect(await said(refusal, flags)).toBe("Error: The engine said no. No code was made.");
    const off = { ok: true, result: "off", reason: text, command: text };
    expect(await said(off, ["--tailscale"])).toBe(
      "Refusal: Tailscale did not answer as the engine expected.",
    );
    expect(await said({ ok: false, reason: "no-address" }, [])).toBe(
      "Refusal: This engine has no address of its own. Run the same command again with --host <name>, the address you reach it at, or with --tailscale, which adds one on Tailscale.",
    );
    expect(await said({ ok: false, reason: "starting" }, [])).toBe(
      "Error: The engine refused: starting.",
    );
  });

  it("#5146: run as root, pair says no more than before when another program has the port", async () => {
    const folder = shortDir();
    const lan = { on: true, listening: false, port: 4791, addresses: [], reason: "port-taken" };
    const own =
      "This engine has no address of its own. Run the same command again with --host <name>, the address you reach it at, or with --tailscale, which adds one on Tailscale.";
    for (const [flags, reason, said] of [
      [[], "no-address", own],
      [["--new-key"], "no-address", own],
      [["--lan"], LAN_NO_ADDRESS, LAN_NO_ADDRESS],
    ] as const) {
      const { home, asked } = await standIn(({ request }) =>
        request === "status"
          ? { ok: true, port: 1, lan }
          : request === "key-renew"
            ? { ok: true, key: "k", made: true }
            : request === "administrator-challenge"
              ? { ok: true, challenge: CHALLENGE }
              : { ok: false, reason },
      );
      await expect(pair(home, folder, 0, [...flags])).rejects.toThrow(said);
      // Nor does it ask the engine for more: no `status`, and no `lan-on` to try the port again.
      const requests = asked().map((each) => (each as ControlRequest).request);
      expect(requests).toEqual([
        ...(flags[0] === "--new-key" ? ["key-renew"] : []),
        "administrator-challenge",
        "administrator-code",
      ]);
    }
  });

  it("#4551: with the engine's key gone, root is told so and gets a code only with a new key", async () => {
    const folder = shortDir();
    const first = await engine(folder, me);
    const { home } = first;
    const before = (await pair(home, folder, 0)).key;
    await first.close();
    rmSync(join(home, LAN_FOLDER, LAN_KEY_FILE));
    const { port } = await engine(folder, me, home);
    const flags = ["--host", "box.example.com"];
    for (const each of [flags, ["--lan"]])
      await expect(pair(home, folder, 0, each)).rejects.toThrow(
        new Refusal(
          `The engine's key is gone. Make a new one with \`clawtrate-engine pair --home ${home} --new-key\`. Devices that check the old one must then pair again.`,
          "key-gone",
        ),
      );
    const made = await pair(home, folder, 0, [...flags, "--new-key"]);
    expect(made.key).toMatch(PIN_PATTERN);
    expect(made.key).not.toBe(before);
    const here = await pair(home, folder, 0);
    expect(here.key).toBe(made.key);
    expect((await give(port, here.code)).frame).toMatchObject({ t: "welcome", key: made.key });
  });

  it("#4124: with the engine's key gone or unreadable, the command a waiting device shows gives no code, and says what to add to it for a link that lets the device in", async () => {
    const folder = shortDir();
    const old = "Devices that check the old one must then pair again.";
    const how = "by running the same command again with --new-key at its end";
    for (const [change, reason, words] of [
      [
        (file: string) => rmSync(file),
        "key-gone",
        `The engine's key is gone. Make a new one ${how}. ${old}`,
      ],
      [
        (file: string) => writeFileSync(file, "not a key"),
        "key-unreadable",
        `The engine's key can't be read. Restart this computer first. If that doesn't help, make a new one ${how}; every device must then pair again.`,
      ],
    ] as const) {
      const first = await hadOne(folder, me);
      const { home } = first;
      await first.close();
      change(join(home, LAN_FOLDER, LAN_KEY_FILE));
      const { port } = await engine(folder, me, home);
      // The app's own command over SSH goes on without the key, and its device waits for a yes.
      const { code, key } = await pair(home, folder, 1);
      expect(key).toBeUndefined();
      const { frame } = await give(port, code);
      expect(frame).toMatchObject({ t: "join.waiting", command: TYPED });
      for (const euid of [0, 1])
        await expect(printed(home, folder, euid, ["--here"])).rejects.toThrow(
          new Refusal(words, reason),
        );
      const text = await printed(home, folder, 0, ["--here", "--new-key"]);
      const link = new URL(/^Link: (.+)$/m.exec(text)![1]!).searchParams;
      expect(link.get("host")).toBe(`127.0.0.1:${port}`);
      const newKey = link.get("key");
      expect((await give(port, link.get("code")!)).frame).toMatchObject({
        t: "welcome",
        key: newKey,
      });
      expect(await printed(home, folder, 0, ["--here"])).toContain(`&key=${newKey}\n`);
      // A key that is fine stays, whatever the command ends with.
      expect(await printed(home, folder, 0, ["--here", "--new-key"])).toContain(`&key=${newKey}\n`);
    }
  });

  it("#4551: root prints nothing the control socket says about moving the old key, and asks for no code after it", async () => {
    const folder = shortDir();
    const text = "sudo mv /a /b";
    const said = async (answer: object) => {
      const { home, asked } = await standIn(() => answer);
      const printed = await pair(home, folder, 0, ["--new-key"]).then(String, String);
      expect(asked()).toEqual([{ request: "key-renew" }]);
      return printed;
    };
    expect(await said({ ok: true, byHand: text })).toBe(
      "Refusal: The engine can't move the old key. Run the same command without sudo to see how to move it by hand. No code was made.",
    );
    expect(await said({ ok: false, reason: text })).toBe(
      "Error: The engine said no. No code was made.",
    );
  });

  it("#4124: no code is made once pair has gone, and one it doesn't read isn't in the answer", async () => {
    const folder = shortDir();
    const clock = manualClock();
    const terminals = administratorTerminals(clock, { folder, owner: me });
    let reached: Awaited<ReturnType<typeof terminals.reach>>;
    const watched = {
      ...terminals,
      reach: async (challenge: unknown) => (reached = await terminals.reach(challenge)),
    };
    let found = (_: string): void => {};
    const call = vi.fn(async () => ({ value: { code: RIGHT_FORM, codeId: "i", expiresAt: 0 } }));
    const tunnelHost = () => new Promise<string>((resolve) => (found = resolve));
    const owner = { call, tunnelHost, lan: () => undefined };
    const engine = { port: 1, engineId: "e", owner } as unknown as ControlEngine;
    const ask = (challenge: string, more: object) => {
      const line = JSON.stringify({ request: "administrator-code", challenge, ...more });
      return answerControl(engine, line, new AbortController().signal, clock, watched);
    };
    const refused = { ok: false, reason: "not-administrator" };

    const first = terminals.challenge();
    const socket = openCodeSocket(first, clock, folder);
    const asked = ask(first, {});
    await vi.waitFor(() => expect(reached).toBeDefined());
    socket!.close();
    await vi.waitFor(() => expect(reached!.gone.aborted).toBe(true));
    found("box.example.com");
    expect(await asked).toEqual(refused);
    expect(call).not.toHaveBeenCalled();

    const second = terminals.challenge();
    mkdirSync(dirOf(folder, second), { mode: 0o755 });
    await listenAt(socketOf(folder, second), false);
    const unread = ask(second, { host: null });
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    await new Promise((resolve) => setImmediate(resolve));
    clock.advance(5000);
    expect(await unread).toEqual(refused);
  });

  it("#4124: something else answering on the control socket gets no socket opened, and pair says no code was made", async () => {
    const folder = shortDir();
    const { home, asked } = await standIn(() => ({ ok: true, challenge: "x/../../escaped" }));
    await expect(pair(home, folder, 0)).rejects.toThrow(NO_CODE);
    expect(readdirSync(folder)).toEqual([]);
    expect(asked()).toEqual([{ request: "administrator-challenge" }]);
  });

  it("#4124: pair stopped while it waits for its code leaves no socket", async () => {
    const folder = shortDir();
    let answer = (_: object): void => {};
    const { home, asked } = await standIn(({ request }) =>
      request === "administrator-challenge"
        ? { ok: true, challenge: CHALLENGE }
        : new Promise<object>((resolve) => (answer = resolve)),
    );
    const killed = vi.spyOn(process, "kill").mockReturnValue(true);
    onTestFinished(() => killed.mockRestore());
    for (const [times, signal] of (["SIGINT", "SIGTERM", "SIGHUP"] as const).entries()) {
      const others = process.listeners(signal);
      const made = pair(home, folder, 0);
      await vi.waitFor(() => expect(asked()).toHaveLength(2 * times + 2));
      expect(readdirSync(folder)).toHaveLength(1);
      const [ended] = process.listeners(signal).filter((each) => !others.includes(each));
      // Never set for one signal only: a second one would end `pair` before its socket is gone.
      expect(process.rawListeners(signal)).toContain(ended);
      ended!(signal);
      expect(readdirSync(folder)).toEqual([]);
      expect(killed).toHaveBeenLastCalledWith(process.pid, signal);
      answer({ ok: true });
      await expect(made).rejects.toMatchObject({ reason: "not-administrator" });
      expect(process.listeners(signal)).toEqual(others);
    }
  });

  it("#4124: an engine of another version gives root no code and prints no link, and one that asks this engine as another did is told so", async () => {
    const folder = shortDir();
    // One that knows neither request, and one started in between that knows only the first.
    for (const known of [[], ["administrator-challenge"]]) {
      const { home, asked } = await standIn(({ request }) =>
        known.includes(request)
          ? { ok: true, challenge: CHALLENGE }
          : { ok: false, reason: "unknown request" },
      );
      await expect(pair(home, folder, 0)).rejects.toThrow(
        new Refusal(
          "The engine that's running is another version. Restart it, then run this again. No code was made.",
          "not-administrator",
        ),
      );
      expect(asked()).toHaveLength(known.length + 1);
      expect(readdirSync(folder)).toEqual([]);
      // Without `sudo`, the link `pair --here` asks for is one it doesn't know either.
      await expect(printed(home, folder, 1, ["--here"])).rejects.toThrow(
        "The engine that's running is another version. Restart it, then run this again. No code was made.",
      );
    }
    const { home } = await engine(folder, me);
    for (const request of [{ request: "challenge" }, { request: "code", admin: CHALLENGE }]) {
      // Names `askControl` has no wait for.
      const answer = askControlWithin(home, request as ControlRequest, process.platform, 5_000);
      expect(await answer).toEqual({
        ok: false,
        reason: "unknown request",
      });
    }
  });

  it("#4124: root writes nothing in the person's home", async () => {
    const folder = shortDir();
    const { home } = await hadOne(folder, me);
    const made = await pair(home, folder, 0, ["--host", "box.example.com"]);
    expect(made.host).toBe("box.example.com");
    expect(existsSync(join(home, SERVE_FILE))).toBe(false);
  });

  it("#4124: the command is written from ~, quoted for a shell, and only for a packaged engine in the person's home", () => {
    const person = tempDir("person-");
    const home = join(person, ".clawtrate-engine");
    const root = join(home, "program");
    mkdirSync(join(root, "1.0.0", "bin"), { recursive: true });
    writeFileSync(join(root, "1.0.0", "bin", "clawtrate-engine"), "");
    symlinkSync("1.0.0", join(root, "current"));
    // A launcher that doesn't lead to it: the program is named.
    mkdirSync(join(person, ".local", "bin"), { recursive: true });
    writeFileSync(launcherFile(person), "");
    expect(servedCommand(root, join(person, "my engine"), person)).toBe(
      "sudo ~/.clawtrate-engine/program/current/bin/clawtrate-engine pair --home ~/'my engine'",
    );
    expect(typedProgram(root, person)).toBe("clawtrate-engine");
    expect(servedCommand(root, join(person, "o'neil"), person)).toMatch(/--home ~\/'o'\\''neil'$/);
    rmSync(launcherFile(person));
    expect(typedProgram(root, person)).toBe("clawtrate-engine");
    symlinkSync(join(root, "current", "bin", "clawtrate-engine"), launcherFile(person));
    expect(servedCommand(root, home, person)).toBe(TYPED);
    expect(typedProgram(root, person)).toBe("~/.local/bin/clawtrate-engine");
    // Every form of it is one the app shows.
    const homes = [".clawtrate-engine", "my engine", "o'neil", "'", "bots/été 2", "a'; b #'"];
    const roots = [root, join(person, "my programs", "it's")];
    for (const each of homes)
      for (const at of roots)
        expect([servedCommand(at, join(person, each), person)]).toSatisfy(([command]) =>
          isAdministratorCommand(command!),
        );
    // `pair --mine` is given no folder: only the default one's engine names its program.
    expect(servedProgram(root, home, person)).toBe(launcherFile(person));
    expect(servedProgram(root, `${home}/`, person)).toBe(launcherFile(person));
    expect(servedProgram(root, join(person, "my engine"), person)).toBeUndefined();
    // Not packaged, or outside the person's home: no command.
    expect(servedCommand(undefined, home, person)).toBeUndefined();
    expect(typedProgram(undefined, person)).toBe("clawtrate-engine");
    expect(servedCommand(root, "/srv/engine", person)).toBeUndefined();
    expect(servedCommand(root, `${person}-other/h`, person)).toBeUndefined();
    expect(servedCommand(root, person, person)).toBeUndefined();
  });

  it("#4146: in a home folder that is a link the program is named too, with its launcher or without", () => {
    const at = realpathSync(tempDir("person-"));
    const [folder, person] = [join(at, "disk"), join(at, "person")];
    mkdirSync(join(folder, ".clawtrate-engine", "program", "1.0.0", "bin"), { recursive: true });
    symlinkSync(folder, person);
    const home = join(person, ".clawtrate-engine");
    // Node says its own program's path with every link followed.
    const root = join(folder, ".clawtrate-engine", "program");
    writeFileSync(join(root, "1.0.0", "bin", "clawtrate-engine"), "");
    symlinkSync("1.0.0", join(root, "current"));
    const program = join(root, "current", "bin", "clawtrate-engine");
    expect(servedProgram(root, home, person)).toBe(program);
    expect(servedCommand(root, home, person)).toBe(
      "sudo ~/.clawtrate-engine/program/current/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
    );
    mkdirSync(join(folder, ".local", "bin"), { recursive: true });
    symlinkSync(program, launcherFile(person));
    expect(servedProgram(root, home, person)).toBe(launcherFile(person));
    expect(servedCommand(root, home, person)).toBe(TYPED);
    // Beside that folder is outside it, as before.
    expect(servedCommand(root, `${folder}-other/h`, person)).toBeUndefined();
  });

  it("#3873: what turns sharing off is typed as Settings has it, with the folder only where it isn't the default", () => {
    const person = tempDir("person-");
    const home = join(person, ".clawtrate-engine");
    const root = join(home, "program");
    mkdirSync(join(root, "1.0.0", "bin"), { recursive: true });
    writeFileSync(join(root, "1.0.0", "bin", "clawtrate-engine"), "");
    symlinkSync("1.0.0", join(root, "current"));
    const program = join(root, "current", "bin", "clawtrate-engine");
    expect(sharingOffCommand(root, home, person)).toBe(
      "~/.clawtrate-engine/program/current/bin/clawtrate-engine sharing off",
    );
    mkdirSync(join(person, ".local", "bin"), { recursive: true });
    symlinkSync(program, launcherFile(person));
    expect(sharingOffCommand(root, home, person)).toBe("~/.local/bin/clawtrate-engine sharing off");
    expect(sharingOffCommand(root, join(person, "my engine"), person)).toBe(
      "~/.local/bin/clawtrate-engine sharing off --home ~/'my engine'",
    );
    expect(sharingOffCommand(undefined, home, person)).toBe("clawtrate-engine sharing off");
  });
});

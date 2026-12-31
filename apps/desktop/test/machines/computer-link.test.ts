// A link a computer's own command printed (`pair --here`), pasted here: its code goes only to an
// engine that showed the link's key, on this Mac or over SSH. The engines are real ones in this
// process, the transport in front of the machine's is made up (`engine-box.ts`).
import type { SecretBox } from "@clawtrate/core/node";
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { manualClock } from "../../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { throughSocket } from "../../src/host/machine-socket.ts";
import { sealedMachineStore, withMachines } from "../../src/host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { dialSameComputer } from "../../src/host/same-computer.ts";
import { LinkInbox } from "../../src/main/links.ts";
import { answerOtherComputerCommand } from "../../src/main/other-computer-commands.ts";
import { engineWithKey } from "../key-engine.ts";
import {
  agents,
  answering,
  boxTransport,
  doorCode,
  engineBox,
  PKG,
  tellsOfWait,
  until,
  type Say,
} from "./engine-box.ts";

const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});
const NOT_REACHED = { kind: "not-reached" };
/** An engine whose devices with a code from its control socket wait for a yes, after its first. */
const WAITING = {
  waitForYes: "always",
  administratorCommand: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
  control: { platform: process.platform },
} as const;
type Box = Awaited<ReturnType<typeof engineBox>>;

/** What `pair --here` makes on `box` for its administrator: a code that waits for no yes. */
async function linkOf({ owner, engine }: Box) {
  const made = (await owner.call("device.code.create", { host: null })) as {
    code: string;
    key: string;
  };
  const link = (more: { port?: number; host?: string; key?: string } = {}) =>
    engineLink(
      more.host ?? `127.0.0.1:${more.port ?? engine.port}`,
      made.code,
      undefined,
      more.key ?? made.key,
    );
  return { ...made, link };
}

/** Whether `code` still lets a device in on `box`: no one gave it there. */
async function isUnused({ engine }: Box, code: string) {
  const device = createEngineClient({
    pair: { code, name: "Check" },
    onPaired() {},
    reconnect: false,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => device.stop());
  void device.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  return until(device.store, ({ connection: { status } }) =>
    status === "connected" ? "yes" : status === "error" && "no",
  );
}
const names = async (box: Box) => (await box.devices()).map(({ name }) => name).sort();

/** The app, over `box` by SSH, with its own background engine in `background`'s folder. */
async function app(
  box: Box,
  say: Say = {},
  /** `cut`: ends an SSH connection to an engine's key once the key is shown, and hears so. */
  more: {
    background?: string;
    now?: () => number;
    cut?: () => (() => void) | null;
    /** No SSH connection's closing is ever answered. */
    neverCloses?: true;
    /** The engine an address of its own leads to. */
    addresses?: Record<string, Box>;
    /** What answers at an engine's key over SSH, in place of the box's own engine. */
    keyAt?: () => EngineSocket;
    retryFirstMs?: number;
    /** What answers at the key of this Mac's own background engine, in its place. */
    ownKey?: () => EngineSocket;
    /** The port the box's engine has there: the same as another engine's here, as on two computers. */
    port?: number;
  } = {},
) {
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => local.stop());
  const dialled: string[] = [];
  const over: string[] = [];
  const fake = boxTransport(box, { ...say, ...(more.port && { port: more.port }) });
  const { told, open } = tellsOfWait(throughSocket);
  const runtime = await withMachines({
    computers: await withOtherComputer({
      local,
      store: sealedComputerStore(join(tempDir("other-"), "other"), fakeBox()),
      open: dialSameComputer({
        home: more.background ?? join(tempDir("none-"), "none"),
        open: (url, host) => {
          dialled.push(url);
          const { hostname } = new URL(url);
          const at = more.addresses?.[hostname];
          if (at) {
            const there = `ws://127.0.0.1:${at.engine.port}/ws`;
            return new WebSocket(there, { headers: { host: hostname } }) as unknown as EngineSocket;
          }
          if (more.ownKey && url.endsWith("/key")) return more.ownKey();
          return new WebSocket(url, host ? { headers: { host } } : {}) as unknown as EngineSocket;
        },
      }),
      deviceName: "Studio Mac",
      ...(more.now && { now: more.now }),
    }),
    transport: fake.transport,
    store: sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox()),
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: more.neverCloses ? 600_000 : 2_000,
    quitWaitMs: 1,
    retryFirstMs: more.retryFirstMs ?? 60_000,
    open: (path, given) => {
      const url = more.port ? given.replace(`:${more.port}/`, `:${box.engine.port}/`) : given;
      over.push(new URL(url).pathname);
      if (!url.endsWith("/key")) {
        const carrier = open(path, url);
        if (more.neverCloses) carrier.close = () => {};
        return carrier;
      }
      const socket = more.keyAt?.() ?? throughSocket(path, url);
      const cut = more.cut?.();
      if (cut) {
        // The device answers an engine's key with its second message, before it says anything.
        const carrier = socket as unknown as WebSocket;
        const send = carrier.send.bind(carrier) as (...given: unknown[]) => void;
        let sent = 0;
        carrier.send = (...given: unknown[]) => {
          if (++sent !== 2) return send(...given);
          cut();
          carrier.terminate();
        };
      }
      return socket;
    },
  });
  onTestFinished(() => runtime.close());
  return { runtime, fake, told, dialled, over };
}
type App = Awaited<ReturnType<typeof app>>;

const cancel = ({ runtime }: App) =>
  answerOtherComputerCommand({ type: "otherComputerCancel" }, runtime, () => true);
const inUse = ({ runtime }: App) =>
  until(
    runtime.client.store,
    ({ connection }) => connection.status === "connected" && connection.machine?.kept?.current,
  );

/** An Add of the box that waits for a yes there, with a device there that may give one. */
async function waiting(more: Parameters<typeof app>[2] = {}, boxed: object = {}) {
  const box = await engineBox({ ...WAITING, ...boxed });
  await answering(box.owner, box.engine.port);
  const made = await app(box, { pair: "door" }, more);
  made.runtime.add("box", "window-one");
  await made.told;
  await vi.waitFor(() => expect(made.runtime.setup.join).not.toBeNull());
  return { box, ...made };
}

it("#4124: Enter link ends an Add's wait, and the link its command printed lets this Mac in over SSH", async () => {
  const at = await waiting();
  const { box, runtime, fake, over } = at;
  const { link } = await linkOf(box);
  expect(await cancel(at)).toBe(true);
  // Over by then: the next change starts at once, and there is no wait to end any more.
  expect(runtime.setup).toMatchObject({ by: null, join: null });
  expect(await cancel(at)).toBe(false);
  over.length = 0;
  expect(await runtime.connect(link(), "window-one")).toEqual({ kind: "connected" });
  await inUse(at);
  expect(await names(box)).toEqual(["Studio Mac", "Tablet"]);
  // Its code went inside the session that showed the key, and nowhere else.
  expect(over).toEqual(["/key"]);
  expect(runtime.client.state.connection.machine?.run).toMatchObject({ status: "done" });
  expect(fake.calls.filter((call) => call === "install")).toHaveLength(1);
});

/** `waiting`'s app, let in by a link, and then its session ended there; and what its card says. */
async function ended(more: Parameters<typeof app>[2] = {}) {
  const at = await waiting(more);
  const { box, runtime } = at;
  await cancel(at);
  expect(await runtime.connect((await linkOf(box)).link())).toEqual({ kind: "connected" });
  await inUse(at);
  const mine = (await box.devices()).find(({ name }) => name === "Studio Mac")!;
  await box.owner.call("device.revoke", { deviceId: mine.id });
  await until(runtime.client.store, ({ connection }) => connection.machine?.kept?.revoked === true);
  const { store } = runtime.client;
  const failed = () => store.get().connection.machine?.list?.[0]?.failed;
  return { ...at, homeId: store.get().botHomeId!, failed };
}

it("#4124: let in by a link over SSH, it comes back by itself when the engine there restarts, which shows its key again", async () => {
  const at = await waiting({ retryFirstMs: 50 });
  const { box, runtime, over } = at;
  const { link } = await linkOf(box);
  await cancel(at);
  expect(await runtime.connect(link())).toEqual({ kind: "connected" });
  await inUse(at);
  over.length = 0;
  const went = until(runtime.client.store, ({ connection }) => connection.status !== "connected");
  await box.restart();
  await went;
  await inUse(at);
  expect([...new Set(over)]).toEqual(["/key"]);
  expect(await names(box)).toEqual(["Studio Mac", "Tablet"]);
}, 20_000);

it("#4124: an engine that reads only the older hello is said it once more on a connection of its own, and the link lets the app in", async () => {
  let port = 0;
  const older = await engineWithKey((socket, said) => {
    const hello = JSON.parse(said) as { t: string };
    if (hello.t !== "hello") return;
    if ("waits" in hello || "here" in hello)
      return socket.send(JSON.stringify({ t: "refused", reason: "malformed" }));
    const engine = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    engine.on("open", () => {
      engine.send(said);
      socket.on("message", (data) => engine.send(String(data)));
    });
    engine.on("message", (data) => socket.send(String(data)));
    engine.on("close", () => socket.close());
    socket.on("close", () => engine.close());
  });
  const at = await waiting({ keyAt: older.dial });
  const { box, runtime, over } = at;
  port = box.engine.port;
  const { link } = await linkOf(box);
  await cancel(at);
  over.length = 0;
  expect(await runtime.connect(link({ key: older.key }))).toEqual({ kind: "connected" });
  expect(over).toEqual(["/key", "/key"]);
  expect(await names(box)).toEqual(["Studio Mac", "Tablet"]);
});

it("#4124: Enter link on a computer that waits after Connect again leaves its card as it was, as Cancel does", async () => {
  const at = await ended();
  const { runtime, failed } = at;
  runtime.connectAgain(undefined, "window-one");
  await vi.waitFor(() => expect(runtime.setup.join).not.toBeNull());
  expect(await cancel(at)).toBe(true);
  expect(runtime.setup.by).toBeNull();
  expect(failed()).toBeUndefined();
});

it("#4124: a link's wait on a computer's page that ends without a yes is said on its card too", async () => {
  const at = await ended();
  const { box, runtime, homeId, failed } = at;
  const tablet = await answering(box.owner, box.engine.port);
  const made = (await doorCode(box.home)) as unknown as { code: string; key: string };
  const link = engineLink(`127.0.0.1:${box.engine.port}`, made.code, undefined, made.key);
  const answer = runtime.connect(link, "window-one", homeId);
  await tablet.says(false);
  expect(await answer).toEqual({ kind: "not-let-in", ended: "declined" });
  expect(failed()).toEqual({ state: "join-declined" });
  // Not after another try that ends for its own reason: that code is used up.
  expect(await runtime.connect(link, "window-one", homeId)).toMatchObject({ kind: "used" });
  expect(failed()).toBeUndefined();
  // Turned down once more, and then let in.
  const again = (await doorCode(box.home)) as unknown as { code: string; key: string };
  const more = engineLink(`127.0.0.1:${box.engine.port}`, again.code, undefined, again.key);
  const last = runtime.connect(more, "window-one", homeId);
  await tablet.says(false);
  expect(await last).toEqual({ kind: "not-let-in", ended: "declined" });
  const next = await linkOf(box);
  expect(await runtime.connect(next.link(), "window-one", homeId)).toEqual({ kind: "connected" });
  expect(failed()).toBeUndefined();
});

it("#4124: on the page of a computer over SSH, a link for that computer's own address adds it no second time, and one for another computer adds that", async () => {
  const other = await engineBox();
  const addresses: Record<string, Box> = { "other.example.invalid": other };
  const at = await ended({ addresses });
  const { box, runtime, homeId } = at;
  addresses["box.example.invalid"] = box;
  const linkAt = async ({ owner }: Box, host: string) => {
    const { code } = (await owner.call("device.code.create", { host })) as { code: string };
    return engineLink(host, code);
  };
  const homes = () => runtime.client.state.botHomes!.map(({ id }) => id);
  const before = homes();
  const own = await linkAt(box, "box.example.invalid");
  expect(await runtime.connect(own, undefined, homeId)).toEqual({
    kind: "failed",
    name: "box.example.invalid",
  });
  expect(homes()).toEqual(before);
  // Its session there is let go of.
  expect(await names(box)).toEqual(["Tablet"]);
  const others = await linkAt(other, "other.example.invalid");
  expect(await runtime.connect(others, undefined, homeId)).toEqual({ kind: "connected" });
  expect(homes()).toHaveLength(before.length + 1);
});

it("#4124: Enter link ends an Add's wait at once, also when the other computer never answers that it closed", async () => {
  const at = await waiting({ neverCloses: true });
  expect(await cancel(at)).toBe(true);
  expect(at.runtime.setup).toMatchObject({ by: null, join: null });
});

it("#4124: Enter link pressed as an Add's wait ended ends nothing, and the state says how it ended", async () => {
  const box = await engineBox(WAITING);
  const tablet = await answering(box.owner, box.engine.port);
  const at = await app(box, { pair: "door" });
  at.runtime.add("box", "window-one");
  await at.told;
  await vi.waitFor(() => expect(at.runtime.setup.join).not.toBeNull());
  const over = until(
    at.runtime.client.store,
    ({ connection }) => connection.machine?.setup?.join === undefined,
  ).then(() => cancel(at));
  await tablet.says(false);
  expect(await over).toBe(false);
  const { store } = at.runtime.client;
  expect(
    await until(store, ({ connection }) => connection.machine?.run?.results.connect),
  ).toMatchObject({ state: "join-declined" });
});

it("#4124: a link with another engine's key is refused, and its code is sent nowhere", async () => {
  const at = await waiting();
  const { box, runtime } = at;
  const other = await engineBox();
  const [mine, theirs] = [await linkOf(box), await linkOf(other)];
  await cancel(at);
  // The address is the box's, and the key isn't: as from another computer with the same port.
  expect(await runtime.connect(mine.link({ key: theirs.key }))).toEqual(NOT_REACHED);
  expect(await runtime.connect(theirs.link())).toEqual(NOT_REACHED);
  expect(await names(box)).toEqual(["Tablet"]);
  expect(await isUnused(box, mine.code)).toBe("yes");
  expect(await isUnused(other, theirs.code)).toBe("yes");
});

it("#4124: a link whose key fits and whose address is somewhere else isn't used over SSH", async () => {
  const at = await waiting();
  const { box, runtime, over, dialled } = at;
  const { link, code } = await linkOf(box);
  await cancel(at);
  over.length = 0;
  // Another port on the computer that made it: nothing is dialled there.
  expect(await runtime.connect(link({ port: 1 }))).toEqual(NOT_REACHED);
  expect(over).toEqual([]);
  // An address of its own: a link for that address alone, as any is, whose engine first shows its key.
  const host = "box.example.invalid";
  expect(await runtime.connect(link({ host }))).toEqual({ kind: "unreachable", name: host });
  expect(dialled).toEqual([`wss://${host}/key`]);
  expect(over).toEqual([]);
  expect(await isUnused(box, code)).toBe("yes");
});

it("#4124: a link pasted while another wait is on starts nothing", async () => {
  const { box, runtime, over } = await waiting();
  const { link, code } = await linkOf(box);
  over.length = 0;
  expect(await runtime.connect(link(), "window-two")).toMatchObject({
    kind: "failed",
    reason: "A computer is being added or removed. Try again when that's done.",
  });
  expect(over).toEqual([]);
  expect(runtime.setup.join).not.toBeNull();
  expect(await isUnused(box, code)).toBe("yes");
});

it("#4124: the same link twice lets one device in: connected, it needs no code; let go, the code is used up", async () => {
  const at = await waiting();
  const { box, runtime } = at;
  const { link } = await linkOf(box);
  await cancel(at);
  expect(await runtime.connect(link())).toEqual({ kind: "connected" });
  await inUse(at);
  const before = await box.devices();
  expect(await runtime.connect(link())).toEqual({ kind: "connected" });
  const ids = (list: typeof before) => list.map(({ id }) => id);
  expect(ids(await box.devices())).toEqual(ids(before));
  const mine = before.find(({ name }) => name === "Studio Mac")!;
  await box.owner.call("device.revoke", { deviceId: mine.id });
  await until(runtime.client.store, ({ connection }) => connection.machine?.kept?.revoked === true);
  const homeId = runtime.client.state.botHomeId!;
  expect(await runtime.connect(link(), undefined, homeId)).toEqual({ kind: "used" });
  expect(await names(box)).toEqual(["Tablet"]);
  // A new one on its page connects it again, as the same computer.
  const next = await linkOf(box);
  expect(await runtime.connect(next.link(), undefined, homeId)).toEqual({ kind: "connected" });
  await inUse(at);
  expect(runtime.client.state.botHomeId).toBe(homeId);
  expect(await names(box)).toEqual(["Studio Mac", "Tablet"]);
});

it("#4124: a link older than five minutes lets no device in, and says it has expired", async () => {
  const clock = manualClock();
  let now = Date.now();
  const at = await waiting({ now: () => now }, { clock });
  const { box, runtime } = at;
  const { link } = await linkOf(box);
  await cancel(at);
  runtime.read(link());
  clock.jump(5 * 60_000 + 1);
  now += 5 * 60_000 + 1;
  expect(await runtime.connect(link())).toEqual({ kind: "expired" });
  expect(await names(box)).toEqual(["Tablet"]);
});

it("#4124: an SSH connection that goes between the key and the code sends the code nowhere", async () => {
  const cut = vi.fn();
  let cuts = false;
  const at = await waiting({ cut: () => (cuts ? cut : null) });
  const { box, runtime, over } = at;
  const { link, code } = await linkOf(box);
  await cancel(at);
  over.length = 0;
  cuts = true;
  expect(await runtime.connect(link())).toEqual(NOT_REACHED);
  expect(cut).toHaveBeenCalledOnce();
  expect(over).toEqual(["/key"]);
  expect(await names(box)).toEqual(["Tablet"]);
  expect(await isUnused(box, code)).toBe("yes");
});

it("#4124: with no computer over SSH and no engine here that shows its key, a link is refused with nothing dialled", async () => {
  const box = await engineBox();
  const { runtime, over, dialled, fake } = await app(box);
  const { link, code } = await linkOf(box);
  expect(runtime.read(link())).toMatchObject({ kind: "read", here: false, there: true });
  expect(await runtime.connect(link())).toEqual(NOT_REACHED);
  expect([over, dialled, fake.calls]).toEqual([[], [], []]);
  expect(await isUnused(box, code)).toBe("yes");
});

it("#5651: after a check that held a pasted link ended, the Add made again has a code of its own, and the link's stays unused", async () => {
  const at = await waiting();
  const { box, runtime, fake } = at;
  const { link, code } = await linkOf(box);
  await cancel(at);
  const page = "https://login.tailscale.com/a/made-up-box";
  fake.say.check = { link: page, answered: Promise.resolve("expired") };
  expect(await runtime.connect(link())).toEqual(NOT_REACHED);
  const { check } = runtime.client.state.connection.machine!;
  expect(check).toMatchObject({ state: "ended", name: "box", target: "box" });
  expect(JSON.stringify(runtime.client.state)).not.toContain(code);

  delete fake.say.check;
  const made = fake.codes.length;
  runtime.add(check!.target!, "window-one");
  await vi.waitFor(() => expect(runtime.setup.join).not.toBeNull());
  expect(fake.codes).toHaveLength(made + 1);
  expect(await isUnused(box, code)).toBe("yes");
});

it("#5680: a link pasted on a listed computer's page only connects: the check that held it names no install", async () => {
  const at = await waiting();
  const { box, runtime, fake } = at;
  const { link } = await linkOf(box);
  await cancel(at);
  expect(await runtime.connect(link())).toEqual({ kind: "connected" });
  await inUse(at);
  const mine = (await box.devices()).find(({ name }) => name === "Studio Mac")!;
  await box.owner.call("device.revoke", { deviceId: mine.id });
  await until(runtime.client.store, ({ connection }) => connection.machine?.kept?.revoked === true);
  const homeId = runtime.client.state.botHomeId!;

  const page = "https://login.tailscale.com/a/made-up-box";
  fake.say.check = { link: page, answered: Promise.resolve("expired") };
  const next = await linkOf(box);
  expect(await runtime.connect(next.link(), undefined, homeId)).toEqual(NOT_REACHED);
  const { check } = runtime.client.state.connection.machine!;
  expect(check).toMatchObject({ state: "ended", name: "box", id: homeId });
  expect(check).not.toHaveProperty("target");
});

it("#4124: a link this Mac's own engine made is used here, not over SSH", async () => {
  const mine = await engineBox({ control: { platform: process.platform } });
  const box = await engineBox();
  const at = await app(box, {}, { background: mine.home });
  const { runtime, over, dialled, fake } = at;
  const { link, code } = await linkOf(mine);
  // Its own port, and another engine's key: it isn't the one this link is from.
  const theirs = await linkOf(box);
  expect(await runtime.connect(link({ key: theirs.key }))).toEqual(NOT_REACHED);
  dialled.length = 0;
  expect(await runtime.connect(link())).toEqual({ kind: "connected" });
  // The code's own connection showed the key too: only the kept session's goes without.
  expect(dialled.map((url) => new URL(url).pathname)).toEqual(["/key", "/key", "/ws"]);
  expect([over, fake.calls]).toEqual([[], []]);
  expect(await names(mine)).toEqual(["Studio Mac"]);
  expect(await isUnused(mine, code)).toBe("no");
});

it("#4124: a link from the command that is opened goes only to the engine that shows its key, and this Mac's own engine on the same port is sent nothing beyond the look at its key", async () => {
  const mine = await engineBox({ control: { platform: process.platform } });
  const own = await engineWithKey();
  const { port } = mine.engine;
  const at = await waiting({ background: mine.home, ownKey: own.dial, port });
  const { box, runtime, over, dialled } = at;
  const { link, code } = await linkOf(box);
  await cancel(at);
  over.length = 0;
  dialled.length = 0;
  // As the system hands it over, to the window, which gives it to the runtime.
  const inbox = new LinkInbox(() => {});
  inbox.receive(link({ port }));
  const opened = inbox.take();
  if (opened?.status !== "pair") throw new Error("No setup link.");
  expect(runtime.read(opened.link)).toMatchObject({ kind: "read", here: false, there: true });
  expect(await runtime.connect(opened.link, "window-one")).toEqual({ kind: "connected" });
  await inUse(at);
  expect(dialled).toEqual([`ws://127.0.0.1:${port}/key`]);
  expect(own.heard).toEqual([]);
  expect(over).toEqual(["/key"]);
  expect(await names(box)).toEqual(["Studio Mac", "Tablet"]);
  expect(await names(mine)).toEqual([]);
  expect(await isUnused(box, code)).toBe("no");
});

// With Tailscale from end to end on the desktop app's own path: a real engine, its bots on the
// scripted agents the app gives any launch that isn't a person's own, and its tunnel given
// Tailscale's real starter (on Windows the one that runs only `Tailscale\tailscale.exe` in Program
// Files; elsewhere `tailscale` on the PATH) for the stand-in program in a folder of the test's own.
// The app's host asks for the code. A second app pairs at the address the stand-in serves, through
// a stand-in for Tailscale Serve that ends TLS for that name with a certificate the second app
// checks, and passes the connection to the entry the engine added. Then the engine starts again on
// its home, both apps reconnect to the same bots and history, Remove lets the second app go, and
// Turn off Tailscale takes the entry down. Nothing here reaches this computer's own Tailscale, its
// DNS or its network beyond loopback.
import type { ClawtrateState } from "@clawtrate/core";
import {
  startEngine,
  tailscaleStarter,
  TUNNEL_ADD_WAIT_MS,
  TUNNEL_COMMAND_MS,
  TUNNEL_LOOK_AGAIN_MS,
  type TunnelStarter,
} from "@clawtrate/engine";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  parseEngineLink,
  RETRY_FIRST_MS,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { connect as tcpConnect } from "node:net";
import { join } from "node:path";
import { connect as tlsConnect, createServer as createTlsServer, type TLSSocket } from "node:tls";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  bot,
  connected,
  peer,
  SECRET,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import {
  TAILSCALE_MARKER,
  TAILSCALE_NAME,
  windowsTailscaleStandIn,
} from "../../../packages/engine/test/tailscale-stand-in.ts";
import { manualClock } from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { withOtherComputer, type KeptComputer } from "../src/host/other-computer.ts";
import { phoneWifiHost, type OwnerEngine } from "../src/host/phone-wifi.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { dialSameComputer } from "../src/host/same-computer.ts";
import { scriptedAgents } from "../src/engine/scripted-agents.ts";
import { givenSetupLink } from "../src/main/other-computer-commands.ts";

const NAME = TAILSCALE_NAME;
const REPLY = "Hello from the scripted bot.";

/** One DER element. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

/**
 * A certificate for `name` alone, by its subject and its one DNS name, signed by its own `key` and
 * good from yesterday for a day: the second app trusts it and nothing else, and checks the name.
 */
function certificateFor(key: KeyObject, name: string): string {
  const ecdsaSha256 = der(0x30, der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2])));
  const subject = der(
    0x30,
    der(0x31, der(0x30, der(0x06, Buffer.from([0x55, 4, 3])), der(0x0c, Buffer.from(name)))),
  );
  const utc = (at: number) =>
    der(0x17, Buffer.from(`${new Date(at).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
  const day = 24 * 60 * 60_000;
  const spki = createPublicKey(key).export({ type: "spki", format: "der" });
  // subjectAltName (2.5.29.17): one dNSName.
  const altName = der(
    0x30,
    der(0x06, Buffer.from([0x55, 0x1d, 0x11])),
    der(0x04, der(0x30, der(0x82, Buffer.from(name)))),
  );
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    ecdsaSha256,
    subject,
    der(0x30, utc(Date.now() - day), utc(Date.now() + day)),
    subject,
    spki,
    der(0xa3, der(0x30, altName)),
  );
  const signature = sign("sha256", tbs, key);
  const cert = der(0x30, tbs, ecdsaSha256, der(0x03, Buffer.from([0]), signature));
  const lines = cert
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n");
  return `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;
}

/** The stand-in program, and Tailscale's own starter for this system, given only its folder. */
function tailscaleHere() {
  // By its real path: a junction above the temporary folder would make the Windows lookup refuse.
  const stand = windowsTailscaleStandIn(realpathSync.native(tempDir("tailscale-")));
  if (process.platform === "win32") return { stand, starter: tailscaleStarter(stand.env, "win32") };
  // Elsewhere the starter runs `tailscale` from the PATH it is given: this Node by that name, where
  // it is, as one built on shared libraries finds them only from there.
  const folder = join(stand.programFiles, "Tailscale");
  symlinkSync(process.execPath, join(folder, "tailscale"));
  const starter: TunnelStarter = tailscaleStarter({ ...stand.env, PATH: folder }, process.platform);
  return { stand, starter };
}

/**
 * Tailscale Serve as the stand-in's entry for `NAME` at 443 says: TLS for that name ended here, and
 * the connection passed on to the entry's target, read at each connection; none, and it is ended.
 */
async function serveStandIn(stand: ReturnType<typeof tailscaleHere>["stand"]) {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const cert = certificateFor(privateKey, NAME);
  const key = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const served: string[] = [];
  const server = createTlsServer({ key, cert, minVersion: "TLSv1.2" }, (socket) => {
    const target = stand.read().served.Web?.[`${NAME}:443`]?.Handlers["/"]?.Proxy;
    if (typeof target !== "string") return void socket.destroy();
    served.push(target);
    const upstream = tcpConnect(Number(new URL(target).port), "127.0.0.1");
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.pipe(upstream).pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;
  /** A TLS connection to the stand-in, as a device that dialled `name` makes it, checking the name. */
  const dialAs = (name: string) => (): TLSSocket =>
    tlsConnect({ host: "127.0.0.1", port, servername: name, ca: cert, minVersion: "TLSv1.2" });
  return { dial: dialAs(NAME), dialAs, served };
}

/** Whether a socket to `url` over `dial` opens, or is ended before it does. */
const dialled = (url: string, dial: () => TLSSocket) =>
  new Promise<"open" | "ended">((resolve) => {
    const socket = new WebSocket(url, { createConnection: dial });
    socket.on("open", () => {
      socket.close();
      resolve("open");
    });
    socket.on("error", () => resolve("ended"));
  });

/** Every file under `folder`. */
const files = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

function waitFor<T>(client: EngineClient, pick: (state: ClawtrateState) => T | undefined | false) {
  return until(client, (state) => pick(state) || undefined);
}

/** The task's preview on `client`, once it reads the bot's reply. */
const replied = (client: EngineClient, botId: string, taskId: string) =>
  waitFor(client, (state) => {
    const task = state.tasksByBot[botId]?.find((each) => each.key === taskId);
    return task?.preview?.includes(REPLY) === true && task;
  });

/** Moves the owner's own clock on until it has reconnected to the engine that welcomed it. */
async function ownerBack(owner: Peer, hello: number) {
  for (;;) {
    if (
      owner.client.state.connection.hello > hello &&
      owner.client.state.connection.status === "connected"
    )
      return;
    owner.clock.advance(RETRY_FIRST_MS * 4);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("#2112: With Tailscale, from the desktop host to a second app", () => {
  it("pairs a second app at the address Tailscale serves, keeps the same bots and history across a restart and a reconnect, then lets it go and turns Tailscale off", async () => {
    const { stand, starter } = tailscaleHere();
    const serve = await serveStandIn(stand);
    const home = join(tempDir("tailscale-pairing-"), "home");
    const start = (port?: number) =>
      startEngine({
        home,
        ownerSecret: SECRET,
        agents: scriptedAgents(),
        env: {},
        tunnel: starter,
        ...(port === undefined ? {} : { port }),
      });
    let engine = await start();
    onTestFinished(() => engine.close());
    const address = `ws://127.0.0.1:${engine.port}/ws`;

    // The app's own client and host, as the main process makes them for this computer's engine.
    const owner = await peer(address);
    await connected(owner.client);
    const host = phoneWifiHost(owner.client as unknown as OwnerEngine);
    onTestFinished(() => host.stop());
    const page = () => true;
    const tunnel = await waitFor(
      owner.client,
      (state) => state.connection.tunnel?.looking === false && state.connection.tunnel,
    );
    expect(tunnel).toEqual({ looking: false, working: false, available: true, on: false });

    // A bot, a task and the bot's reply in it.
    const botId = await bot(owner, "Ada");
    const { made } = await owner.client.command("task.create", { botId, title: "Beds" });
    const taskId = made[0]!;
    await owner.client.command("message.send", { taskId, text: "Hi" });
    await replied(owner.client, botId, taskId);

    // Before Turn on the address leads nowhere, and the certificate is checked for its name.
    expect(await dialled(`wss://${NAME}/ws`, serve.dial)).toBe("ended");
    expect(await dialled(`wss://${NAME}/ws`, serve.dialAs("other.pictures-only.ts.net"))).toBe(
      "ended",
    );
    expect(serve.served).toEqual([]);

    // Turned on and a code made by the host, for the address the stand-in serves.
    const engineId = owner.client.state.connection.gatewayId!;
    const code = await host.tailscaleCode(engineId, page);
    expect(code).toMatchObject({ kind: "made", codeId: expect.any(String) });
    const link = parseEngineLink((code as { link: string }).link)!;
    expect(link).toMatchObject({ host: NAME, url: `wss://${NAME}/ws`, loopback: false });
    expect(link.pin).toBeUndefined();
    expect(stand.read().served.Web).toEqual({
      [`${NAME}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${engine.port}` } } },
    });
    await waitFor(owner.client, (state) => state.connection.tunnel?.on === true);
    // Nothing of the address, the code or what Tailscale printed is in the app's state.
    const held = JSON.stringify(owner.client.state);
    for (const secret of [NAME, link.code, TAILSCALE_MARKER]) expect(held).not.toContain(secret);

    // The second app, at the address in the code, by TLS for that name alone.
    const handed: PairedDevice[] = [];
    const phone = createEngineClient({
      pair: { code: link.code, name: "Test phone" },
      onPaired: (device) => handed.push(device),
      open: (url) =>
        new WebSocket(url, { createConnection: serve.dial }) as unknown as EngineSocket,
    });
    onTestFinished(() => phone.stop());
    void phone.connect({ url: link.url });
    await connected(phone);
    expect(handed).toHaveLength(1);
    expect(phone.state.connection.scopes).toEqual(["read", "operate", "manage"]);
    // It sees the same bot and the reply, and of the tunnel only that it serves the engine.
    await replied(phone, botId, taskId);
    expect(phone.state.connection.tunnel).toEqual({ on: true, available: true });
    expect(serve.served.length).toBeGreaterThan(0);

    // The engine starts again on its home, on the port the entry serves: both come back to it.
    const ownerHello = owner.client.state.connection.hello;
    const phoneHello = phone.state.connection.hello;
    const port = engine.port;
    await engine.close();
    engine = await start(port);
    expect(engine.port).toBe(port);
    await ownerBack(owner, ownerHello);
    await waitFor(
      phone,
      (state) => state.connection.hello > phoneHello && state.connection.status === "connected",
    );
    await replied(phone, botId, taskId);
    expect(owner.client.state.connection.gatewayId).toBe(engineId);
    await waitFor(owner.client, (state) => state.connection.tunnel?.on === true);
    expect(handed).toHaveLength(1);

    // Removed from the code's sheet: its session ends at once, and it isn't let in again.
    expect(await host.remove(handed[0]!.id, page)).toEqual({ kind: "removed" });
    await waitFor(
      phone,
      (state) =>
        state.connection.status === "error" &&
        state.connection.error?.code === DEVICE_SESSION_ENDED,
    );

    // Turn off Tailscale: only the engine's entry comes down, and the address answers no more.
    expect(await host.tailscaleOff(engineId, page)).toEqual({ kind: "off" });
    expect(stand.read().served).toEqual({ TCP: {}, Web: {} });
    await waitFor(owner.client, (state) => state.connection.tunnel?.on === false);
    const after = serve.served.length;
    expect(await dialled(link.url, serve.dial)).toBe("ended");
    expect(serve.served).toHaveLength(after);
    // Only the engine's own add and remove reached Tailscale.
    expect(
      stand
        .calls()
        .filter(({ args }) => args[0] === "serve" && args[1] !== "status")
        .map(({ args }) => args),
    ).toEqual([
      ["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`],
      ["serve", "--https=443", "--set-path=/", "off"],
    ]);
    // Nothing Tailscale printed was kept in the engine's home.
    expect(files(home).filter((path) => readFileSync(path).includes(TAILSCALE_MARKER))).toEqual([]);
  }, 60_000);
});

/** The stand-in's own changes: every command but a look. */
const changes = (stand: ReturnType<typeof tailscaleHere>["stand"]) =>
  stand
    .calls()
    .filter(({ args }) => args[0] === "serve" && args[1] !== "status")
    .map(({ args }) => args);

/**
 * This computer's engine on the stand-in, on a clock of the test's own, with the app's client and
 * host as the main process makes them, once the engine's first look has ended.
 */
async function lookingEngine(people = false) {
  const { stand, starter } = tailscaleHere();
  const clock = manualClock();
  const home = join(tempDir("tailscale-look-"), "home");
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock,
    tunnel: starter,
    people,
  });
  onTestFinished(() => engine.close());
  const address = `ws://127.0.0.1:${engine.port}/ws`;
  const owner = await peer(address);
  await connected(owner.client);
  const host = phoneWifiHost(owner.client as unknown as OwnerEngine);
  onTestFinished(() => host.stop());
  await waitFor(owner.client, (state) => state.connection.tunnel?.looking === false);
  const engineId = owner.client.state.connection.gatewayId!;
  /** How many times the engine has read what Tailscale serves. */
  const looks = () =>
    stand.calls().filter(({ args }) => args.join(" ") === "serve status --json").length;
  return { stand, clock, engine, address, owner, host, engineId, looks };
}

describe("#5138: a screen's look at Tailscale as it opens", () => {
  it("#5138: opening the Sharing card or the phone's sheet makes the engine look at Tailscale, unless it just did", async () => {
    const { stand, clock, owner, host, engineId, looks } = await lookingEngine();
    const page = () => true;
    // The engine looked as the app connected: the screen is answered that look, with none started.
    const first = looks();
    expect(await host.tailscaleLook(engineId, page)).toEqual({ kind: "looked" });
    expect(looks()).toBe(first);
    // Later, opening it looks again, and only once for both screens opened together.
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    const [sharing, sheet] = await Promise.all([
      host.tailscaleLook(engineId, page),
      host.tailscaleLook(engineId, page),
    ]);
    expect([sharing, sheet]).toEqual([{ kind: "looked" }, { kind: "looked" }]);
    expect(looks()).toBe(first + 1);
    // Only looked: nothing was turned on, off or removed.
    expect(changes(stand)).toEqual([]);
    expect(owner.client.state.connection.tunnel).toEqual({
      looking: false,
      working: false,
      available: true,
      on: false,
    });
  }, 30_000);

  it("#5138: while the look runs the state says so, and a look that can't read Tailscale says it failed", async () => {
    const { stand, clock, owner, host, engineId, looks } = await lookingEngine();
    const page = () => true;
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    stand.change((state) => {
      state.hang = ["serve status"];
    });
    const first = looks();
    const looked = host.tailscaleLook(engineId, page);
    await waitFor(owner.client, (state) => state.connection.tunnel?.looking === true);
    await vi.waitFor(() => expect(looks()).toBe(first + 1), { timeout: 10_000 });
    // Tailscale took too long: the engine's look ends with nothing known of the entry.
    clock.advance(TUNNEL_COMMAND_MS);
    expect(await looked).toEqual({ kind: "failed", reason: "failed" });
    await waitFor(owner.client, (state) => state.connection.tunnel?.looking === false);
    expect(owner.client.state.connection.tunnel).toMatchObject({ available: false, on: false });
    expect(changes(stand)).toEqual([]);
  }, 30_000);

  it("#5138: an address Tailscale added after the add's two minutes shows as on once the screen opened", async () => {
    const { stand, clock, engine, owner, host, engineId, looks } = await lookingEngine();
    const page = () => true;
    // Turn on, whose add Tailscale doesn't finish in its time: no code, and it shows off.
    stand.change((state) => {
      state.hang = ["serve"];
    });
    const turning = host.tailscaleCode(engineId, page);
    await vi.waitFor(() => expect(changes(stand)).toHaveLength(1), { timeout: 10_000 });
    clock.advance(TUNNEL_COMMAND_MS);
    expect(await turning).toEqual({ kind: "failed", reason: "failed" });
    await waitFor(owner.client, (state) => state.connection.tunnel?.working === false);
    expect(owner.client.state.connection.tunnel).toMatchObject({ on: false });
    // Tailscale finishes the add after its two minutes, and nothing looks for it by itself.
    clock.advance(TUNNEL_ADD_WAIT_MS);
    const target = `http://127.0.0.1:${engine.port}`;
    stand.change((state) => {
      state.hang = [];
      state.served = {
        TCP: { 443: { HTTPS: true } },
        Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: target } } } },
      };
    });
    const before = looks();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(looks()).toBe(before);
    expect(owner.client.state.connection.tunnel).toMatchObject({ on: false });
    // The screen opens: the engine looks, and the address shows as on, as the engine's own.
    expect(await host.tailscaleLook(engineId, page)).toEqual({ kind: "looked" });
    const shown = await waitFor(
      owner.client,
      (state) =>
        state.connection.tunnel?.on === true &&
        state.connection.tunnel.looking === false &&
        state.connection.tunnel,
    );
    expect(shown).toEqual({
      looking: false,
      working: false,
      available: true,
      on: true,
      ours: true,
    });
    // Opening it added and removed nothing: the one add is Turn on's.
    expect(changes(stand)).toEqual([["serve", "--bg", "--https=443", target]]);
  }, 30_000);

  it("#5138: a person who can't manage the engine still gets only whether Tailscale is on and available", async () => {
    // A team's Member, who can't manage the engine.
    const { stand, clock, engine, address, owner, host, engineId } = await lookingEngine(true);
    const page = () => true;
    const invited = (await owner.client.call("person.invite", { name: "Sam", role: "member" })) as {
      code: string;
    };
    const member = await peer(address, { pair: { code: invited.code, name: "Sam's phone" } });
    await connected(member.client);
    expect(member.client.state.connection.scopes).not.toContain("manage");
    await waitFor(member.client, (state) => state.connection.tunnel);
    // Their app can't make the engine look, and asks nothing of it.
    const calls: string[] = [];
    const theirs = phoneWifiHost({
      get state() {
        return member.client.state;
      },
      call(kind, payload) {
        calls.push(kind);
        return member.client.call(kind, payload);
      },
      onDevicePaired: () => () => {},
    });
    onTestFinished(() => theirs.stop());
    expect(await theirs.tailscaleLook(engineId, page)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls).toEqual([]);
    // The address shows up, and the owner's screen opens: the member sees it on, and nothing more.
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    stand.change((state) => {
      state.served = {
        TCP: { 443: { HTTPS: true } },
        Web: {
          [`${NAME}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${engine.port}` } } },
        },
      };
    });
    expect(await host.tailscaleLook(engineId, page)).toEqual({ kind: "looked" });
    const seen = await waitFor(
      member.client,
      (state) => state.connection.tunnel?.on === true && state.connection.tunnel,
    );
    expect(seen).toEqual({ on: true, available: true });
    expect(JSON.stringify(member.client.state)).not.toContain(NAME);
  }, 30_000);
});

describe("#5423: With Tailscale, from the desktop host to Clawtrate on another Mac", () => {
  it("#5423: a code made with Tailscale on, pasted into Clawtrate on another Mac, connects it, and it is back after both start again", async () => {
    const { stand, starter } = tailscaleHere();
    const serve = await serveStandIn(stand);
    const home = join(tempDir("tailscale-mac-"), "home");
    const start = (port?: number) =>
      startEngine({
        home,
        ownerSecret: SECRET,
        agents: scriptedAgents(),
        env: {},
        tunnel: starter,
        ...(port === undefined ? {} : { port }),
      });
    let engine = await start();
    onTestFinished(() => engine.close());
    const owner = await peer(`ws://127.0.0.1:${engine.port}/ws`);
    await connected(owner.client);
    const botId = await bot(owner, "Ada");
    const { made } = await owner.client.command("task.create", { botId, title: "Beds" });
    const taskId = made[0]!;
    await owner.client.command("message.send", { taskId, text: "Hi" });
    await replied(owner.client, botId, taskId);
    const host = phoneWifiHost(owner.client as unknown as OwnerEngine);
    onTestFinished(() => host.stop());
    const code = await host.tailscaleCode(owner.client.state.connection.gatewayId!, () => true);
    const { link } = code as { link: string };
    // The engine's key goes along, and no pin: the address's own certificate is checked as ever.
    const { key, pin } = parseEngineLink(link)!;
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(pin).toBeUndefined();

    // The app on another Mac: its own host and opener, whose sockets end at the stand-in.
    let kept: KeptComputer | null = null;
    const dialledAt: string[] = [];
    const laptop = async () => {
      const app = await withOtherComputer({
        local: await startHostRuntime({
          kind: "desktop",
          displayName: "Clawtrate Desktop",
          version: "0.2.0",
          engine: {
            home: join(tempDir("tailscale-laptop-"), "home"),
            agents: scriptedAgents(),
            env: {},
          },
        }),
        store: {
          load: async () => structuredClone(kept),
          save: async (next) => ((kept = structuredClone(next)), true),
        },
        open: dialSameComputer({
          home: join(tempDir("tailscale-none-"), "home"),
          open: (url) => {
            dialledAt.push(url);
            return new WebSocket(url, { createConnection: serve.dial }) as unknown as EngineSocket;
          },
        }),
        deviceName: "Laptop",
      });
      let stopped: Promise<void> | undefined;
      const stop = () => (stopped ??= app.stop());
      onTestFinished(stop);
      return { app, stop };
    };
    const itsBots = (app: Awaited<ReturnType<typeof laptop>>["app"]) =>
      vi.waitFor(
        () => {
          const { connection, bots } = app.client.state;
          expect(connection).toMatchObject({
            status: "connected",
            otherComputer: { current: true },
          });
          expect(bots.map(({ name }) => name)).toEqual(["Ada"]);
        },
        { timeout: 20_000 },
      );
    const first = await laptop();
    expect(await first.app.connect(givenSetupLink(link)!)).toEqual({ kind: "connected" });
    await itsBots(first.app);
    await vi.waitFor(() => expect(kept).toMatchObject({ host: NAME, key }));
    expect(kept).not.toHaveProperty("lan");

    // Both start again: the kept session is let in at the same address, once its engine showed its key.
    await first.stop();
    const { port } = engine;
    await engine.close();
    engine = await start(port);
    dialledAt.length = 0;
    const back = await laptop();
    await itsBots(back.app);
    expect(new Set(dialledAt)).toEqual(new Set([`wss://${NAME}/key`]));
  }, 60_000);
});

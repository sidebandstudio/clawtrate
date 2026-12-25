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
import { startEngine, tailscaleStarter, type TunnelStarter } from "@clawtrate/engine";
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

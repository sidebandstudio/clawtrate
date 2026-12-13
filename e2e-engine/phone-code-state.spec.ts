// What the page of the desktop app keeps of a phone's setup code, and what a later pairing or a
// replaced page does to a code sheet, on an engine of this file's own, run in this process. The
// host is set up as in phone-devices.spec.ts: the desktop's phone commands
// (`answerPhoneWifiCommand` over `phoneWifiHost`) for a page while it is still open, and the web
// host serving the built renderer. The page's bridge socket goes through a route here, which reads
// every frame and can end the socket, as a dropped connection does.
//
// The page's client state, as read here: the bridge's store (`getState()` of the `BridgeProvider`'s
// bridge, as the views read it), every hello and state frame the host sent the page, the page's
// local and session storage, cookies, `history.state` and address, the page's markup, and the
// props and hook state of every mounted component. The host's own engine client store is read
// too. Each is compared with the code, its link and the phone's token as booleans only: nothing
// secret is printed, and no trace is kept, since a trace's snapshots would carry the code's QR.

import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type WebSocketRoute,
} from "@playwright/test";
import type { BridgeSession } from "../packages/core/src/index.ts";
import {
  createEngineClient,
  engineLink,
  parseEngineLink,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine, type Engine } from "../packages/engine/src/index.ts";
import { sealedComputerStore, withOtherComputer } from "../apps/desktop/src/host/other-computer.ts";
import {
  phoneWifiHost,
  type OwnerEngine,
  type PhoneWifiHost,
} from "../apps/desktop/src/host/phone-wifi.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import {
  answerPhoneWifiCommand,
  isPhoneWifiCommand,
} from "../apps/desktop/src/main/phone-wifi-commands.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { lookingAgents } from "./machine-box.ts";

/** Made up: the secure address the person types, which only names the code's host. */
const ADDRESS = "server.example.com";
const SECRET = "owner-secret-e2e-phone-code-state-made-up-5c1d";

// The engine's own `ws`, which can say the `Host` a phone reaching the address would send.
const { WebSocket: HostedSocket } = createRequire(
  join(import.meta.dirname, "../packages/engine/package.json"),
)("ws") as {
  WebSocket: new (url: string, options: { headers: Record<string, string> }) => EngineSocket;
};

type Device = { id: string; name: string; connected: boolean };
type Phone = { client: EngineClient; id: () => string | null; token: () => string | null };
type Deferred = { promise: Promise<void>; release: () => void };

let dir: string;
let engine: Engine;
let owner: EngineClient;
let local: EngineHostRuntime;
let computers: Awaited<ReturnType<typeof withOtherComputer>>;
let url: string;
let context: BrowserContext;
let page: Page;
const stops: (() => Promise<unknown>)[] = [];
const phones: EngineClient[] = [];
/** The calls the phone commands made of this computer's engine, by kind. */
const calls: string[] = [];
/** Every code the engine made for the host, as the engine's reply carried it, in order. */
const codes: { code: string; codeId: string }[] = [];
/** While set, the engine's next reply with a code waits for it before it reaches the host. */
let hold: Deferred | null = null;
/** The host's code replies still held. */
let held = 0;
/** Each code command's answer to a page's session, and whether that page was still open then. */
const answers: { kind: string; open: boolean }[] = [];
/** Every frame the host sent the page, by the page's socket, and the commands the page sent. */
const frames: { socket: number; type: string; text: string }[] = [];
const sent: string[] = [];
/** The page's bridge sockets, newest last. */
const sockets: WebSocketRoute[] = [];

const deferred = (): Deferred => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
};

/** Whether `text` carries any of `secrets`, in any case: the engine's code is base32. */
const carries = (text: string, secrets: string[]) =>
  secrets.some((secret) => text.toUpperCase().includes(secret.toUpperCase()));

const devicesOn = async () => (await owner.read("devices.list", {})) as Device[];
const listed = async (id: string | null) =>
  (await devicesOn()).find((device) => device.id === id) ?? null;

/** A phone named `name` redeeming the code in `link` at the address it names, as the iPhone does. */
async function joinWith(link: string, name: string): Promise<Phone> {
  const read = parseEngineLink(link)!;
  let paired: { id: string; token: string } | null = null;
  const client = createEngineClient({
    pair: { code: read.code, name },
    onPaired: (device) => (paired = device),
    open: (address) => new HostedSocket(address, { headers: { host: read.host } }),
    reconnect: false,
  });
  phones.push(client);
  await client.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => client.state.connection.status).toBe("connected");
  return { client, id: () => paired?.id ?? null, token: () => paired?.token ?? null };
}

/** Settings › Machines, on this computer's page. */
async function thisMacPage() {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await settings.locator('[data-machine="here"] .mh-open').click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** Connect a phone › Make a code, unfolded at the typed secure address: its fields, filled. */
async function addressFields() {
  await page.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
  const sheet = page.getByTestId("this-mac-phone-sheet");
  await sheet.getByRole("button", { name: "Have a secure address?" }).click();
  const fields = sheet.getByTestId("phone-address");
  await fields.getByRole("textbox").fill(`https://${ADDRESS}`);
  return { sheet, fields };
}

/** The sheet on a code made for the typed address, and that code. */
async function makeCode() {
  const made = codes.length;
  const { sheet, fields } = await addressFields();
  await fields.getByRole("button", { name: "Make a code" }).click();
  await expect(sheet.locator('[data-screen="code"]')).toBeVisible();
  expect(codes.length).toBe(made + 1);
  const { code, codeId } = codes.at(-1)!;
  return { sheet, link: engineLink(ADDRESS, code), code, codeId };
}

/** What of the code sheet's view a stale code would show: its QR, Copy and Remove. */
const staleControls = (sheet: Locator) => ({
  qr: sheet.getByRole("img", { name: "QR code of the setup code" }),
  copy: sheet.getByRole("button", { name: "Copy code" }),
  remove: page.getByRole("button", { name: "Remove" }),
});

/**
 * Whether each part of the page's client state carries any of `secrets`, as booleans. `components`
 * reads the props and hook state of every mounted component, the open sheet's own among them.
 */
async function clientState(secrets: string[]) {
  const inPage = await page.evaluate((secrets) => {
    const carries = (text: string) =>
      secrets.some((secret) => text.toUpperCase().includes(secret.toUpperCase()));
    type Fiber = {
      child: Fiber | null;
      sibling: Fiber | null;
      memoizedProps: unknown;
      memoizedState: unknown;
    };
    const root = document.getElementById("root") as unknown as Record<string, unknown>;
    const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"))!;
    const fibers: Fiber[] = [];
    const walk = [(root[key] as { stateNode: { current: Fiber } }).stateNode.current];
    while (walk.length > 0) {
      const fiber = walk.pop()!;
      fibers.push(fiber);
      if (fiber.sibling) walk.push(fiber.sibling);
      if (fiber.child) walk.push(fiber.child);
    }
    const bridge = fibers
      .map(
        (fiber) =>
          (fiber.memoizedProps as { bridge?: { getState?: () => unknown } } | null)?.bridge,
      )
      .find((each) => typeof each?.getState === "function");
    if (!bridge) throw new Error("the page's bridge was not found");
    // Values reachable from a component's props and state, other than the tree and the document.
    const seen = new WeakSet<object>();
    const skip = new Set(["_owner", "_debugOwner", "return", "child", "sibling", "alternate"]);
    const holds = (value: unknown): boolean => {
      if (typeof value === "string") return carries(value);
      if (value === null || typeof value !== "object" || seen.has(value)) return false;
      if (value instanceof Node || value === window) return false;
      seen.add(value);
      return Object.keys(value).some(
        (name) =>
          !skip.has(name) &&
          !name.startsWith("__react") &&
          holds((value as Record<string, unknown>)[name]),
      );
    };
    const storage = (store: Storage) =>
      Array.from({ length: store.length }, (_, index) => {
        const name = store.key(index)!;
        return `${name}=${store.getItem(name)}`;
      }).join("\n");
    return {
      store: carries(JSON.stringify(bridge.getState!())),
      storage: carries(
        [
          storage(localStorage),
          storage(sessionStorage),
          document.cookie,
          JSON.stringify(history.state),
        ].join("\n"),
      ),
      address: carries(location.href),
      markup: carries(document.documentElement.outerHTML),
      components: fibers.some((fiber) => holds(fiber.memoizedProps) || holds(fiber.memoizedState)),
    };
  }, secrets);
  return {
    ...inPage,
    hostFrames: frames.some((frame) => frame.type !== "result" && carries(frame.text, secrets)),
    hostStore: carries(JSON.stringify(local.client.state), secrets),
  };
}

/** How many of the host's command answers to the page carried any of `secrets`. */
const answersCarrying = (secrets: string[]) =>
  frames.filter((frame) => frame.type === "result" && carries(frame.text, secrets)).length;

/** The code the page's store says a phone last joined with is `codeId`. */
const pageJoinedWith = (codeId: string) =>
  page.evaluate((codeId) => {
    const root = document.getElementById("root") as unknown as Record<string, unknown>;
    const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"))!;
    type Fiber = { child: Fiber | null; sibling: Fiber | null; memoizedProps: unknown };
    const walk = [(root[key] as { stateNode: { current: Fiber } }).stateNode.current];
    while (walk.length > 0) {
      const fiber = walk.pop()!;
      const bridge = (fiber.memoizedProps as { bridge?: { getState?: () => unknown } } | null)
        ?.bridge;
      if (typeof bridge?.getState === "function") {
        const { connection } = bridge.getState() as { connection: { joined?: { codeId: string } } };
        return connection.joined?.codeId === codeId;
      }
      if (fiber.sibling) walk.push(fiber.sibling);
      if (fiber.child) walk.push(fiber.child);
    }
    return false;
  }, codeId);

/** The page, fresh on the host, with a bridge socket of its own. */
async function freshPage() {
  const before = sockets.length;
  await page.goto(url);
  await expect.poll(() => sockets.length).toBeGreaterThan(before);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  // The engine has no bots, so the first run's welcome opens; it would come over Settings.
  const welcome = page.getByRole("dialog", { name: "Welcome to Clawtrate" });
  await welcome.getByRole("button", { name: "Skip for now" }).click();
  await expect(welcome).toHaveCount(0);
  return thisMacPage();
}

// A trace's snapshots would carry the code's QR, which is the code.
test.use({ trace: "off", screenshot: "off", video: "off" });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  dir = mkdtempSync(join(tmpdir(), "phone-code-state-"));
  stops.push(async () => rmSync(dir, { recursive: true, force: true }));
  // This computer's engine, with a local network that is never turned on: no listener, no
  // certificate and nothing published.
  engine = await startEngine({
    home: join(dir, "engine"),
    ownerSecret: SECRET,
    agents: lookingAgents(),
    env: {},
    lan: {
      openssl: () => undefined,
      bonjour: {
        publish: () => Promise.reject(new Error("nothing is published here")),
        close: async () => {},
      },
      addresses: () => [],
      bindHost: "127.0.0.1",
      firstPort: 0,
    },
  });
  stops.unshift(() => engine.close());
  owner = createEngineClient({
    credential: SECRET,
    open: (address) => new WebSocket(address) as unknown as EngineSocket,
  });
  stops.unshift(async () => owner.stop());
  await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => owner.state.connection.status).toBe("connected");

  local = (await startHostRuntime({
    kind: "web",
    displayName: "Clawtrate Web",
    version: "0.2.0",
    engine: {
      port: engine.port,
      ownerSecret: SECRET,
      engineId: engine.engineId,
      dropped: () => {},
    },
  })) as EngineHostRuntime;
  stops.unshift(() => local.stop());
  computers = await withOtherComputer({
    local,
    store: sealedComputerStore(join(dir, "other"), null),
    open: (address) => new WebSocket(address) as unknown as EngineSocket,
    deviceName: "Clawtrate e2e",
  });
  stops.unshift(() => computers.stop());
  // The phone commands on this computer's engine, as the desktop's main process holds them. Each
  // code the engine makes is kept here, and its reply can be held between the engine and the host.
  const ownClient = local.client as unknown as OwnerEngine;
  const phone: PhoneWifiHost = phoneWifiHost({
    async call(kind, payload) {
      calls.push(kind);
      const gate = kind === "device.code.create" ? hold : null;
      const answer = await ownClient.call(kind, payload);
      if (kind === "device.code.create") {
        const { code, codeId } = answer as { code: string; codeId: string };
        codes.push({ code, codeId });
      }
      if (gate) {
        held += 1;
        await gate.promise;
        held -= 1;
      }
      return answer;
    },
    onDevicePaired: (listener) => ownClient.onDevicePaired(listener),
  });
  stops.unshift(async () => phone.stop());
  const runtime: EngineHostRuntime = {
    ...computers,
    info: { ...computers.info, kind: "desktop" as const },
    session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
      const session = computers.session(policy);
      // The page that asked is still open until its session goes.
      let open = true;
      return {
        ...session,
        apply: (asked) => {
          if (!isPhoneWifiCommand(asked)) return session.apply(asked);
          const answer = answerPhoneWifiCommand(asked, phone, () => open);
          if (asked.type === "phoneAddressCode")
            void answer.then((made) => answers.push({ kind: made.kind, open }));
          return answer;
        },
        openTasks: () => session.openTasks(),
        computerViewer: () => session.computerViewer(),
        dispose: () => {
          open = false;
          session.dispose();
        },
      };
    },
  };
  const token = createAccessToken();
  const host = startWebHost({
    runtime,
    staticDir: process.env.CLAWTRATE_E2E_STATIC!,
    host: "127.0.0.1",
    port: 0,
    accessToken: token,
  });
  stops.unshift(() => host.close());
  await new Promise((listening) => host.server.once("listening", listening));
  const { port } = host.server.address() as AddressInfo;
  url = `http://127.0.0.1:${port}/?token=${token}`;
  context = await browser.newContext();
  stops.unshift(() => context.close());
  page = await context.newPage();
  // Each bridge socket of the page, through here: every frame either way passes as it is.
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const socket = sockets.push(ws) - 1;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const asked = JSON.parse(String(message)) as { command?: { type?: string } };
      sent.push(asked.command?.type ?? "");
      server.send(message);
    });
    server.onMessage((message) => {
      const text = String(message);
      frames.push({ socket, type: (JSON.parse(text) as { type: string }).type, text });
      ws.send(message);
    });
  });
});

test.afterAll(async () => {
  hold?.release();
  for (const client of phones) client.stop();
  for (const stop of stops) await stop().catch(() => {});
});

test("F-506: a code made in Settings › Machines is in none of the page's client state while it is shown, after a phone joins with it, or after that phone is removed", async () => {
  test.setTimeout(120_000);
  await freshPage();
  const { sheet, link, code, codeId } = await makeCode();
  const secrets = [link, code];

  // While it is shown: only the open sheet holds it (which shows the reader finds it there), and
  // only the one answer to the page's own request carried it.
  expect(await clientState(secrets)).toEqual({
    store: false,
    storage: false,
    address: false,
    markup: false,
    components: true,
    hostFrames: false,
    hostStore: false,
  });
  expect(answersCarrying(secrets)).toBe(1);

  // Used: the phone that joined is named, and neither the code nor the phone's token is kept.
  const kitchen = await joinWith(link, "Kitchen iPhone");
  const joined = sheet.locator('[data-screen="joined"]');
  await expect(joined.getByText("Kitchen iPhone is connected")).toBeVisible();
  const used = [...secrets, kitchen.token()!];
  // The readers find what is there: the engine's notice names the code's id, which isn't secret.
  expect(await clientState([codeId])).toMatchObject({ store: true, hostFrames: true });
  expect(kitchen.token()!.length).toBeGreaterThan(15);
  const { components: _sheetOwn, ...rest } = await clientState(used);
  expect(rest).toEqual({
    store: false,
    storage: false,
    address: false,
    markup: false,
    hostFrames: false,
    hostStore: false,
  });

  // Removed: the sheet goes, and nothing anywhere on the page holds the code or the token.
  await joined.getByRole("button", { name: "Remove" }).click();
  await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
  await expect(sheet).toHaveCount(0);
  expect(await listed(kitchen.id())).toBeNull();
  expect(await clientState(used)).toEqual({
    store: false,
    storage: false,
    address: false,
    markup: false,
    components: false,
    hostFrames: false,
    hostStore: false,
  });
  expect(answersCarrying(secrets)).toBe(1);
  await page.keyboard.press("Escape");
});

test("F-506: a code request in flight when the page's connection is replaced: its late answer brings back no sheet, code, QR, Copy or Remove, and a code made on the new connection works", async () => {
  test.setTimeout(120_000);
  await freshPage();
  const { sheet, fields } = await addressFields();
  const button = fields.getByRole("button", { name: /Make a code|Making a code…/ });

  // The engine makes the code; its reply is held before it reaches the host.
  hold = deferred();
  const made = codes.length;
  const asked = sent.filter((type) => type === "phoneAddressCode").length;
  await button.click();
  await expect.poll(() => held).toBe(1);
  expect(codes.length).toBe(made + 1);
  const stale = codes.at(-1)!;
  const secrets = [stale.code, engineLink(ADDRESS, stale.code)];

  // While it is in flight, the sheet's Make a code says so and is disabled: a press (forced, as
  // Playwright holds back from a disabled button) and Enter ask for nothing more.
  await expect(button).toHaveText("Making a code…");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await button.click({ force: true });
  await fields.getByRole("textbox").press("Enter");
  await page.waitForTimeout(500);
  expect(sent.filter((type) => type === "phoneAddressCode").length).toBe(asked + 1);
  expect(codes.length).toBe(made + 1);

  // The connection drops and the same page makes a new one. Connect a phone is offered only while
  // the page is connected, so the drop closes the sheet, and it doesn't come back by itself.
  const before = sockets.length;
  const answered = answers.length;
  await sockets.at(-1)!.close();
  await expect.poll(() => sockets.length).toBe(before + 1);
  await expect
    .poll(() => frames.some((frame) => frame.socket === before && frame.type === "hello"))
    .toBe(true);
  const row = page.getByTestId("this-mac-phone");
  await expect(row).toBeVisible();
  await expect(sheet).toHaveCount(0);

  // The held reply goes on, after its connection's session has gone.
  hold.release();
  hold = null;
  await expect.poll(() => answers.length).toBe(answered + 1);
  expect(answers.at(-1)!.open).toBe(false);
  await page.waitForTimeout(500);
  await expect(sheet).toHaveCount(0);
  const { qr, copy, remove } = staleControls(page.locator("body"));
  await expect(qr).toHaveCount(0);
  await expect(copy).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  expect(answersCarrying(secrets)).toBe(0);
  expect(await clientState(secrets)).toEqual({
    store: false,
    storage: false,
    address: false,
    markup: false,
    components: false,
    hostFrames: false,
    hostStore: false,
  });

  // A new code, made on the new connection, is the one its sheet shows.
  const fresh = await makeCode();
  expect(codes.length).toBe(made + 2);
  expect(fresh.code === stale.code).toBe(false);
  expect(await clientState(secrets)).toMatchObject({ components: false, store: false });
  expect((await clientState([fresh.code])).components).toBe(true);

  // A phone with the late code is not this sheet's: the sheet stays on its own code.
  const porch = await joinWith(engineLink(ADDRESS, stale.code), "Porch iPad");
  await expect.poll(() => pageJoinedWith(stale.codeId)).toBe(true);
  await expect(sheet.locator('[data-screen="code"]')).toBeVisible();
  await expect(page.getByText("Porch iPad is connected")).toHaveCount(0);
  await expect(remove).toHaveCount(0);

  // The phone with the fresh code is named, and Remove takes exactly it.
  const den = await joinWith(fresh.link, "Den iPhone");
  const joined = sheet.locator('[data-screen="joined"]');
  await expect(joined.getByText("Den iPhone is connected")).toBeVisible();
  await joined.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Remove Den iPhone?" })).toBeVisible();
  await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
  await expect(sheet).toHaveCount(0);
  expect(await listed(den.id())).toBeNull();
  expect((await listed(porch.id()))?.connected).toBe(true);
  await page.keyboard.press("Escape");
});

test("F-506: a code request in flight when the page is reloaded: the new page shows no code, QR, Copy or Remove, and a new code made there works", async () => {
  test.setTimeout(120_000);
  await freshPage();
  const { fields } = await addressFields();
  hold = deferred();
  const made = codes.length;
  await fields.getByRole("button", { name: "Make a code" }).click();
  await expect.poll(() => held).toBe(1);
  const stale = codes.at(-1)!;
  const secrets = [stale.code, engineLink(ADDRESS, stale.code)];

  // The page is replaced by a new one; then the held reply goes on, after the old page's session.
  const answered = answers.length;
  const settings = await freshPage();
  hold.release();
  hold = null;
  await expect.poll(() => answers.length).toBe(answered + 1);
  expect(answers.at(-1)!.open).toBe(false);

  const sheet = page.getByTestId("this-mac-phone-sheet");
  await expect(settings.getByTestId("this-mac-phone")).toBeVisible();
  await expect(sheet).toHaveCount(0);
  const { qr, copy, remove } = staleControls(page.locator("body"));
  await expect(qr).toHaveCount(0);
  await expect(copy).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  expect(answersCarrying(secrets)).toBe(0);
  expect(await clientState(secrets)).toEqual({
    store: false,
    storage: false,
    address: false,
    markup: false,
    components: false,
    hostFrames: false,
    hostStore: false,
  });

  // A phone with the late code changes nothing on the new page.
  const hall = await joinWith(engineLink(ADDRESS, stale.code), "Hall iPad");
  await expect.poll(() => pageJoinedWith(stale.codeId)).toBe(true);
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText("Hall iPad is connected")).toHaveCount(0);

  // A code made on the new page works, and is the only one its sheet shows.
  const fresh = await makeCode();
  expect(codes.length).toBe(made + 2);
  expect(fresh.code === stale.code).toBe(false);
  expect(await clientState(secrets)).toMatchObject({ components: false, store: false });
  const study = await joinWith(fresh.link, "Study iPad");
  await expect(fresh.sheet.getByText("Study iPad is connected")).toBeVisible();
  expect((await listed(study.id()))?.name).toBe("Study iPad");
  expect((await listed(hall.id()))?.connected).toBe(true);
  await page.keyboard.press("Escape");
});

test("F-506: a later pairing by another code, while the first phone's joined sheet is open, brings back neither the spent code's QR nor Copy, and Remove there still removes the first phone", async () => {
  test.setTimeout(120_000);
  await freshPage();
  const first = await makeCode();
  const sheet = first.sheet;
  const a = await joinWith(first.link, "Attic iPhone");
  const joined = sheet.locator('[data-screen="joined"]');
  await expect(joined.getByText("Attic iPhone is connected")).toBeVisible();

  // Another phone joins by a code made outside the sheet, and the engine says so to the page.
  const other = (await owner.call("device.code.create", { host: ADDRESS })) as {
    code: string;
    codeId: string;
  };
  const b = await joinWith(engineLink(ADDRESS, other.code), "Basement iPad");
  await expect.poll(() => local.client.state.connection.joined?.codeId === other.codeId).toBe(true);
  await expect.poll(() => pageJoinedWith(other.codeId)).toBe(true);

  // PRODUCT FAILURE (reported apart from this PR): the sheet reads "joined" only from the engine's
  // latest notice (packages/ui/src/ThisMacPhone.tsx:120, applied at :321), and the code screen is
  // what it draws for any other (packages/ui/src/PhoneCodeSheet.tsx:185). The later notice is for
  // another code, so the sheet falls back to the spent code's QR and Copy, and its Remove is gone.
  // These lines state the right behaviour and fail until that is fixed.
  const { qr, copy } = staleControls(sheet);
  await expect.soft(sheet.locator('[data-screen="code"]')).toHaveCount(0);
  await expect.soft(qr).toHaveCount(0);
  await expect.soft(copy).toHaveCount(0);
  await expect(joined.getByText("Attic iPhone is connected")).toBeVisible();

  // Remove on that sheet names and removes the first phone; the later one stays.
  const revokes = calls.filter((kind) => kind === "device.revoke").length;
  await joined.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Remove Attic iPhone?" })).toBeVisible();
  await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
  await expect(sheet).toHaveCount(0);
  expect(calls.filter((kind) => kind === "device.revoke").length).toBe(revokes + 1);
  expect(await listed(a.id())).toBeNull();
  expect((await listed(b.id()))?.connected).toBe(true);
  expect(b.client.state.connection.status).toBe("connected");
});

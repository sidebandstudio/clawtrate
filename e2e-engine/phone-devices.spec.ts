// Joining a phone to this computer's engine and removing it, from Settings › Machines in the desktop
// app. The host is the desktop app's on an engine of this file's own, run in this process: the
// engine has a local network it never turns on, so Connect a phone is offered without listening
// anywhere, and its code is made for a secure address the person types, which nothing here dials.
// The phone commands are answered as the desktop's main process answers them
// (`answerPhoneWifiCommand` over `phoneWifiHost`), for a page while it is still open; the web host
// serves the built renderer. Each phone is an engine client in this process that redeems a real
// code by the address it names, as the iPhone does; the engine's own list and a phone's old token
// say whether a device is still there.
//
// No code is printed or written anywhere: the links the host hands the page are kept in memory and
// compared only as booleans.

import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { BridgeSession } from "../packages/core/src/index.ts";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  engineLink,
  PAIR_CODE_REFUSED,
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
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

/** Made up: the secure address the person types, which only names the code's host. */
const ADDRESS = "server.example.com";
const SECRET = "owner-secret-e2e-phone-devices-made-up-3a7e";
const OTHER_SECRET = "owner-secret-e2e-phone-devices-other-made-up-61b9";

// The engine's own `ws`, which can say the `Host` a phone reaching the address would send.
const { WebSocket: HostedSocket } = createRequire(
  join(import.meta.dirname, "../packages/engine/package.json"),
)("ws") as {
  WebSocket: new (url: string, options: { headers: Record<string, string> }) => EngineSocket;
};

type Device = { id: string; name: string; connected: boolean };
type Phone = { client: EngineClient; id: () => string | null; token: () => string | null };

let dir: string;
let engine: Engine;
let other: Engine;
let owner: EngineClient;
let otherOwner: EngineClient;
let local: EngineHostRuntime;
let computers: Awaited<ReturnType<typeof withOtherComputer>>;
/** The host the web host serves: the desktop's, with its phone commands. */
let runtime: EngineHostRuntime;
let url: string;
let context: BrowserContext;
let page: Page;
const stops: (() => Promise<unknown>)[] = [];
const phones: EngineClient[] = [];
/** The links the host handed a page for its codes, in order. */
const links: string[] = [];
/** The calls the phone commands made of this computer's engine, by kind. */
const calls: string[] = [];
/** The phones the first check joined. */
let firstPhones: { spare: Phone; workshop: Phone; kitchen: Phone };

const ownerOf = async (port: number, credential: string) => {
  const client = createEngineClient({
    credential,
    open: (address) => new WebSocket(address) as unknown as EngineSocket,
  });
  stops.unshift(async () => client.stop());
  await client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await expect.poll(() => client.state.connection.status).toBe("connected");
  return client;
};

/** The engine's devices, as its owner reads them. */
const devicesOn = async (client: EngineClient) =>
  (await client.read("devices.list", {})) as Device[];
const listed = async (client: EngineClient, id: string | null) =>
  (await devicesOn(client)).find((device) => device.id === id) ?? null;

/**
 * A phone named `name` redeeming the code in `link` at the address the link names, as the iPhone
 * does: its socket comes to `port` and says that address as its `Host`.
 */
async function joinWith(link: string, name: string, port = engine.port): Promise<Phone> {
  const read = parseEngineLink(link)!;
  let paired: { id: string; token: string } | null = null;
  const client = createEngineClient({
    pair: { code: read.code, name },
    onPaired: (device) => (paired = device),
    open: (address) => new HostedSocket(address, { headers: { host: read.host } }),
    reconnect: false,
  });
  phones.push(client);
  await client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  return { client, id: () => paired?.id ?? null, token: () => paired?.token ?? null };
}

/**
 * Says hello again with a phone's old token, at the address it was paired by: "connected", or the
 * code of the engine's refusal.
 */
async function helloAgain(phone: Phone) {
  const client = createEngineClient({
    device: { id: phone.id()!, token: phone.token()! },
    open: (address) => new HostedSocket(address, { headers: { host: ADDRESS } }),
    reconnect: false,
  });
  phones.push(client);
  await client.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => client.state.connection.status).not.toBe("connecting");
  const { status, error } = client.state.connection;
  client.stop();
  return status === "connected" ? status : error?.code;
}

/** Settings › Machines, on this computer's page. */
async function thisMacPage() {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await settings.locator('[data-machine="here"] .mh-open').click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** Connect a phone › Make a code, for the typed secure address: the sheet on its code. */
async function makeCode() {
  const made = links.length;
  await page.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
  const sheet = page.getByTestId("this-mac-phone-sheet");
  await sheet.getByRole("button", { name: "Have a secure address?" }).click();
  const fields = sheet.getByTestId("phone-address");
  await fields.getByRole("textbox").fill(`https://${ADDRESS}`);
  await fields.getByRole("button", { name: "Make a code" }).click();
  await expect(sheet.locator('[data-screen="code"]')).toBeVisible();
  await expect(sheet.getByTestId("phone-leads")).toContainText(
    `It leads to ${ADDRESS}, the address you gave.`,
  );
  expect(links.length).toBe(made + 1);
  return sheet;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  dir = mkdtempSync(join(tmpdir(), "phone-devices-"));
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
  // Another computer's engine, which this app may be switched to.
  other = await startEngine({
    home: join(dir, "other-engine"),
    ownerSecret: OTHER_SECRET,
    agents: lookingAgents(),
    env: {},
  });
  stops.unshift(() => other.close());
  owner = await ownerOf(engine.port, SECRET);
  otherOwner = await ownerOf(other.port, OTHER_SECRET);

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
  // The phone commands on this computer's engine, as the desktop's main process holds them.
  const ownClient = local.client as unknown as OwnerEngine;
  const held = phoneWifiHost({
    call: (kind, payload) => (calls.push(kind), ownClient.call(kind, payload)),
    onDevicePaired: (listener) => ownClient.onDevicePaired(listener),
  });
  stops.unshift(async () => held.stop());
  // The link of each code it makes for a typed address is kept, as the page is handed it.
  const phone: PhoneWifiHost = {
    ...held,
    async addressCode(address, caller) {
      const answer = await held.addressCode(address, caller);
      if (answer.kind === "made") links.push(answer.link);
      return answer;
    },
  };
  runtime = {
    ...computers,
    info: { ...computers.info, kind: "desktop" as const },
    session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
      const session = computers.session(policy);
      // The page that asked is still open until its session goes.
      let open = true;
      return {
        ...session,
        apply: (asked) =>
          isPhoneWifiCommand(asked)
            ? answerPhoneWifiCommand(asked, phone, () => open)
            : session.apply(asked),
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
  await page.goto(url);
  // This engine has no bots. Finish the first-run welcome before opening Settings.
  const welcome = page.getByRole("dialog", { name: "Welcome to Clawtrate" });
  await welcome.getByRole("button", { name: "Skip for now" }).click();
  await expect(welcome).toHaveCount(0);
});

test.afterAll(async () => {
  for (const client of phones) client.stop();
  for (const stop of stops) await stop().catch(() => {});
});

test("F-506: the code made in Settings › Machines reports the phone that joined with it, by its name; an older code's phone and one made elsewhere never show as its own", async () => {
  test.setTimeout(120_000);
  await thisMacPage();
  // Two codes from the app, the second made over the first, and one its owner made elsewhere.
  const sheet = await makeCode();
  await sheet.getByRole("button", { name: "Make a new code" }).click();
  await expect.poll(() => links.length).toBe(2);
  const [older, shown] = links as [string, string];
  expect(older === shown).toBe(false);
  await expect(sheet.locator('[data-screen="code"]')).toBeVisible();
  const elsewhere = (await owner.call("device.code.create", { host: ADDRESS })) as {
    code: string;
    codeId: string;
  };
  // Every "… is connected" the sheet ever shows, in order.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { joinedSeen: seen });
    new MutationObserver(() => {
      for (const panel of document.querySelectorAll(".phone-sheet-joined")) {
        const text = panel.textContent ?? "";
        if (seen.at(-1) !== text) seen.push(text);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const seen = () =>
    page.evaluate(() => (window as unknown as { joinedSeen: string[] }).joinedSeen);

  // A phone joins with the older code, another with the code made elsewhere: each is let in, and
  // the engine says so to the app, but neither is this code's.
  const spare = await joinWith(older, "Spare tablet");
  await expect.poll(() => spare.client.state.connection.status).toBe("connected");
  const workshop = await joinWith(engineLink(ADDRESS, elsewhere.code), "Workshop tablet");
  await expect.poll(() => workshop.client.state.connection.status).toBe("connected");
  await expect.poll(() => local.client.state.connection.joined?.codeId).toBe(elsewhere.codeId);
  expect((await listed(owner, spare.id()))?.name).toBe("Spare tablet");
  expect((await listed(owner, workshop.id()))?.name).toBe("Workshop tablet");
  await expect(sheet.locator('[data-screen="code"]')).toBeVisible();
  expect(await seen()).toEqual([]);

  // The phone that joins with the code on screen is named there, with Remove.
  const kitchen = await joinWith(shown, "Kitchen iPhone");
  await expect.poll(() => kitchen.client.state.connection.status).toBe("connected");
  const joined = sheet.locator('[data-screen="joined"]');
  await expect(joined.getByText("Kitchen iPhone is connected")).toBeVisible();
  await expect(joined.getByRole("button", { name: "Remove" })).toBeVisible();
  expect(local.client.state.connection.joined?.deviceId === kitchen.id()).toBe(true);
  expect(await seen()).toHaveLength(1);
  expect((await seen())[0]).toContain("Kitchen iPhone is connected");

  // The same code a second time: refused, and nobody new is listed.
  const again = await joinWith(shown, "Hall iPad");
  await expect.poll(() => again.client.state.connection.error?.code).toBe(PAIR_CODE_REFUSED);
  expect((await devicesOn(owner)).map((device) => device.name).sort()).toEqual([
    "Kitchen iPhone",
    "Spare tablet",
    "Workshop tablet",
  ]);
  firstPhones = { spare, workshop, kitchen };
});

test("F-506 F-157: Remove on the sheet ends only the phone that joined with its code, after it disconnected too: its session ends and its old token is refused", async () => {
  test.setTimeout(120_000);
  const { spare, workshop, kitchen } = firstPhones;
  const sheet = page.getByTestId("this-mac-phone-sheet");
  const joined = sheet.locator('[data-screen="joined"]');
  await expect(joined.getByText("Kitchen iPhone is connected")).toBeVisible();

  // The phone goes away: the engine lists it, not connected.
  kitchen.client.stop();
  await expect.poll(async () => (await listed(owner, kitchen.id()))?.connected).toBe(false);

  // Remove asks first, with Cancel ready; then exactly that device goes.
  const revokes = calls.filter((kind) => kind === "device.revoke").length;
  await joined.getByRole("button", { name: "Remove" }).click();
  const ask = page.getByTestId("phone-remove");
  await expect(ask.getByRole("heading", { name: "Remove Kitchen iPhone?" })).toBeVisible();
  await expect(ask).toContainText(
    "It stops working at once and needs a new setup code to connect again.",
  );
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await ask.getByRole("button", { name: "Remove" }).click();
  await expect(sheet).toHaveCount(0);
  expect(calls.filter((kind) => kind === "device.revoke").length).toBe(revokes + 1);
  expect(await listed(owner, kitchen.id())).toBeNull();
  // Its old token is refused as an ended session's, where a kept one still says hello.
  expect(await helloAgain(kitchen)).toBe(DEVICE_SESSION_ENDED);
  expect(await helloAgain(spare)).toBe("connected");
  // The others stay, still connected.
  expect((await listed(owner, spare.id()))?.connected).toBe(true);
  expect((await listed(owner, workshop.id()))?.connected).toBe(true);
  expect(spare.client.state.connection.status).toBe("connected");
  expect(workshop.client.state.connection.status).toBe("connected");

  // A phone that is still connected: removed from its sheet, its socket is ended at once.
  const next = await makeCode();
  const desk = await joinWith(links.at(-1)!, "Desk iPad");
  await expect.poll(() => desk.client.state.connection.status).toBe("connected");
  await expect(next.getByText("Desk iPad is connected")).toBeVisible();
  await next.getByRole("button", { name: "Remove" }).click();
  await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
  await expect(next).toHaveCount(0);
  await expect.poll(() => desk.client.state.connection.error?.code).toBe(DEVICE_SESSION_ENDED);
  expect(desk.client.state.connection.status).not.toBe("connected");
  expect(await listed(owner, desk.id())).toBeNull();
  expect(await helloAgain(desk)).toBe(DEVICE_SESSION_ENDED);
  expect((await devicesOn(owner)).map((device) => device.name).sort()).toEqual([
    "Spare tablet",
    "Workshop tablet",
  ]);
  await page.keyboard.press("Escape");
});

test("F-506: Remove reaches only a phone that joined with a code made here, only while its page is open, and never a device on the machine the app switched to", async () => {
  test.setTimeout(120_000);
  const { spare, workshop } = firstPhones;
  const revokes = () => calls.filter((kind) => kind === "device.revoke").length;

  // From a page of the app: a device that joined with a code made elsewhere is not removed.
  const before = revokes();
  expect(
    await command<{ kind: string }>(url, () => ({ type: "phoneRemove", deviceId: workshop.id() })),
  ).toEqual({ kind: "failed" });
  expect(revokes()).toBe(before);
  expect((await listed(owner, workshop.id()))?.connected).toBe(true);

  // A page that has closed asks nothing of the engine: no code, no removal.
  const gone = runtime.session(computers.policy);
  gone.dispose();
  const made = calls.length;
  expect(await gone.apply({ type: "phoneAddressCode", address: `https://${ADDRESS}` })).toEqual({
    kind: "failed",
  });
  expect(await gone.apply({ type: "phoneRemove", deviceId: spare.id()! })).toEqual({
    kind: "failed",
  });
  expect(calls.length).toBe(made);
  expect((await listed(owner, spare.id()))?.connected).toBe(true);

  // The app switches to another computer, which has a phone of its own, while this computer's
  // sheet names the phone that joined with its code.
  const porchCode = (await otherOwner.call("device.code.create", {})) as { code: string };
  const porch = await joinWith(
    engineLink(`127.0.0.1:${other.port}`, porchCode.code),
    "Porch iPad",
    other.port,
  );
  await expect.poll(() => porch.client.state.connection.status).toBe("connected");
  const settings = await thisMacPage();
  const sheet = await makeCode();
  const garden = await joinWith(links.at(-1)!, "Garden iPad");
  await expect(sheet.getByText("Garden iPad is connected")).toBeVisible();
  const { code } = (await otherOwner.call("device.code.create", {})) as { code: string };
  expect((await computers.connect(engineLink(`127.0.0.1:${other.port}`, code))).kind).toBe(
    "connected",
  );
  // Over there, the sheet and This Mac's Connect a phone are gone: nothing says the phone is
  // connected to the machine in use now.
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("this-mac-phone")).toHaveCount(0);
  await expect(page.getByText("Garden iPad is connected")).toHaveCount(0);
  expect(computers.paired()?.current).toBe(true);
  // A Remove for that machine's phone, from a page of the app, reaches nothing.
  const switched = revokes();
  expect(
    await command<{ kind: string }>(url, () => ({ type: "phoneRemove", deviceId: porch.id() })),
  ).toEqual({ kind: "failed" });
  expect(revokes()).toBe(switched);
  expect((await listed(otherOwner, porch.id()))?.connected).toBe(true);

  // Back on this computer: its phones are as they were, and no stale sheet comes back.
  await computers.use("this");
  await expect(settings.getByTestId("this-mac-phone")).toBeVisible();
  await expect(page.getByTestId("this-mac-phone-sheet")).toHaveCount(0);
  for (const each of [spare, workshop, garden])
    expect((await listed(owner, each.id()))?.connected).toBe(true);
});

// Not checked here, as the app has no way to do it: a paired device whose code sheet has closed,
// listed in Settings › Machines and removed there (F-157). The engine lists its devices
// (`devices.list`), but the app's Machines shows no list: a phone is removed only from the open sheet
// of the code it joined with, or with every other one by Turn off sharing.

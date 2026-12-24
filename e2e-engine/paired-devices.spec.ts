// Settings › Machines › the machine in use › Paired devices, in the desktop app on real engines:
// phones paired with this computer's codes, listed after their code sheet has closed and the app
// has started a fresh session, then renamed and removed there (F-157). The host is the desktop
// app's, run in this process: this computer's engine (a local network it never turns on, as in
// phone-devices.spec.ts), another computer's engine the app pairs with by a setup code, and the
// web host serving the built renderer. The paired-device commands are answered as the desktop's
// main process answers them (`answerPairedDeviceCommand` over `pairedDevicesHost`), for a page while
// it is still open; the web host itself refuses them. Each phone is an engine client in this
// process that redeems a real code, as the iPhone does; the engine's own list and a phone's old
// token say whether a device is still there.
//
// The engine clients the host uses are counted as they are called, so "nothing was sent" is the
// engine's calls, not the screen's words. A write can be held between the page and the host, as
// the IPC hop holds it, so a press made before a reconnect or a switch reaches the host after it.
//
// No code is printed or written anywhere: links are kept in memory only.

import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import type { BridgeSession } from "../packages/core/src/index.ts";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  engineLink,
  parseEngineLink,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine, type Engine } from "../packages/engine/src/index.ts";
import { freePort } from "../packages/engine/test/ports.ts";
import { sealedComputerStore, withOtherComputer } from "../apps/desktop/src/host/other-computer.ts";
import { pairedDevicesHost, type DevicesOn } from "../apps/desktop/src/host/paired-devices.ts";
import {
  phoneWifiHost,
  type OwnerEngine,
  type PhoneWifiHost,
} from "../apps/desktop/src/host/phone-wifi.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import {
  answerPairedDeviceCommand,
  isPairedDeviceCommand,
} from "../apps/desktop/src/main/paired-device-commands.ts";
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
const SECRET = "owner-secret-e2e-paired-devices-made-up-5c21";
const OTHER_SECRET = "owner-secret-e2e-paired-devices-other-made-up-9d04";
/** This computer as the page names it, given no name of it; the other by its engine's name. */
const HERE = "this computer";
const THERE = "lathe";
/** This app's own device on the other computer. */
const APP_DEVICE = "Paired-list e2e";
const COMPUTER = { os: "test", arch: "arm64" };

// The engine's own `ws`, which can say the `Host` a phone reaching the address would send.
const { WebSocket: HostedSocket } = createRequire(
  join(import.meta.dirname, "../packages/engine/package.json"),
)("ws") as {
  WebSocket: new (url: string, options: { headers: Record<string, string> }) => EngineSocket;
};

type Device = { id: string; name: string; connected: boolean; createdAt: number };
type Phone = { client: EngineClient; id: () => string | null; token: () => string | null };

let dir: string;
let engine: Engine;
let other: Engine;
let otherHome: string;
let owner: EngineClient;
let otherOwner: EngineClient;
let local: EngineHostRuntime;
let computers: Awaited<ReturnType<typeof withOtherComputer>>;
let url: string;
const stops: (() => Promise<unknown>)[] = [];
const phones: EngineClient[] = [];
/** The links the host handed a page for its codes, in order. */
const links: string[] = [];
/** What the paired-device host asked of an engine, by kind: reads and writes. */
const asked: string[] = [];
const writes = () => asked.filter((kind) => kind === "device.rename" || kind === "device.revoke");
/** The host's answer to each paired-device command a page sent, in order. */
const answers: { type: string; answer: unknown }[] = [];
const removals = () =>
  answers.filter(({ type }) => type === "pairedDeviceRemove").map(({ answer }) => answer);
/** The sessions of pages still open. */
let openSessions = 0;
/** The sockets the app opened to the other computer, latest last. */
const otherSockets: EngineSocket[] = [];
/** While set, a rename or remove waits here before the host is asked: the IPC hop, held. */
let gate: Promise<void> | null = null;
const heldAt: string[] = [];
/** This engine's clock, pinned while `pinned` is set: two devices paired in one instant. */
let pinned: number | null = null;

/** Holds every rename and remove from here on, until the returned release. */
function holdWrites() {
  let release!: () => void;
  gate = new Promise<void>((resolve) => (release = resolve));
  return () => {
    gate = null;
    release();
  };
}

/** Each engine client the host uses, counted as it is called. */
const counted = new WeakMap<EngineClient, EngineClient>();
function countedClient(client: EngineClient): EngineClient {
  let seen = counted.get(client);
  if (seen === undefined) {
    seen = new Proxy(client, {
      get(target, key) {
        if (key === "call" || key === "read")
          return (kind: string, payload: unknown) => {
            asked.push(kind);
            return (target[key] as (kind: string, payload: unknown) => Promise<unknown>)(
              kind,
              payload,
            );
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    counted.set(client, seen);
  }
  return seen;
}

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
  await expect.poll(() => client.state.connection.status).toBe("connected");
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

/** A fresh page of the app, in a context of its own: nothing of an earlier page is in it. */
async function freshPage(browser: Browser) {
  const fresh: BrowserContext = await browser.newContext();
  stops.unshift(() => fresh.close());
  const page = await fresh.newPage();
  await page.goto(url);
  return { context: fresh, page };
}

/** Settings › Machines › the machine of `kind`'s page, from wherever Settings is. */
async function machinePage(page: Page, kind: "here" | "code") {
  const settings = settingsPage(page);
  await expect(async () => {
    if (await settings.first().isVisible()) await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settings.first()).toBeVisible();
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await settings.locator(`[data-machine="${kind}"] .mh-open`).click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** Paired devices on the machine page in Settings: never the gateway page's group of that name. */
const pairedOn = (settings: Locator) =>
  settings.getByTestId("machine-page").getByTestId("paired-devices");
const row = (section: Locator, id: string | null) =>
  section.locator(`[data-testid="paired-device"][data-device-id="${id}"]`);

test("F-157: a phone paired here that went away, its code sheet closed and the app started afresh, is listed in Settings › Machines, renamed there while still away and removed by its new name only after Remove is confirmed; a press made before a reconnect or a switch sends nothing, and nor does a session without the manage grant", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), "paired-devices-"));
  stops.push(async () => rmSync(dir, { recursive: true, force: true }));
  try {
    // This computer's engine, with a local network that is never turned on, and a clock that can
    // be held still for a moment.
    engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret: SECRET,
      agents: lookingAgents(),
      env: {},
      clock: {
        now: () => pinned ?? Date.now(),
        after: (ms, fn) => {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
      },
      lan: {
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
    // Another computer's engine, which the app pairs with by a setup code.
    otherHome = join(dir, "other-engine");
    other = await startEngine({
      home: otherHome,
      ownerSecret: OTHER_SECRET,
      agents: lookingAgents(),
      env: {},
      computer: { host: THERE, ...COMPUTER },
      // It starts again on it below: no other test's server is given it meanwhile.
      port: await freePort(),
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
      open: (address) => {
        const socket = new WebSocket(address) as unknown as EngineSocket;
        otherSockets.push(socket);
        return socket;
      },
      deviceName: APP_DEVICE,
    });
    stops.unshift(() => computers.stop());
    // The phone commands on this computer's engine, as the desktop's main process holds them.
    const ownClient = local.client as unknown as OwnerEngine;
    const held = phoneWifiHost({
      call: (kind, payload) => ownClient.call(kind, payload),
      onDevicePaired: (listener) => ownClient.onDevicePaired(listener),
    });
    stops.unshift(async () => held.stop());
    const phone: PhoneWifiHost = {
      ...held,
      async addressCode(address, caller) {
        const answer = await held.addressCode(address, caller);
        if (answer.kind === "made") links.push(answer.link);
        return answer;
      },
    };
    // Paired devices on the engine in use, as the main process makes it, its clients counted.
    const pairedDevices = pairedDevicesHost(() => {
      const on: DevicesOn | null = computers.devicesOn();
      return on && { client: countedClient(on.client), self: on.self };
    });
    const runtime: EngineHostRuntime = {
      ...computers,
      info: { ...computers.info, kind: "desktop" as const },
      session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
        const session = computers.session(policy);
        // The page that asked is still open until its session goes.
        let open = true;
        openSessions++;
        const pairedCommand = async (pressed: Parameters<typeof answerPairedDeviceCommand>[0]) => {
          if (gate !== null && pressed.type !== "pairedDevices") {
            heldAt.push(pressed.type);
            await gate;
          }
          const answer = await answerPairedDeviceCommand(pressed, pairedDevices, () => open);
          answers.push({ type: pressed.type, answer });
          return answer;
        };
        return {
          ...session,
          apply: ((pressed: Parameters<BridgeSession["apply"]>[0]) =>
            isPhoneWifiCommand(pressed)
              ? answerPhoneWifiCommand(pressed, phone, () => open)
              : isPairedDeviceCommand(pressed)
                ? pairedCommand(pressed)
                : session.apply(pressed)) as BridgeSession["apply"],
          openTasks: () => session.openTasks(),
          computerViewer: () => session.computerViewer(),
          dispose: () => {
            if (open) openSessions--;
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

    // 1. Four phones paired with codes made in Connect a phone: two of one name in the same
    // instant, one that goes away again. The sheet then closes.
    const first = await freshPage(browser);
    let settings = await machinePage(first.page, "here");
    await first.page
      .getByTestId("this-mac-phone")
      .getByRole("button", { name: "Make a code" })
      .click();
    const sheet = first.page.getByTestId("this-mac-phone-sheet");
    await sheet.getByRole("button", { name: "Have a secure address?" }).click();
    const fields = sheet.getByTestId("phone-address");
    await fields.getByRole("textbox").fill(`https://${ADDRESS}`);
    await fields.getByRole("button", { name: "Make a code" }).click();
    await expect(sheet.locator('[data-screen="code"]')).toBeVisible();
    for (let made = 2; made <= 4; made++) {
      await sheet.getByRole("button", { name: "Make a new code" }).click();
      await expect.poll(() => links.length).toBe(made);
    }
    expect(new Set(links).size).toBe(4);
    pinned = Date.now();
    const twinA = await joinWith(links[0]!, "Atelier iPhone");
    const twinB = await joinWith(links[1]!, "Atelier iPhone");
    pinned = null;
    const pantry = await joinWith(links[2]!, "Pantry iPad");
    const garage = await joinWith(links[3]!, "Garage tablet");
    await expect(sheet.getByText("Garage tablet is connected")).toBeVisible();
    pantry.client.stop();
    await expect.poll(async () => (await listed(owner, pantry.id()))?.connected).toBe(false);
    const [a, b] = [(await listed(owner, twinA.id()))!, (await listed(owner, twinB.id()))!];
    expect(a.createdAt).toBe(b.createdAt);
    await first.page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    // A fresh app session: the first page and its session are gone before the next one opens.
    await first.context.close();
    await expect.poll(() => openSessions).toBe(0);
    const { page } = await freshPage(browser);
    await expect.poll(() => openSessions).toBe(1);
    settings = await machinePage(page, "here");
    await expect(page.getByTestId("this-mac-phone-sheet")).toHaveCount(0);

    // 2. Each device by name, Connected or Last seen, the same-named two told apart by their
    // pairing time to the second and, as that is the same too, the end of their ids. This
    // computer's own engine lets the app in without a device: none is "This device".
    const section = pairedOn(settings);
    await expect(section.getByRole("heading", { name: "Paired devices" })).toBeVisible();
    const rows = section.getByTestId("paired-device");
    await expect(rows).toHaveCount(4);
    for (const [each, name, connected] of [
      [twinA, "Atelier iPhone", true],
      [twinB, "Atelier iPhone", true],
      [pantry, "Pantry iPad", false],
      [garage, "Garage tablet", true],
    ] as const) {
      const shown = row(section, each.id());
      await expect(shown).toHaveAttribute("data-connected", String(connected));
      await expect(shown.locator(".settings-card-title")).toHaveText(name);
      await expect(
        shown.getByText(connected ? /^Connected · Joined / : /^Last seen .* · Joined /),
      ).toBeVisible();
    }
    for (const twin of [twinA, twinB])
      await expect(row(section, twin.id()).getByText(/ · Joined /)).toHaveText(
        new RegExp(` · Joined .*\\d:\\d\\d:\\d\\d.* · ID ending ${twin.id()!.slice(-4)}$`),
      );
    await expect(row(section, pantry.id()).getByText(/ID ending/)).toHaveCount(0);
    await expect(section.getByTestId("this-device")).toHaveCount(0);
    await expect(section.getByTestId("device-remove")).toHaveCount(4);

    // 3. Remove asks first, Cancel ready; Cancel sends nothing.
    const announcer = settings.getByTestId("b-announcer");
    await row(section, pantry.id()).getByTestId("device-remove").click();
    let confirm = page.getByTestId("device-remove-confirm");
    // A native dialog: its role is the element's own.
    await expect(page.getByRole("dialog", { name: "Remove Pantry iPad?" })).toHaveAttribute(
      "data-testid",
      "device-remove-confirm",
    );
    await expect(confirm.getByRole("heading", { name: "Remove Pantry iPad?" })).toBeVisible();
    await expect(confirm).toContainText(`Pantry iPad will no longer open the bots on ${HERE}.`);
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    expect(writes()).toEqual([]);
    expect((await devicesOn(owner)).length).toBe(4);

    // The owner says the garage tablet is theirs, with the code it shows, and that it isn't, at
    // once (#4146).
    const shown = (await garage.client.call("device.owner.ask", {})) as { code: string };
    const mark = row(section, garage.id()).getByTestId("device-mark");
    await mark.click();
    const claim = page.getByRole("dialog", { name: "Is Garage tablet yours?" });
    const typed = claim.getByRole("textbox", { name: "Code from Garage tablet" });
    await expect(typed).toBeFocused();
    await typed.fill(shown.code === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA");
    await claim.getByRole("button", { name: "Yes, it's mine" }).click();
    await expect(claim.getByRole("alert")).toHaveText(
      "No device is waiting with that code. Nothing changed.",
    );
    await typed.fill(`${shown.code.slice(0, 4)} ${shown.code.slice(4)}`.toLowerCase());
    await claim.getByRole("button", { name: "Yes, it's mine" }).click();
    await expect(claim).toHaveCount(0);
    await expect(row(section, garage.id())).toContainText("Yours · Connected");
    expect(await listed(owner, garage.id())).toMatchObject({ ownerDevice: true });
    await expect(mark).toHaveText("Not mine");
    await mark.click();
    await expect(mark).toHaveText("This is mine");
    expect(await listed(owner, garage.id())).not.toHaveProperty("ownerDevice");
    expect(writes()).toEqual([]);

    // 4. Rename the phone that went away, still away: a changed name not yet saved holds the other
    // rows back, as does the write and the list read after it; then the engine and the list both
    // have the new name for its id, and it is still not connected.
    await row(section, pantry.id()).getByTestId("device-rename").click();
    const field = section.getByTestId("device-rename-input");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Pantry iPad");
    await field.fill("Larder iPad");
    const garageRename = row(section, garage.id()).getByTestId("device-rename");
    await expect(garageRename).toHaveAttribute("aria-disabled", "true");
    // Pressed all the same (past Playwright's own wait for an enabled button): nothing opens.
    await garageRename.click({ force: true });
    await expect(field).toHaveValue("Larder iPad");
    await expect(section.getByTestId("device-rename-input")).toHaveCount(1);
    const release = holdWrites();
    await section.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => heldAt).toEqual(["pairedDeviceRename"]);
    await expect(section.getByRole("button", { name: "Saving…" })).toBeVisible();
    for (const other of [twinA, garage])
      await expect(row(section, other.id()).getByTestId("device-remove")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    release();
    await expect(announcer).toHaveText("Renamed to Larder iPad");
    await expect(row(section, pantry.id()).locator(".settings-card-title")).toHaveText(
      "Larder iPad",
    );
    await expect(row(section, pantry.id())).toHaveAttribute("data-connected", "false");
    expect(await listed(owner, pantry.id())).toMatchObject({
      name: "Larder iPad",
      connected: false,
    });
    expect(writes()).toEqual(["device.rename"]);
    await expect(row(section, garage.id()).getByTestId("device-remove")).not.toHaveAttribute(
      "aria-disabled",
    );

    // 5. Remove confirmed, on that same phone by its new name: exactly its id goes, its old token
    // is refused, and every other device, the one of the same name and Garage too, keeps working
    // as it was.
    await row(section, pantry.id()).getByTestId("device-remove").click();
    confirm = page.getByTestId("device-remove-confirm");
    await expect(confirm.getByRole("heading", { name: "Remove Larder iPad?" })).toBeVisible();
    await expect(confirm).toContainText(`Larder iPad will no longer open the bots on ${HERE}.`);
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(row(section, pantry.id())).toHaveCount(0);
    await expect(section.getByRole("heading", { name: "Paired devices" })).toBeFocused();
    await expect(announcer).toHaveText("Removed Larder iPad");
    expect(writes()).toEqual(["device.rename", "device.revoke"]);
    expect(removals()).toEqual([{ kind: "done" }]);
    let removed = 1;
    expect(await listed(owner, pantry.id())).toBeNull();
    expect((await devicesOn(owner)).map((device) => device.id).sort()).toEqual(
      [twinA.id(), twinB.id(), garage.id()].sort(),
    );
    expect(await helloAgain(pantry)).toBe(DEVICE_SESSION_ENDED);
    expect(await helloAgain(twinB)).toBe("connected");
    expect(await helloAgain(garage)).toBe("connected");
    for (const kept of [twinA, twinB, garage]) {
      expect(kept.client.state.connection.status).toBe("connected");
      expect((await listed(owner, kept.id()))?.connected).toBe(true);
    }
    expect((await listed(owner, garage.id()))?.name).toBe("Garage tablet");
    await expect(row(section, garage.id()).locator(".settings-card-title")).toHaveText(
      "Garage tablet",
    );
    await expect(rows).toHaveCount(3);

    // 6a. Stale, by a switch: Remove confirmed here reaches the host only after the app has
    // switched to the other computer. Nothing is sent, and the dialog is gone with the list.
    const { code } = (await otherOwner.call("device.code.create", {})) as { code: string };
    const shedCode = (await otherOwner.call("device.code.create", {})) as { code: string };
    const shed = await joinWith(
      engineLink(`127.0.0.1:${other.port}`, shedCode.code),
      "Shed iPad",
      other.port,
    );
    await row(section, twinA.id()).getByTestId("device-remove").click();
    confirm = page.getByTestId("device-remove-confirm");
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    let releaseStale = holdWrites();
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect.poll(() => heldAt.length).toBe(2);
    expect((await computers.connect(engineLink(`127.0.0.1:${other.port}`, code))).kind).toBe(
      "connected",
    );
    releaseStale();
    await expect.poll(() => removals().length).toBe(++removed);
    expect(removals().at(-1)).toEqual({ kind: "stale" });
    await expect(confirm).toHaveCount(0);
    expect(writes()).toEqual(["device.rename", "device.revoke"]);
    expect((await listed(owner, twinA.id()))?.connected).toBe(true);
    expect(twinA.client.state.connection.status).toBe("connected");

    // On the other computer: this app is a device there, "This device", with no Remove.
    const appDevice = computers.devicesOn()!.self!;
    settings = await machinePage(page, "code");
    const there = pairedOn(settings);
    await expect(there.getByTestId("paired-device")).toHaveCount(2);
    const self = row(there, appDevice);
    await expect(self.locator(".settings-card-title")).toContainText(APP_DEVICE);
    await expect(self.getByTestId("this-device")).toHaveText("This device");
    await expect(self.getByTestId("device-remove")).toHaveCount(0);
    await expect(there.getByTestId("this-device")).toHaveCount(1);
    await expect(row(there, shed.id()).getByTestId("device-remove")).toBeVisible();

    // 6b. Stale, by a reconnect: Remove confirmed there reaches the host only once the app has
    // connected again. Nothing is sent, and the dialog closed with the old connection.
    await row(there, shed.id()).getByTestId("device-remove").click();
    confirm = page.getByTestId("device-remove-confirm");
    await expect(confirm).toContainText(`Shed iPad will no longer open the bots on ${THERE}.`);
    const before = computers.devicesOn()!.client.state.connection.hello;
    releaseStale = holdWrites();
    await confirm.getByRole("button", { name: "Remove", exact: true }).click();
    await expect.poll(() => heldAt.length).toBe(3);
    otherSockets.at(-1)!.close();
    await expect
      .poll(
        () => {
          const { status, hello } = computers.devicesOn()!.client.state.connection;
          if (status === "reconnecting") computers.devicesOn()!.client.retry();
          return status === "connected" && hello > before;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    releaseStale();
    await expect.poll(() => removals().length).toBe(++removed);
    expect(removals().at(-1)).toEqual({ kind: "stale" });
    await expect(confirm).toHaveCount(0);
    expect(writes()).toEqual(["device.rename", "device.revoke"]);
    expect((await listed(otherOwner, shed.id()))?.connected).toBe(true);
    await expect(row(there, shed.id())).toBeVisible();

    // 7. A session without the manage grant. The engine gives every device `manage` today, so
    // this app's own session there is narrowed in the engine's record while it is stopped, and the
    // app connects again to the same engine.
    // The stamp of the last list read there, for a press made on it.
    const lastStamp = answers
      .map(({ answer }) => answer as { kind: string; stamp?: object })
      .findLast(({ kind }) => kind === "listed")!.stamp;
    const otherPort = other.port;
    await other.close();
    const record = new DatabaseSync(join(otherHome, "record.sqlite"));
    record
      .prepare("UPDATE devices SET scopes_json = ? WHERE id = ?")
      .run(JSON.stringify(["read", "operate"]), appDevice);
    record.close();
    other = await startEngine({
      home: otherHome,
      ownerSecret: OTHER_SECRET,
      agents: lookingAgents(),
      env: {},
      computer: { host: THERE, ...COMPUTER },
      port: otherPort,
    });
    stops.unshift(() => other.close());
    await expect
      .poll(
        () => {
          const client = computers.devicesOn()?.client;
          const { status, scopes } = client?.state.connection ?? {};
          if (status === "reconnecting") client!.retry();
          return status === "connected" ? scopes : null;
        },
        { timeout: 30_000 },
      )
      .toEqual(["read", "operate"]);
    const asksBefore = asked.length;
    const notAllowed = pairedOn(settings).getByTestId("paired-devices-not-allowed");
    await expect(notAllowed).toHaveText(
      `This device doesn't have permission to view, rename or remove paired devices on ${THERE}.`,
    );
    await expect(pairedOn(settings).getByTestId("paired-device")).toHaveCount(0);
    // Pressed from a page of the app all the same: the list isn't read, and nothing is sent.
    expect(await command(url, () => ({ type: "pairedDevices" }))).toEqual({
      kind: "failed",
      notAllowed: true,
    });
    expect(
      await command(url, () => ({
        type: "pairedDeviceRemove",
        stamp: lastStamp,
        deviceId: shed.id(),
      })),
    ).toEqual({ kind: "stale" });
    expect(asked.length).toBe(asksBefore);
    expect(writes()).toEqual(["device.rename", "device.revoke"]);
    const otherOwnerAgain = await ownerOf(other.port, OTHER_SECRET);
    expect((await devicesOn(otherOwnerAgain)).map((device) => device.id).sort()).toEqual(
      [appDevice, shed.id()].sort(),
    );
  } finally {
    for (const client of phones) client.stop();
    for (const stop of stops) await stop().catch(() => {});
  }
});

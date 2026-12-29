// The first run asks where the bots live; Another machine, then Add, sets Clawtrate up on a made-up
// machine over its steps, and the first run's agents step goes on there, by the machine's name.
// The host is the desktop app's on its engine, run in this process: this computer's engine, the
// machines runtime over a box made up here (machine-box.ts), and the web host serving the built
// renderer. Its machine and setup-code commands are answered as the desktop host answers them.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand, BridgeSession } from "../packages/core/src/index.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEngineClient,
  engineLink,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { sealedMachineStore, withMachines } from "../apps/desktop/src/host/machines.ts";
import {
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
} from "../apps/desktop/src/host/other-computer.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import {
  answerMachineCommand,
  isMachineCommand,
} from "../apps/desktop/src/main/machine-commands.ts";
import {
  answerOtherComputerCommand,
  isOtherComputerCommand,
} from "../apps/desktop/src/main/other-computer-commands.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { lookingAgents, madeUpBox, PKG } from "./machine-box.ts";
import { settingsPage } from "./settings-page.ts";

/**
 * The desktop app's host on this computer's engine, with the machines runtime over a made-up box,
 * serving the renderer to `page`. Each part's stop goes into `stops`. `store` keeps the computers
 * added with a setup code; `heard` hears each command a window sends. The box, with the runtime.
 */
async function openHost(
  page: Page,
  dir: string,
  stops: (() => Promise<unknown>)[],
  store: ComputerStore = sealedComputerStore(join(dir, "other"), null),
  heard: (command: BridgeCommand) => void = () => {},
) {
  const local = (await startHostRuntime({
    kind: "web",
    displayName: "Clawtrate Web",
    version: "0.2.0",
    engine: { home: join(dir, "here"), agents: lookingAgents(), env: {} },
  })) as EngineHostRuntime;
  stops.push(() => local.stop());
  const box = await madeUpBox(dir);
  stops.push(box.stop);
  const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
  const machines = await withMachines({
    computers: await withOtherComputer({
      local,
      store,
      open,
      deviceName: "Clawtrate e2e",
    }),
    transport: box.transport,
    store: sealedMachineStore(join(dir, "machine"), null),
    pkg: PKG,
    deviceName: "Clawtrate e2e",
  });
  stops.unshift(() => machines.close());
  // The desktop app's own page: its setup-code and machine commands go to the host, as its main
  // process does.
  const runtime = {
    ...machines,
    info: { ...machines.info, kind: "desktop" as const },
    session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
      const session = machines.session(policy);
      return {
        ...session,
        apply: (command) => {
          heard(command);
          return isOtherComputerCommand(command)
            ? answerOtherComputerCommand(command, machines, () => true)
            : isMachineCommand(command)
              ? answerMachineCommand(
                  command,
                  machines,
                  () => true,
                  async () => {},
                )
              : session.apply(command);
        },
        openTasks: () => session.openTasks(),
        dispose: () => session.dispose(),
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
  await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
  // A connection the browser keeps open with nothing asked on it, as it can for its next request:
  // the host's close ends it rather than waiting on it.
  const spare = connect(port, "127.0.0.1");
  spare.on("error", () => {});
  stops.push(async () => spare.destroy());

  return Object.assign(box, { machines });
}

/** First run: Another machine, Add "box", until the first run goes on there. */
async function addBox(page: Page) {
  const where = page.getByTestId("where-bots-live");
  await expect(where.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
  await where.getByRole("button", { name: /^Another computer/ }).click();
  const sheet = page.getByTestId("add-machine");
  await sheet.getByRole("textbox").fill("box");
  await sheet.getByRole("button", { name: "Add" }).click();
}

test("Another machine, Add: set up over its steps, and the first run goes on there", async ({
  page,
}) => {
  // Short: a forward's socket path is at most 100 bytes.
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const box = await openHost(page, dir, stops);

    // First run: where the bots live. The machine in the SSH settings is listed, not reached.
    const where = page.getByTestId("where-bots-live");
    await expect(where.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
    await expect(where.getByText("Found in your SSH settings")).toBeVisible();
    await where.getByRole("button", { name: /^Another computer/ }).click();
    const sheet = page.getByTestId("add-machine");
    await sheet.getByRole("textbox").fill("box");
    await sheet.getByRole("button", { name: "Add" }).click();

    // Setup, a step at a time: held at the install while the page shows it, then let go.
    const progress = page.getByTestId("machine-run");
    await expect(progress.getByText("box", { exact: true })).toBeVisible();
    await expect(progress.getByText("Step 2 of 4")).toBeVisible();
    await expect(progress.getByText("Connected over SSH", { exact: true })).toBeVisible();
    await expect(progress.getByText("As sam, with your own SSH setup.")).toBeVisible();
    await expect(progress.getByText("Installing Clawtrate on box…", { exact: true })).toBeVisible();
    box.install.open();
    const first = page.getByTestId("first-run");
    await expect(first.getByRole("heading", { name: "Where your bots live" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(first.getByText("On box", { exact: true })).toBeVisible();
    await expect(first.getByRole("heading", { name: "What your bots run on" })).toBeVisible();
    await expect(first.locator('[data-agent="codex"]')).toBeVisible();
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("F-227: Cmd/Ctrl+, opens Settings with Machines; Remove from its page: removed, then a failed removal and Only remove it from this Mac", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  const firstRemoval = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  let removals = 0;
  try {
    const made = await openHost(page, dir, stops, undefined, (command) => {
      if (command.type === "machineRemove") removals++;
    });
    made.box.beforeUninstall = firstRemoval.promise;
    // Each install goes straight through.
    made.install.open();
    await addBox(page);
    const first = page.getByTestId("first-run");
    await expect(first.getByText("On box", { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(first).toHaveCount(0);

    // Settings › Machines: box, where the bots live; its page; Remove.
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await expect(settings.first()).toBeVisible();
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();
    const row = settings.locator('[data-machine="ssh"]');
    await expect(row).toContainText("boxYour bots");
    await row.locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from box…" }).click();
    let sheet = page.getByTestId("machine-remove");
    await expect(sheet.getByRole("heading", { name: "Remove Clawtrate from box?" })).toBeVisible();
    const cancel = sheet.getByRole("button", { name: "Cancel" });
    await cancel.click();
    await expect(sheet).toHaveCount(0);
    expect(removals).toBe(0);
    await settings.getByRole("button", { name: "Remove Clawtrate from box…" }).click();
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(cancel).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeVisible();
    await expect.poll(() => removals).toBe(1);
    firstRemoval.resolve();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    const removed = settings.getByTestId("machine-removed");
    await expect(removed).toContainText(
      "Removed Clawtrate from box. Your bots and their files stay there.",
    );
    // Lingering was left on: its line is behind the "i", with the package's command.
    await removed.getByRole("button", { name: /^About/ }).click();
    await expect(settings.getByText("loginctl disable-linger sam")).toBeVisible();
    await expect(row).toHaveCount(0);

    // Added again from Machines; this time its service won't go.
    made.box.removes = false;
    await settings.getByRole("button", { name: /^Add computer/ }).click();
    const add = page.getByTestId("add-machine");
    await add.getByRole("textbox").fill("box");
    await add.getByRole("button", { name: "Add" }).click();
    await expect(row).toContainText("boxYour bots", { timeout: 30_000 });
    await row.locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from box…" }).click();
    sheet = page.getByTestId("machine-remove");
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(
      sheet.getByText(
        "Couldn't remove Clawtrate from box. It's still installed there, and your bots keep running.",
      ),
    ).toBeVisible({ timeout: 30_000 });
    await expect(sheet.getByRole("button", { name: "Try again" })).toBeVisible();
    const close = sheet.getByRole("button", { name: "Close", exact: true });
    await expect(close).toBeEnabled();
    made.box.beforeUninstall = retry.promise;
    await sheet.getByRole("button", { name: "Try again" }).click();
    await expect(close).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeVisible();
    await expect.poll(() => removals).toBe(3);
    retry.resolve();
    await expect(close).toBeEnabled({ timeout: 30_000 });
    await sheet.getByRole("button", { name: /^Only remove it from/ }).click();
    await expect(sheet).toHaveCount(0);
    await expect(row).toHaveCount(0);
  } finally {
    firstRemoval.resolve();
    retry.resolve();
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

/** From Settings, This Mac in use again by Switch on its page; its row, on Computers' list. */
async function toThisMac(
  settings: Locator,
  client: { state: { botHomes?: { current: boolean; kind?: string }[] } },
) {
  const computers = settings.getByRole("button", { name: /^Computers/ }).first();
  await computers.click();
  const here = settings.locator('[data-machine="here"]');
  await here.locator(".mh-open").click();
  await settings
    .getByTestId("machine-away")
    .getByRole("button", { name: /^Switch/ })
    .click();
  await expect.poll(() => client.state.botHomes?.find((home) => home.current)?.kind).toBe("here");
  // The window goes to the computer now in use: Computers' list, opened again if it closed.
  const back = settings.getByRole("button", { name: "Back to Computers" });
  await expect(async () => {
    if ((await settings.count()) === 0) await settings.page().keyboard.press("ControlOrMeta+,");
    if (await back.isVisible()) await back.click({ timeout: 1_000 });
    else if (!(await here.isVisible())) await computers.click({ timeout: 1_000 });
    await expect(here).toContainText("Your bots", { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  return here;
}

test("#4082: Remove from the page of a computer that isn't in use removes it, and This Mac stays in use", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const made = await openHost(page, dir, stops);
    made.install.open();
    await addBox(page);
    const first = page.getByTestId("first-run");
    await expect(first.getByText("On box", { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(first).toHaveCount(0);

    // Settings › Computers: back to This Mac, so box isn't in use.
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    const here = await toThisMac(settings, made.machines.client);

    const row = settings.locator('[data-machine="ssh"]');
    await row.locator(".mh-open").click();
    await settings.getByRole("button", { name: "Remove Clawtrate from box…" }).click();
    const sheet = page.getByTestId("machine-remove");
    await expect(sheet.getByRole("heading", { name: "Remove Clawtrate from box?" })).toBeVisible();
    await sheet.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    await expect(settings.getByTestId("machine-removed")).toContainText(
      "Removed Clawtrate from box. Your bots and their files stay there.",
    );
    await expect(row).toHaveCount(0);
    await expect(here).toContainText("Your bots");
    expect(made.machines.client.state.connection.machine?.list ?? []).toEqual([]);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#4082: Connect again from the page of a computer that isn't in use connects it, and This Mac stays in use", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const made = await openHost(page, dir, stops);
    made.install.open();
    await addBox(page);
    const first = page.getByTestId("first-run");
    await expect(first.getByText("On box", { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(first).toHaveCount(0);

    // Settings › Computers: back to This Mac, so box isn't in use.
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await toThisMac(settings, made.machines.client);

    // box's engine lets this Mac go: box reads Not connected, on its row and its page.
    const devices = (await made.owner.read("devices.list", {})) as { id: string }[];
    for (const device of devices) await made.owner.call("device.revoke", { deviceId: device.id });
    const row = settings.locator('[data-machine="ssh"]');
    await expect(row).toContainText("Not connected", { timeout: 30_000 });
    await row.locator(".mh-open").click();
    const away = settings.getByTestId("machine-away");
    await expect(away.getByTestId("machine-state")).toHaveText("Not connected");
    await away.getByRole("button", { name: "Connect again" }).click();
    // Paired there again: connected, still not in use.
    await expect(away.getByTestId("machine-state")).toHaveText("Connected", { timeout: 30_000 });
    await expect(away.getByRole("button")).toHaveText(["Switch", "Rename"]);
    expect(made.machines.client.state.botHomes?.find((home) => home.current)?.kind).toBe("here");
    expect(made.machines.client.state.connection.machine?.list).toEqual([
      expect.objectContaining({ target: "box", current: false, revoked: false }),
    ]);
    expect(await made.owner.read("devices.list", {})).toHaveLength(1);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2627: a setup code that connects from Settings › Add a machine closes both sheets itself, and the keyboard is back on Add a machine", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    // Another machine's engine, disposable, and its owner, who makes the setup code there.
    const secret = "owner-secret-e2e-add-machine-code-made-up-47e1";
    const forge = await startEngine({
      home: join(dir, "forge"),
      remoteTurns: true,
      ownerSecret: secret,
      agents: lookingAgents(),
      env: {},
      computer: { host: "forge", os: "test", arch: "arm64" },
    });
    stops.push(() => forge.close());
    const owner = createEngineClient({
      credential: secret,
      open: (address) => new WebSocket(address) as unknown as EngineSocket,
    });
    stops.unshift(async () => owner.stop());
    await owner.connect({ url: `ws://127.0.0.1:${forge.port}/ws` });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
    const { code } = (await owner.call("device.code.create", {})) as { code: string };

    const { machines } = await openHost(page, dir, stops);
    // Past the first run, to Settings › Machines.
    const where = page.getByTestId("where-bots-live");
    await expect(where.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(where).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await expect(settings.first()).toBeVisible();
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();

    // Add a machine › Have a setup code?, the code pasted, Connect: this Mac's engine runs no bots on
    // another computer, so Add a machine offers no code for one and opens at once.
    const addButton = settings.getByRole("button", { name: /^Add computer/ });
    await addButton.click();
    await expect(settings.getByTestId("add-computer")).toHaveCount(0);
    const add = page.getByTestId("add-machine");
    await add.getByRole("button", { name: /^Have a setup code/ }).click();
    const sheet = page.getByTestId("other-computer");
    await sheet
      .getByRole("textbox", { name: "Setup code" })
      .fill(engineLink(`127.0.0.1:${forge.port}`, code));
    await sheet.getByRole("button", { name: "Connect" }).click();

    // The app closes both, as a finished setup over SSH does: the test never does.
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    await expect(add).toHaveCount(0);
    await expect(settings.locator('[data-machine="code"]')).toContainText("forgeYour bots");
    await expect(addButton).toBeFocused();
    // Paired there for real, and the machine in use.
    expect(machines.client.state.connection.otherComputer?.current).toBe(true);
    const devices = (await owner.read("devices.list", {})) as { id: string; connected: boolean }[];
    expect(devices.map(({ id, connected }) => ({ id, connected }))).toEqual([
      { id: machines.devicesOn()!.self!, connected: true },
    ]);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#4082: a computer added with a setup code stays listed once its engine ends the pairing, through a relaunch, and a new code on its page connects it again", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  /** Sealed by a stand-in: what the first launch wrote is what the second reads. */
  const disk = () =>
    sealedComputerStore(join(dir, "other"), {
      available: async () => true,
      encrypt: async (text) => Buffer.from(text).map((byte) => byte ^ 0x5a),
      decrypt: async (bytes) =>
        Buffer.from(bytes)
          .map((byte) => byte ^ 0x5a)
          .toString(),
    });
  try {
    const secret = randomBytes(32).toString("base64url");
    const studio = await startEngine({
      home: join(dir, "studio"),
      ownerSecret: secret,
      agents: lookingAgents(),
      env: {},
      computer: { host: "studio", os: "test", arch: "arm64" },
    });
    stops.push(() => studio.close());
    const owner = createEngineClient({
      credential: secret,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    stops.unshift(async () => owner.stop());
    await owner.connect({ url: `ws://127.0.0.1:${studio.port}/ws` });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
    const link = async () => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      return engineLink(`127.0.0.1:${studio.port}`, code);
    };
    const devices = async () => (await owner.read("devices.list", {})) as { id: string }[];
    const settings = settingsPage(page);
    const row = settings.locator('[data-machine="code"]');
    const away = settings.getByTestId("machine-away");
    const state = away.getByTestId("machine-state");
    /** Settings › Computers. No first run opens over a list with another computer in it. */
    const computers = async () => {
      await expect(async () => {
        if ((await settings.count()) === 0) await page.keyboard.press("ControlOrMeta+,");
        await expect(settings.first()).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 30_000 });
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
    };

    // The first launch: studio is added by a code, and this computer is in use again.
    for (const launch of ["a", "b"]) mkdirSync(join(dir, launch));
    const first: (() => Promise<unknown>)[] = [];
    stops.unshift(async () => {
      for (const stop of first) await stop().catch(() => {});
    });
    const { machines } = await openHost(page, join(dir, "a"), first, disk());
    expect((await machines.connect(await link())).kind).toBe("connected");
    await machines.use("this");
    await page.reload();
    await computers();
    await expect(row).toContainText("studio");
    await expect(row).toContainText("Connected");

    // Its engine ends the pairing: it stays, not connected, on its row and its page.
    for (const device of await devices())
      await owner.call("device.revoke", { deviceId: device.id });
    await expect(row).toContainText("Not connected", { timeout: 30_000 });
    await row.locator(".mh-open").click();
    await expect(state).toHaveText("Not connected");
    await machines.written();
    for (const stop of first.splice(0)) await stop().catch(() => {});

    // A relaunch keeps it so. A new code on its page connects it again, still not in use.
    const { machines: again } = await openHost(page, join(dir, "b"), stops, disk());
    await computers();
    await expect(row).toContainText("Not connected");
    await row.locator(".mh-open").click();
    await away.getByRole("button", { name: "Paste a setup code" }).click();
    const sheet = page.getByTestId("other-computer");
    await sheet.getByRole("textbox", { name: "Setup code" }).fill(await link());
    await sheet.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    await expect(state).toHaveText("Connected");
    await expect(away.getByRole("button")).toHaveText(["Switch", "Rename"]);
    expect(again.client.state.botHomes?.find((home) => home.current)?.kind).toBe("here");
    expect(await devices()).toHaveLength(1);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#3973: while one window adds a computer with a setup code, Add a computer in another window says so and starts nothing", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  const stops: (() => Promise<unknown>)[] = [];
  const gate = Promise.withResolvers<void>();
  const saving = Promise.withResolvers<void>();
  let hold = true;
  let connects = 0;
  // Sealed by a stand-in; the add's own save waits on `gate` before it writes.
  const disk = sealedComputerStore(join(dir, "other"), {
    available: async () => true,
    async encrypt(text) {
      if (hold) {
        hold = false;
        saving.resolve();
        await gate.promise;
      }
      return Buffer.from(text).map((byte) => byte ^ 0x5a);
    },
    decrypt: async (bytes) =>
      Buffer.from(bytes)
        .map((byte) => byte ^ 0x5a)
        .toString(),
  });
  try {
    const secret = randomBytes(32).toString("base64url");
    const studio = await startEngine({
      home: join(dir, "studio"),
      ownerSecret: secret,
      agents: lookingAgents(),
      env: {},
      computer: { host: "studio", os: "test", arch: "arm64" },
    });
    stops.push(() => studio.close());
    const owner = createEngineClient({
      credential: secret,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    stops.unshift(async () => owner.stop());
    await owner.connect({ url: `ws://127.0.0.1:${studio.port}/ws` });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
    const { code } = (await owner.call("device.code.create", {})) as { code: string };

    const { machines } = await openHost(page, dir, stops, disk, (command) => {
      if (command.type === "otherComputerConnect" || command.type === "machineAdd") connects++;
    });
    const second = await context.newPage();
    await second.goto(page.url());
    /** Settings › Computers in `window`, past the first run: its Add computer. */
    const computers = async (window: Page) => {
      const firstRun = window.getByTestId("where-bots-live");
      await expect(firstRun).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(firstRun).toHaveCount(0);
      await window.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(window);
      await settings
        .getByRole("button", { name: /^Computers/ })
        .first()
        .click();
      return settings.getByRole("button", { name: /^Add computer/ });
    };
    const addHere = await computers(page);
    const addThere = await computers(second);

    // The first window's add, held at its save.
    await addHere.click();
    await page
      .getByTestId("add-machine")
      .getByRole("button", { name: /^Have a setup code/ })
      .click();
    const sheet = page.getByTestId("other-computer");
    await sheet
      .getByRole("textbox", { name: "Setup code" })
      .fill(engineLink(`127.0.0.1:${studio.port}`, code));
    await sheet.getByRole("button", { name: "Connect" }).click();
    await saving.promise;

    // The second window's press says why, and opens nothing.
    await addThere.click();
    await expect(settingsPage(second).getByTestId("setup-elsewhere")).toHaveText(
      "A computer is being set up in another window.",
    );
    await expect(second.getByTestId("add-machine")).toHaveCount(0);
    expect(connects).toBe(1);

    gate.resolve();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    await expect
      .poll(() => machines.client.state.botHomes?.filter((home) => home.kind === "code").length)
      .toBe(1);
    expect(connects).toBe(1);
    // Once it ended, the line goes in the second window.
    await expect(settingsPage(second).getByTestId("setup-elsewhere")).toHaveCount(0);
  } finally {
    gate.resolve();
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

// A setup code for the same Wi-Fi, pasted into Clawtrate on another computer, end to end: that app is
// the desktop app's host in this process with its own opener, and the web host serves its page. The
// engine it joins listens for the local network on loopback alone; the made-up address in its code
// leads there through a stand-in, so nothing leaves this computer.
import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealedMachineStore, withMachines } from "../apps/desktop/src/host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../apps/desktop/src/host/other-computer.ts";
import { phoneWifiCode } from "../apps/desktop/src/host/phone-wifi.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { dialSameComputer } from "../apps/desktop/src/host/same-computer.ts";
import {
  answerOtherComputerCommand,
  isOtherComputerCommand,
} from "../apps/desktop/src/main/other-computer-commands.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import type { BridgeSession } from "../packages/core/src/index.ts";
import { createEngineClient, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { pinnedSocket } from "../packages/engine/src/key-check.ts";
import { lookingAgents, madeUpBox, PKG } from "./machine-box.ts";
import { settingsPage } from "./settings-page.ts";

const SECRET = "owner-secret-e2e-wifi-code-made-up-93d1";
const ADDRESS = [192, 168, 77, 20].join(".");

test("#5423: a code for the same Wi-Fi, pasted in Add a computer, connects that computer", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), "wc-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const engine = await startEngine({
      home: join(dir, "studio"),
      ownerSecret: SECRET,
      agents: lookingAgents(),
      env: {},
      computer: { host: "studio", os: "test", arch: "arm64" },
      lan: {
        bonjour: {
          publish: async (service) => ({ hostname: () => service.name, end: async () => {} }),
          close: async () => {},
        },
        addresses: () => [ADDRESS, "127.0.0.1"],
        localName: async () => undefined,
        bindHost: "127.0.0.1",
        firstPort: 0,
      },
    });
    stops.push(() => engine.close());
    const owner = createEngineClient({
      credential: SECRET,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    stops.unshift(async () => owner.stop());
    void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await expect.poll(() => owner.state.connection.lan?.on).toBe(false);
    const code = await phoneWifiCode(owner, () => true);
    if (code.kind !== "made") throw new Error(code.kind);

    const local = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { home: join(dir, "laptop"), agents: lookingAgents(), env: {} },
    })) as EngineHostRuntime;
    stops.unshift(() => local.stop());
    // No machine is added over SSH: its box is there for the host to have one.
    const box = await madeUpBox(join(dir, "box"));
    stops.unshift(box.stop);
    const computers = await withMachines({
      computers: await withOtherComputer({
        local,
        store: sealedComputerStore(join(dir, "kept"), null),
        open: dialSameComputer({
          home: join(dir, "none"),
          openPinned: (url, pin, other, failed) => {
            const { host, hostname, port } = new URL(url);
            expect(hostname).toBe(ADDRESS);
            const options = { headers: { host } };
            const there = `wss://127.0.0.1:${port}/ws`;
            return pinnedSocket(there, pin, other, options, failed) as unknown as EngineSocket;
          },
        }),
        deviceName: "Laptop",
        asksForLan: true,
      }),
      transport: box.transport,
      store: sealedMachineStore(join(dir, "machine"), null),
      pkg: PKG,
      deviceName: "Laptop",
    });
    stops.unshift(() => computers.close());
    const accessToken = createAccessToken();
    const host = startWebHost({
      runtime: {
        ...computers,
        info: { ...computers.info, kind: "desktop" as const },
        session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
          const session = computers.session(policy);
          return {
            ...session,
            apply: (command) =>
              isOtherComputerCommand(command)
                ? answerOtherComputerCommand(command, computers, () => true)
                : session.apply(command),
            openTasks: () => session.openTasks(),
            dispose: () => session.dispose(),
          };
        },
      },
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    stops.unshift(() => context.close());
    const page = await context.newPage();
    const { port } = host.server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/?token=${accessToken}`);

    const where = page.getByTestId("where-bots-live");
    await expect(where.getByRole("heading", { name: "Welcome to Clawtrate" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(where).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Computers/ })
      .first()
      .click();
    await settings.getByRole("button", { name: /^Add computer/ }).click();
    await page
      .getByTestId("add-machine")
      .getByRole("button", { name: /^Have a setup code/ })
      .click();
    const sheet = page.getByTestId("other-computer");
    await sheet.getByRole("textbox", { name: "Setup code" }).fill(code.link);
    await expect(sheet.getByTestId("other-leads")).toContainText(
      "It leads to a computer on your Wi-Fi.",
    );
    await expect(sheet.getByTestId("other-asks")).toBeVisible();
    await sheet.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(sheet).toHaveCount(0, { timeout: 30_000 });
    await expect(settings.locator('[data-machine="code"]')).toContainText("studio");
    expect(computers.client.state.connection).toMatchObject({
      status: "connected",
      otherComputer: { name: "studio", current: true, lan: true },
    });
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

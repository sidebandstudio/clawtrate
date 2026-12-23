// A device that joins from the engine's own computer waits for a yes (#4124), end to end with two
// apps: each is the desktop app's host in this process, with the web host serving its page. Both
// add one engine, made here, with a setup code from its control socket, as `clawtrate-engine pair`
// asks for one. The first is let in at once. The second waits, is turned down, waits again and is
// let in, each time by a press in the first one's window.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answerOtherComputerCommand,
  isOtherComputerCommand,
} from "../apps/desktop/src/main/other-computer-commands.ts";
import { sealedMachineStore, withMachines } from "../apps/desktop/src/host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../apps/desktop/src/host/other-computer.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import type { BridgeSession } from "../packages/core/src/index.ts";
import { engineLink, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { askControlWithin } from "../packages/engine/src/control-client.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { lookingAgents, madeUpBox, PKG } from "./machine-box.ts";
import { settingsPage } from "./settings-page.ts";

const QUESTION = "Let a new device in?";

/** An app named `deviceName`, with an engine of its own, its page open. */
async function app(
  browser: Browser,
  dir: string,
  deviceName: string,
  stops: (() => Promise<unknown>)[],
) {
  const local = (await startHostRuntime({
    kind: "web",
    displayName: "Clawtrate Web",
    version: "0.2.0",
    engine: { home: join(dir, deviceName), agents: lookingAgents(), env: {} },
  })) as EngineHostRuntime;
  stops.unshift(() => local.stop());
  // No machine is added over SSH: its box is there for the host to have one.
  const box = await madeUpBox(join(dir, `${deviceName}-box`));
  stops.unshift(box.stop);
  const computers = await withMachines({
    computers: await withOtherComputer({
      local,
      store: sealedComputerStore(join(dir, `${deviceName}-kept`), null),
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
      deviceName,
      // The engine it adds runs on another computer.
      runsHere: () => Promise.resolve(false),
    }),
    transport: box.transport,
    store: sealedMachineStore(join(dir, `${deviceName}-machine`), null),
    pkg: PKG,
    deviceName,
  });
  stops.unshift(() => computers.close());
  const runtime = {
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
        computerViewer: () => session.computerViewer(),
        dispose: () => session.dispose(),
      };
    },
  };
  const accessToken = createAccessToken();
  const host = startWebHost({
    runtime,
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
  return { page, computers };
}

/** Settings › Computers' sheet for a setup code, past the first run. */
async function codeSheet(page: Page) {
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
  return {
    settings,
    sheet,
    async give(link: string) {
      await sheet.getByRole("textbox", { name: "Setup code" }).fill(link);
      await sheet.getByRole("button", { name: "Connect" }).click();
    },
  };
}

test("#4124: a second app waits for a yes in the first one's window: a no turns it down, and a yes lets it in", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // Short, for the control socket's path.
  const dir = mkdtempSync(join(tmpdir(), "jq-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const home = join(dir, "e");
    const engine = await startEngine({
      home,
      ownerSecret: "owner-secret-e2e-join-question-made-up-71c4",
      agents: lookingAgents(),
      env: {},
      computer: { host: "studio", os: "test", arch: "arm64" },
      control: { platform: process.platform },
      waitForYes: "always",
    });
    stops.push(() => engine.close());
    const host = `127.0.0.1:${engine.port}`;
    const link = async () => {
      const made = await askControlWithin(home, { request: "code", host }, process.platform, 5_000);
      if (!("code" in made) || typeof made.code !== "string") throw new Error("No code.");
      return engineLink(host, made.code);
    };

    const first = await app(browser, dir, "Desk", stops);
    const adds = await codeSheet(first.page);
    await adds.give(await link());
    await expect(adds.sheet).toHaveCount(0, { timeout: 30_000 });
    // It said that it runs on another computer: it may say yes.
    await expect.poll(() => first.computers.client.state.joining?.letIn).toBe(true);

    const second = await app(browser, dir, "MacBook", stops);
    const joins = await codeSheet(second.page);
    await joins.give(await link());
    await expect(joins.sheet.getByTestId("join-wait")).toBeVisible();
    const question = first.page.getByTestId("join-question");
    await expect(question.getByRole("heading")).toHaveText(QUESTION);
    await expect(question).toContainText("It calls itself “MacBook”. It asked on studio at ");
    const answer = async (name: string) => {
      const button = question.getByRole("button", { name, exact: true });
      await expect(async () => {
        if (await button.isVisible()) await button.click({ timeout: 200 });
        await expect(question).toHaveCount(0, { timeout: 200 });
      }).toPass();
    };
    await answer("No");
    await expect(joins.sheet.getByRole("alert")).toContainText(
      "The request to connect was turned down.",
    );

    // Again, soon after that no: only its row comes, and it opens the question.
    await joins.give(await link());
    await expect(joins.sheet.getByTestId("join-wait")).toBeVisible();
    await first.page.keyboard.press("Escape");
    const row = first.page.getByTestId("rail-join");
    await expect(row).toContainText("MacBook");
    await expect(question).toHaveCount(0);
    await row.click();
    await answer("Let it in");
    // The yes may come at any time: it says where those bots are, and goes nowhere.
    await expect(joins.sheet.getByTestId("added-note")).toHaveText(
      "You're let in. Those bots are now beside yours.",
      { timeout: 30_000 },
    );
    expect(second.computers.client.state.connection.otherComputer?.current).not.toBe(true);
    await second.page.keyboard.press("Escape");
    await expect(joins.sheet).toHaveCount(0);
    await expect(joins.settings.locator('[data-machine="code"]')).toContainText("studio");
    await expect(row).toHaveCount(0);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

// Connecting a Google account in Settings › Connections and taking it away (#4249), on an engine
// of the check's own, with Google and the browser played by a stand-in on this computer. The
// section shows with no account yet; the sign-in is cancelled once, then made; the account opens
// with every bot off; Disconnect while Google can't be reached keeps the way to finish, which then
// does; and the account signs in again. No real account is used and nothing leaves this computer.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { googleHost } from "../apps/desktop/src/host/google.ts";
import type { OwnerCalls } from "../apps/desktop/src/host/phone-wifi.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { googleCommands, isGoogleCommand } from "../apps/desktop/src/main/google-commands.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { ScriptedAgent } from "../packages/agents/src/index.ts";
import type { BridgeSession } from "../packages/core/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";
import { settingsPage } from "./settings-page.ts";

const DESK = "desk@example.com";

test("#4249: the owner connects a Google account, disconnects it while Google can't be reached, finishes, and signs in again", async ({
  page,
}) => {
  const errors: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "connect-google-"));
  const remote = await googleServer();
  remote.fake.address = DESK;
  const ownerSecret = randomBytes(48).toString("base64url");
  const engine = await startEngine({
    home: join(dir, "engine"),
    ownerSecret,
    env: {},
    google: { ...remote.google, groups: ["mail", "calendar"] },
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
  });
  let runtime: EngineHostRuntime | undefined;
  let web: ReturnType<typeof startWebHost> | undefined;
  /** Where the browser was sent, for the check to go on from there as the person would. */
  const opened: string[] = [];
  try {
    const started = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine.port, ownerSecret, engineId: engine.engineId, dropped() {} },
    })) as EngineHostRuntime;
    runtime = started;
    // The four commands as the desktop app's main process answers them, on the stand-in's browser.
    // The runtime's client also calls the engine as its owner, as the desktop app's does.
    const owner = started.client as typeof started.client & OwnerCalls;
    const host = googleHost(owner, {
      testOrigin: remote.browser.testOrigin,
      async open(url) {
        opened.push(url);
      },
    });
    const google = googleCommands({
      host: () => host,
      own: () => started.client.state,
      shown: () => started.client.state,
    });
    started.client.store.subscribe(google.check);
    const token = createAccessToken();
    web = startWebHost({
      runtime: {
        ...started,
        session(policy: Parameters<EngineHostRuntime["session"]>[0]): BridgeSession {
          const session = started.session(policy);
          let open = true;
          return {
            ...session,
            apply: ((pressed: Parameters<BridgeSession["apply"]>[0]) =>
              isGoogleCommand(pressed)
                ? google.answer(pressed, () => open)
                : session.apply(pressed)) as BridgeSession["apply"],
            openTasks: () => session.openTasks(),
            computerViewer: () => session.computerViewer(),
            dispose: () => {
              open = false;
              google.check();
              session.dispose();
            },
          };
        },
      },
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((listening) => web!.server.once("listening", listening));
    const { port } = web.server.address() as AddressInfo;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
    await expect(page.getByTestId("bot-list")).toBeVisible();

    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
    await expect(page.getByTestId("connections")).toContainText("No connections yet");
    await page.getByRole("button", { name: "Add app", exact: true }).click();
    await page
      .getByTestId("connections-add")
      .getByRole("button", { name: /^Google/ })
      .click();
    const card = page.getByTestId("connections-sign-in");
    await card.getByRole("checkbox", { name: "Gmail" }).check();
    await card.getByRole("checkbox", { name: "Calendar" }).check();
    const continueGoogle = card.getByRole("button", { name: "Continue with Google" });

    // Cancelled while the browser is open: back at the choice, and nothing was connected.
    await continueGoogle.click();
    await expect(card).toContainText("Finish signing in with Google in your browser.");
    await expect.poll(() => opened.length).toBe(1);
    await card.getByRole("button", { name: "Cancel" }).click();
    await expect(continueGoogle).toBeVisible();
    expect(started.client.state.connections?.accounts).toEqual([]);

    // Finished in the browser: the account's page, every bot off.
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(2);
    await remote.browser.open(opened.at(-1)!);
    const account = page.getByTestId("connections-account");
    await expect(account.getByTestId("access-address")).toHaveText(DESK);
    await expect(account.getByTestId("access-said")).toHaveText(
      "Connected. All bot access is off.",
    );
    await expect(card).toHaveCount(0);

    // Disconnected while Google can't be reached: no bot can use it, and it can be finished.
    const { fake } = remote;
    fake.revokeStatus = 0;
    await page.getByRole("button", { name: "Manage Google" }).click();
    await page.getByRole("button", { name: /^Disconnect Google/ }).click();
    const ask = page.getByTestId("connections-disconnect");
    await expect(ask.getByRole("heading")).toHaveText(`Disconnect ${DESK}?`);
    await ask.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(account.getByRole("alert")).toHaveText(
      "Bots can no longer use this account. Google hasn't confirmed removal.",
    );
    const notice = account.getByTestId("access-notice");
    await expect(notice).toContainText("Google may still list Clawtrate");
    fake.revokeStatus = 200;
    await notice.getByRole("button", { name: "Remove", exact: true }).click();
    await ask.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(notice).toContainText("Account disconnected");
    expect(fake.revoked).toHaveLength(1);

    // Signed in again: the same account, connected.
    await notice.getByRole("button", { name: "Sign in again" }).click();
    await expect(card.getByRole("heading")).toHaveText(`Sign in to ${DESK} again`);
    await card.getByRole("checkbox", { name: "Calendar" }).check();
    await continueGoogle.click();
    await expect.poll(() => opened.length).toBe(3);
    await remote.browser.open(opened.at(-1)!);
    await expect(account.getByTestId("access-said")).toHaveText(
      "Connected. All bot access is off.",
    );
    await expect
      .poll(() => started.client.state.connections!.accounts.map(({ state }) => state))
      .toEqual(["connected"]);

    // Nothing the page was sent names where the browser went, or what came back from it.
    const shown = await page.content();
    for (const secret of [...fake.secrets, remote.browser.testOrigin])
      expect(shown).not.toContain(secret);
    expect(errors).toEqual([]);
  } finally {
    await web?.close().catch(() => {});
    await runtime?.stop().catch(() => {});
    await engine.close();
    await remote.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// "Set up a task" in Settings › Connections (#4249), on an engine of the check's own with the
// scripted agent, and Google played by a stand-in on this computer: two accounts and two bots. Each
// job turns on only the access it listed, for that bot on that account; sending stays as the owner
// set it; and a list the engine has moved on from turns nothing on. No real account is used and
// nothing leaves this computer.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { signInGoogle } from "../apps/desktop/src/host/google.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { ScriptedAgent } from "../packages/agents/src/index.ts";
import { createEngineClient, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";
import { settingsPage } from "./settings-page.ts";

const DESK = "desk@example.com";
const CLUB = "club@example.com";

test("#4249: setting up a task turns on what it listed for one bot on one account, and nothing from an old list", async ({
  page,
}) => {
  const errors: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), "set-up-task-"));
  const remote = await googleServer();
  const ownerSecret = randomBytes(48).toString("base64url");
  const owner = createEngineClient({
    credential: ownerSecret,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  let engine: Awaited<ReturnType<typeof startEngine>> | undefined;
  let runtime: EngineHostRuntime | undefined;
  let web: ReturnType<typeof startWebHost> | undefined;
  try {
    engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret,
      env: {},
      google: remote.google,
      agents: new Map([
        ["codex", new ScriptedAgent({ turns: [] })],
        ["claude", new ScriptedAgent({ turns: [] })],
      ]),
    });
    await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await expect.poll(() => owner.state.connection.status).toBe("connected");
    for (const address of [CLUB, DESK]) {
      remote.fake.address = address;
      remote.fake.subject = randomUUID();
      const signedIn = await signInGoogle(
        owner,
        { kind: "connection.connect", groups: ["mail", "calendar"] },
        { remote: false },
        new AbortController().signal,
        remote.browser,
      );
      expect(signedIn.kind).toBe("connected");
    }
    const made: string[] = [];
    for (const name of ["Wren", "Moss"]) {
      const { made: ids } = await owner.command("bot.create", {
        name,
        job: "Keeps the week in order.",
        agent: "codex",
        permissions: "full",
      });
      made.push(ids[0]!);
    }
    const [wren, moss] = made as [string, string];
    for (const id of made) await expect.poll(() => owner.bot(id)?.status === "ready").toBe(true);
    const account = (address: string) =>
      owner.state.connections!.accounts.find((each) => each.address === address)!;
    const desk = account(DESK).id;
    /** What the engine recorded for the bot on the account. */
    const recorded = (botId: string, address = DESK) =>
      account(address).bots.find((each) => each.botId === botId);
    /** The owner's change from another window. */
    const set = async (botId: string, capability: string, mode: string) => {
      const { sequence } = await owner.command("grant.set", {
        connectionId: desk,
        botId,
        capability,
        mode,
        reviewed: owner.state.connections!.reviewed,
      });
      await expect.poll(() => owner.state.connections!.reviewed).toBeGreaterThanOrEqual(sequence);
    };

    runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine.port, ownerSecret, engineId: engine.engineId, dropped() {} },
    })) as EngineHostRuntime;
    const token = createAccessToken();
    web = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((listening) => web!.server.once("listening", listening));
    const { port } = web.server.address() as AddressInfo;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
    await page.getByTestId("bot-list").getByRole("button", { name: "Moss", exact: true }).click();
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();

    const card = page.getByTestId("connections-task");
    const press = (name: string) => card.getByRole("button", { name, exact: true }).click();
    const bot = card.getByRole("button", { name: /^Bot: / });
    const address = card.getByRole("button", { name: /^Account: / });
    const said = page.getByTestId("access-said");
    const row = (ability: string) => card.getByTestId(`task-${ability}`);
    const reads = card.getByRole("switch", { name: "Read Gmail" });
    const begin = async (job: string, to: "Wren" | "Moss", reading = false) => {
      if (await page.getByRole("button", { name: "Back to Connections" }).isVisible())
        await page.getByRole("button", { name: "Back to Connections" }).click();
      await page.getByRole("button", { name: "Set up a task", exact: true }).click();
      await press(job);
      await pickFrom(bot, to);
      await pickFrom(address, DESK);
      if (reading) await reads.click();
      await press("Review access");
    };

    // The bot whose chat is open is chosen first. Wren gets drafts alone, on desk alone (#6667).
    await page.getByRole("button", { name: "Set up a task", exact: true }).click();
    await press("Prepare email drafts");
    await expect(bot).toHaveAccessibleName("Bot: Moss");
    await expect(reads).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await begin("Prepare email drafts", "Wren");
    await expect(row("draft")).toBeVisible();
    await expect(row("read")).toHaveCount(0);
    await press("Allow access");
    await expect(said).toHaveText("Access updated for Wren.");
    await expect(page.getByTestId("access-address")).toHaveText(DESK);
    await expect(page.getByRole("tab", { name: "Wren" })).toHaveAttribute("aria-selected", "true");
    await expect
      .poll(() => recorded(wren))
      .toEqual({ botId: wren, allowed: ["draft"], renew: [], stored: true });
    expect(recorded(moss)).toBeUndefined();
    expect(recorded(wren, CLUB)).toBeUndefined();

    // Set up again, there is nothing to turn on.
    await begin("Prepare email drafts", "Wren");
    await expect(card.getByTestId("task-all-on")).toHaveText(
      "Everything Wren needs is already on.",
    );
    await press("View settings");

    // Reading is added to it only once that is chosen.
    await begin("Prepare email drafts", "Wren", true);
    await expect(row("read")).toBeVisible();
    await expect(row("draft")).toHaveCount(0);
    await press("Allow access");
    await expect(said).toHaveText("Access updated for Wren.");
    await expect.poll(() => recorded(wren)?.allowed).toEqual(["read", "draft"]);
    expect(recorded(moss)).toBeUndefined();

    // Changed for another bot while the list was open: the engine refuses it once, nothing goes on,
    // and the next press is on the account as it is now.
    await begin("Check availability", "Wren");
    await set(moss, "send", "ask");
    await press("Allow access");
    await expect(card.getByRole("alert")).toHaveText("The bot or account has changed.");
    expect(recorded(wren)?.allowed).toEqual(["read", "draft"]);
    await press("Allow access");
    await expect(said).toHaveText("Access updated for Wren.");
    await expect.poll(() => recorded(wren)?.allowed).toEqual(["read", "draft", "calendar-read"]);

    // Turned on elsewhere while Moss's list was open: the list is shown again without it. Moss's
    // Ask to send stays.
    await begin("Prepare email drafts", "Moss", true);
    await expect(row("read")).toBeVisible();
    await set(moss, "read", "allow");
    await expect(card.getByTestId("task-note")).toHaveText(
      "This access changed while you were looking. Review it again.",
    );
    await expect(row("read")).toHaveCount(0);
    await expect(row("draft")).toBeVisible();
    await press("Allow access");
    await expect(said).toHaveText("Access updated for Moss.");
    await expect
      .poll(() => recorded(moss))
      .toMatchObject({ allowed: ["read", "draft"], send: "ask" });

    // Turned off as Wren's setup changed: missing again, and turned on again.
    await owner.command("bot.update", { botId: wren, agent: "claude" });
    await begin("Check availability", "Wren");
    await expect(row("calendar-read")).toContainText(
      "Turned off when Wren's setup changed. Once it's on, Wren reads without asking each time.",
    );
    // The bot's settings are written after the change; until then the engine takes no new Allow.
    await expect(async () => {
      await press("Allow access");
      await expect(said).toHaveText("Access updated for Wren.", { timeout: 1000 });
    }).toPass();
    await expect
      .poll(() => recorded(wren))
      .toMatchObject({ allowed: ["calendar-read"], renew: ["read", "draft"] });
    expect(errors).toEqual([]);
  } finally {
    owner.stop();
    await web?.close().catch(() => {});
    await runtime?.stop().catch(() => {});
    await engine?.close();
    await remote.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

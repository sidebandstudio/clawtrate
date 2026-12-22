// The first launch on the engine of an install that connected to an OpenClaw gateway on this Mac:
// a made-up data folder as the gateway build left it, read as the desktop app reads it, and a
// made-up OpenClaw home with one bot. The welcome says Clawtrate now runs the bots itself, This Mac
// comes first, and Bring them over brings the bot. The host is the desktop app's on an engine of
// its own in this process, served to the page by the web host; its scripted agents look signed in.
import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { readGatewayBefore } from "../apps/desktop/src/host/gateway-before.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { makeHome } from "../packages/import/test/make-home.ts";

/** The scripted agents, each signed in as the engine's look sees it. */
const signedIn = () =>
  new Map(
    [...scriptedAgents()].map(([kind, adapter]) => [
      kind,
      { ...adapter, look: async () => ({ found: true as const, signedIn: true }) },
    ]),
  );

test("an install that used a gateway on this Mac brings its bot over at its first launch", async ({
  page,
}) => {
  // One bot: the made-up home's second is left out of its settings.
  const made = makeHome();
  const settingsFile = join(made.dir, "openclaw.json");
  const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
  delete settings.agents.entries.research;
  writeFileSync(settingsFile, JSON.stringify(settings));
  const dir = mkdtempSync(join(tmpdir(), "gateway-first-"));
  // The data folder the gateway build left: its saved connection, to a gateway on this Mac.
  mkdirSync(join(dir, "data", "gateway"), { recursive: true });
  writeFileSync(
    join(dir, "data", "gateway", "state.json"),
    JSON.stringify({ connection: JSON.stringify({ url: "ws://127.0.0.1:18789", token: null }) }),
  );
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const before = readGatewayBefore(join(dir, "data"));
    expect(before).toEqual({ at: "here" });
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: {
        home: join(dir, "engine"),
        agents: signedIn(),
        env: {},
        importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
      },
    })) as EngineHostRuntime;
    stops.push(() => runtime.stop());
    // The desktop app's own page, with what its main process read of the data folder.
    const token = createAccessToken();
    const host = startWebHost({
      runtime: { ...runtime, info: { ...runtime.info, kind: "desktop", gatewayBefore: before! } },
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const { port } = host.server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);

    const where = page.getByTestId("where-bots-live");
    await expect(
      where.getByRole("heading", { name: "Clawtrate now runs your bots itself" }),
    ).toBeVisible();
    await expect(
      where.getByText("Bring your bots over with their chats. Your OpenClaw stays as it is."),
    ).toBeVisible();
    const here = where.locator('[data-machine="here"]');
    await expect(here).toContainText("Your OpenClaw gateway is here. Ready now.");
    await expect(where.locator("li[data-machine]").first()).toHaveAttribute("data-machine", "here");
    await here.getByRole("button", { name: /^Use this (Mac|computer)$/ }).click();

    const found = page.getByTestId("first-run").getByTestId("bring-found");
    // "this Mac" on a Mac, "this computer" on Linux.
    await expect(found).toContainText(/Found 1 in OpenClaw on this (Mac|computer)/);
    await found.getByRole("button", { name: "Bring them over" }).click();

    const sheet = page.getByTestId("bring-bots-over");
    await sheet.getByRole("button", { name: "Bring over" }).click();
    await expect(sheet.getByTestId("bring-bot")).toHaveText([/^Pebble/]);
    await sheet.getByRole("button", { name: /^Bring 1 bot over$/ }).click();
    await expect(sheet.getByTestId("bring-here")).toHaveText([/^Pebble.*Open$/], {
      timeout: 30_000,
    });
    await sheet.getByTestId("bring-here").getByRole("button", { name: "Open" }).click();
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: /^Pebble(,|$)/ }),
    ).toBeVisible();
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

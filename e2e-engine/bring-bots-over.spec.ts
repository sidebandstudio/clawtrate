// Bringing bots over on the engine, from a made-up OpenClaw home in a temporary folder: the first
// run, open by itself, says what it found, the sheet brings both bots over, and both are in the rail, the first one's
// main chat ending in the line where it was brought over. The host is the web host on an engine of
// its own in this process, which looks only in that home; its scripted agents look signed in.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { makeHome } from "../packages/import/test/make-home.ts";
import { pickFrom } from "../e2e/pick-from.ts";

/** The scripted agents, each signed in as the engine's look sees it. */
const signedIn = () =>
  new Map(
    [...scriptedAgents()].map(([kind, adapter]) => [
      kind,
      { ...adapter, look: async () => ({ found: true as const, signedIn: true }) },
    ]),
  );

/** A busy window can miss every state that showed the import running. */
async function missingProgress(page: Page) {
  await page.routeWebSocket(/\/bridge/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (typeof message === "string") {
        const frame = JSON.parse(message) as {
          state?: { engineImport?: { id: string } };
          patch?: { set?: { engineImport?: { id: string } } };
        };
        if (frame.state?.engineImport !== undefined) return;
        // A patch keeps the rest of what changed, so only the import's progress is left out.
        if (frame.patch?.set?.engineImport !== undefined) {
          delete frame.patch.set.engineImport;
          return ws.send(JSON.stringify(frame));
        }
      }
      ws.send(message);
    });
  });
}

/**
 * Brings the made-up home's two bots over, with the window's bridge as `bridge` makes it; `landed`
 * looks at the sheet once both are here, and leaves it where it found it; `opened` goes on from the
 * first bot's open chat.
 */
async function bringsBoth(
  page: Page,
  bridge?: (page: Page) => Promise<void>,
  landed?: (sheet: Locator) => Promise<void>,
  opened?: () => Promise<void>,
) {
  const made = makeHome();
  const dir = mkdtempSync(join(tmpdir(), "bring-"));
  const stops: (() => Promise<unknown>)[] = [];
  try {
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
    await bridge?.(page);
    await page.goto(`http://127.0.0.1:${port}/?token=${token}`);

    const found = page.getByTestId("first-run").getByTestId("bring-found");
    await expect(found).toContainText("Found 2 in OpenClaw");
    await found.getByRole("button", { name: "Bring them over" }).click();

    const sheet = page.getByTestId("bring-bots-over");
    // "this Mac" on a Mac, "this computer" on Linux.
    await expect(sheet.getByTestId("bring-source")).toContainText(/2 bots on this (Mac|computer)/);
    await sheet.getByRole("button", { name: "Bring over" }).click();
    await expect(sheet.getByRole("heading", { name: "From OpenClaw" })).toBeVisible();
    await expect(sheet.getByTestId("bring-bot")).toHaveText([/^Pebble/, /^Scout/]);
    await pickFrom(sheet.getByRole("button", { name: /^Runs on, Pebble: / }), "Codex");
    await pickFrom(sheet.getByRole("button", { name: /^Runs on, Scout: / }), "Claude Code");
    await expect(sheet.getByRole("radio", { name: "Let it work without asking" })).toBeChecked();
    await sheet.getByRole("button", { name: "Bring 2 bots over" }).click();
    await expect(sheet.getByRole("heading", { name: "2 bots are here" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(sheet.getByTestId("bring-here")).toHaveText([/^Pebble.*Open$/, /^Scout.*Open$/]);
    const { bots, accounts } = runtime.client.state;
    expect(
      bots.map((bot) => [
        bot.name,
        accounts.bindings.find((each) => each.botId === bot.id)?.provider,
      ]),
    ).toEqual([
      ["Pebble", "codex"],
      ["Scout", "claude"],
    ]);
    // #5850: nothing else was chosen, so both work without asking, as a new bot does.
    expect(bots.map((bot) => bot.permissions)).toEqual(["full", "full"]);
    await expect(sheet.getByRole("button", { name: "Undo" })).toHaveCount(1);
    await landed?.(sheet);
    await sheet.getByTestId("bring-here").first().getByRole("button", { name: "Open" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("first-run")).toHaveCount(0);

    const rail = page.getByTestId("bot-list");
    await expect(rail.getByRole("button", { name: /^Pebble(,|$)/ })).toBeVisible();
    await expect(rail.getByRole("button", { name: /^Scout(,|$)/ })).toBeVisible();
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("Standup at ten.")).toBeVisible();
    const line = transcript.getByTestId("fresh-start");
    await expect(line).toContainText("Brought over from OpenClaw on");
    await expect(line).toContainText("Pebble can read these messages when you ask.");
    await opened?.();
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

test("F-751: brings two bots over on different agents in one run and keeps the main chat's closing line", async ({
  page,
}) => {
  let starts = 0;
  page.on("websocket", (socket) => {
    if (!socket.url().includes("/bridge")) return;
    socket.on("framesent", ({ payload }) => {
      const frame = JSON.parse(payload.toString()) as { command?: { type: string } };
      if (frame.command?.type === "importStart") starts++;
    });
  });
  await bringsBoth(page);
  expect(starts).toBe(1);
});

test("#6695: a chat outside Main says where it was brought over from", async ({ page }) => {
  await bringsBoth(page, undefined, undefined, async () => {
    const rail = page.getByTestId("bot-list");
    await rail.getByRole("button", { name: /^Telegram(,|$)/ }).click();
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByText("Hi again")).toBeVisible();
    const line = transcript.getByTestId("fresh-start");
    await expect(line).toHaveCount(1);
    await expect(line).toContainText("Brought over from OpenClaw on");
    await expect(line).toContainText("Pebble can read these messages when you ask.");
  });
});

test("F-727: shows every item that stayed behind, where it was, under why", async ({ page }) => {
  await bringsBoth(page, undefined, async (sheet) => {
    await sheet.getByRole("button", { name: /things stayed behind$/ }).click();
    await expect(sheet.getByRole("heading", { name: "What stayed behind" })).toBeVisible();
    await sheet.getByRole("button", { name: "Show every item" }).click();
    await expect(sheet.getByRole("heading", { name: "Every item" })).toBeVisible();
    // The made-up home's links out of Pebble's workspace, by their paths in the home, each with
    // its bot's name, as two bots came over.
    const links = sheet
      .getByTestId("bring-items")
      .filter({ has: page.getByRole("heading", { name: "Links to files kept elsewhere" }) });
    await expect(links.getByTestId("bring-item")).toHaveText(
      [
        `${join("workspace", "memory", "linked.md")}\nPebble`,
        `${join("workspace", "secret.md")}\nPebble`,
      ],
      { useInnerText: true },
    );
    // A chat's pictures by the chat's title.
    await expect(
      sheet
        .getByTestId("bring-items")
        .filter({ has: page.getByRole("heading", { name: "Pictures and files inside messages" }) })
        .getByTestId("bring-item"),
    ).toHaveText(["Morning plans\nPebble"], { useInnerText: true });
    await sheet.getByRole("button", { name: "Back" }).click();
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet.getByRole("heading", { name: "2 bots are here" })).toBeVisible();
  });
});

test("ends the bringing over when the window never sees the import running", async ({ page }) => {
  await bringsBoth(page, missingProgress);
});

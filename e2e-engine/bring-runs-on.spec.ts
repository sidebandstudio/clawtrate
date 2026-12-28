// Bringing bots over on a computer with OpenCode alone, on a real engine of the test's own: from
// made-up OpenClaw and Hermes homes in temporary folders, through the first run and through
// Settings, with a provider connected, with only free models and with no agent at all. Its agents
// are scripted and nothing is installed, signed in or fetched. With CLAWTRATE_BRING_PICTURES set to
// a folder, each place is also saved there, dark, at 1440 wide and at phone width.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { ScriptedAgent, type AgentAdapter, type AgentLook } from "../packages/agents/src/index.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { makeHermesHome } from "../packages/import/test/hermes/make-hermes-home.ts";
import { makeHome, treeHash } from "../packages/import/test/make-home.ts";
import { settingsPage } from "./settings-page.ts";

const PICTURES = process.env.CLAWTRATE_BRING_PICTURES;
const SECRET = "owner-secret-e2e-bring-runs-on-made-up-5b1d";

type OnlyAgent =
  | "connected"
  | "free"
  | "none"
  | "paid default"
  | "free default"
  | "other free default"
  | "other free alone";
/** An OpenCode signed in to a provider that lists its free models too, with one of either default. */
const both = (freeDefault: boolean): AgentLook => {
  const model = { efforts: [], fast: false };
  return {
    found: true,
    signedIn: true,
    models: [
      { ...model, id: "studio/standard", name: "Studio Standard", isDefault: !freeDefault },
      { ...model, id: "opencode/demo-free", name: "Demo Free", isDefault: freeDefault, free: true },
    ],
  };
};
/** The same OpenCode once another free model is its default, Demo Free still listed or gone. */
const other = (keeps: boolean): AgentLook => {
  const model = { efforts: [], fast: false, isDefault: false, free: true };
  const demo = { ...model, id: "opencode/demo-free", name: "Demo Free" };
  return {
    found: true,
    signedIn: true,
    models: [
      { ...model, id: "studio/standard", name: "Studio Standard", free: false },
      { ...model, id: "opencode/other-free", name: "Other Free", isDefault: true },
      ...(keeps ? [demo] : []),
    ],
  };
};
const LOOKS: Record<OnlyAgent, AgentLook> = {
  connected: {
    found: true,
    signedIn: true,
    models: [{ id: "bravo/large", name: "Large", isDefault: true, efforts: [], fast: false }],
  },
  free: {
    found: true,
    onlyFree: true,
    models: [
      {
        id: "opencode/made-up-free",
        name: "Made up",
        isDefault: true,
        efforts: [],
        fast: false,
        free: true,
      },
    ],
  },
  none: { found: false },
  "paid default": both(false),
  "free default": both(true),
  "other free default": other(true),
  "other free alone": other(false),
};

const SOURCES = {
  openclaw: () => {
    const made = makeHome();
    return {
      root: made.root,
      from: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
      title: "From OpenClaw",
    };
  },
  hermes: () => {
    const made = makeHermesHome();
    return {
      root: made.root,
      from: { home: made.root, env: { HERMES_HOME: made.dir } },
      title: "From Hermes",
    };
  },
};

async function picture(page: Page, name: string) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  for (const [at, width, height] of [
    ["1440", 1440, 900],
    ["phone", 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(PICTURES, `${name}-dark-${at}.png`) });
  }
  await page.setViewportSize(size);
}

/**
 * The app on a computer whose one agent is OpenCode, as `only` says, and `source`'s made-up home.
 * `work` is given the way to turn its OpenCode into another, as a look finds it.
 */
async function withOpenCode(
  page: Page,
  source: keyof typeof SOURCES,
  only: OnlyAgent,
  work: (
    runtime: EngineHostRuntime,
    title: string,
    turn: (now: OnlyAgent) => Promise<void>,
  ) => Promise<void>,
) {
  let now = only;
  const made = SOURCES[source]();
  const before = treeHash(made.root);
  const dir = mkdtempSync(join(tmpdir(), "bring-runs-on-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  if (only !== "none") {
    writeFileSync(join(bin, "opencode"), "#!/bin/sh\nexit 3\n");
    chmodSync(join(bin, "opencode"), 0o755);
  }
  const adapter = (kind: string): AgentAdapter => {
    const scripted = () =>
      new ScriptedAgent({
        turns: [],
        capabilities: { modelPerSession: true, permissionModes: ["ask", "full-access"] },
      });
    return {
      kind,
      capabilities: () => scripted().capabilities(),
      look: async () => (kind === "opencode" ? LOOKS[now] : { found: false }),
      openSession: (input) => scripted().openSession(input),
    };
  };
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret: SECRET,
      agents: new Map(AGENTS.map((kind) => [kind, adapter(kind)])),
      env: { PATH: bin },
      importFrom: made.from,
      computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    });
    stops.unshift(() => engine.close());
    const runtime = (await startHostRuntime({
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
    stops.unshift(() => runtime.stop());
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
    await expect(page.getByTestId("first-run").getByTestId("bring-found")).toBeVisible();
    await work(runtime, made.title, async (next) => {
      now = next;
      await (runtime.client as EngineClient).call("agents.look", { fresh: true });
    });
    // Bringing bots over only reads them.
    expect(treeHash(made.root)).toEqual(before);
  } finally {
    for (const stop of stops) await stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
    rmSync(made.root, { recursive: true, force: true });
  }
}

/** The found home's bots, from the first run or, past it, from this computer's page in Settings. */
async function openBots(page: Page, from: "the first run" | "Settings", title: string) {
  if (from === "the first run")
    await page.getByTestId("first-run").getByRole("button", { name: "Bring them over" }).click();
  else {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("first-run")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Computers", exact: true }).click();
    await page.getByText("This device").click();
    await settingsPage(page).locator('[data-page="bring-bots-over"]').click();
  }
  const sheet = page.getByTestId("bring-bots-over");
  await sheet.getByRole("button", { name: "Bring over" }).click();
  await expect(sheet.getByRole("heading", { name: title })).toBeVisible();
  return sheet;
}

/** Every bot is ticked, and the press counts them all; how many they are. */
async function allCounted(sheet: Locator) {
  const boxes = sheet.getByRole("checkbox");
  const n = await boxes.count();
  expect(n).toBeGreaterThan(1);
  for (const box of await boxes.all()) await expect(box).toBeChecked();
  const press = sheet.getByRole("button", { name: `Bring ${n} bots over` });
  await expect(press).toBeVisible();
  return { n, press };
}

/** Presses it, and every bot is here on OpenCode. */
async function bringsAll(sheet: Locator, n: number, runtime: EngineHostRuntime) {
  await sheet.getByRole("button", { name: `Bring ${n} bots over` }).click();
  await expect(sheet.getByRole("heading", { name: `${n} bots are here` })).toBeVisible({
    timeout: 30_000,
  });
  const { bots, accounts } = runtime.client.state;
  expect(
    bots.map((bot) => accounts.bindings.find((each) => each.botId === bot.id)?.provider),
  ).toEqual(Array(n).fill("opencode"));
}

for (const source of ["openclaw", "hermes"] as const) {
  for (const from of ["the first run", "Settings"] as const)
    test(`#6462: with only a connected OpenCode, bots come over from ${source} through ${from}`, async ({
      page,
    }) => {
      await withOpenCode(page, source, "connected", async (runtime, title) => {
        const sheet = await openBots(page, from, title);
        const { n, press } = await allCounted(sheet);
        await expect(sheet.locator(".bring-word")).toHaveText(Array(n).fill("OpenCode"));
        await expect(sheet.getByTestId("bring-starts-on")).toContainText(
          "Large. Messages go to bravo.",
        );
        const first = sheet.getByRole("checkbox").first();
        await first.uncheck();
        await expect(sheet.getByRole("button", { name: /^Bring \d/ })).toHaveText(
          `Bring ${n - 1} ${n === 2 ? "bot" : "bots"} over`,
        );
        await first.check();
        await expect(press).toBeEnabled();
        await picture(page, `${source}-connected-${from === "Settings" ? "settings" : "first"}`);
        await bringsAll(sheet, n, runtime);
      });
    });

  test(`#6462: free models nobody turned on lead to setup, then wait for a choice on each bot from ${source}`, async ({
    page,
  }) => {
    await withOpenCode(page, source, "free", async (runtime, title) => {
      let sheet = await openBots(page, "Settings", title);
      let { n, press } = await allCounted(sheet);
      await expect(press).toBeDisabled();
      await expect(sheet.getByTestId("bring-next-step")).toContainText(
        "Choose its free models or connect a provider",
      );
      await picture(page, `${source}-free-off`);
      await sheet.getByRole("checkbox").first().uncheck();
      await sheet.getByRole("button", { name: "Set up OpenCode" }).click();
      await expect(sheet).toHaveCount(0);
      const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
      await row.getByRole("button", { name: "Use free models" }).click();
      sheet = await openBots(page, "the first run", title);
      // The bots chosen before setup are still the ones chosen.
      await expect(sheet.getByRole("checkbox").first()).not.toBeChecked();
      await sheet.getByRole("checkbox").first().check();
      ({ n, press } = await allCounted(sheet));
      // Turned on for the computer, and still nobody's choice for these bots.
      await expect(press).toBeDisabled();
      await expect(sheet.getByTestId("bring-free-models")).toContainText("anything private");
      await picture(page, `${source}-free-to-choose`);
      const picks = sheet.getByRole("button", { name: /^Runs on, / });
      await expect(picks).toHaveCount(n);
      for (const pick of await picks.all()) {
        await expect(press).toBeDisabled();
        await pickFrom(pick, "OpenCode");
      }
      await expect(press).toBeEnabled();
      await expect(sheet.getByTestId("bring-free-models")).toBeVisible();
      await picture(page, `${source}-free-chosen`);
      await bringsAll(sheet, n, runtime);
    });
  });

  test(`#6462: with no agent there, ticked bots from ${source} stay counted and setup is one press away`, async ({
    page,
  }) => {
    await withOpenCode(page, source, "none", async (runtime, title) => {
      const sheet = await openBots(page, "Settings", title);
      const { press } = await allCounted(sheet);
      await expect(press).toBeDisabled();
      await expect(sheet.getByTestId("bring-next-step")).toContainText("No agent is ready on");
      await picture(page, `${source}-no-agent`);
      await sheet.getByRole("button", { name: "Set up", exact: true }).click();
      await expect(sheet).toHaveCount(0);
      await expect(
        page.getByTestId("first-run").getByRole("heading", { name: "What your bots run on" }),
      ).toBeVisible();
      expect(runtime.client.state.bots).toEqual([]);
    });
  });
}

test("#6462: an OpenCode with paid models whose default turns free asks its owner, then for each bot", async ({
  page,
}) => {
  await withOpenCode(page, "openclaw", "paid default", async (runtime, title, turn) => {
    const starts = () => runtime.client.state.accounts.models.find((each) => each.today)?.today;
    const sheet = await openBots(page, "Settings", title);
    const { n, press } = await allCounted(sheet);
    await expect(press).toBeEnabled();
    await turn("free default");
    await expect.poll(starts).toBe("Demo Free");
    await picture(page, "mixed-turned-free");
    await expect(press).toBeDisabled();
    await expect(sheet.getByTestId("bring-free-off")).toContainText("Demo Free · Free.");
    await sheet.getByRole("button", { name: "Enable free models" }).click();
    await expect(sheet.getByTestId("bring-free-off")).toHaveCount(0);
    // On for the computer, and still nobody's choice for these bots.
    await expect(press).toBeDisabled();
    await expect(sheet.getByTestId("bring-free-models")).toContainText("Demo Free");
    await picture(page, "mixed-to-choose");
    const picks = sheet.getByRole("button", { name: /^Runs on, / });
    await picks.first().click();
    await picture(page, "mixed-menu");
    await page.keyboard.press("Escape");
    for (const pick of await picks.all()) await pickFrom(pick, "OpenCode");
    await expect(press).toBeEnabled();
    await picture(page, "mixed-chosen");
    await turn("paid default");
    await expect(press).toBeDisabled();
    await expect(sheet.getByTestId("bring-next-step")).toContainText(
      `Choose what ${n} bots run on`,
    );
    await turn("free default");
    await expect(press).toBeEnabled();
    expect(runtime.client.state.bots).toEqual([]);
    await bringsAll(sheet, n, runtime);
    expect(runtime.client.state.accounts.bindings.map((each) => each.model)).toEqual(
      Array(n).fill("opencode/demo-free"),
    );
  });
});

for (const source of ["openclaw", "hermes"] as const)
  test(`#6462: bots from ${source} never land on a model that became the default after the press`, async ({
    page,
  }) => {
    await withOpenCode(page, source, "free default", async (runtime, title, turn) => {
      const client = runtime.client as EngineClient;
      await client.command("settings.set", { freeModels: true });
      // The press has left the app, and the engine finds the change before it has the start.
      const { commandOnce } = client;
      const onTheWay = (next: OnlyAgent) => {
        client.commandOnce = async (...args) => {
          client.commandOnce = commandOnce;
          await turn(next);
          return commandOnce.apply(client, args);
        };
      };
      const models = () => client.state.accounts.bindings.map((each) => each.model);
      let sheet = await openBots(page, "Settings", title);
      const { n } = await allCounted(sheet);
      const choose = async () => {
        for (const pick of await sheet.getByRole("button", { name: /^Runs on, / }).all())
          await pickFrom(pick, "OpenCode");
      };
      await choose();
      onTheWay("other free alone");
      await sheet.getByRole("button", { name: `Bring ${n} bots over` }).click();
      await expect(sheet).toContainText(
        "No bots came over. OpenCode no longer lists opencode/demo-free. Look again before you choose.",
      );
      expect(client.state.bots).toEqual([]);
      await picture(page, `${source}-changed-on-the-way`);
      await sheet.getByRole("button", { name: "Done" }).click();
      sheet = await openBots(page, "Settings", title);
      await expect(sheet.getByTestId("bring-free-models")).toContainText("Other Free");
      await turn("free default");
      await expect(sheet.getByTestId("bring-free-models")).toContainText("Demo Free");
      await choose();
      onTheWay("other free default");
      await bringsAll(sheet, n, runtime);
      expect(models()).toEqual(Array(n).fill("opencode/demo-free"));
    });
  });

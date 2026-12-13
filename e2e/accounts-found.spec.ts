// Accounts found for the person, against the gateway's real finder (`openclaw.setup.detect`): a
// gateway's finder finds the scripted Claude Code stand-in, installed as a package as the gateway's
// activation needs it: a bot's Connect an account offers its sign-in on Claude's tile, and the press
// switches the bot through the gateway (#934). Held from the gateway suite until its engine
// end-to-end replacement lands.
//
// The finder runs every agent tool's version check it can find and, on macOS, the Codex inside
// apps under /Applications: on a person's computer those are their own, signed-in tools. So this
// spec runs only on a GitHub-hosted Linux runner, which GitHub discards after the job, and is
// skipped everywhere else.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callGateway, openInstance } from "../tools/dev-gateway/src/cli.ts";
import { newRunId, ownIdentity, processIdentity } from "../tools/dev-gateway/src/state-guard.ts";
import type { BridgeServerMessage } from "../packages/core/src/bridge.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import {
  devGateway,
  FORBIDDEN_PORTS,
  listInstances,
  resetInstance,
  startHost,
} from "./global-setup.ts";
import { cleanUp, saveRecord, TEMP_PREFIX, type RunRecord } from "./run-record.ts";

const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");

const hosted =
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
  process.platform === "linux";

test.skip(!hosted, "runs the gateway's finder, so only on a GitHub-hosted Linux runner");

/** One command to the preview host on a bridge socket of the test's own. */
function hostCommand(page: Page, command: Record<string, unknown>) {
  return page.evaluate(
    (command) =>
      new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://${location.host}/bridge`);
        const timer = setTimeout(() => reject(new Error("no answer in 15 s")), 15_000);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; id?: string };
          if (message.type === "hello")
            socket.send(JSON.stringify({ type: "command", id: "test", command }));
          else if (message.id === "test") {
            clearTimeout(timer);
            socket.close();
            resolve();
          }
        };
        socket.onerror = () => reject(new Error("Could not reach the preview host"));
      }),
    command,
  );
}

/** A run of the test's own, recorded before anything starts, with one instance and a folder. */
function newRun(): RunRecord {
  const run = randomBytes(4).toString("hex");
  // Each name is written out whole: a run cut short is recovered only by a suffix in
  // INSTANCE_SUFFIXES, and e2e-record.test.ts reads them from here.
  const name = `e2e-${run}-claude`;
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: ownIdentity() },
    instances: [{ name, runId: newRunId() }],
    host: null,
    dirs: [mkdtempSync(join(tmpdir(), TEMP_PREFIX))],
  };
  saveRecord(RECORDS, record);
  return record;
}

/** The run's gateway, started with the folder `standIns` makes first on its PATH. */
function startGateway(
  record: RunRecord,
  standIns: (dir: string) => void,
  ...flags: string[]
): ReturnType<typeof openInstance> {
  const instance = record.instances[0]!.name;
  const dir = join(record.dirs[0]!, "stand-ins");
  mkdirSync(dir);
  standIns(dir);
  process.env.DEV_GATEWAY_STAND_INS = dir;
  try {
    process.stdout.write(
      devGateway(instance, "start", "--run-id", record.instances[0]!.runId, ...flags),
    );
  } finally {
    delete process.env.DEV_GATEWAY_STAND_INS;
  }
  const running = listInstances().find((row) => row.name === instance);
  expect(running?.gatewayRunning).toBe(true);
  for (const port of [running!.providerPort, running!.gatewayPort])
    if (port === null || FORBIDDEN_PORTS.includes(port)) throw new Error("Unsafe test port");
  return openInstance(instance);
}

/** Polls the gateway's finder until it lists every one of `kinds`. */
async function finderFinds(dev: ReturnType<typeof openInstance>, kinds: string[]) {
  let listed: string[] = [];
  await expect
    .poll(
      async () => {
        const found = await callGateway<{ candidates: { kind: string }[] }>(
          dev,
          "openclaw.setup.detect",
          {},
        ).catch(() => ({ candidates: [] }));
        listed = found.candidates.map((each) => each.kind);
        return kinds.every((k) => listed.includes(k));
      },
      { timeout: 120_000, intervals: [2000] },
    )
    .toBe(true);
  process.stdout.write(`the finder found ${listed.join(", ")}\n`);
}

/**
 * The preview host, told to ask the finder, and the page on it, paired and given admin. Returns
 * the latest state the host sent.
 */
async function openWithAdmin(page: Page, record: RunRecord): Promise<() => ClawtrateState | null> {
  const instance = record.instances[0]!.name;
  let latest: ClawtrateState | null = null;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/bridge") return;
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(payload.toString()) as BridgeServerMessage;
      if (message.type === "state") latest = message.state;
    });
  });
  record.hostPending = true;
  saveRecord(RECORDS, record);
  // The finder is asked of a development gateway only by a host told to.
  const started = startHost(instance, process.env.CLAWTRATE_E2E_STATIC!, record.dirs[0]!, {
    env: { CLAWTRATE_DEV_FINDER: "1" },
  });
  const alive = processIdentity(started.host.pid!);
  if (alive.state !== "alive") {
    started.url.catch(() => {});
    started.gated.abort();
    throw new Error("Could not record the preview host");
  }
  record.host = { pid: started.host.pid!, identity: alive.identity };
  delete record.hostPending;
  saveRecord(RECORDS, record);
  started.gated.release();

  await page.goto(await started.url);
  const approve = () =>
    expect.poll(() => devGateway(instance, "approve"), { timeout: 60_000 }).toMatch(/^Approved /m);
  await page.getByRole("button", { name: "Use the development gateway" }).click();
  await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
    timeout: 30_000,
  });
  await approve();
  await expect(page.getByTestId("bot").first()).toBeVisible({ timeout: 30_000 });
  await hostCommand(page, { type: "requestAccess", tier: "admin" });
  await approve();
  return () => latest;
}

test("a bot's Claude tile switches it to the Claude Code the finder found", async ({ page }) => {
  test.setTimeout(420_000);
  const record = newRun();
  try {
    // The scripted Claude Code, as a package with `claude` linked to it: the gateway's activation
    // runs only a program it can bind to one installed package.
    const dev = startGateway(record, (dir) => {
      const pkg = join(dir, "claude-code");
      mkdirSync(pkg);
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.120", type: "module" }),
      );
      copyFileSync(
        join(import.meta.dirname, "../tools/dev-gateway/src/claude-code-stand-in.mjs"),
        join(pkg, "cli.mjs"),
      );
      chmodSync(join(pkg, "cli.mjs"), 0o755);
      symlinkSync("claude-code/cli.mjs", join(dir, "claude"));
      symlinkSync(process.execPath, join(dir, "node"));
    });
    type Config = {
      hash: string;
      config: { agents: { entries: Record<string, Record<string, unknown>> } };
    };
    const otto = async () =>
      (await callGateway<Config>(dev, "config.get", {})).config.agents.entries.otto ?? {};
    // A gateway that names no Anthropic model refuses its first activation (its plugin would need a
    // restart), so another bot names one first (docs/research/claude-code-sign-in.md).
    const before = await callGateway<Config>(dev, "config.get", {});
    await callGateway(dev, "config.patch", {
      raw: JSON.stringify({
        agents: { entries: { marlow: { model: "anthropic/claude-sonnet-5-5" } } },
      }),
      baseHash: before.hash,
    });
    await expect
      .poll(
        async () =>
          (await callGateway<Config>(dev, "config.get", {}).catch(() => null))?.config.agents
            .entries.marlow?.model,
        { timeout: 60_000, intervals: [1000] },
      )
      .toBe("anthropic/claude-sonnet-5-5");
    const ottoBefore = await otto();
    await finderFinds(dev, ["claude-cli"]);

    const latest = await openWithAdmin(page, record);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Otto\b/ })
      .click();
    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("button", { name: /^Account: / }).click();
    const settings = page.getByTestId("bot-settings");
    // The development gateway's Otto has no model of his own, so his Account page offers a choice.
    expect(ottoBefore.model).toBeUndefined();
    await settings.getByRole("button", { name: "Choose an account" }).click();
    await settings.getByRole("button", { name: /^Connect an account/ }).click();
    await expect
      .poll(() => latest()?.accounts.found?.claudeCode ?? null, { timeout: 60_000 })
      .toBe("claude-cli/claude-opus-5-5");
    await settings
      .getByRole("list", { name: "Providers" })
      .getByRole("button", { name: /^Claude\b/ })
      .click();
    const offer = settings.getByRole("button", { name: /^Use Claude Code's sign-in/ });
    await expect(offer).toContainText("Found on");
    await offer.click();
    await settings.getByRole("button", { name: "Use", exact: true }).click();
    await expect(settings.getByRole("heading", { name: "Switched to Claude Code" })).toBeVisible({
      timeout: 150_000,
    });
    const switched = await otto();
    expect(switched.model).toBe("anthropic/claude-opus-5-5");
    expect(switched.models).toEqual({
      "anthropic/claude-opus-5-5": { agentRuntime: { id: "claude-cli" } },
    });
    await expect(settings.getByTestId("model-change")).toContainText("Otto now uses");
    await expect(settings.getByRole("button", { name: "Undo" })).toHaveCount(0);
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});

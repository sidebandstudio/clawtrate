// Accounts found for the person, against the gateway's real finder (`openclaw.setup.detect`): a
// fresh gateway whose own environment has a made-up Anthropic key (the config's `env.vars`, which
// OpenClaw applies to its process on every config read), whose `PATH` starts with a stand-in
// `codex` and a stand-in `claude` that both answer `--version`, and whose own home has a made-up
// Codex sign-in file. First setup's Connect an account then offers the key and Codex above the
// providers, under the gateway's name, never Claude Code, and never as ready.
//
// One press then connects a found key for the bot being made, by the gateway's real activation
// (`openclaw.setup.activate`): a made-up OpenAI key in the same environment, with the gateway's
// `openai` provider pointed at the instance's own scripted model, so the activation's live request
// reaches no real provider. The gateway's config read before and after may differ only in the new
// bot's own entry and the model added to `agents.defaults.models` where that list exists.
//
// The finder runs every agent tool's version check it can find and, on macOS, the Codex inside
// apps under /Applications: on a person's computer those are their own, signed-in tools. So this
// spec runs only on a GitHub-hosted Linux runner, which GitHub discards after the job, and is
// skipped everywhere else.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callGateway, openInstance } from "../tools/dev-gateway/src/cli.ts";
import { gatewayHome } from "../tools/dev-gateway/src/env.ts";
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
/** A made-up key, of no provider's form. */
const KEY = `made-up-anthropic-${randomBytes(6).toString("hex")}`;
const OPENAI_KEY = `made-up-openai-${randomBytes(6).toString("hex")}`;
/** The model OpenClaw's finder names for an OpenAI key in the environment. */
const OPENAI_MODEL = "gpt-6-astra";

type Config = Record<string, unknown>;

/** Every leaf of a config, by its dotted path: arrays are leaves. */
function leaves(value: unknown, path = "", out = new Map<string, string>()): Map<string, string> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value))
      leaves(child, path ? `${path}.${key}` : key, out);
  } else out.set(path, JSON.stringify(value));
  return out;
}

/** The paths whose values differ between two configs. */
function changed(before: Config, after: Config): string[] {
  const a = leaves(before);
  const b = leaves(after);
  return [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key)).sort();
}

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

test("first setup offers the key and the Codex the gateway's finder found", async ({ page }) => {
  test.setTimeout(420_000);
  const run = randomBytes(4).toString("hex");
  const record: RunRecord = {
    run,
    runner: { pid: process.pid, identity: ownIdentity() },
    instances: [{ name: `e2e-${run}-found`, runId: newRunId() }],
    host: null,
    dirs: [mkdtempSync(join(tmpdir(), TEMP_PREFIX))],
  };
  saveRecord(RECORDS, record);
  const instance = record.instances[0]!.name;
  try {
    // The stand-ins, first on the gateway's PATH: each answers `--version` and nothing else.
    const standIns = join(record.dirs[0]!, "stand-ins");
    mkdirSync(standIns);
    for (const tool of ["codex", "claude"]) {
      writeFileSync(
        join(standIns, tool),
        `#!/bin/sh\n[ "$1" = "--version" ] && { echo "${tool} 0.0.0-stand-in"; exit 0; }\nexit 1\n`,
      );
      chmodSync(join(standIns, tool), 0o755);
    }
    process.env.DEV_GATEWAY_STAND_INS = standIns;
    try {
      process.stdout.write(
        devGateway(instance, "start", "--run-id", record.instances[0]!.runId, "--first-bot"),
      );
    } finally {
      delete process.env.DEV_GATEWAY_STAND_INS;
    }
    const running = listInstances().find((row) => row.name === instance);
    expect(running?.gatewayRunning).toBe(true);
    for (const port of [running!.providerPort, running!.gatewayPort])
      if (port === null || FORBIDDEN_PORTS.includes(port)) throw new Error("Unsafe test port");
    const dev = openInstance(instance);

    // A Codex sign-in saved in the gateway's own home, made up, as Codex writes `auth.json`.
    const codexHome = join(gatewayHome(dev.stateDir), ".codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      join(codexHome, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: "made-up-access", refresh_token: "made-up-refresh" },
      }),
    );
    // The keys, in the gateway's own environment.
    for (const [name, value] of [
      ["ANTHROPIC_API_KEY", KEY],
      ["OPENAI_API_KEY", OPENAI_KEY],
    ]) {
      const set = await dev.runner.run(["config", "set", `env.vars.${name}`, value!]);
      expect(set.status, set.stderr).toBe(0);
    }
    // The gateway's OpenAI provider, on the instance's own scripted model: the activation's live
    // request goes there and nowhere else.
    await expect
      .poll(
        async () => {
          const read = await callGateway<{ hash: string }>(dev, "config.get", {});
          const patch = {
            models: {
              providers: {
                openai: {
                  baseUrl: `http://127.0.0.1:${running!.providerPort}/v1`,
                  api: "openai-completions",
                  models: [
                    {
                      id: OPENAI_MODEL,
                      name: "Scripted stand-in",
                      reasoning: true,
                      input: ["text"],
                      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                      contextWindow: 128000,
                      maxTokens: 8192,
                    },
                  ],
                },
              },
            },
          };
          return callGateway(dev, "config.patch", {
            raw: JSON.stringify(patch),
            baseHash: read.hash,
          }).then(
            () => true,
            () => false,
          );
        },
        { timeout: 60_000, intervals: [2000] },
      )
      .toBe(true);

    // The real finder sees all three; the app is checked against what it answered.
    let kinds: string[] = [];
    await expect
      .poll(
        async () => {
          const found = await callGateway<{ candidates: { kind: string }[] }>(
            dev,
            "openclaw.setup.detect",
            {},
          ).catch(() => ({ candidates: [] }));
          kinds = found.candidates.map((each) => each.kind);
          return ["anthropic-api-key", "openai-api-key", "codex-cli", "claude-cli"].every((k) =>
            kinds.includes(k),
          );
        },
        { timeout: 120_000, intervals: [2000] },
      )
      .toBe(true);
    process.stdout.write(`the finder found ${kinds.join(", ")}\n`);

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
      expect
        .poll(() => devGateway(instance, "approve"), { timeout: 60_000 })
        .toMatch(/^Approved /m);
    await page.getByRole("button", { name: "Use the development gateway" }).click();
    await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
      timeout: 30_000,
    });
    await approve();
    await expect(page.getByTestId("bot")).toHaveCount(1, { timeout: 30_000 });
    await hostCommand(page, { type: "requestAccess", tier: "admin" });
    await approve();

    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "Connect an account" })).toBeVisible({
      timeout: 30_000,
    });
    // The providers show whether or not the finder has answered; the found rows come first.
    await expect(dialog.getByRole("list", { name: "Providers" })).toBeVisible();
    const found = dialog.getByTestId("found");
    await expect(found).toBeVisible({ timeout: 60_000 });
    await expect(found.locator("[data-found]")).toHaveCount(3);
    await expect(found.locator('[data-found="anthropic-api-key"]')).toHaveText(
      /^\s*Anthropic\s*API key\s*$/,
    );
    await expect(found.locator('[data-found="codex-cli"]')).toHaveText(/^\s*OpenAI\s*Codex\s*$/);
    await expect(dialog.getByRole("heading", { name: /^Found on / })).toBeVisible();
    await expect(found.locator('[data-found="claude-cli"]')).toHaveCount(0);
    await expect(found).not.toContainText(/Claude Code|connected|ready|signed in/i);
    const rows = (latest as ClawtrateState | null)?.accounts.found?.rows ?? [];
    expect(rows.map((row) => row.kind).sort()).toEqual([
      "anthropic-api-key",
      "codex-cli",
      "openai-api-key",
    ]);
    // A found row is a hint: nothing about it is an account the gateway lists.
    expect((latest as ClawtrateState | null)?.accounts.accounts).toEqual([]);

    // Pressed, a found key is the bot's account; Create bot makes the bot and connects the key
    // for it alone, by the gateway's own activation.
    await found.locator('[data-found="openai-api-key"]').click();
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
    await expect(dialog.getByText("Uses OpenAI API key.")).toBeVisible();
    const before = (await callGateway<{ config: Config }>(dev, "config.get", {})).config;
    await dialog.getByRole("button", { name: "Create bot" }).click();
    await expect
      .poll(() => (latest as ClawtrateState | null)?.accounts.creation?.status ?? null, {
        timeout: 150_000,
      })
      .toBe("created");
    const botId = (latest as ClawtrateState | null)!.accounts.creation!.botId!;
    const after = (await callGateway<{ config: Config }>(dev, "config.get", {})).config;
    const agents = (config: Config) => config.agents as Config;
    const defaults = (config: Config) => agents(config).defaults as Config;
    const listed = defaults(before).models !== undefined;
    const outside = changed(before, after).filter(
      (path) =>
        !path.startsWith(`agents.entries.${botId}.`) &&
        !path.startsWith("meta.") &&
        !(listed && path.startsWith(`agents.defaults.models.openai/${OPENAI_MODEL}`)),
    );
    process.stdout.write(`config changed: ${changed(before, after).join(", ")}\n`);
    expect(outside).toEqual([]);
    // The bot runs on the key's model; the gateway's own default route is as it was.
    const entry = (agents(after).entries as Record<string, Config>)[botId]!;
    expect((entry.model as Config).primary).toBe(`openai/${OPENAI_MODEL}`);
    expect(defaults(after).model).toEqual(defaults(before).model);
  } finally {
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  }
});

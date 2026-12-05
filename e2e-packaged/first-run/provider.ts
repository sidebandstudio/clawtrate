import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import {
  accountProviders,
  saveAccountCommand,
  SCRIPTED_ACCOUNTS,
} from "../../tools/dev-gateway/src/accounts.ts";
import { MODEL_ID } from "../../tools/dev-gateway/src/env.ts";
import { startFakeProvider } from "../../tools/dev-gateway/src/fake-provider.ts";
import type { RequestRecord } from "../../tools/dev-gateway/src/scripted-accounts.ts";
import { ACCOUNT_SAVE_PATIENCE_MS, saveWithPatience, writeOnce } from "./patience.ts";
import type { FixtureNote } from "./public-result.ts";

export const SCRIPTED_REPLY = "This is the scripted development model.";

/**
 * The this-Mac job's model also takes pictures, which OpenClaw needs before it offers the
 * `computer` tool (`FIRST_RUN_THIS_MAC=1`); the walk's own job keeps it as it was.
 */
function withPictures<T>(provider: T): T {
  if (process.env.FIRST_RUN_THIS_MAC !== "1") return provider;
  const shaped = provider as { models?: { input?: string[] }[] };
  return {
    ...shaped,
    models: shaped.models?.map((model) => ({ ...model, input: ["text", "image"] })),
  } as T;
}

export async function successfulScriptedRequests(server: Server): Promise<number> {
  const { port } = server.address() as AddressInfo;
  const reply = await fetch(`http://127.0.0.1:${port}/scripted/requests`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!reply.ok) throw new Error("The scripted provider did not return its request receipt.");
  const { requests } = (await reply.json()) as { requests: RequestRecord[] };
  return requests.filter(
    ({ account, model, status }) =>
      account === SCRIPTED_ACCOUNTS[0]!.id && model === MODEL_ID && status === 200,
  ).length;
}

export async function scriptedProvider(
  profile: string,
  appData: string,
  note: (id: FixtureNote) => void,
) {
  const configFile = join(profile, "openclaw.json");
  if (!lstatSync(profile).isDirectory() || !lstatSync(configFile).isFile()) {
    throw new Error("The installed profile has no regular gateway config.");
  }
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  if (config.gateway?.mode !== "local" || config.gateway?.bind !== "loopback") {
    throw new Error("The installed gateway is not configured for loopback.");
  }
  const account = SCRIPTED_ACCOUNTS[0]!;

  const server = startFakeProvider({ port: 0 });
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
    if (!health.ok) throw new Error("The scripted provider did not answer its health check.");
    note("provider-started");

    /** Advertises the scripted model. The proxy setting makes the gateway restart for it. */
    function applyConfig() {
      const current = JSON.parse(readFileSync(configFile, "utf8"));
      if (current.gateway?.mode !== "local" || current.gateway?.bind !== "loopback") {
        throw new Error("The installed gateway is no longer configured for loopback.");
      }
      const next = {
        ...current,
        proxy: { proxyUrl: base },
        update: { ...current.update, checkOnStart: false },
        models: {
          ...current.models,
          mode: "merge",
          providers: {
            ...current.models?.providers,
            [account.provider]: withPictures(accountProviders(port)[account.provider]),
          },
        },
      };
      // Atomic replacement lets OpenClaw's config watcher see a complete file.
      const staged = join(profile, ".first-run-config.json");
      writeFileSync(staged, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(staged, configFile);
      note("config-written");
    }

    // Use the same fake account as the development gateway. Its key takes
    // the gateway's normal save path, so a new bot sees the shared account.
    const installed = join(appData, "openclaw", "bin", "openclaw");
    const env = { HOME: dirname(profile), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };

    /**
     * One try of the save: the installed `openclaw models auth paste-api-key`, which reads the
     * config, writes the profile to the auth store under its lock, updates the config and asks
     * the running gateway to refresh. Its key goes on stdin; its output stays on the runner.
     * `writeOnce` settles only once this writer has closed, ending it through its own handle.
     */
    function saveOnce(timeoutMs: number, signal: AbortSignal) {
      const { args, stdin } = saveAccountCommand(account);
      return writeOnce(
        () =>
          spawn(installed, ["--profile", "clawtrate", ...args], {
            env,
            stdio: ["pipe", "ignore", "pipe"],
          }),
        stdin,
        timeoutMs,
        signal,
      );
    }

    /**
     * Saves the account while the gateway restarts, trying again while a try fails, for as long
     * as the walk waits for the gateway to return, until `signal` cancels it. Resolves to the
     * number of tries.
     */
    async function saveAccount(signal: AbortSignal) {
      let noted = false;
      const tries = await saveWithPatience(
        saveOnce,
        performance.now() + ACCOUNT_SAVE_PATIENCE_MS,
        () => {
          if (!noted) note("account-save-retried");
          noted = true;
        },
        { signal },
      );
      note("account-saved");
      return tries;
    }
    return { server, applyConfig, saveAccount };
  } catch (error) {
    server.close();
    throw error;
  }
}

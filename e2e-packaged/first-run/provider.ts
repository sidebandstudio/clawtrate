import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
import { SAVE_ATTEMPT_MS, saveFailure, type SaveAttempt, type SaveExit } from "./account-save.ts";
import type { FixtureNote } from "./public-result.ts";

export const SCRIPTED_REPLY = "This is the scripted development model.";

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
  /** A runner-only file for the save command's own words. */
  privateLog: string,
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
            [account.provider]: accountProviders(port)[account.provider],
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

    /** Runs the save command once. Its key goes on stdin; its words go to `privateLog` only. */
    async function attemptSave(): Promise<SaveAttempt> {
      const { args, stdin } = saveAccountCommand(account);
      const began = performance.now();
      let output = "";
      let limited = false;
      const writer = spawn(installed, ["--profile", "clawtrate", ...args], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const limit = setTimeout(() => {
        limited = true;
        writer.kill("SIGKILL");
      }, SAVE_ATTEMPT_MS);
      const keep = (chunk: Buffer) => {
        if (output.length < 65_536) output += chunk.toString("utf8");
      };
      writer.stdout.on("data", keep);
      writer.stderr.on("data", keep);
      const ended = await new Promise<{
        exit: SaveExit;
        status: number | null;
        signal: string | null;
      }>((resolve) => {
        writer.once("error", (error) => {
          output += `${error.message}\n`;
          resolve({
            exit: writer.pid === undefined ? "not-started" : "code",
            status: null,
            signal: null,
          });
        });
        // A command that exits before reading its input closes the pipe; its status says why.
        writer.stdin.once("error", () => undefined);
        writer.once("close", (status, signal) =>
          resolve({
            exit: limited ? "limit" : signal ? "signal" : "code",
            status,
            signal,
          }),
        );
        writer.stdin.end(stdin);
      });
      clearTimeout(limit);
      if (writer.exitCode === null && writer.signalCode === null) writer.kill("SIGKILL");
      const failure = saveFailure({ ...ended, output });
      try {
        appendFileSync(
          privateLog,
          `save: ${ended.exit} status ${ended.status} signal ${ended.signal} after ${Math.round(performance.now() - began)} ms (${failure ?? "saved"})\n${output}\n`,
        );
      } catch {
        // The words are a convenience; the attempt's result stands without them.
      }
      if (failure === null) note("account-saved");
      return { ...ended, failure };
    }
    return { server, applyConfig, attemptSave };
  } catch (error) {
    server.close();
    throw error;
  }
}

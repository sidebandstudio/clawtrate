// pnpm preview:web [--instance <name>] [--port 5310] [--host 0.0.0.0] [--offer-unreleased]
// pnpm preview:web --gateway [--dev-gateway] [--no-access-token] [--instance <name>]
//                  [--port 5310] [--host 0.0.0.0] [--data-dir <dir>] [--read-only]
//                  [--setup-look --setup-sandbox <file>]
//                  (--host is 127.0.0.1 by default with --no-access-token)
// pnpm preview:web --private [--rotate-access-secret] [--public-origin https://host[:port]]
//                  [--port 5310] [--host 127.0.0.1] [--data-dir <dir>] [--read-only]
//
// Serves the Clawtrate renderer to a browser on another machine.
// By default it runs the engine in this process, in the `engine` folder of the
// instance's run folder, with scripted agents only: no agent program runs.
// `--engine` (or CLAWTRATE_ENGINE=1) asks for that default and refuses a gateway's flags.
// With CLAWTRATE_KEPT_CHECK, a test profile's folder, the engine's end-to-end specs
// check a machine's kept view across a restart (kept-check.ts).
//
// The gateway mode is being removed. It runs only when asked: `--gateway`, or any of
// `--dev-gateway`, `--no-access-token`, `--read-only`, `--setup-look`, `--private` or
// `--data-dir` (mode.ts). The gateway connection, the device key and pairing then stay
// in this process.
// `--instance` (or CLAWTRATE_DEV_INSTANCE) selects the development instance
// whose gateway the development-only modes accept; the default instance otherwise.
// `--read-only` pins the connection to the read tier: the interface shows the
// read-only conversation and never offers to ask for more access.
// `--setup-look` shows the first screen of setup and lets "This computer" look
// on the computer running this host, which is not the viewer's: it is off by
// default, runs only in the sandbox `--setup-sandbox` names, keeps its data in
// that sandbox's run folder, never resumes a saved gateway, and never pairs,
// since this host has no dialog of its own to ask first (docs/decisions.md).
// `--private` keeps one access secret in the data folder instead of a token per
// start, so the bare URL stays the bookmark across restarts; browsers sign in
// with the secret. It listens on loopback only (access.ts).

import { readFileSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  devRunDir,
  readDevConnection,
  selectInstance,
  startHostRuntime,
  type EngineHostRuntime,
  type HostRuntime,
} from "../host/runtime.ts";
import { createAccessToken, startWebHost } from "./server.ts";
import { listenChoice, loadAccessSecret, type PrivateAccess } from "./access.ts";
import { setupLookChoice } from "./setup-look.ts";
import { hostMode } from "./mode.ts";
import { scriptedAgents } from "../engine/scripted-agents.ts";
import { offerUnreleased } from "@clawtrate/engine/wire";
import { webStartup } from "../setup/startup.ts";
import { SetupController } from "../setup/controller.ts";
import { ProgramRunner } from "../setup/programs.ts";
import { sandboxOpener } from "../setup/sandbox.ts";
import { startSyntheticGateway } from "../setup/synthetic-gateway.ts";
import { accountHome } from "../setup/world.ts";

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = join(APP_ROOT, "../..");
/** The desktop app's version in this checkout: what the app built from it says it runs. */
const VERSION = (
  JSON.parse(readFileSync(join(APP_ROOT, "package.json"), "utf8")) as { version: string }
).version;

const { values } = parseArgs({
  options: {
    host: { type: "string" },
    port: { type: "string", default: "5310" },
    "data-dir": { type: "string" },
    "static-dir": { type: "string", default: join(APP_ROOT, "out/web") },
    "dev-gateway": { type: "boolean", default: false },
    "no-access-token": { type: "boolean", default: false },
    instance: { type: "string" },
    "read-only": { type: "boolean", default: false },
    "setup-look": { type: "boolean", default: false },
    "setup-sandbox": { type: "string" },
    private: { type: "boolean", default: false },
    "rotate-access-secret": { type: "boolean", default: false },
    "public-origin": { type: "string" },
    engine: { type: "boolean", default: false },
    // The engine here offers every agent it knows, a released build's or not: development only.
    "offer-unreleased": { type: "boolean", default: false },
    gateway: { type: "boolean", default: false },
  },
  allowPositionals: false,
});

function defaultDataDir(): string {
  const base = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state");
  return join(base, "clawtrate", "web-host");
}

function networkUrls(port: number, query: string): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal)
    .map((entry) => `http://${entry!.address}:${port}/${query}`);
}

async function main(): Promise<void> {
  // Decided before anything starts: the setup look's sandbox, or why there is none. A setup
  // look then resolves no development gateway, no ordinary data folder and no saved gateway.
  const context = {
    platform: process.platform,
    home: accountHome(),
    uid: process.getuid?.() ?? null,
  };
  const listen = listenChoice(values);
  // The engine has no gateway to develop against, no read tier and no setup, and keeps nothing
  // in a data folder: its home is the instance's run folder.
  const engine = hostMode(values, process.env) === "engine";
  const setupLook = setupLookChoice(values, context);
  if (setupLook.kind === "refused") throw new Error(setupLook.message);
  const instance = setupLook.kind === "off" ? selectInstance(values.instance, process.env) : null;
  const tokenDisabled = values["no-access-token"];
  const start = webStartup(setupLook, {
    devConnection: () => (engine ? null : readDevConnection(REPO_ROOT, { instance })),
    dataDir: () => values["data-dir"] ?? defaultDataDir(),
    autoConnectDev: values["dev-gateway"] || tokenDisabled,
  });
  const devGateway = start.devGateway;
  if (tokenDisabled && !devGateway) {
    const flag = instance === null ? "" : ` --instance ${instance}`;
    throw new Error(
      `--no-access-token is only allowed with the development gateway. Run \`pnpm dev-gateway up${flag}\` first.`,
    );
  }
  const port = Number(values.port);
  let privateAccess: PrivateAccess | null = null;
  let newSecret = false;
  if (values.private) {
    const { secret, created } = loadAccessSecret(start.dataDir, values["rotate-access-secret"]);
    privateAccess = { secret, publicOrigin: listen.publicOrigin };
    newSecret = created;
  }
  const started: HostRuntime | EngineHostRuntime = engine
    ? await startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: VERSION,
        engine: {
          home: join(devRunDir(REPO_ROOT, instance), "engine"),
          agents: (values["offer-unreleased"] && offerUnreleased(true), scriptedAgents()),
          env: {},
        },
      })
    : await startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: VERSION,
        dataDir: start.dataDir,
        devGateway,
        autoConnectDev: start.autoConnectDev,
        // Without an access token, anyone who can reach the port can use this host,
        // so it may only ever talk to the local development gateway: saved, typed,
        // retried or otherwise.
        devOnly: tokenDisabled,
        recheckDevGateway: () => readDevConnection(REPO_ROOT, { instance }),
        readOnly: values["read-only"],
        // The setup look never resumes a saved gateway.
        resume: start.resume,
      });
  // The kept view's check, on the engine only.
  const checked = engine ? process.env.CLAWTRATE_KEPT_CHECK : undefined;
  const runtime: HostRuntime | EngineHostRuntime = checked
    ? await (
        await import("./kept-check.ts")
      ).keptCheck(started as EngineHostRuntime, checked, process.env.CLAWTRATE_KEPT_LINK)
    : started;
  const programs = new ProgramRunner();
  let closeSetup = async () => {};
  // Never on the engine, which refuses the setup look above.
  if (setupLook.kind === "sandbox" && !("session" in runtime)) {
    // A development and review host: it looks only in its sandbox, through the stand-in.
    const opener = sandboxOpener({
      file: setupLook.file,
      sandbox: setupLook.sandbox,
      platform: process.platform,
      context: { ...context, checkout: realpathSync(REPO_ROOT) },
      startGateway: startSyntheticGateway,
      log: (line) => console.log(line),
    });
    closeSetup = opener.close;
    runtime.policy.setup = new SetupController({
      client: runtime.client,
      open: opener.open,
      stopPrograms: () => programs.stopAll(),
      confirm: null,
      log: (line) => console.log(line),
    });
    runtime.info.setup = { look: true, pair: false, platform: process.platform };
  }
  const accessToken = privateAccess ?? (tokenDisabled ? null : createAccessToken());
  const host = startWebHost({
    runtime,
    staticDir: values["static-dir"]!,
    host: listen.host,
    port,
    accessToken,
  });

  host.server.once("listening", () => {
    // With --port 0 the system chooses; print the port actually bound.
    const bound = (host.server.address() as AddressInfo).port;
    if (privateAccess) {
      const local = listen.host.includes(":") ? `[${listen.host}]` : listen.host;
      console.log("\nClawtrate private web client");
      console.log(`  Local    http://${local}:${bound}/`);
      if (privateAccess.publicOrigin) console.log(`  Public   ${privateAccess.publicOrigin}/`);
      console.log(
        newSecret
          ? `\nAccess secret, shown this once (also kept in ${start.dataDir}):\n  ${privateAccess.secret}`
          : "\nSign in with the access secret printed when it was made. --rotate-access-secret replaces it.",
      );
      if (values["read-only"])
        console.log("Read-only: this host never sends and never asks for more access.");
      return;
    }
    const query = accessToken ? `?token=${accessToken}` : "";
    console.log("\nClawtrate web preview");
    console.log(`  Local    http://localhost:${bound}/${query}`);
    // A host bound to one address is not reachable at this computer's other addresses.
    const network = ["0.0.0.0", "::"].includes(listen.host) ? networkUrls(bound, query) : [];
    for (const url of network) console.log(`  Network  ${url}`);
    if (network.length > 0)
      console.log(
        `\nNetwork links are plain HTTP: ${accessToken ? "the token and the page cross" : "the page crosses"} the network unencrypted.`,
      );
    console.log(
      accessToken
        ? `\nThe access token is shown once. Anyone with this link can read ${engine ? "this engine's tasks" : "the connected gateway's sessions"}.`
        : `\nNo access token is asked for: anyone who reaches ${listen.host}:${bound} can use this host. It only connects to the development gateway.`,
    );
    if (values["read-only"])
      console.log("Read-only: this host never sends and never asks for more access.");
    if (devGateway) {
      const which = devGateway.instance === null ? "default" : `instance ${devGateway.instance}`;
      console.log(`Development gateway: ${devGateway.url} (${which})`);
    }
  });

  const shutdown = () => {
    programs.stopAll();
    void closeSetup();
    // The engine's record is closed before the process ends.
    const stopped = "stop" in runtime ? runtime.stop() : runtime.client.stop();
    void Promise.all([host.close(), stopped]).then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

// pnpm preview:web [--instance <name>] [--port 5310] [--host 0.0.0.0] [--offer-unreleased]
//
// Serves the Clawtrate renderer to a browser on another machine.
// It runs the engine in this process, in the `engine` folder of the
// instance's run folder, with scripted agents only: no agent program runs.
// `--instance` (or CLAWTRATE_DEV_INSTANCE) names the instance.
// With CLAWTRATE_KEPT_CHECK, a test profile's folder, the engine's end-to-end specs
// check a machine's kept view across a restart (kept-check.ts).

import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { networkInterfaces, release, type } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { devRunDir, selectInstance, startHostRuntime } from "../host/runtime.ts";
import { createAccessToken, startWebHost } from "./server.ts";
import { scriptedAgents } from "../engine/scripted-agents.ts";
import { offerUnreleased } from "@clawtrate/engine/wire";

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT = join(APP_ROOT, "../..");
/** The desktop app's version in this checkout: what the app built from it says it runs. */
const VERSION = (
  JSON.parse(readFileSync(join(APP_ROOT, "package.json"), "utf8")) as { version: string }
).version;

const { values } = parseArgs({
  options: {
    host: { type: "string", default: "0.0.0.0" },
    port: { type: "string", default: "5310" },
    "static-dir": { type: "string", default: join(APP_ROOT, "out/web") },
    instance: { type: "string" },
    // The engine here offers every agent it knows, a released build's or not: development only.
    "offer-unreleased": { type: "boolean", default: false },
  },
  allowPositionals: false,
});

function networkUrls(port: number, query: string): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal)
    .map((entry) => `http://${entry!.address}:${port}/${query}`);
}

async function main(): Promise<void> {
  const instance = selectInstance(values.instance, process.env);
  const started = await startHostRuntime({
    kind: "web",
    displayName: "Clawtrate Web",
    version: VERSION,
    engine: {
      home: join(devRunDir(REPO_ROOT, instance), "engine"),
      agents: (values["offer-unreleased"] && offerUnreleased(true), scriptedAgents()),
      env: {},
    },
  });
  started.info.system = { name: type(), version: release().split("-")[0]! };
  const checked = process.env.CLAWTRATE_KEPT_CHECK;
  const runtime = checked
    ? await (
        await import("./kept-check.ts")
      ).keptCheck(started, checked, process.env.CLAWTRATE_KEPT_LINK)
    : started;
  const accessToken = createAccessToken();
  const host = startWebHost({
    runtime,
    staticDir: values["static-dir"]!,
    host: values.host!,
    port: Number(values.port),
    accessToken,
  });

  host.server.once("listening", () => {
    // With --port 0 the system chooses; print the port actually bound.
    const bound = (host.server.address() as AddressInfo).port;
    const query = `?token=${accessToken}`;
    console.log("\nClawtrate web preview");
    console.log(`  Local    http://localhost:${bound}/${query}`);
    // A host bound to one address is not reachable at this computer's other addresses.
    const network = ["0.0.0.0", "::"].includes(values.host!) ? networkUrls(bound, query) : [];
    for (const url of network) console.log(`  Network  ${url}`);
    if (network.length > 0)
      console.log(
        "\nNetwork links are plain HTTP: the token and the page cross the network unencrypted.",
      );
    console.log(
      "\nThe access token is shown once. Anyone with this link can read this engine's tasks.",
    );
  });

  const shutdown = () => {
    // The engine's record is closed before the process ends.
    void Promise.all([host.close(), runtime.stop()]).then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

// An engine of its own for the checks of pi, started in this process with every known agent,
// through the development switch, as no released build offers pi yet; turned off again when it
// closes. pi runs through its own adapter (`PiAdapter`) on a stand-in for its program, the one its
// adapter's checks use (`packages/agents/test/pi/fake-pi.mjs`): no real pi is run, and no model or
// account is behind it. Claude Code and Codex are scripted, installed and signed in; the other
// agents are not on the computer.
// pi's program on the engine's PATH is a script that starts the stand-in with this Node. The
// stand-in is signed in to the providers the check names: by default its made-up provider, with two
// models, its own default first. It keeps no conversation, as it is given no folder of its own,
// and reads no one's home. The app's host serves the built renderer on it, as the desktop app on
// this computer.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  PiAdapter,
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
} from "../packages/agents/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { AGENTS, offerUnreleased } from "../packages/engine/src/wire/frames.ts";

/** The stand-in for pi's program. */
const FAKE_PI = join(import.meta.dirname, "../packages/agents/test/pi/fake-pi.mjs");
/** The computer the engine says it runs on. */
export const COMPUTER = "studio";
const SECRET = "owner-secret-e2e-pi-made-up-7d21";

/** The stand-in's models while its made-up provider is signed in: its own default first. */
export const PI_MODELS = { own: "fake/quick", thinks: "fake/deep" } as const;

/** A shell word for `value`, in single quotes. */
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * An engine whose pi is the stand-in, signed in to `providers` (none: signed out). Each run of pi's
 * program is kept in `log`, one JSON line each, as the stand-in writes it.
 */
export async function startPiEngine(options: { providers?: readonly string[] } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-engine-")));
  const path = join(dir, "path");
  mkdirSync(path);
  const log = join(dir, "pi.log");
  const providers = (options.providers ?? ["fake"]).join(",");
  const place = (program: string, text: string) => {
    writeFileSync(join(path, program), text);
    chmodSync(join(path, program), 0o755);
  };
  for (const each of ["claude", "codex"]) place(each, "#!/bin/sh\nexit 3\n");
  // The stand-in, by this Node, with what it is signed in to and where it writes what it saw.
  place(
    "pi",
    [
      "#!/bin/sh",
      `FAKE_PI_PROVIDERS=${quoted(providers)} FAKE_PI_LOG=${quoted(log)} \\`,
      `  exec ${quoted(process.execPath)} ${quoted(FAKE_PI)} "$@"`,
      "",
    ].join("\n"),
  );
  const scripted = (kind: string): AgentAdapter => ({
    kind,
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    look: async (): Promise<AgentLook> =>
      kind === "claude" || kind === "codex" ? { found: true, signedIn: true } : { found: false },
    openSession: (input) => new ScriptedAgent({ turns: [] }).openSession(input),
  });
  const adapterFor = (kind: string): AgentAdapter =>
    kind === "pi" ? new PiAdapter() : scripted(kind);

  const stops: (() => Promise<unknown>)[] = [];
  const close = async () => {
    for (const each of stops) await each().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  // Not released yet: offered in this process only while its engine runs.
  offerUnreleased(true);
  stops.push(async () => offerUnreleased(false));
  try {
    const engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret: SECRET,
      agents: new Map(AGENTS.map((kind) => [kind, adapterFor(kind)])),
      env: { PATH: path, HOME: join(dir, "person") },
      computer: { host: COMPUTER, os: "macOS 26.1", arch: "arm64" },
    });
    stops.push(() => engine.close());
    return {
      log,
      /** The desktop app on this engine, as its owner; the host's startup link. */
      async open(page: Page) {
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
        // The page takes the link's token out of its address.
        const opening = page.waitForRequest((request) => request.isNavigationRequest());
        await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
        return (await opening).url();
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

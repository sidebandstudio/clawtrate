// An engine of its own for OpenCode's checks, started in this process with every known agent
// offered: the check-only switch, which no released build turns on. Its three agents are scripted:
// Claude Code and Codex are installed and signed in; OpenCode is as the check sets it (not on the
// computer, there and signed out, or there and signed in), with two models, one its own default.
// Its programs are files on the engine's PATH that nothing runs, and nothing is installed or
// signed in here. The app's host serves the built renderer on it, as the desktop app on this
// computer.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type AgentModel,
} from "../packages/agents/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { KNOWN_AGENTS, offerUnreleased } from "../packages/engine/src/wire/frames.ts";

/** What every scripted turn says. */
export const REPLY = "Hello from OpenCode.";
/** The computer the engine says it runs on. */
export const COMPUTER = "studio";
const SECRET = "owner-secret-e2e-opencode-made-up-3c9e";

const model = (id: string, isDefault = false): AgentModel => ({
  id,
  name: id,
  isDefault,
  efforts: [],
  fast: false,
});
/** OpenCode's models, its own default second. */
export const MODELS = [model("bravo/small"), model("bravo/large", true)];

/** How OpenCode is on the engine's computer. */
export type OpenCodeState = "not-found" | "signed-out" | "ready";

export async function startOpenCodeEngine(state: OpenCodeState) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "opencode-engine-")));
  const path = join(dir, "path");
  mkdirSync(path);
  const opencode = { state };
  const place = (program: string) => {
    writeFileSync(join(path, program), "#!/bin/sh\nexit 3\n");
    chmodSync(join(path, program), 0o755);
  };
  for (const program of ["claude", "codex", "opencode"]) place(program);
  const looks = (kind: string): AgentLook => {
    if (kind !== "opencode") return { found: true, signedIn: true };
    if (opencode.state === "not-found") return { found: false };
    return { found: true, signedIn: opencode.state === "ready", models: MODELS };
  };
  /** Each session opened: its agent, model and mode. */
  const opened: { agent: string; model?: string; permissionMode?: string }[] = [];
  const adapterFor = (kind: string): AgentAdapter => ({
    kind,
    capabilities: () =>
      new ScriptedAgent({
        turns: [],
        capabilities:
          kind === "opencode"
            ? {
                canResumeAfterRestart: true,
                permissionModes: ["ask", "full-access"],
                modelPerSession: true,
              }
            : {},
      }).capabilities(),
    look: async () => looks(kind),
    async openSession(input) {
      opened.push({
        agent: kind,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
      });
      const turns = Array.from({ length: 10 }, () => [
        { type: "say" as const, pieces: ["Hello ", "from ", "OpenCode."] },
      ]);
      return new ScriptedAgent({ turns }).openSession(input);
    },
  });

  offerUnreleased(true);
  const stops: (() => Promise<unknown>)[] = [];
  const close = async () => {
    for (const each of stops) await each().catch(() => {});
    offerUnreleased(false);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret: SECRET,
      agents: new Map(KNOWN_AGENTS.map((kind) => [kind, adapterFor(kind)])),
      env: { PATH: path },
      computer: { host: COMPUTER, os: "macOS 26.1", arch: "arm64" },
      setUp: {
        start: () => {
          throw new Error("nothing is installed or signed in here");
        },
        platform: "darwin",
        home: join(dir, "person"),
        canRun: () => true,
      },
    });
    stops.push(() => engine.close());
    return {
      opencode,
      opened,
      /** OpenCode installed or signed in since: the next look finds it so. */
      set(next: OpenCodeState) {
        opencode.state = next;
        if (next !== "not-found") place("opencode");
      },
      /** The desktop app on this engine, as its owner. */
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
        await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

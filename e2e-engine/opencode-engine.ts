// An engine of its own for the checks of an agent that runs through ACP (OpenCode, Kiro or GitHub
// Copilot), started in this process with the agents a released build offers; for GitHub Copilot,
// which no released build offers yet, with every known agent, through the development switch,
// turned off again when it closes. Its agents are scripted: Claude Code and Codex are installed and
// signed in; the agent under check is as the check sets it (not on the computer, there and signed
// out, or there and signed in), with two models, one its own default; the other ACP agents are not
// on the computer.
// Its programs are files on the engine's PATH that nothing runs, and nothing is fetched, installed
// or signed in here: Set up's installer is a stand-in, after which the agent is there, signed out.
// The app's host serves the built renderer on it, as the desktop app on this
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
import { AGENTS, offerUnreleased } from "../packages/engine/src/wire/frames.ts";

const NAMES: Record<AcpKind, string> = {
  opencode: "OpenCode",
  kiro: "Kiro",
  copilot: "GitHub Copilot",
};
/** What every scripted turn of the agent under check says. */
export const replyOf = (agent: AcpKind) => `Hello from ${NAMES[agent]}.`;
/** OpenCode's. */
export const REPLY = replyOf("opencode");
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
/** Kiro's, its own current one second. */
export const KIRO_MODELS = [model("claude-sonnet"), model("auto", true)];
/** GitHub Copilot's, its own current one second. */
export const COPILOT_MODELS = [model("gpt-5-mini"), model("auto", true)];

/** The agents through ACP this engine can check. */
export type AcpKind = "opencode" | "kiro" | "copilot";
/** Each one's program on the engine's PATH. */
const PROGRAMS: Record<AcpKind, string> = {
  opencode: "opencode",
  kiro: "kiro-cli",
  copilot: "copilot",
};
/** Each one's models. */
const MODELS_OF: Record<AcpKind, AgentModel[]> = {
  opencode: MODELS,
  kiro: KIRO_MODELS,
  copilot: COPILOT_MODELS,
};
/** How the agent under check is on the engine's computer. */
export type OpenCodeState = "not-found" | "signed-out" | "ready";

export const startOpenCodeEngine = (state: OpenCodeState) => startAcpEngine("opencode", state);

export async function startAcpEngine(agent: AcpKind, state: OpenCodeState) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${agent}-engine-`)));
  const path = join(dir, "path");
  mkdirSync(path);
  const opencode = { state };
  const place = (program: string) => {
    writeFileSync(join(path, program), "#!/bin/sh\nexit 3\n");
    chmodSync(join(path, program), 0o755);
  };
  const program = PROGRAMS[agent];
  for (const each of ["claude", "codex", program]) place(each);
  const looks = (kind: string): AgentLook => {
    if (kind === "claude" || kind === "codex") return { found: true, signedIn: true };
    if (kind !== agent || opencode.state === "not-found") return { found: false };
    return { found: true, signedIn: opencode.state === "ready", models: MODELS_OF[agent] };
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
            : kind === "kiro"
              ? { canResumeAfterRestart: true, permissionModes: [], ownPermissions: true }
              : kind === "copilot"
                ? { canResumeAfterRestart: true, permissionModes: ["ask", "full-access"] }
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
        { type: "say" as const, pieces: ["Hello ", "from ", `${NAMES[agent]}.`] },
      ]);
      return new ScriptedAgent({ turns }).openSession(input);
    },
  });

  const stops: (() => Promise<unknown>)[] = [];
  const close = async () => {
    for (const each of stops) await each().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  // Not released yet: offered in this process only while its engine runs.
  if (agent === "copilot") {
    offerUnreleased(true);
    stops.push(async () => offerUnreleased(false));
  }
  try {
    const engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret: SECRET,
      agents: new Map(AGENTS.map((kind) => [kind, adapterFor(kind)])),
      env: { PATH: path },
      computer: { host: COMPUTER, os: "macOS 26.1", arch: "arm64" },
      setUp: {
        // Never fetched from an agent's maker, and never run: the program is put there instead.
        fetch: async () => ({
          status: 200,
          location: null,
          body: (async function* () {
            yield new TextEncoder().encode("#!/bin/sh\nexit 3\n");
          })(),
          close: () => {},
        }),
        start: () => {
          opencode.state = "signed-out";
          place(program);
          return {
            exited: Promise.resolve({ code: 0, signal: null, started: true }),
            end: async () => {},
          };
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
      /** The agent installed or signed in since: the next look finds it so. */
      set(next: OpenCodeState) {
        opencode.state = next;
        if (next !== "not-found") place(program);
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

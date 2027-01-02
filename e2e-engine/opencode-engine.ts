// An engine of its own for the checks of an agent that runs through ACP (OpenCode, Kiro or GitHub
// Copilot), started in this process with the agents a released build offers; for GitHub Copilot,
// which no released build offers yet, with every known agent, through the development switch,
// turned off again when it closes. Its agents are scripted: Claude Code and Codex are installed and
// signed in; the agent under check is as the check sets it (not on the computer, there and signed
// out, there with only its own free models, or there and signed in), with two models, one its own default; the other agents are not
// on the computer. pi, which isn't an ACP agent, has an engine of its own for its checks (`pi-engine.ts`).
// Its programs are files on the engine's PATH that nothing runs, and nothing is fetched, installed
// or signed in here: Set up's installer is a stand-in, after which the agent is there, signed out,
// OpenCode with only its own free models, and a sign-in of Kiro or GitHub Copilot waits until the check says it is done (`set`).
// A check can instead give the agent under check a stand-in program (`StandIn`): then its program
// on the PATH runs that, and the agent's own adapter looks at it and runs its turns.
// The app's host serves the built renderer on it, as the desktop app on this
// computer.

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  AcpAdapter,
  COPILOT,
  KIRO,
  OPENCODE,
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type AgentModel,
  type DeviceSignIn,
} from "../packages/agents/src/index.ts";
import { startEngine, type SetUpEnd } from "../packages/engine/src/index.ts";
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
/** Each one's own adapter, for a check that gives it a stand-in program. */
const SPECS = { opencode: OPENCODE, kiro: KIRO, copilot: COPILOT };
/** The page and short code of a sign-in that has them, made up. */
export const DEVICE = { url: "https://device.example.test/made-up-page", code: "MADE-UPAA" };
/** How the agent under check is on the engine's computer. */
export type OpenCodeState = "not-found" | "signed-out" | "only-free" | "ready";

/**
 * A program that stands in for the agent's own: a Node script of this repository's that speaks
 * ACP as that program does, run with `env` set.
 */
export interface StandIn {
  readonly script: string;
  readonly env?: Readonly<Record<string, string>>;
}

/** A word as the shell reads it, whatever it holds. */
const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/** A program that runs `standIn` with this Node, its variables set, given its own arguments. */
const launcher = ({ script, env = {} }: StandIn) =>
  [
    "#!/bin/sh",
    ...Object.entries(env).map(([name, value]) => `export ${name}=${quoted(value)}`),
    `exec ${quoted(process.execPath)} ${quoted(script)} "$@"`,
    "",
  ].join("\n");

export const startOpenCodeEngine = (state: OpenCodeState) => startAcpEngine("opencode", state);

/**
 * `standIn`: the agent under check runs on its own adapter, which looks at that program and runs
 * its turns; `models` and the state then say nothing of it.
 */
export async function startAcpEngine(
  agent: AcpKind,
  state: OpenCodeState,
  models = MODELS_OF[agent],
  standIn?: StandIn,
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${agent}-engine-`)));
  const path = join(dir, "path");
  mkdirSync(path);
  const opencode = { state, models };
  /** Ends each sign-in under way, as its program does once the person is done on its page. */
  const signedIn: (() => void)[] = [];
  /** A sign-in under way; one that starts once the check has said it is done ends at once. */
  const underWay = (end: () => void) => {
    if (opencode.state === "ready") end();
    else signedIn.push(end);
  };
  /** The kind of account each sign-in by a code was started with. */
  const asked: unknown[] = [];
  const place = (program: string) => {
    const own = standIn !== undefined && program === PROGRAMS[agent];
    writeFileSync(join(path, program), own ? launcher(standIn) : "#!/bin/sh\nexit 3\n");
    chmodSync(join(path, program), 0o755);
  };
  const program = PROGRAMS[agent];
  for (const each of ["claude", "codex", program]) place(each);
  const looks = (kind: string): AgentLook => {
    if (kind === "claude" || kind === "codex") return { found: true, signedIn: true };
    if (kind !== agent || opencode.state === "not-found") return { found: false };
    if (opencode.state === "only-free")
      return { found: true, onlyFree: true, models: opencode.models };
    return { found: true, signedIn: opencode.state === "ready", models: opencode.models };
  };
  /** Each session opened: its agent, model and mode. */
  const opened: { agent: string; model?: string; permissionMode?: string }[] = [];
  /** Each turn started: its agent, the person's words, and its files as the agent can read them. */
  const turns: { agent: string; text: string; files: string[] }[] = [];
  /** Kiro's sign-in, by a code alone; GitHub Copilot's, by its page here or by a code. */
  const signInsOf = (kind: string): Partial<AgentAdapter> => ({
    ...(kind === "kiro" || kind === "copilot"
      ? {
          ...(kind === "kiro" ? { signInAccounts: ["google", "github", "builder-id"] } : {}),
          async deviceSignIn({ account }) {
            asked.push(account);
            const { promise: ended, resolve } = Promise.withResolvers<"completed" | "failed">();
            underWay(() => resolve("completed"));
            const started: DeviceSignIn = {
              ...DEVICE,
              ended,
              exited: ended.then(() => {}),
              stop: async () => resolve("failed"),
            };
            return { started };
          },
        }
      : {}),
    ...(kind === "copilot"
      ? {
          signInLaunch: async ({ env, cwd }) => ({
            command: join(path, "copilot"),
            args: ["login"],
            cwd,
            env: { ...env },
          }),
        }
      : {}),
  });
  const adapterFor = (kind: string): AgentAdapter => ({
    kind,
    ...signInsOf(kind),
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
      const says = Array.from({ length: 10 }, () => [
        { type: "say" as const, pieces: ["Hello ", "from ", `${NAMES[agent]}.`] },
      ]);
      const session = await new ScriptedAgent({ turns: says }).openSession(input);
      const start = session.startTurn.bind(session);
      session.startTurn = (turn) => {
        const files = turn.files.map((file) => readFileSync(file.path, "utf8"));
        turns.push({ agent: kind, text: turn.text, files });
        return start(turn);
      };
      return session;
    },
  });

  /** The agent under check on its own adapter, with a stand-in program; any other scripted. */
  const ownOrScripted = (kind: string): AgentAdapter =>
    standIn !== undefined && kind === agent
      ? new AcpAdapter({ agent: SPECS[agent], version: "0.0.0-e2e" })
      : adapterFor(kind);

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
      agents: new Map(AGENTS.map((kind) => [kind, ownOrScripted(kind)])),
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
        start: ({ args }) => {
          if (args.length === 1 && args[0] === "login") {
            const { promise: exited, resolve } = Promise.withResolvers<SetUpEnd>();
            const done = () => resolve({ code: 0, signal: null, started: true });
            underWay(done);
            return { exited, end: async () => done() };
          }
          opencode.state = agent === "opencode" ? "only-free" : "signed-out";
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
      turns,
      asked,
      /** The agent installed or signed in since: the next look finds it so. */
      set(next: OpenCodeState) {
        opencode.state = next;
        if (next === "ready") for (const end of signedIn.splice(0)) end();
        if (next !== "not-found") place(program);
      },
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

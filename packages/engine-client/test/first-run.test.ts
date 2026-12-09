// The first-run page over an engine in this process: two scripted agents whose looks the test
// answers, a stand-in for the installer's fetch and start, and sign-ins whose programs are files
// in a temporary folder that nothing runs. No installer or agent program is ever started.
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLAUDE_SIGN_IN,
  CODEX_SIGN_IN,
  programOnPath,
  ScriptedAgent,
  type AgentLook,
  type ProgramLaunch,
} from "@clawtrate/agents";
import type { ClawtrateBridge, ClawtrateState, EngineAgent } from "@clawtrate/core";
import { LOOK_AGAIN_MS, type SetUpChild, type SetUpEnd } from "@clawtrate/engine";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { FirstRun } from "../../ui/src/setup/FirstRun.tsx";
import { engine, peer, until } from "./engine.ts";

const SCRIPT = new TextEncoder().encode("#!/bin/sh\nexit 0\n");
const ARGS = { claude: CLAUDE_SIGN_IN, codex: CODEX_SIGN_IN } as const;
type Agent = keyof typeof ARGS;

/** Two scripted agents, the stand-ins the engine sets them up with, and the engine. */
async function setUp() {
  const folder = tempDir("first-run-path-");
  const signed: Record<Agent, boolean> = { claude: false, codex: false };
  let opened!: () => void;
  const firstLook = new Promise<void>((resolve) => (opened = resolve));
  const place = (agent: Agent) => {
    writeFileSync(join(folder, agent), "#!/bin/sh\nexit 3\n");
    chmodSync(join(folder, agent), 0o755);
  };
  const agentOf = (agent: Agent) =>
    Object.assign(new ScriptedAgent({ turns: [] }), {
      async look(input: { env: Readonly<Record<string, string>> }): Promise<AgentLook> {
        await firstLook;
        if ((await programOnPath(agent, input.env)) === undefined) return { found: false };
        return { found: true, signedIn: signed[agent] };
      },
      async signInLaunch(input: { env: Readonly<Record<string, string>>; cwd: string }) {
        const command = await programOnPath(agent, input.env);
        if (command === undefined) return undefined;
        return { command, args: ARGS[agent], cwd: input.cwd, env: { ...input.env } };
      },
    });
  const launches: (ProgramLaunch & { exit(code: number | null): void; ends: number })[] = [];
  const start = (launch: ProgramLaunch): SetUpChild => {
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    const child = {
      ...launch,
      ends: 0,
      exit: (code: number | null) => ended({ code, signal: null, started: true }),
    };
    launches.push(child);
    return {
      exited,
      end: async () => {
        child.ends += 1;
        ended({ code: null, signal: "SIGTERM", started: true });
      },
    };
  };
  const started = await engine([], {
    agents: new Map([
      ["claude", agentOf("claude")],
      ["codex", agentOf("codex")],
    ]),
    env: { PATH: folder },
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    setUp: {
      start,
      platform: "darwin",
      home: realpathSync(tempDir("first-run-person-")),
      fetch: async () => ({
        status: 200,
        location: null,
        body: (async function* () {
          yield SCRIPT;
        })(),
        close() {},
      }),
      canRun: () => true,
    },
  });
  const viewer = await peer(started.address);
  const installs = () =>
    launches.filter((each) => !Object.values(ARGS).includes(each.args as never));
  const signIns = (agent: Agent) => launches.filter((each) => each.command === join(folder, agent));
  return { ...viewer, engineClock: started.clock, signed, opened, place, installs, signIns };
}

const row = (state: ClawtrateState, agent: Agent): EngineAgent | undefined =>
  state.engineAgents?.find((each) => each.agent === agent);

/** The page as the client's state draws it. */
function page(state: ClawtrateState): string {
  const bridge = { invoke: () => new Promise(() => {}) } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        agents: state.engineAgents ?? [],
        accounts: state.accounts.accounts,
        computer: state.connection.computer ?? "this computer",
        onStart: () => {},
        onClose: () => {},
      }),
    }),
  );
}

describe("the first-run page on the engine", () => {
  it("waits for the look, then shows each row's state", async () => {
    vi.stubGlobal("document", { activeElement: null });
    const run = await setUp();
    run.place("codex");
    const looking = await until(run.client, (state) => row(state, "claude")?.state === "looking");
    expect(looking).toBe(true);
    const waiting = page(run.client.state);
    expect(waiting.match(/Looking on this Mac…/g)).toHaveLength(2);
    expect(waiting).not.toContain("Set up");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    const found = page(run.client.state);
    expect(found).toContain("Your Claude plan. Not on this Mac.");
    expect(found).toContain("Not signed in");
    // The one white button before one is ready: the first agent's Set up.
    expect(found.match(/data-variant="primary"[^>]*>Set up</g)).toHaveLength(1);
    expect(found).toContain("Skip for now");
    vi.unstubAllGlobals();
  });

  it("installs once for two presses, and Ready comes only from the look", async () => {
    const run = await setUp();
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    const first = run.apply({ type: "installAgent", agent: "claude" });
    const second = run.apply({ type: "installAgent", agent: "claude" });
    await until(run.client, (state) => row(state, "claude")?.installing);
    expect(run.installs()).toHaveLength(1);
    run.place("claude");
    run.installs()[0]!.exit(0);
    expect(await first).toEqual({ result: "installed" });
    expect(await second).toEqual({ result: "installed" });
    expect(run.installs()).toHaveLength(1);
    // The installer ended well: the program is there and signed out, not ready.
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    run.signed.claude = true;
    run.engineClock.advance(LOOK_AGAIN_MS);
    await run.apply({ type: "refreshAccounts" });
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
  });

  it("says how an install that ended badly ended", async () => {
    const run = await setUp();
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-found");
    const install = run.apply({ type: "installAgent", agent: "codex" });
    await until(run.client, (state) => row(state, "codex")?.installing);
    run.installs()[0]!.exit(1);
    expect(await install).toEqual({ result: "failed", reason: "installer-failed" });
    expect(row(run.client.state, "codex")).toMatchObject({ state: "not-found", installing: false });
  });

  it("starts the engine's sign-in, and Cancel stops only that one", async () => {
    const run = await setUp();
    run.place("claude");
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    expect(await run.apply({ type: "signInAgent", agent: "claude" })).toEqual({
      result: "started",
    });
    expect(await run.apply({ type: "signInAgent", agent: "codex" })).toEqual({ result: "started" });
    await until(
      run.client,
      (state) => row(state, "codex")?.signingIn && row(state, "claude")?.signingIn,
    );
    await run.apply({ type: "stopAgentSignIn", agent: "claude" });
    await until(run.client, (state) => row(state, "claude")?.lastSignIn === "not-finished");
    expect(row(run.client.state, "claude")?.signingIn).toBe(false);
    expect(row(run.client.state, "codex")?.signingIn).toBe(true);
    expect(run.signIns("claude").map((each) => each.ends)).toEqual([1]);
    expect(run.signIns("codex").map((each) => each.ends)).toEqual([0]);
  });
});

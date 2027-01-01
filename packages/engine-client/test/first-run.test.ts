// The first-run page over an engine in this process: two scripted agents whose looks the test
// answers, a stand-in for the installer's fetch and start, and sign-ins whose programs are files
// in a temporary folder that nothing runs. No installer or agent program is ever started. On a
// paired connection, Claude Code's sign-in by code is a stand-in that prints a made-up address and
// takes what is written to it; Codex's device way answers a made-up page and code.
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  CLAUDE_SIGN_IN,
  CLAUDE_SIGN_IN_AWAY,
  CODEX_SIGN_IN,
  programOnPath,
  ScriptedAgent,
  SIGN_IN_BROWSER,
  type AgentLook,
  type ProgramLaunch,
  type ScriptStep,
} from "@clawtrate/agents";
import {
  CONNECTION_CHANGED,
  helloStamp,
  noDesktopUpdates,
  parseBridgeCommand,
  type AgentSignInStart,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
} from "@clawtrate/core";
import {
  LOOK_AGAIN_MS,
  SIGN_IN_SLOW_MS,
  type AwayChild,
  type SetUpChild,
  type SetUpEnd,
  type SignInReads,
} from "@clawtrate/engine";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { RunEnding } from "../../ui/src/LiveTurn.tsx";
import { helpReport } from "../../ui/src/help-report.ts";
import { FirstRun, SubscriptionSignIn } from "../../ui/src/setup/FirstRun.tsx";
import {
  createEngineClient,
  createEngineSession,
  NOT_CONNECTED,
  OutcomeUnknownError,
  type EngineSocket,
} from "../src/index.ts";
import { connected, engine, manualClock, peer, SECRET, until } from "./engine.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

const SCRIPT = new TextEncoder().encode("#!/bin/sh\nexit 0\n");
const ARGS = { claude: CLAUDE_SIGN_IN, codex: CODEX_SIGN_IN } as const;
const HOMES = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const;
type Agent = keyof typeof ARGS;
// Made up: no sign-in page, code or account is real.
const ADDRESS = "https://claude.ai/oauth/authorize?code=true&state=made-up-address-7f3c";
const PASTED = "made-up-pasted-code-91d2#state-4b";
const DEVICE_PAGE = "https://auth.example.test/codex/device-made-up-page-5e1";
const SHORT_CODE = "MADE-UP-0A9";

/**
 * Two scripted agents, the stand-ins the engine sets them up with, and the engine. `kiro`: a
 * third, Kiro, whose looks say that.
 */
async function setUp(options: { claudeTurns?: (readonly ScriptStep[])[]; kiro?: AgentLook } = {}) {
  const folder = tempDir("first-run-path-");
  const signed: Record<Agent, boolean> = { claude: false, codex: false };
  let opened!: () => void;
  const firstLook = new Promise<void>((resolve) => (opened = resolve));
  const place = (agent: Agent) => {
    writeFileSync(join(folder, agent), "#!/bin/sh\nexit 3\n");
    chmodSync(join(folder, agent), 0o755);
  };
  const agentOf = (agent: Agent) =>
    Object.assign(
      new ScriptedAgent({ turns: agent === "claude" ? (options.claudeTurns ?? []) : [] }),
      {
        async look(input: { env: Readonly<Record<string, string>> }): Promise<AgentLook> {
          await firstLook;
          if ((await programOnPath(agent, input.env)) === undefined) return { found: false };
          return { found: true, signedIn: signed[agent] };
        },
        async signInLaunch(input: {
          env: Readonly<Record<string, string>>;
          cwd: string;
          home?: string;
          away?: boolean;
        }) {
          const command = await programOnPath(agent, input.env);
          if (command === undefined) return undefined;
          // A named subscription's folder, as the agents' own launches give it.
          const own = input.home === undefined ? {} : { [HOMES[agent]]: input.home };
          const session = { ...input.env, ...own };
          if (input.away !== true)
            return { command, args: ARGS[agent], cwd: input.cwd, env: session };
          const env = { ...session, BROWSER: SIGN_IN_BROWSER };
          return { command, args: CLAUDE_SIGN_IN_AWAY, cwd: input.cwd, env };
        },
        // Codex signs in from another computer the device way.
        ...(agent === "codex"
          ? {
              deviceSignIn: async () => ({
                started: {
                  url: DEVICE_PAGE,
                  code: SHORT_CODE,
                  ended: new Promise<never>(() => {}),
                  stop: async () => {},
                  exited: Promise.resolve(),
                },
              }),
            }
          : {}),
      },
    );
  /** What was written to Claude Code's sign-in, by code or on this computer. */
  const written: string[] = [];
  const startAway = (
    _launch: ProgramLaunch,
    pick: (line: string) => string | undefined,
  ): AwayChild => {
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    return {
      exited,
      end: async () => ended({ code: null, signal: "SIGTERM", started: true }),
      address: Promise.resolve(pick(ADDRESS)),
      write: (text) => (written.push(text), true),
    };
  };
  const launches: (ProgramLaunch & { exit(code: number | null): void; ends: number })[] = [];
  const start = (launch: ProgramLaunch, output?: number | SignInReads): SetUpChild => {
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
      // Claude Code's sign-in here prints its page's address too.
      ...(typeof output === "object" && {
        address: Promise.resolve(output.pick(ADDRESS)),
        ...(output.input && { write: (text: string) => (written.push(text), true) }),
      }),
    };
  };
  const { kiro } = options;
  const started = await engine([], {
    agents: new Map<EngineAgent["agent"], ScriptedAgent>([
      ["claude", agentOf("claude")],
      ["codex", agentOf("codex")],
      ...(kiro === undefined
        ? []
        : [
            [
              "kiro",
              Object.assign(new ScriptedAgent({ turns: [] }), { look: async () => kiro }),
            ] as const,
          ]),
    ]),
    env: { PATH: folder },
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    setUp: {
      start,
      startAway,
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
  return {
    ...viewer,
    address: started.address,
    engineClock: started.clock,
    signed,
    opened,
    place,
    installs,
    signIns,
    written,
  };
}

/** Another computer's app, paired with a code the owner made: it holds no owner scope. */
async function pairedApp(address: string, owner: Awaited<ReturnType<typeof peer>>) {
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const frames: string[] = [];
  const client = createEngineClient({
    pair: { code, name: "Laptop" },
    onPaired() {},
    clock: manualClock(),
    open(url) {
      const socket = new WebSocket(url);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        frames.push(data);
        send(data);
      }) as typeof socket.send;
      return socket as unknown as EngineSocket;
    },
  });
  onTestFinished(() => client.stop());
  void client.connect({ url: address });
  await connected(client);
  return { client, session: createEngineSession(client), frames };
}

type Drawn = {
  props: Record<string, unknown>;
  children: unknown[];
  findAll(test: (node: Drawn & { type: unknown }) => boolean): Drawn[];
};
type Peer = Pick<Awaited<ReturnType<typeof peer>>, "client" | "apply">;
/** One window over its own client, drawing what `draws` gives as the client has it. */
async function windowOver({ client, apply }: Peer, draws: () => ReturnType<typeof createElement>) {
  const { create, act } = createRequire(import.meta.url)(
    "../../../apps/mobile/node_modules/react-test-renderer",
  ) as {
    create(element: unknown): { root: Drawn; update(element: unknown): void; unmount(): void };
    act(work: () => Promise<void> | void): Promise<void>;
  };
  vi.stubGlobal("document", { activeElement: null, getElementById: () => ({}) });
  onTestFinished(() => void vi.unstubAllGlobals());
  const bridge = {
    ...{ invoke: apply, getState: () => client.state, subscribe: () => () => {} },
  } as unknown as ClawtrateBridge;
  const view = () => createElement(BridgeProvider, { bridge, children: draws() });
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(view())));
  onTestFinished(() => act(() => tree.unmount()));
  const words = (node: Drawn): string =>
    node.children.map((each) => (typeof each === "string" ? each : words(each as Drawn))).join("");
  const button = (label: string) =>
    tree.root.findAll((node) => node.type === "button" && words(node) === label)[0];
  return {
    ...{ act, button },
    draw: () => act(() => tree.update(view())),
    press: (label: string) => act(async () => (button(label)!.props.onClick as () => void)()),
    says: () =>
      tree.root
        .findAll((node) => node.type === "span" && node.props.role === "status")
        .map(words)
        .join("; "),
  };
}

/**
 * One window's sign-in of Codex on this computer: of the subscription `id` as Settings › Providers
 * has it (`providers`) or as a failed run opens it (`failed run`), or Codex's own in setup (`setup`).
 */
function signInOver(window: Peer, id: string, at: "providers" | "failed run" | "setup") {
  const { client } = window;
  return windowOver(window, () => {
    const { accounts } = client.state.accounts;
    const agent = row(client.state, "codex")!;
    const shared = { computer: "this Mac", away: false, hello: client.state.connection.hello };
    const page = { agents: [agent], ...shared, onStart: () => {}, onClose: () => {} };
    if (at === "setup")
      return createElement(FirstRun, { ...page, accounts: [], opened: "codex" as const });
    const account = accounts.find((each) => each.id === id)!;
    if (at === "providers")
      return createElement(SubscriptionSignIn, { row: agent, account, ...shared });
    const yes = () => true;
    return createElement(FirstRun, {
      ...{ ...page, accounts },
      repair: {
        ...{ account, status: "not-signed-in" as const, checkAgain: () => {}, note: () => {} },
        answered: true,
        ...{ current: yes, canStop: yes },
      },
    });
  });
}

/** The first run over the client, on its page or, once skipped, on home. */
async function skippable(window: Peer) {
  const { client } = window;
  let skipped = false;
  const shown = await windowOver(window, () =>
    createElement(FirstRun, {
      agents: client.state.engineAgents ?? [],
      ...{ accounts: [], computer: "this Mac", hello: client.state.connection.hello },
      ...(skipped && { home: { slot: {} as HTMLElement, onWaiting: () => {} } }),
      ...{ onStart: () => {}, onClose: () => {} },
    }),
  );
  return {
    ...shown,
    skip: () => ((skipped = true), shown.draw()),
    resume: () => ((skipped = false), shown.draw()),
  };
}

const row = (state: ClawtrateState, agent: EngineAgent["agent"]): EngineAgent | undefined =>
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
    // No row offers Set up yet. The page's own button names the first bot.
    expect(waiting.match(/Set up(?! your first bot<)/g)).toBeNull();
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    const found = page(run.client.state);
    expect(found).toContain("Needs a paid Claude plan. Not on this Mac.");
    expect(found).toContain("Not signed in");
    // Installed ones first: Codex, signed out, above Claude Code, not on this Mac.
    expect(found.indexOf('data-agent="codex"')).toBeLessThan(found.indexOf('data-agent="claude"'));
    // The one white button before one is ready: the first row's, Codex's Sign in.
    expect(found.match(/data-variant="primary"[^>]*>Sign in</g)).toHaveLength(1);
    expect(found.match(/data-variant="primary"[^>]*>Set up</g)).toBeNull();
    expect(found).toContain("Skip for now");
    vi.unstubAllGlobals();
  });

  it("#7948: a setup press from another computer or connection starts no installer or update", async () => {
    const first = await setUp();
    const second = await setUp();
    for (const run of [first, second]) {
      run.opened();
      await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    }
    const here = helloStamp(second.client.state.connection);
    for (const stamp of [
      helloStamp(first.client.state.connection),
      { ...here, hello: here.hello + 1 },
    ]) {
      for (const type of ["installAgent", "updateAgent"]) {
        await expect(
          second.apply(parseBridgeCommand({ type, agent: "claude", stamp })),
        ).rejects.toThrow(CONNECTION_CHANGED);
      }
    }
    for (const run of [first, second]) {
      expect(run.installs()).toHaveLength(0);
      expect(
        run.sockets
          .flatMap((socket) => socket.sent)
          .filter((frame) => frame.kind === "agent.install" || frame.kind === "agent.update"),
      ).toHaveLength(0);
    }
  });

  it("installs once for two presses, and Ready comes only from the look", async () => {
    const run = await setUp();
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    const first = run.apply({
      type: "installAgent",
      agent: "claude",
      stamp: helloStamp(run.client.state.connection),
    });
    // The phone installs directly on its paired session, outside the window parser.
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

  it("Check again looks afresh, even a moment after the last look", async () => {
    const run = await setUp();
    run.place("claude");
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    run.signed.claude = true;
    // The app's own read a moment later is answered with the look it just had.
    await run.apply({ type: "refreshAccounts" });
    expect(row(run.client.state, "claude")?.state).toBe("not-signed-in");
    // A person's press looks again at once.
    await run.apply({ type: "refreshAccounts", fresh: true });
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

  it("#5658: Update asks the engine, which updates none of an agent it has no way for", async () => {
    const run = await setUp({ kiro: { found: true, needs: "runs" } });
    run.opened();
    await until(run.client, (state) => row(state, "kiro")?.programNeeds === "runs");
    expect(
      await run.apply({
        type: "updateAgent",
        agent: "kiro",
        stamp: helloStamp(run.client.state.connection),
      }),
    ).toEqual({
      result: "failed",
      reason: "not-supported",
    });
    expect(await run.apply({ type: "updateAgent", agent: "kiro" })).toEqual({
      result: "failed",
      reason: "not-supported",
    });
    expect(run.installs()).toEqual([]);
  });

  it("starts the engine's sign-in, and Cancel stops only that one", async () => {
    const run = await setUp();
    run.place("claude");
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    expect(await run.apply({ type: "signInAgent", agent: "claude" })).toEqual({
      result: "started",
      id: expect.any(String),
      link: ADDRESS,
      takesCode: true,
    });
    expect(await run.apply({ type: "signInAgent", agent: "codex" })).toEqual({
      result: "started",
      id: expect.any(String),
    });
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

  it("#8994: the link of a sign-in here and the code its page shows are in no state, no other window's and no part of Get help", async () => {
    const run = await setUp();
    run.place("claude");
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    const other = await peer(run.address);
    const start = await run.apply({ type: "signInAgent", agent: "claude" });
    expect(start).toMatchObject({ link: ADDRESS });
    const attempt = (start as { id: string }).id;
    run.engineClock.advance(SIGN_IN_SLOW_MS);
    await until(other.client, (state) => row(state, "claude")?.signInSlow);
    await run.apply({ type: "sendAgentSignInCode", agent: "claude", code: PASTED, attempt });
    expect(run.written).toEqual([`${PASTED}\n`]);
    const refused = run.apply({
      type: "sendAgentSignInCode",
      agent: "claude",
      code: PASTED,
      attempt,
    });
    await expect(refused).rejects.toThrow("No sign-in of yours is waiting for a code.");
    run.signIns("claude")[0]!.exit(1);
    await until(run.client, (state) => row(state, "claude")?.lastSignIn === "code-refused");
    await run.apply({ type: "helpCheck" });
    await until(run.client, (state) => state.help?.checks.length);
    const report = helpReport(run.client.state.help!, { version: "0.2.5", engine: true }, "source");
    for (const kept of [report, ...[run, other].map((each) => JSON.stringify(each.client.state))]) {
      expect(kept).not.toContain(PASTED);
      expect(kept).not.toContain("made-up-address");
      expect(kept).not.toContain("oauth/authorize");
    }
  });

  it("#6650: skipped, resumed and cancelled from home, one sign-in program runs at a time, and a retry starts one more", async () => {
    const run = await setUp();
    run.place("claude");
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    const ends = () => run.signIns("claude").map((each) => each.ends);
    const window = await skippable(run);
    await window.press("Sign in");
    await until(run.client, (state) => row(state, "claude")?.signingIn === true);
    await window.skip();
    expect(window.says()).toBe("Waiting for Claude Code");
    await window.resume();
    expect(window.says()).toBe("Waiting for Claude Code");
    expect(window.button("Sign in")).toBeUndefined();
    expect(ends()).toEqual([0]);

    await window.skip();
    await window.press("Cancel");
    await until(run.client, (state) => row(state, "claude")?.lastSignIn === "not-finished");
    await window.draw();
    expect(ends()).toEqual([1]);
    expect(window.says()).toBe("You cancelled Claude Code's sign-in.");

    await window.resume();
    await window.press("Sign in");
    await until(run.client, (state) => row(state, "claude")?.signingIn === true);
    await window.skip();
    expect(window.says()).toBe("Waiting for Claude Code");
    expect(ends()).toEqual([1, 0]);
    // Finished in the browser meanwhile: home waits for nothing.
    run.signed.claude = true;
    run.signIns("claude")[1]!.exit(0);
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
    await window.draw();
    expect(window.says()).toBe("");
    expect(window.button("Cancel")).toBeUndefined();
    expect(row(run.client.state, "claude")?.lastSignIn).toBe("finished");
    expect(ends()).toHaveLength(2);
  });

  it("#4119: signs a named subscription in by its account, and Stop ends that one alone", async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const { made } = await run.client.command("subscription.add", { agent: "codex", name: "Work" });
    const profileId = `codex:${made[0]}`;
    await until(run.client, (state) =>
      state.accounts.accounts.some((each) => each.id === profileId),
    );
    expect(await run.apply({ type: "signInAgent", agent: "codex", profileId })).toEqual({
      result: "started",
      id: expect.any(String),
    });
    // Its program runs on the subscription's own folder.
    const [launch] = run.signIns("codex");
    expect(launch?.env.CODEX_HOME?.endsWith(join("subscriptions", made[0]!))).toBe(true);
    // The agent's own waits: the engine names the one under way, for the app to say.
    expect(await run.apply({ type: "signInAgent", agent: "codex" })).toEqual({
      result: "failed",
      reason: "signing-in",
      line: "Codex\u00a0·\u00a0Work is already signing in. Finish that first.",
      subscription: made[0],
    });
    await run.apply({ type: "stopAgentSignIn", agent: "codex", profileId });
    expect(run.signIns("codex").map((each) => each.ends)).toEqual([1]);
    // An account no longer listed is refused before anything is sent.
    await expect(
      run.apply({ type: "signInAgent", agent: "codex", profileId: "codex:gone" }),
    ).rejects.toThrow("That account isn't listed any more.");
  });

  /** Codex signed out with two named subscriptions, Work and Home, and the account each is in the app. */
  async function namedSetUp() {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const ids: string[] = [];
    for (const name of ["Work", "Home"]) {
      const { made } = await run.client.command("subscription.add", { agent: "codex", name });
      ids.push(`codex:${made[0]}`);
    }
    const [work, home] = ids as [string, string];
    const listed = (state: ClawtrateState) =>
      row(state, "codex")?.state === "not-signed-in" &&
      ids.every((id) => state.accounts.accounts.some((each) => each.id === id));
    await until(run.client, listed);
    return { run, work, home, listed, ends: () => run.signIns("codex").map((each) => each.ends) };
  }
  /** Whether the sign-in of `id` runs; without one, Codex's own. */
  const runs = (state: ClawtrateState, id?: string): boolean =>
    id === undefined
      ? row(state, "codex")?.signingIn === true
      : state.accounts.accounts.find((each) => each.id === id)?.ownSigningIn === true;
  const WAITS = "Waiting for Codex";

  for (const at of ["providers", "failed run", "setup"] as const)
    it(`#6713: a Cancel in one window never ends the sign-in another window started after it (${at})`, async () => {
      const { run, work, listed, ends } = await namedSetUp();
      const id = at === "setup" ? undefined : work;
      const again = at === "setup" ? "Sign in" : "Try again";
      const second = await peer(run.address);
      await until(second.client, listed);
      const old = await signInOver(run, work, at);
      const next = await signInOver(second, work, at);
      await old.press("Sign in");
      await until(run.client, (state) => runs(state, id));
      await old.draw();
      expect(old.says()).toBe(WAITS);
      const stale = old.button("Cancel")!;

      // The second window shows the same sign-in, ends it and starts its own.
      await until(second.client, (state) => runs(state, id));
      await next.draw();
      await next.press("Cancel");
      await until(second.client, (state) => !runs(state, id));
      await next.draw();
      await next.press(again);
      await until(second.client, (state) => runs(state, id));
      await next.draw();
      expect(ends()).toEqual([1, 0]);

      // The first one's button, as it was drawn before any of that reached it.
      await old.act(() => (stale.props.onClick as () => void)());
      await run.client.call("agents.look", {});
      expect(ends()).toEqual([1, 0]);
      // That window shows what runs now, and its Cancel, drawn for it, ends it.
      await until(run.client, (state) => runs(state, id));
      await old.draw();
      expect(old.says()).toBe(WAITS);
      await next.draw();
      expect(next.says()).toBe(WAITS);
      await old.press("Cancel");
      await until(second.client, (state) => !runs(state, id));
      expect(ends()).toEqual([1, 1]);
      await next.draw();
      expect(next.says()).toBe("");
      expect(next.button(again)).toBeDefined();
    });

  it("#6713: a Cancel drawn for one named subscription leaves another's sign-in alone", async () => {
    const { run, work, home, ends } = await namedSetUp();
    const old = await signInOver(run, work, "providers");
    await old.press("Sign in");
    await until(run.client, (state) => runs(state, work));
    await old.draw();
    const stale = old.button("Cancel")!;
    await run.apply({ type: "stopAgentSignIn", agent: "codex", profileId: work });
    const other = await signInOver(run, home, "providers");
    await other.press("Sign in");
    await until(run.client, (state) => runs(state, home));
    await old.act(() => (stale.props.onClick as () => void)());
    await run.client.call("agents.look", {});
    expect(ends()).toEqual([1, 0]);
    await old.draw();
    expect(old.says()).toBe("");
    await other.draw();
    expect(other.says()).toBe(WAITS);
    await other.press("Cancel");
    await until(run.client, (state) => !runs(state, home));
    expect(ends()).toEqual([1, 1]);
  });

  for (const at of ["providers", "setup"] as const)
    it(`#6713: on an engine that names no sign-in, Sign in and Cancel go as before (${at})`, async () => {
      const { run, work, listed, ends } = await namedSetUp();
      const id = at === "setup" ? undefined : work;
      const sent: Record<string, unknown>[] = [];
      const older = await peer(run.address, {
        rewrite: (frame) => {
          if (String(frame.kind).startsWith("agent.sign-in")) sent.push({ ...frame });
        },
        reshape: (frame) => {
          for (const list of [frame.subscriptions, frame.agents])
            for (const each of (list ?? []) as Record<string, unknown>[]) delete each.signingInId;
        },
      });
      await until(older.client, listed);
      const window = await signInOver(older, work, at);
      await window.press("Sign in");
      await until(older.client, (state) => runs(state, id));
      await window.draw();
      expect(window.says()).toBe(WAITS);
      await window.press("Cancel");
      await until(older.client, (state) => !runs(state, id));
      const target = id === undefined ? { agent: "codex" } : { subscription: id.slice(6) };
      expect(sent.map(({ kind, payload }) => [kind, payload])).toEqual([
        ["agent.sign-in", target],
        ["agent.sign-in.stop", target],
      ]);
      expect(ends()).toEqual([1]);
    });

  it("on a paired connection, Claude Code's code goes once to its sign-in, and nothing keeps it", async () => {
    const run = await setUp();
    run.place("claude");
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    const app = await pairedApp(run.address, run);
    expect(app.client.state.connection.scopes).not.toContain("owner");
    expect(app.client.state.connection.computer).toBe("studio");
    expect(
      await app.session.apply({ type: "signInAgent", agent: "claude", away: true }),
    ).toMatchObject({ result: "started", way: "paste", url: ADDRESS });
    await app.session.apply({ type: "sendAgentSignInCode", agent: "claude", code: PASTED });
    expect(run.written).toEqual([`${PASTED}\n`]);
    await expect(
      app.session.apply({ type: "sendAgentSignInCode", agent: "claude", code: PASTED }),
    ).rejects.toThrow("No sign-in of yours is waiting for a code.");
    // Each send carried it in one frame, none sent again; the state holds neither it nor the address.
    expect(app.frames.filter((frame) => frame.includes(PASTED))).toHaveLength(2);
    const kept = JSON.stringify(app.client.state);
    expect(kept).not.toContain(PASTED);
    expect(kept).not.toContain("made-up-address");
  });

  it("on a paired connection, Codex's code comes in the answer alone, with its time", async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const app = await pairedApp(run.address, run);
    const answer = await app.session.apply({ type: "signInAgent", agent: "codex", away: true });
    expect(answer).toMatchObject({
      result: "started",
      way: "device",
      url: DEVICE_PAGE,
      code: SHORT_CODE,
    });
    expect(typeof (answer as { expiresAt: number }).expiresAt).toBe("number");
    await until(app.client, (state) => row(state, "codex")?.signingIn);
    expect(JSON.stringify(app.client.state)).not.toContain(SHORT_CODE);
    await app.session.apply({ type: "stopAgentSignIn", agent: "codex", away: true });
    await until(app.client, (state) => row(state, "codex")?.signingIn === false);
  });

  it("#5929: leaving a sign-in offline stops it on reconnect and the next press waits for that stop", async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const { code } = (await run.client.call("device.code.create", {})) as { code: string };
    const app = await peer(run.address, { pair: { code, name: "Laptop" } });
    await connected(app.client);
    const target = { agent: "codex", away: true } as const;
    const start = () => app.apply({ type: "signInAgent", ...target });
    const sent = (kind: string) =>
      app.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
    expect(await start()).toMatchObject({ result: "started" });
    await until(app.client, (state) => row(state, "codex")?.signingIn);
    app.sockets[0]!.socket.terminate();
    await until(app.client, (state) => state.connection.status === "reconnecting");
    await expect(app.apply({ type: "stopAgentSignIn", ...target })).rejects.toThrow(NOT_CONNECTED);
    expect(sent("agent.sign-in.away.stop")).toHaveLength(0);

    app.hold.when = (frame) =>
      frame.t === "answer" && frame.id === sent("agent.sign-in.away.stop")[0]?.id;
    app.client.retry();
    await until(app.client, (state) => row(state, "codex")?.signingIn === false);
    await expect.poll(() => app.hold.frames.length).toBe(1);
    expect(sent("agent.sign-in.away")).toHaveLength(1);
    const { attempt } = sent("agent.sign-in.away")[0]!.payload as { attempt: string };
    expect(attempt).toEqual(expect.any(String));
    expect(sent("agent.sign-in.away.stop")[0]!.payload).toEqual({ attempt });
    const gone = createEngineSession(app.client);
    const waiting = gone.apply({ type: "signInAgent", ...target });
    await app.client.read("machines.list", {});
    gone.dispose();
    await expect(waiting).rejects.toThrow();
    const pressed = start();
    await app.client.read("machines.list", {});
    expect(sent("agent.sign-in.away")).toHaveLength(1);
    app.hold.frames[0]!.deliver();
    expect(await pressed).toMatchObject({ result: "started" });
    expect(sent("agent.sign-in.away")).toHaveLength(2);
    expect(sent("agent.sign-in.away.stop")).toHaveLength(1);
  });

  it("#5929: dialing the same engine again finishes a stop only with the same device", async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const { code } = (await run.client.call("device.code.create", {})) as { code: string };
    const app = await peer(run.address, { pair: { code, name: "Laptop" } });
    await connected(app.client);
    const target = { agent: "codex", away: true } as const;
    let expected = 0;
    for (const when of ["before", "during", "after", "another device"]) {
      expect(await app.apply({ type: "signInAgent", ...target })).toMatchObject({
        result: "started",
      });
      const stop = () => app.apply({ type: "stopAgentSignIn", ...target });
      if (when === "before" || when === "another device") {
        app.client.pause();
        await expect(stop()).rejects.toThrow(NOT_CONNECTED);
      }
      await app.client.connect({
        url: run.address,
        ...(when === "another device" && { token: SECRET }),
      });
      if (when === "during") await expect(stop()).rejects.toThrow(NOT_CONNECTED);
      await connected(app.client);
      if (when === "after") await stop();
      await app.client.read("machines.list", {});
      const stops = app.sockets
        .flatMap(({ sent }) => sent)
        .filter((frame) => frame.kind === "agent.sign-in.away.stop");
      if (when !== "another device") expected++;
      expect(stops).toHaveLength(expected);
    }
  });

  const olderEngine = async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const app = await peer(run.address, {
      reshape(frame) {
        if (frame.t === "welcome") delete frame.signInAttempts;
      },
    });
    await connected(app.client);
    const target = { agent: "codex", away: true } as const;
    const stops = () =>
      app.sockets
        .flatMap(({ sent }) => sent)
        .filter((frame) => frame.kind === "agent.sign-in.away.stop");
    return {
      run,
      app,
      target,
      stops,
      start: () => app.apply({ type: "signInAgent", ...target }),
      stop: () => app.apply({ type: "stopAgentSignIn", ...target }),
    };
  };

  it("#5929: on an older engine Cancel while a sign-in starts stops it once, and the next press waits for that stop", async () => {
    const { app, stops, start, stop } = await olderEngine();
    const calls = () =>
      app.sockets.flatMap(({ sent }) => sent).filter(({ kind }) => kind === "agent.sign-in.away");
    app.hold.when = (frame) =>
      frame.t === "answer" &&
      ((frame.value as AgentSignInStart)?.result === "started" || frame.id === stops()[0]?.id);
    const first = start();
    await expect.poll(() => app.hold.frames.length).toBe(1);
    const stopped = stop();
    await expect.poll(() => app.hold.frames.length).toBe(2);
    expect(stops().map((frame) => frame.payload)).toEqual([{ agent: "codex" }]);
    // The start's answer comes before the stop's: the next press still waits for the stop.
    app.hold.frames[0]!.deliver();
    expect(await first).toMatchObject({ result: "started" });
    app.hold.when = null;
    const retry = start();
    await app.client.read("machines.list", {});
    expect(calls()).toHaveLength(1);
    app.hold.frames[1]!.deliver();
    await stopped;
    expect(await retry).toMatchObject({ result: "started" });
    expect(calls()).toHaveLength(2);
    expect(stops()).toHaveLength(1);
  });

  it("#5929: on an older engine Cancel stops the open sign-in at once, never one a late answer replaced", async () => {
    const { run, app, target, stops, start, stop } = await olderEngine();
    app.hold.when = (frame) =>
      frame.t === "answer" && (frame.value as AgentSignInStart)?.result === "started";
    const first = start();
    await expect.poll(() => app.hold.frames.length).toBe(1);
    await stop();
    expect(stops()).toHaveLength(1);
    // The dismissed code may already have been replaced when its answer arrives.
    expect(await run.apply({ type: "signInAgent", ...target })).toMatchObject({
      result: "started",
    });
    app.hold.frames[0]!.deliver();
    expect(await first).toMatchObject({ result: "started" });
    app.hold.when = null;
    expect(await start()).toMatchObject({ result: "failed", reason: "signing-in" });
    expect(stops()).toHaveLength(1);
    await run.client.call("agent.sign-in.stop", { agent: "codex" });
    expect(await start()).toMatchObject({ result: "started" });
    await stop();
    expect(stops().map((frame) => frame.payload)).toEqual([{ agent: "codex" }, { agent: "codex" }]);
    expect(await start()).toMatchObject({ result: "started" });
    const other = createEngineSession(app.client);
    const refused = other.apply({ type: "signInAgent", ...target });
    await other.apply({ type: "stopAgentSignIn", ...target });
    expect(await refused).toMatchObject({ result: "failed", reason: "signing-in" });
    expect(stops()).toHaveLength(2);
  });

  it("#5929: on an older engine a Cancel after a reconnect never stops a replacement sign-in", async () => {
    const { run, app, target, stops, start, stop } = await olderEngine();
    expect(await start()).toMatchObject({ result: "started" });
    app.client.pause();
    await run.client.call("agent.sign-in.stop", { agent: "codex" });
    expect(await run.apply({ type: "signInAgent", ...target })).toMatchObject({
      result: "started",
    });
    app.client.retry();
    await connected(app.client);
    await stop();
    expect(stops()).toHaveLength(0);
  });

  it("#5929: losing a start's answer stops only that attempt and an old screen cannot stop the next", async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const target = { agent: "codex", away: true } as const;
    const start = (ref: string) =>
      run.apply(parseBridgeCommand({ type: "signInAgent", ...target, ref }));
    run.hold.when = (frame) =>
      frame.t === "answer" && (frame.value as AgentSignInStart)?.result === "started";
    const lost = start("first");
    await expect.poll(() => run.hold.frames.length).toBe(1);
    await run.client.connect({ url: run.address });
    await expect(lost).rejects.toBeInstanceOf(OutcomeUnknownError);
    run.hold.when = null;
    await until(run.client, (state) => row(state, "codex")?.lastSignIn === "not-finished");
    expect(await start("second")).toMatchObject({ result: "started" });
    await run.apply(parseBridgeCommand({ type: "stopAgentSignIn", ...target, ref: "first" }));
    const other = createEngineSession(run.client);
    await other.apply({ type: "stopAgentSignIn", ...target, ref: "second" });
    const sent = run.sockets
      .flatMap(({ sent }) => sent)
      .filter((frame) => String(frame.kind).startsWith("agent.sign-in"));
    expect(sent.map((frame) => frame.kind)).toEqual([
      "agent.sign-in.away",
      "agent.sign-in.away.stop",
      "agent.sign-in.away",
    ]);
    const { attempt } = sent[0]!.payload as { attempt: string };
    expect(attempt).toEqual(expect.any(String));
    expect(sent[1]!.payload).toEqual({ attempt });
    expect(sent[2]!.payload).toMatchObject({ agent: "codex", attempt: expect.any(String) });
    expect(sent[2]!.payload).not.toEqual(sent[0]!.payload);
  });

  it("a turn that ends because the agent is signed out shows the card with Sign in", async () => {
    const run = await setUp({
      claudeTurns: [[{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }]],
    });
    run.place("claude");
    run.signed.claude = true;
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
    const { botId } = await run.apply({
      type: "createBot",
      name: "Otto",
      avatar: null,
      account: null,
      provider: "claude",
      model: "",
      effort: null,
      job: "Plans the day.",
      stamp: {
        gatewayId: run.client.state.connection.gatewayId,
        target: run.client.state.connection.target,
      },
    });
    const { key } = await run.apply({
      type: "createTask",
      botId,
      text: "Morning. What's on today?",
      label: "Morning",
    });
    const state = await until(run.client, (now) => {
      const failed = now.transcripts[key]?.runs[0]?.error?.kind === "not-signed-in";
      return failed && now.accounts.bindings.some((each) => each.botId === botId) && now;
    });
    const bridge = {
      desktopUpdates: noDesktopUpdates,
      info: { kind: "desktop", version: "test" },
      getState: () => state,
      subscribe: () => () => {},
      send: () => Promise.reject(new Error("not in this test")),
      invoke: () => Promise.reject(new Error("not in this test")),
      attach: () => Promise.reject(new Error("not in this test")),
    } as unknown as ClawtrateBridge;
    const transcript = state.transcripts[key]!;
    const card = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run: transcript.runs[0]!,
          bot: state.bots.find((each) => each.id === botId)!,
          transcript,
          taskKey: key,
        }),
      }),
    );
    expect(card).toContain("Otto can&#x27;t answer yet");
    expect(card).toContain("Claude Code isn&#x27;t signed in on this Mac.");
    expect(card.match(/data-variant="primary"[^>]*>Sign in</g)).toHaveLength(1);
  });

  it("a turn that ends signed out says the agent is ready, with Try again, once a later look finds it so", async () => {
    const run = await setUp({
      claudeTurns: [[{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }]],
    });
    run.place("claude");
    run.signed.claude = true;
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
    const { botId } = await run.apply({
      type: "createBot",
      name: "Otto",
      avatar: null,
      account: null,
      provider: "claude",
      model: "",
      effort: null,
      job: "Plans the day.",
      stamp: {
        gatewayId: run.client.state.connection.gatewayId,
        target: run.client.state.connection.target,
      },
    });
    const { key } = await run.apply({
      type: "createTask",
      botId,
      text: "Morning. What's on today?",
      label: "Morning",
    });
    const failed = await until(run.client, (now) => {
      const ended = now.transcripts[key]?.runs[0];
      return ended?.error?.kind === "not-signed-in" && ended;
    });
    // Signed in again since: a look after the failure finds it ready.
    run.engineClock.advance(LOOK_AGAIN_MS);
    await run.client.call("agents.look", {});
    const state = await until(run.client, (now) => {
      const looked = row(now, "claude");
      return (
        looked?.state === "ready" &&
        (looked.lookedAt ?? 0) > (failed.endedAt ?? Infinity) &&
        now.accounts.bindings.some((each) => each.botId === botId) &&
        now
      );
    });
    const bridge = {
      desktopUpdates: noDesktopUpdates,
      info: { kind: "desktop", version: "test" },
      getState: () => state,
      subscribe: () => () => {},
      send: () => Promise.reject(new Error("not in this test")),
      invoke: () => Promise.reject(new Error("not in this test")),
      attach: () => Promise.reject(new Error("not in this test")),
    } as unknown as ClawtrateBridge;
    const transcript = state.transcripts[key]!;
    const card = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run: transcript.runs[0]!,
          bot: state.bots.find((each) => each.id === botId)!,
          transcript,
          taskKey: key,
        }),
      }),
    );
    expect(card).toContain("Claude Code is ready on this Mac.");
    expect(card).not.toContain("isn&#x27;t signed in");
    expect(card.match(/data-variant="primary"[^>]*>Try again</g)).toHaveLength(1);
  });
});

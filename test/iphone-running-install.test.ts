// What the iPhone app offers while an installer on the engine's Windows PC may still run that the
// engine waits for no more. The engine, its client and the app's own setup are the real ones. The app is
// drawn with its own packages, so those are loaded and replaced by their path: this folder has none.
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { initialState, type ClawtrateState, type EngineAgent } from "../packages/core/src/index.ts";
import { engineHelpChecks, helpViewer } from "../packages/engine-client/src/commands/help.ts";
import { foldShell } from "../packages/engine-client/src/fold/shell.ts";
import { installCodex } from "../packages/engine/src/agents/install-windows-codex.ts";
import { COUNT_MS, END_MS } from "../packages/engine/src/agents/install-windows.ts";
import { readHelp } from "../packages/engine/src/help.ts";
import type { ShellAgent } from "../packages/engine/src/wire/frames.ts";
import {
  JOB,
  passes,
  POWERSHELL,
  windowsComputer,
} from "../packages/engine/test/windows-installs.ts";

vi.mock("../apps/mobile/node_modules/react-native/index.js", () => ({
  ...{ View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable" },
  ...{ ScrollView: "ScrollView", Modal: "Modal", ActionSheetIOS: {}, Alert: {} },
  StyleSheet: { hairlineWidth: 1 },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Linking: { openURL: async () => {} },
  Keyboard: { addListener: () => ({ remove() {} }) },
  AccessibilityInfo: { announceForAccessibilityWithOptions() {} },
  useWindowDimensions: () => ({ scale: 3, fontScale: 1 }),
}));
// Sheets that need the phone. What opens them is the setup's own.
vi.mock("../apps/mobile/src/screens/SelectText.tsx", () => ({ copyAndSay() {} }));
vi.mock("../apps/mobile/src/components/HelpSheet.tsx", () => ({ HelpSheet: "HelpSheet" }));
const send = vi.hoisted(() => vi.fn());
vi.mock("../apps/mobile/src/runtime.ts", () => ({
  useRuntime: () => ({ client: { store: { get: () => ({}) } }, send, redactExcerpt: String }),
}));

interface Node {
  props: Record<string, unknown>;
  findAll(matches: (node: Node) => boolean): Node[];
}
interface Drawn {
  root: Node;
  update(element: unknown): void;
  unmount(): void;
}
const own = createRequire(join(import.meta.dirname, "../apps/mobile/package.json"));
const { createElement } = own("react") as { createElement(type: unknown, props: object): unknown };
const { act, create } = own("react-test-renderer") as {
  act(work: () => Promise<void>): Promise<void>;
  create(element: unknown): Drawn;
};
/** The app's own file at `path`, with what of it the test takes: this folder has no types for it. */
const app = async <Module>(path: string) =>
  (await import(join(import.meta.dirname, "../apps/mobile/src", path))) as Module;

let drawn: Drawn | undefined;
afterEach(async () => {
  await act(async () => drawn?.unmount());
  drawn = undefined;
});

it.each(["another phone", "the phone that asked for it"])(
  "#2109: while an installer on a Windows PC may still run, %s offers no install, no other try and no command; once it has ended, what a look finds decides",
  async (whose) => {
    const { useAgentSignIn } = await app<{
      useAgentSignIn(state: ClawtrateState): { install(key: string): void };
    }>("agent-sign-in.ts");
    const { AgentSetup } = await app<{ AgentSetup: unknown }>("components/AgentSetup.tsx");
    const pc = windowsComputer({
      installs: { codex: installCodex },
      get: async () => ({
        ...{ status: 200, location: null, close() {} },
        body: (async function* () {
          yield Buffer.from("made up");
        })(),
      }),
    });
    pc.computer.may = `can ${JOB}`;
    pc.computer.counts = false;
    pc.computer.jobIs = "there";
    await pc.work.lookAll();

    /** The app's state, as its client makes it of what the engine says now. */
    const state = (): ClawtrateState => {
      const connection = {
        ...initialState.connection,
        ...{ status: "connected", windows: true, canManage: true, scopes: ["manage"] },
      } as ClawtrateState["connection"];
      const shell = { ...pc.record.shell(0), agents: pc.work.list() as ShellAgent[] };
      return foldShell({ ...initialState, connection }, shell, {
        ...{ gatewayId: connection.gatewayId, target: connection.target, connectedAt: 0 },
      });
    };
    let signIn!: { install(key: string): void };
    const Setup = ({ now }: { now: ClawtrateState }) => {
      signIn = useAgentSignIn(now);
      const rows = now.engineAgents!.filter((row: EngineAgent) => row.agent === "codex");
      return createElement(AgentSetup, { state: now, setup: { rows, computer: "PC", ...signIn } });
    };
    const draw = () =>
      act(async () => {
        const element = createElement(Setup, { now: state() });
        if (drawn) drawn.update(element);
        else drawn = create(element);
      });
    /** What it offers: its buttons, and a command to copy. */
    const offers = () => [
      ...new Set(
        drawn!.root
          .findAll((node) => typeof node.props.testID === "string")
          .map((node) => String(node.props.testID)),
      ),
    ];
    /** What Get help can do about it. */
    const fixes = async () => {
      const answer = await readHelp(pc.record, pc.work, {}, () => 0, {
        ...{ look: undefined, signal: new AbortController().signal },
      });
      if ("refused" in answer) throw new Error(answer.refused);
      return engineHelpChecks(answer.value, helpViewer(state().connection))
        .filter((check) => check.agent === "codex")
        .map((check) => check.fix);
    };

    await draw();
    expect(offers()).toContain("setup-install-codex");
    expect(await fixes()).toEqual(["install"]);

    const answer = pc.install("codex");
    send.mockReturnValue(answer);
    if (whose !== "another phone") await act(async () => signIn.install("codex:codex"));
    const installer = await vi.waitFor(() => {
      const [, found] = pc.started.filter(({ launch }) => launch.command === POWERSHELL);
      expect(found).toBeDefined();
      return found!;
    });
    passes(installer);
    installer.exit(1);
    await vi.waitFor(() => expect(pc.started.at(-2)!.written).toEqual(["\n"]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    pc.clock.advance(END_MS);
    expect(await answer).toEqual({ result: "failed", reason: "timed-out" });

    await draw();
    // A look is no try: it runs nothing of the installer's.
    expect(offers()).toEqual(["setup-check"]);
    expect(await fixes()).toEqual([undefined]);

    pc.computer.jobIs = "gone";
    pc.clock.advance(COUNT_MS);
    await vi.waitFor(() => expect(pc.row("codex").installing).toBe(false));
    await draw();
    expect(offers()).toContain("setup-install-codex");
    expect(await fixes()).toEqual(["install"]);
  },
);

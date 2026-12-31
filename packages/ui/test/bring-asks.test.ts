// Ask before changes in Bring your bots over, mounted over the run itself: one choice for the new
// bots of a run, with New bot's start, sent with each of them and kept when the same bots
// are chosen again; what the page says where an agent can't ask or decides that itself.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  BridgeCommand,
  ClawtrateBridge,
  EngineAgent,
  ImportBotPreview,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import { BringBotsOver } from "../src/import/BringBotsOver.tsx";
import { useBringOver } from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: object): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.stubGlobal("document", { getElementById: () => ({}) });

// Plain stand-ins for the modal and for the picker, whose menu needs a page.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", {}, children),
    Confirm: () => null,
  };
});
vi.mock("../src/bots/parts.tsx", async () => {
  const react = await import("react");
  return { Select: (props: object) => react.createElement("pick", props) };
});

const HOME = "openclaw-0123456789abcdef";
const row = (agent: EngineAgent["agent"], more: Partial<EngineAgent> = {}): EngineAgent => ({
  ...{ agent, state: "ready", canInstall: true, canSignIn: false, installCommand: null },
  ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
  ...more,
});
const CLAUDE = row("claude");
const CODEX = row("codex");
const KIRO = row("kiro", { canAskFirst: false });
const bot = (name: string, more: Partial<ImportBotPreview> = {}): ImportBotPreview => ({
  ...{ source: `openclaw:home:${name.toLowerCase()}`, name, skills: 0, schedules: 0, chats: 1 },
  ...{ left: {}, before: false },
  ...more,
});
const HERE = bot("Pebble", {
  ...{ before: true, botId: "pebble", new: { files: 0, skills: 0, chats: 1, schedules: 0 } },
});

let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

/** The sheet at `bots`, on an engine with `agents`; `cant`, what an agent's account says of asking. */
async function sheet(
  bots: ImportBotPreview[],
  agents: EngineAgent[] = [CLAUDE],
  {
    cant = {},
    old = false,
    refuse = false,
    tells = false,
  }: { cant?: Record<string, object>; old?: boolean; refuse?: boolean; tells?: boolean } = {},
) {
  const starts: Extract<BridgeCommand, { type: "importStart" }>[] = [];
  const state = {
    connection: {
      ...{ engine: true, status: "connected", gatewayId: "engine-1", target: "t", clientId: "c" },
      ...{ hello: 1, canManage: true, scopes: ["owner"] },
    },
    engineAgents: agents,
    ...(!old && { reviewsStarts: true }),
    accounts: {
      models: [],
      accounts: agents.map(({ agent }) => ({
        ...{ id: `${agent}:${agent}`, provider: agent },
        ...cant[agent],
      })),
      bindings: [{ botId: "pebble", provider: "claude" }],
    },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type === "importStart") {
        starts.push(command);
        return { importId: String(starts.length) };
      }
      // The second bot is refused or the run stops before it, which an older engine leaves out:
      // only one that `tells` of it is offered Finish.
      const { bots: sources } = starts.at(-1)!;
      const reached = refuse || tells ? sources : sources.slice(0, 1);
      const ended = reached.map((source, at) => ({
        ...{ source, botId: at === 0 ? source : null, came: {}, left: {} },
        ...(at > 0 &&
          (refuse ? { refused: "Choose again.", left: { botsRefused: 1 } } : { unfinished: true })),
      }));
      return { id: "1", status: refuse ? "done" : "stopped", bots: ended };
    },
  } as unknown as ClawtrateBridge;
  let home = HOME;
  let now = bots;
  let opening = 0;
  const Hold = () => {
    const over = useBringOver(bridge, undefined);
    return createElement(BringBotsOver, {
      ...{ key: opening, over, agents, running: undefined, bots: [], where: "Studio" },
      found: {
        status: "ready",
        homes: [{ id: home, product: "openclaw", name: ".openclaw", bots: now }],
      },
      initial: over.run === null ? { at: "choose", home: HOME } : { at: "sources" },
      ...{ onAgain: () => {}, onOpen: () => {}, onClose: () => {} },
    });
  };
  const drawn = () => createElement(BridgeProvider, { bridge, children: createElement(Hold) });
  await act(() => {
    // A source's row measures itself (`SourceRow`), which this renderer draws no element for.
    tree = create(drawn(), { createNodeMock: () => ({ removeAttribute: () => {} }) });
  });
  const all = (match: (node: Instance) => boolean) => tree!.root.findAll(match);
  const button = (words: RegExp) =>
    all((node) => node.type === "button" && words.test(text(node)))[0]!;
  const click = (words: RegExp) =>
    act(async () => {
      expect(button(words).props.disabled).not.toBe(true);
      (button(words).props.onClick as () => void)();
    });
  return {
    starts,
    click,
    back: (nextHome = HOME, engine = "engine-1") =>
      act(() => {
        const back = all((node) => node.props["aria-label"] === "Back")[0]!;
        (back.props.onClick as () => void)();
        home = nextHome;
        state.connection.gatewayId = engine;
        tree!.update(drawn());
      }),
    /** Each choice, marked as the page shows it; none where it has no choice. */
    choice: () =>
      all((node) => node.type === "button" && node.props.role === "radio").map(
        (node) =>
          `${text(node)}${node.props["aria-checked"] === true ? " ✓" : ""}${
            node.props.disabled === true ? " (off)" : ""
          }`,
      ),
    says: () => text(tree!.root),
    waits: () => button(/^Bring (\d|over)/).props.disabled === true,
    /** What each bot of the last start was sent with. */
    sent: () =>
      Object.values(starts.at(-1)!.agent).map((each: string | { permissions: string }) =>
        typeof each === "string" ? each : each.permissions,
      ),
    /** The next look finds these, and the page is drawn, or opened again. */
    look: (next: ImportBotPreview[], again = false) =>
      act(() => {
        now = next;
        if (again) opening++;
        tree!.update(drawn());
      }),
  };
}

const free = (who: string) =>
  `${who} can change or delete files and run commands on Studio without checking with you.`;
const WAITS = "A routine waits until you answer.";
const [ASKING, FREELY] = [
  ["Ask me first ✓", "Let it work without asking"],
  ["Ask me first", "Let it work without asking ✓"],
];

it("#5850: bots brought over work without asking, as a new bot does, unless the person chooses Ask me first for the run", async () => {
  const at = await sheet([bot("Fern"), bot("Scout")]);
  expect(at.says()).toContain("Ask before changes");
  expect(at.choice()).toEqual(FREELY);
  expect(at.says()).toContain(free("The new bots"));
  await at.click(/^Bring 2/);
  expect(at.sent()).toEqual(["full", "full"]);

  const other = await sheet([bot("Fern"), bot("Scout")]);
  await other.click(/^Ask me first/);
  expect(other.choice()).toEqual(ASKING);
  expect(other.says()).not.toContain(free("The new bots"));
  await other.click(/^Bring 2/);
  expect(other.sent()).toEqual(["ask", "ask"]);
});

it("#5850: what was chosen stays for the same bots after a stop, also in a sheet opened again, and a home chosen anew starts afresh", async () => {
  const [fern, scout] = [bot("Fern"), bot("Scout")];
  const at = await sheet([fern, scout]);
  await at.click(/^Ask me first/);
  await at.click(/^Bring 2/);
  await at.look([fern, scout], true);
  await at.click(/^Check again$/);
  await at.look([{ ...fern, before: true, botId: "fern" }, { ...scout }]);
  expect(at.choice()).toEqual(ASKING);
  await at.click(/^Bring /);
  expect(at.starts).toHaveLength(2);
  expect(at.sent()).toEqual(["ask"]);

  const other = await sheet([fern, scout]);
  await other.click(/^Ask me first/);
  await other.back("openclaw-123456789abcdef0");
  await other.click(/^Bring over$/);
  // Reopening a listed home waits for a fresh preview before offering its choices.
  expect(other.choice()).toEqual([]);
  await other.look([fern, scout]);
  expect(other.choice()).toEqual(FREELY);
});

it("#8266: Back keeps Ask me first for the same source and sends it with the bots", async () => {
  const fern = bot("Fern");
  const at = await sheet([fern]);
  await at.click(/^Ask me first/);
  await at.back();
  await at.click(/^Bring over$/);
  expect(at.choice()).toEqual([]);
  await at.look([fern]);
  expect(at.choice()).toEqual(ASKING);
  await at.click(/^Bring 1/);
  expect(at.sent()).toEqual(["ask"]);
});

it("#8266: the same folder on another computer starts afresh and the first keeps its choice", async () => {
  const fern = bot("Fern");
  const at = await sheet([fern]);
  await at.click(/^Ask me first/);
  await at.back(HOME, "engine-2");
  await at.click(/^Bring over$/);
  await at.look([fern]);
  expect(at.choice()).toEqual(FREELY);
  await at.back();
  await at.click(/^Bring over$/);
  await at.look([fern]);
  expect(at.choice()).toEqual(ASKING);
});

it("#8266: Back keeps full access for the limits already seen and asks again for new ones", async () => {
  const fern = bot("Fern", { limits: ["read"] });
  const scout = bot("Scout");
  const at = await sheet([fern, scout]);
  await at.click(/^Let it work/);
  await at.back();
  await at.click(/^Bring over$/);
  await at.look([fern, scout]);
  expect(at.choice()).toEqual(FREELY);
  await at.back();
  await at.click(/^Bring over$/);
  await at.look([fern, { ...scout, limits: ["sandbox"] }]);
  expect(at.choice()).toEqual(ASKING);
  await at.click(/^Bring 2/);
  expect(at.sent()).toEqual(["ask", "ask"]);
});

it("#8266: going back cannot give a bot full access when its agent stops supporting Ask me first", async () => {
  const fern = bot("Fern");
  const agent = row("codex");
  const at = await sheet([fern], [agent]);
  await at.click(/^Ask me first/);
  await at.back();
  agent.canAskFirst = false;
  await at.click(/^Bring over$/);
  await at.look([fern]);
  expect(at.waits()).toBe(true);
  expect(at.choice()).not.toEqual(FREELY);
  expect(at.starts).toHaveLength(0);
});

it("#5850: with only bots already here ticked there is nothing to choose, and beside a new one it is sent for the new one", async () => {
  const at = await sheet([HERE]);
  expect(at.choice()).toEqual([]);
  expect(at.says()).not.toContain("Ask before changes");
  expect(at.waits()).toBe(false);

  const beside = await sheet([HERE, bot("Fern")]);
  expect(beside.says()).toContain(free("Fern"));
  await beside.click(/^Ask me first/);
  await beside.click(/^Bring /);
  // The one here is sent by its agent's name alone, which says nothing of asking.
  expect(beside.starts[0]!.agent).toMatchObject({ [HERE.source]: "claude" });
  expect(beside.sent()).toEqual(["claude", "ask"]);
});

it("#5850: an agent that decides by itself says so in the choice's place, and beside others under it", async () => {
  const at = await sheet([bot("Fern")], [KIRO, CLAUDE]);
  const pick = (agent: string, name: string) =>
    act(() => {
      const label = `Runs on, ${name}`;
      const picker = tree!.root.findAll(
        (node) => node.type === "pick" && node.props.label === label,
      )[0]!;
      (picker.props.onChoose as (value: string) => void)(agent);
    });
  await pick("kiro", "Fern");
  expect(at.choice()).toEqual([]);
  expect(at.says()).toContain("Kiro decides this itself.");
  await at.click(/^Bring 1/);
  // As New bot sends it there.
  expect(at.sent()).toEqual(["full"]);

  const mixed = await sheet([bot("Fern"), bot("Scout")], [KIRO, CLAUDE]);
  await pick("kiro", "Fern");
  await mixed.click(/^Ask me first/);
  expect(mixed.says()).toContain("Kiro decides this itself.");
  await mixed.click(/^Bring 2/);
  expect(mixed.sent()).toEqual(["full", "ask"]);
});

it("#5850: where asking can't be, the page says why, waits only while it is chosen, and working without asking goes at once", async () => {
  const at = await sheet([bot("Fern")], [CODEX], { cant: { codex: { asksNotYet: true } } });
  expect(at.says()).toContain("Asking before changes doesn't work with Codex on Windows yet.");
  expect(at.choice()).toEqual(["Ask me first (off)", "Let it work without asking ✓"]);
  await at.click(/^Bring 1/);
  expect(at.sent()).toEqual(["full"]);

  const update = await sheet([bot("Fern")], [CODEX], { cant: { codex: { programNeeds: "asks" } } });
  await update.click(/^Ask me first/);
  expect(update.says()).toContain("Update Codex on Studio to use Ask before changes.");
  expect(update.waits()).toBe(true);
  await update.click(/^Let it work/);
  await update.click(/^Bring 1/);
  expect(update.sent()).toEqual(["full"]);

  // An engine from before makes every bot one that never asks: nothing here says otherwise.
  const old = await sheet([bot("Fern")], [CLAUDE], { old: true });
  expect(old.says()).toContain("The engine on Studio needs an update to ask before changes.");
  expect(old.choice()).toEqual(["Ask me first (off)", "Let it work without asking ✓"]);
  await old.click(/^Bring 1/);
  expect(old.starts[0]!.agent).toBe("claude");
});

it("#5850: asking chosen before a bot goes to an agent that can't ask yet holds the press until one of the two changes", async () => {
  const at = await sheet([bot("Fern")], [CLAUDE, CODEX], { cant: { codex: { asksNotYet: true } } });
  const pick = (agent: string) =>
    act(() => {
      const picker = tree!.root.findAll((node) => node.type === "pick")[0]!;
      (picker.props.onChoose as (value: string) => void)(agent);
    });
  await pick("claude");
  await at.click(/^Ask me first/);
  await pick("codex");
  expect(at.says()).toContain(
    "Asking before changes doesn't work with Codex on Windows yet. Choose another agent, or give Fern full access.",
  );
  expect(at.choice()).toEqual(["Ask me first (off)", "Let it work without asking"]);
  expect(at.waits()).toBe(true);
  await pick("claude");
  expect(at.choice()).toEqual(ASKING);
  expect(at.waits()).toBe(false);
});

it("#5850: a new bot that brings routines says a routine waits for an answer, while it is to ask", async () => {
  const at = await sheet([bot("Fern", { schedules: 2 })]);
  expect(at.says()).not.toContain(WAITS);
  await at.click(/^Ask me first/);
  expect(at.says()).toContain(WAITS);

  const none = await sheet([bot("Fern"), { ...HERE, schedules: 3 }]);
  await none.click(/^Ask me first/);
  expect(none.says()).not.toContain(WAITS);
});

it("#8666: a limited bot stays put when the engine cannot ask before changes", async () => {
  const old = await sheet([bot("Fern", { limits: ["folderOnly"] })], [CLAUDE], { old: true });
  expect(old.says()).toContain("The engine on Studio needs an update to ask before changes.");
  expect(old.waits()).toBe(true);
  expect(old.choice()).toEqual(["Ask me first (off)", "Let it work without asking"]);
  expect(old.starts).toHaveLength(0);
});

it("#7882: each new bot's limits stay beside its name and explain why the selection starts on Ask me first", async () => {
  const at = await sheet([
    { ...HERE, limits: ["read"] },
    bot("Fern", { limits: ["read", "ask"] }),
    bot("Scout", { limits: ["sandbox", "future"] }),
    bot("Willow"),
  ]);
  expect(at.says()).not.toContain("Pebble could");
  expect(at.says()).toContain("Fern could only read files and asked before commands.");
  expect(at.says()).toContain(
    "Scout ran in a sandbox and had limits that Clawtrate couldn't read.",
  );
  expect(at.says()).not.toContain("future");
  expect(at.says().match(/These limits don't come along\./g)).toHaveLength(1);
  expect(at.choice()).toEqual(ASKING);
  expect(at.says()).toContain("Chosen because Fern and Scout had limits.");
  await at.click(/^Bring /);
  expect(at.sent()).toEqual(["claude", "ask", "ask", "ask"]);
});

it("#7882: only ticked new bots set the default and choosing either way clears the reason", async () => {
  const at = await sheet([
    { ...HERE, limits: ["read"] },
    bot("Fern", { limits: ["unknown"] }),
    bot("Scout"),
  ]);
  const toggle = () =>
    act(() => {
      const box = tree!.root.findAll(
        (node) => node.type === "input" && node.props["aria-label"] === "Fern",
      )[0]!;
      (box.props.onChange as () => void)();
    });
  await toggle();
  expect(at.choice()).toEqual(FREELY);
  expect(at.says()).not.toContain("Chosen because");
  // Allowing Scout to work freely while Fern is unticked doesn't also allow Fern.
  await at.click(/^Ask me first/);
  await at.click(/^Let it work/);
  await toggle();
  expect(at.choice()).toEqual(ASKING);
  expect(at.says()).toContain("Chosen because Fern had limits.");
  await at.click(/^Let it work/);
  expect(at.says()).not.toContain("Chosen because");
  expect(at.says()).toContain("These limits don't come along.");
  await at.click(/^Ask me first/);
  expect(at.says()).not.toContain("Chosen because");
  await at.click(/^Let it work/);
  await at.click(/^Bring /);
  expect(at.sent()).toEqual(["claude", "full", "full"]);
});

it("#7882: a limited bot waits for a choice when its agent can't ask or decides by itself", async () => {
  const fern = bot("Fern", { limits: ["sandbox"] });
  const at = await sheet([fern], [CODEX], { cant: { codex: { asksNotYet: true } } });
  expect(at.waits()).toBe(true);
  expect(at.choice()).toEqual(["Ask me first (off)", "Let it work without asking"]);
  expect(at.says()).not.toContain("Chosen because");
  await at.click(/^Let it work/);
  await at.click(/^Bring /);
  expect(at.sent()).toEqual(["full"]);

  const other = await sheet([fern], [CLAUDE, KIRO]);
  const pick = (value: string) =>
    act(() => {
      const picker = tree!.root.findAll((node) => node.type === "pick")[0]!;
      (picker.props.onChoose as (value: string) => void)(value);
    });
  await pick("kiro");
  expect(other.waits()).toBe(true);
  expect(other.says()).toContain("Kiro decides this itself.");
  expect(other.says()).not.toContain("Chosen because");
  await pick("claude");
  expect(other.waits()).toBe(false);
  await other.click(/^Bring /);
  expect(other.sent()).toEqual(["ask"]);
});

it("#7882: a bot already here and a preview from before limits say nothing about leaving limits behind", async () => {
  const at = await sheet([{ ...HERE, limits: ["read"] }, bot("Scout")]);
  expect(at.choice()).toEqual(FREELY);
  expect(at.says()).not.toContain("limits");
  expect(at.says()).not.toContain("could only read");
});

it.each(["Try again", "Check again"])(
  "#7882: %s keeps automatic asking when only the unrestricted bot remains",
  async (action) => {
    const fern = bot("Fern", { limits: ["folderOnly"] });
    const scout = bot("Scout");
    const at = await sheet([fern, scout], [CLAUDE], { refuse: action === "Try again" });
    await at.click(/^Bring 2/);
    expect(at.sent()).toEqual(["ask", "ask"]);
    await at.click(action === "Try again" ? /^Try again$/ : /^Check again$/);
    await at.look([{ ...fern, before: true, botId: "fern" }, scout]);
    expect(at.choice()).toEqual(ASKING);
    await at.click(/^Bring /);
    expect(at.sent()).toEqual(["ask"]);
  },
);

it("#6444: Finish brings the bot that didn't come as the run had it, asking first", async () => {
  const fern = bot("Fern", { limits: ["folderOnly"] });
  const at = await sheet([fern, bot("Scout")], [CLAUDE], { tells: true });
  await at.click(/^Bring 2/);
  await at.click(/^Finish$/);
  expect(at.starts).toHaveLength(2);
  expect(at.sent()).toEqual(["ask"]);
});

it("#7882: the page distinguishes possible limits from known ones and describes a sandbox for some chats", async () => {
  const at = await sheet([bot("Fern", { limits: ["included"] })]);
  expect(at.says()).toContain("Fern may have had limits that Clawtrate couldn't read.");
  expect(at.choice()).toEqual(ASKING);
  expect(at.says()).toContain("Chosen because Fern may have had limits.");
  await at.look([bot("Fern", { limits: ["folderOnly"] })]);
  expect(at.says()).toContain("Fern could only use files in its folder.");
  await at.look([bot("Fern", { limits: ["someChats", "askSome"] })]);
  expect(at.says()).toContain("Fern ran some chats in a sandbox and asked before some commands.");
});

// What each bot runs on in Bring your bots over, mounted: every agent the engine says can run a bot
// is offered, by the rule setup goes by; a ticked bot always counts; free models are only ever the
// person's own choice for that bot; and nothing changes a bot's agent but the person.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineAgent, ImportBotPreview, ImportProduct } from "@clawtrate/core";
import { BringBotsOver, type Toggled } from "../src/import/BringBotsOver.tsx";
import type { BringOver, BringRun } from "../src/import/run.ts";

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
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.stubGlobal("document", { getElementById: () => ({}) });

// Plain stand-ins for the modal and for the picker, whose menu needs a page.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
vi.mock("../src/bots/parts.tsx", async () => {
  const react = await import("react");
  return { Select: (props: object) => react.createElement("pick", props) };
});

type Row = Partial<EngineAgent> & Pick<EngineAgent, "agent" | "state">;
const row = (more: Row): EngineAgent => ({
  canInstall: true,
  canSignIn: false,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});
const none = (["codex", "claude", "opencode", "kiro"] as const).map((agent) =>
  row({ agent, state: "not-found" }),
);
/** The engine's rows, in its own order, with these as said and the others not on the computer. */
const rows = (...given: Row[]) =>
  none.map((each) => {
    const mine = given.find(({ agent }) => agent === each.agent);
    return mine === undefined ? each : row(mine);
  });
const CLAUDE: Row = { agent: "claude", state: "ready" };
const CODEX: Row = { agent: "codex", state: "ready" };
const CONNECTED: Row = { agent: "opencode", state: "ready" };
const FREE: Row = { agent: "opencode", state: "unknown", freeModels: "chosen" };
const OFFERED: Row = { agent: "opencode", state: "unknown", freeModels: "offered" };
const LOOKING: Row = { agent: "opencode", state: "looking" };

const preview = (name: string, model?: string): ImportBotPreview => ({
  source: `source:home:${name.toLowerCase()}`,
  name,
  skills: 0,
  schedules: 0,
  chats: 1,
  left: {},
  before: false,
  ...(model === undefined ? {} : { model }),
});

let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

/** The sheet at the bots of a home, with what a person can see and press there. */
async function sheet(
  agents: EngineAgent[],
  {
    bots = [preview("Pebble")],
    product = "openclaw",
    toggled,
  }: { bots?: ImportBotPreview[]; product?: ImportProduct; toggled?: Toggled } = {},
) {
  const start = vi.fn<BringOver["start"]>();
  const setUp = vi.fn<(agent: EngineAgent["agent"] | null, toggled: Toggled) => void>();
  const over = { run: null, starts: [], start } as unknown as BringOver;
  const home = `${product}-0123456789abcdef`;
  const drawn = (now: EngineAgent[]) =>
    createElement(BringBotsOver, {
      found: { status: "ready", homes: [{ id: home, product, name: `.${product}`, bots }] },
      over,
      agents: now,
      running: undefined,
      bots: [],
      where: "this Mac",
      initial: { at: "choose", home },
      onAgain: () => {},
      toggled: toggled ?? null,
      onSetUp: setUp,
      onOpen: () => {},
      onClose: () => {},
    });
  await act(() => {
    tree = create(drawn(agents));
  });
  const all = (match: (node: Instance) => boolean) => tree!.root.findAll(match);
  const button = (words: string | RegExp) =>
    all(
      (node) =>
        node.type === "button" &&
        (typeof words === "string" ? text(node) === words : words.test(text(node))),
    )[0];
  const pick = (name: string) =>
    all((node) => node.type === "pick" && node.props.label === `Runs on, ${name}`)[0];
  return {
    start,
    setUp,
    button,
    /** The one press: its words and whether it can be pressed. */
    press: () => {
      const main = button(/^Bring \d+ bots? over$/)!;
      return [text(main), main.props.disabled !== true];
    },
    /** What a row's end shows: the picker's value, or the agent's name in words. */
    ends: () =>
      all((node) => node.type === "li" && node.props["data-testid"] === "bring-bot").map((li) => {
        const picker = li.findAll((node) => node.type === "pick")[0];
        const word = li.findAll((node) => node.props.className === "bring-word")[0];
        return picker ? `pick:${String(picker.props.value)}` : word ? text(word) : "";
      }),
    choices: (name: string) =>
      (pick(name)?.props.choices as { value: string; note?: string }[] | undefined)?.map(
        ({ value, note }) => (note === undefined ? value : `${value} (${note})`),
      ),
    choose: (name: string, agent: string) =>
      act(() => (pick(name)!.props.onChoose as (value: string) => void)(agent)),
    toggle: (name: string) =>
      act(() =>
        (
          all((node) => node.type === "input" && node.props["aria-label"] === name)[0]!.props
            .onChange as () => void
        )(),
      ),
    click: (words: string | RegExp) => act(() => (button(words)!.props.onClick as () => void)()),
    refresh: (now: EngineAgent[]) => act(() => tree!.update(drawn(now))),
    line: (testId: string) => {
      const found = all(
        (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
      )[0];
      return found === undefined ? null : text(found);
    },
  };
}
const sent = (start: { mock: { calls: Parameters<BringOver["start"]>[] } }) =>
  start.mock.calls.map(([, , bots]) =>
    (bots as BringRun["bots"]).map((bot) => [bot.name, bot.agent]),
  );
const PRIVACY =
  "The companies behind OpenCode's free models may use a bot's chats and memory to improve them. Don't choose them for a bot that knows anything private.";

describe.each(["openclaw", "hermes"] as const)("on an OpenCode-only Mac, from %s", (product) => {
  it("#6462: a connected OpenCode runs a checked bot, counted before and after it is ticked again", async () => {
    const at = await sheet(rows(CONNECTED), { product });
    expect(at.ends()).toEqual(["OpenCode"]);
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
    await at.toggle("Pebble");
    expect(at.press()).toEqual(["Bring 0 bots over", false]);
    await at.toggle("Pebble");
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
    expect(at.line("bring-free-models")).toBeNull();
    await at.click("Bring 1 bot over");
    expect(sent(at.start)).toEqual([[["Pebble", "opencode"]]]);
  });

  it("#6462: free models already on for this computer still wait for a choice on each bot, their warning shown first", async () => {
    const at = await sheet(rows(FREE), { product, bots: [preview("Pebble"), preview("Scout")] });
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.choices("Pebble")).toEqual(["opencode (Free models)"]);
    expect(at.press()).toEqual(["Bring 2 bots over", false]);
    expect(at.line("bring-next-step")).toBe("Choose what 2 bots run on.");
    expect(at.line("bring-free-models")).toBe(PRIVACY);
    await at.choose("Pebble", "opencode");
    expect(at.press()).toEqual(["Bring 2 bots over", false]);
    expect(at.line("bring-next-step")).toBe("Choose what Scout runs on.");
    await at.choose("Scout", "opencode");
    expect(at.press()).toEqual(["Bring 2 bots over", true]);
    expect(at.line("bring-next-step")).toBeNull();
    expect(at.line("bring-free-models")).toBe(PRIVACY);
    await at.click("Bring 2 bots over");
    expect(sent(at.start)).toEqual([
      [
        ["Pebble", "opencode"],
        ["Scout", "opencode"],
      ],
    ]);
  });

  it("#6462: free models nobody turned on, or no agent at all, keep the bot counted and lead to setup", async () => {
    const at = await sheet(rows(OFFERED), { product });
    expect(at.ends()).toEqual(["Not set up"]);
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    expect(at.line("bring-next-step")).toBe(
      "OpenCode isn't set up on this Mac yet. Choose its free models or connect a provider, then bring your bots over.",
    );
    expect(at.button("Set up")!.props["aria-label"]).toBe("Set up OpenCode");
    await at.click("Set up");
    await at.refresh(rows());
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    expect(at.line("bring-next-step")).toBe(
      "No agent is ready on this Mac yet. Set one up, then bring your bots over.",
    );
    expect(at.button("Set up")!.props["aria-label"]).toBeUndefined();
    await at.click("Set up");
    expect(at.setUp.mock.calls.map(([agent]) => agent)).toEqual(["opencode", null]);
    expect(at.start).not.toHaveBeenCalled();
  });

  it("#6462: the bots chosen before setup are the ones chosen after it, in that home alone", async () => {
    const bots = [preview("Pebble"), preview("Scout")];
    const at = await sheet(rows(OFFERED), { product, bots });
    await at.toggle("Scout");
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    await at.click("Set up");
    const [, toggled] = at.setUp.mock.calls[0]!;
    await act(() => tree!.unmount());
    const back = await sheet(rows(CONNECTED), { product, bots, toggled });
    expect(back.ends()).toEqual(["OpenCode", ""]);
    await back.click("Bring 1 bot over");
    expect(sent(back.start)).toEqual([[["Pebble", "opencode"]]]);
    await act(() => tree!.unmount());
    const other = await sheet(rows(CONNECTED), {
      product,
      bots,
      toggled: { ...toggled, home: "another" },
    });
    expect(other.press()).toEqual(["Bring 2 bots over", true]);
  });
});

describe("beside other agents", () => {
  const two = [preview("Otto", "openai/gpt-5.4"), preview("Juniper", "claude-sonnet-4-6")];

  it("#6462: a bot's old model still picks Claude Code or Codex first, with the others there to choose", async () => {
    const at = await sheet(rows(CLAUDE, CODEX, CONNECTED), { bots: [...two, preview("Pip")] });
    expect(at.ends()).toEqual(["pick:codex", "pick:claude", "pick:claude"]);
    expect(at.choices("Otto")).toEqual(["claude", "codex", "opencode"]);
    await at.choose("Pip", "opencode");
    await at.click("Bring 3 bots over");
    expect(sent(at.start)).toEqual([
      [
        ["Otto", "codex"],
        ["Juniper", "claude"],
        ["Pip", "opencode"],
      ],
    ]);
  });

  it("#6462: the free models' warning comes with the first bot put on them and goes with the last", async () => {
    const at = await sheet(rows(CLAUDE, FREE), { bots: two });
    expect(at.ends()).toEqual(["pick:claude", "pick:claude"]);
    expect(at.line("bring-free-models")).toBeNull();
    await at.choose("Otto", "opencode");
    expect(at.line("bring-free-models")).toBe(PRIVACY);
    await at.toggle("Otto");
    expect(at.line("bring-free-models")).toBeNull();
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
  });

  it("#6462: Kiro, or an OpenCode that says nothing of its sign-in, is offered and never chosen for a bot", async () => {
    for (const agent of ["kiro", "opencode"] as const) {
      const at = await sheet(rows({ agent, state: agent === "kiro" ? "ready" : "unknown" }));
      expect(at.ends(), agent).toEqual(["pick:"]);
      expect(at.press(), agent).toEqual(["Bring 1 bot over", false]);
      await at.choose("Pebble", agent);
      expect(at.press(), agent).toEqual(["Bring 1 bot over", true]);
      expect(at.line("bring-free-models"), agent).toBeNull();
    }
  });

  it("#6462: an agent whose version there runs no bot isn't offered", async () => {
    const old = { ...CLAUDE, programNeeds: "runs" } as const;
    const at = await sheet(rows(old, CODEX), { bots: two });
    expect(at.ends()).toEqual(["Codex", "Codex"]);
  });
});

describe("when the engine looks at its agents again", () => {
  it("#6462: a choice stays while its agent is looked at and after, and only the press waits", async () => {
    const at = await sheet(rows(CLAUDE, FREE));
    await at.choose("Pebble", "opencode");
    await at.refresh(rows(CLAUDE, LOOKING));
    expect(at.ends()).toEqual(["pick:opencode"]);
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    expect(at.line("bring-next-step")).toBe("Looking on this Mac…");
    await at.refresh(rows(CLAUDE, FREE));
    expect(at.ends()).toEqual(["pick:opencode"]);
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
  });

  it("#6462: a bot whose agent is gone asks again instead of moving to another", async () => {
    const at = await sheet(rows(CLAUDE, CODEX));
    await at.refresh(rows({ agent: "claude", state: "not-signed-in" }, CODEX));
    expect(at.ends()).toEqual(["pick:"]);
    expect(at.choices("Pebble")).toEqual(["codex"]);
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    expect(at.line("bring-next-step")).toBe("Choose what Pebble runs on.");
    await at.refresh(rows(CLAUDE, CODEX));
    expect(at.ends()).toEqual(["pick:claude"]);
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
  });

  it("#6462: an OpenCode that lost its provider asks before a bot goes on its free models", async () => {
    const at = await sheet(rows(CONNECTED));
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
    await at.refresh(rows(FREE));
    expect(at.ends()).toEqual(["pick:"]);
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    expect(at.line("bring-free-models")).toBe(PRIVACY);
  });

  it("#6462: opened before the first look ends, the bot gets its agent once the look does", async () => {
    const looks = rows(CODEX, { agent: "claude", state: "looking" });
    const at = await sheet(looks, { bots: [preview("Juniper", "claude-sonnet-4-6")] });
    expect(at.ends()).toEqual(["Looking…"]);
    expect(at.press()).toEqual(["Bring 1 bot over", false]);
    await at.refresh(rows(CODEX, CLAUDE));
    expect(at.ends()).toEqual(["pick:claude"]);
    expect(at.press()).toEqual(["Bring 1 bot over", true]);
  });
});

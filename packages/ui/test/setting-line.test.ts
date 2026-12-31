// Undo on a bot's change to its own settings, pressed on the real line over a stand-in bridge: it
// stays after a failure that may pass, and goes after a refusal that won't. A skill's line does too.
import { bridgeError, crossedRefusal, type Bot } from "@clawtrate/core";
import { ThreadLinksContext } from "../src/ThreadLink.tsx";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import type { ClawtrateBridge, EngineLine, LimitLowered, TranscriptItem } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingChangeLine, SettingLine } from "../src/bots/SettingLine.tsx";
import { SkillLine } from "../src/bots/SkillLine.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const state = {
  connection: { status: "connected", canManage: true, gatewayId: "engine-a", target: 1 },
  accounts: { bindings: [] as { botId: string; levels?: string[] }[] },
  bots: [{ id: "ada", runsADay: 10 }] as {
    id: string;
    runsADay: number;
    weekLimit?: { tokens: number };
  }[],
};
/** Each Undo sent, held until the test answers it. */
const sent: { command: unknown; answer(): void; refuse(words: string, kind?: string): void }[] = [];
const bridge = {
  getState: () => state,
  invoke: (command: unknown) =>
    new Promise((answer, reject) =>
      sent.push({
        command,
        answer: () => answer(undefined),
        refuse: (words, kind) => reject(Object.assign(new Error(words), kind && { kind })),
      }),
    ),
} as unknown as ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => bridge,
  useBridgeIfAny: () => bridge,
  useClawtrateState: () => state,
}));

const line: Extract<EngineLine, { kind: "bot-setting-changed" }> = {
  kind: "bot-setting-changed",
  botId: "ada",
  changeId: "c1",
  setting: "instructions",
  undone: false,
};

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  sent.length = 0;
  state.accounts.bindings = [];
});
const show = () =>
  act(() => {
    tree = create(createElement(SettingLine, { line, bot: "Ada" }));
  });
/** The record says the change is undone. */
const undone = () =>
  act(() =>
    tree!.update(createElement(SettingLine, { line: { ...line, undone: true }, bot: "Ada" })),
  );
const button = () => tree!.root.findAll((node) => node.type === "button")[0];
const press = () => act(() => (button()!.props.onClick as () => void)());
const said = () =>
  [tree!.root.findAll((node) => node.props.role === "status")[0]!.props.children]
    .flat()
    .filter((child) => typeof child === "string")
    .join("");

describe("#4239: Undo on a bot's change to its own settings", () => {
  it("#4239: after a failure that may pass, Undo stays on the line and can be pressed again", async () => {
    await show();
    await press();
    expect(said()).toContain("Putting back Ada's earlier instructions…");
    expect(button()).toBeUndefined();
    await act(async () =>
      sent[0]!.refuse("the change couldn't be saved. Try again.", "undo-unfinished"),
    );
    expect(said()).toBe(
      "Ada changed its instructions. Undo didn't go through: " +
        "the change couldn't be saved. Try again.",
    );
    expect(button()).toBeDefined();

    await press();
    expect(sent.map(({ command }) => command)).toMatchObject([
      { type: "undoBotSetting", botId: "ada", changeId: "c1" },
      { type: "undoBotSetting", botId: "ada", changeId: "c1" },
    ]);
    expect(said()).not.toContain("didn't go through");
    await act(async () => sent[1]!.answer());
    await undone();
    expect(said()).toBe("Ada's earlier instructions are back.");
    expect(button()).toBeUndefined();
  });

  it("#4239: after a refusal that won't pass, Undo goes and the line says why", async () => {
    await show();
    await press();
    await act(async () => sent[0]!.refuse("There is nothing to undo."));
    expect(said()).toBe(
      "Ada changed its instructions. Undo didn't go through: There is nothing to undo.",
    );
    expect(button()).toBeUndefined();
  });
});

describe("#4279: Undo of how hard a bot thinks, on a level its model doesn't offer", () => {
  type Effort = Extract<EngineLine, { kind: "run-setting-changed" }>;
  const effort: Effort = {
    kind: "run-setting-changed",
    botId: "ada",
    changeId: "c2",
    setting: "effort",
    from: "max",
    to: "high",
    back: "max",
    undone: false,
  };
  /** The line drawn again with what the bot's model offers now. */
  const offering = (levels: string[] | undefined, line: Effort = effort) => {
    state.accounts.bindings = [
      { botId: "bo", levels: [] },
      { botId: "ada", ...(levels === undefined ? {} : { levels }) },
    ];
    return act(() => {
      const element = createElement(SettingLine, { line, bot: "Ada" });
      if (tree === null) tree = create(element);
      else tree.update(element);
    });
  };

  it("#4279: the line doesn't offer Undo while the model doesn't offer the level it would set, and does once it does", async () => {
    await offering(["low", "high"]);
    expect(said()).toBe("Ada changed how hard it thinks from Max to High.");
    expect(button()).toBeUndefined();
    await offering(["low", "high", "max"]);
    expect(button()).toBeDefined();
    await offering([]);
    expect(button()).toBeUndefined();
    // Nothing known of its levels says nothing against it.
    await offering(undefined);
    expect(button()).toBeDefined();
  });

  it("#4279: a change from no level set, and fast mode turned off, keep Undo whatever the model offers", async () => {
    const { back: _back, ...unset } = effort;
    await offering(["low", "high"], unset);
    expect(button()).toBeDefined();
    const { from: _from, to: _to, ...fast } = unset;
    await offering([], { ...fast, setting: "fast" });
    expect(button()).toBeDefined();
  });
});

describe("#3873: Undo on a bot's change to one of the person's settings", () => {
  const SAID = "New Codex bots now use Codex\u00a0·\u00a0Work.";
  const BACK = "New Codex bots use Codex again.";
  type Change = NonNullable<TranscriptItem["settingChange"]>;
  const change = { changeId: "c3", setting: "new-bots-start", undone: false, replaced: false };
  const draw = (more: Partial<Change> = {}, text = SAID) =>
    act(() => {
      const element = createElement(SettingChangeLine, { change: { ...change, ...more }, text });
      if (tree === null) tree = create(element);
      else tree.update(element);
    });
  afterEach(() => {
    state.connection.canManage = true;
  });

  it("#8625: a typed full-list refusal opens the recorded bot's Rules without repeating Undo", async () => {
    const { refusedFor } = crossedRefusal(
      Object.assign(new Error("Full."), { kind: "undo-rules-full" }),
    );
    const error = bridgeError(
      refusedFor.error,
      undefined,
      undefined,
      undefined,
      undefined,
      refusedFor.kind,
    );
    const opened: string[] = [];
    const forget = setBotSettingsOpener((id) => opened.push(id));
    const render = () =>
      act(() => {
        const element = createElement(
          ThreadLinksContext.Provider,
          {
            value: {
              gatewayId: "engine-a",
              engine: true,
              tasks: [],
              open: () => {},
              bot: (id: string) => (id === "ada" ? ({ id, name: "Ada" } as Bot) : null),
            },
          },
          createElement(SettingChangeLine, {
            change: { ...change, setting: "asks-again", rulesBotId: "ada" },
            text: "Someone else asks again.",
          }),
        );
        if (tree === null) tree = create(element);
        else tree.update(element);
      });
    try {
      await render();
      await press();
      await act(async () =>
        sent[0]!.refuse(error.message, (error as Error & { kind?: string }).kind),
      );
      expect(button()!.props["aria-label"]).toBe("Open Rules for Ada");
      await press();
      expect(opened).toEqual(["ada"]);
      expect(sent).toHaveLength(1);
      state.connection.canManage = false;
      await render();
      expect(button()).toBeUndefined();
    } finally {
      forget();
    }
  });

  it("#8625: a lost Undo answer never infers Rules from the refusal text", async () => {
    await draw({ setting: "asks-again", rulesBotId: "ada" });
    await press();
    await act(async () => sent[0]!.refuse("The Always allow list is full.", "undo-unknown"));
    expect(button()!.props["aria-label"]).toBe(`Undo: ${SAID}`);
    expect(sent).toHaveLength(1);
  });

  it("#3873: Undo sends the change once and goes, and the undone line says what is back", async () => {
    await draw();
    expect(said()).toBe(SAID);
    expect(button()!.props["aria-label"]).toBe(`Undo: ${SAID}`);
    await press();
    expect(button()).toBeUndefined();
    expect(sent.map(({ command }) => command)).toMatchObject([
      { type: "undoSetting", changeId: "c3" },
    ]);
    await act(async () => sent[0]!.answer());
    await draw({ undone: true }, BACK);
    expect(said()).toBe(BACK);
    expect(button()).toBeUndefined();
  });

  it("#3873: on another device the line about using the Mac names that computer, and so does its Undo", async () => {
    const free = "Ada may use this Mac without asking.";
    const uses = { setting: "uses-mac" };
    Object.assign(state.connection, { scopes: ["read", "manage"], computer: "Studio" });
    await draw(uses, free);
    expect(said()).toBe("Ada may use Studio without asking.");
    expect(button()!.props["aria-label"]).toBe("Undo: Ada may use Studio without asking.");
    // Another setting's words are never touched, nor these on the bot's own computer.
    await draw({}, free);
    expect(said()).toBe(free);
    Object.assign(state.connection, { scopes: ["owner"], computer: "this Mac" });
    await draw(uses, free);
    expect(said()).toBe(free);
  });

  it("#3873: Undo of an app's own setting goes by whose device it is on, not by who may change bots", async () => {
    const own = { setting: "app-setting" };
    await draw({ ...own, yours: false });
    expect(said()).toBe(SAID);
    expect(button()).toBeUndefined();
    state.connection.canManage = false;
    await draw({ ...own, yours: true });
    expect(button()).toBeDefined();
    await draw({ ...own, yours: true, replaced: true });
    expect(button()).toBeUndefined();
  });

  it("#3873: a refusal that may pass, as while another bot has the deleted bot's name, keeps Undo", async () => {
    const refused = "Another bot is called Writer now. Rename it first, then press Undo.";
    await draw({}, "Ana deleted Writer.");
    await press();
    await act(async () => sent[0]!.refuse(refused, "undo-unfinished"));
    expect(said()).toBe(`Ana deleted Writer. Undo didn't go through: ${refused}`);
    expect(button()).toBeDefined();
    await press();
    await act(async () => sent[1]!.refuse("There is nothing to undo."));
    expect(button()).toBeUndefined();
  });

  it("#3873: a newer change of the setting, or a connection that may not change settings, leaves the sentence without Undo", async () => {
    await draw({ replaced: true });
    expect(said()).toBe(SAID);
    expect(button()).toBeUndefined();
    state.connection.canManage = false;
    await draw();
    expect(button()).toBeUndefined();
  });

  it("#3873: a refusal is said after the sentence, and Undo goes", async () => {
    await draw();
    await press();
    await act(async () =>
      sent[0]!.refuse("That was changed again since, so it was left as it is."),
    );
    expect(said()).toBe(
      `${SAID} Undo didn't go through: That was changed again since, so it was left as it is.`,
    );
    expect(button()).toBeUndefined();
  });

  it("#3873: a refusal that may pass keeps Undo, as for a computer's name while its app isn't open", async () => {
    await draw();
    await press();
    await act(async () =>
      sent[0]!.refuse("Open Clawtrate on Studio to change this.", "undo-unfinished"),
    );
    expect(said()).toBe(`${SAID} Undo didn't go through: Open Clawtrate on Studio to change this.`);
    await press();
    expect(sent).toHaveLength(2);
  });

  it("#3873: an Undo that may have gone through says so in its own words, and can be pressed again", async () => {
    const unknown = "Clawtrate on Studio closed before it answered. Open it there, then try again.";
    await draw();
    await press();
    await act(async () => sent[0]!.refuse(unknown, "undo-unknown"));
    expect(said()).toBe(`${SAID} ${unknown}`);
    await press();
    expect(sent).toHaveLength(2);
  });
});

it("#4491: Undo of a skill stays on its line after a failure that may pass, and goes after a refusal", async () => {
  await act(() => {
    tree = create(
      createElement(SkillLine, {
        line: {
          ...{ kind: "skill-learned", botId: "ada", changeId: "c1", name: "tide" },
          ...{ change: "changed", undone: false },
        } as Extract<EngineLine, { kind: "skill-learned" }>,
      }),
    );
  });
  await press();
  expect(button()).toBeUndefined();
  await act(async () =>
    sent[0]!.refuse("the change couldn't be saved. Try again.", "undo-unfinished"),
  );
  expect(said()).toBe(
    "Updated the skill tide · Undo didn't go through: the change couldn't be saved. Try again.",
  );
  await press();
  await act(async () => sent[1]!.refuse("That skill is too large to undo."));
  expect(said()).toContain("too large to undo");
  expect(button()).toBeUndefined();
});

describe("a bot's own change to one of its limits", () => {
  const lowered: LimitLowered = {
    kind: "run-limit-lowered",
    botId: "ada",
    changeId: "c3",
    from: 20,
    to: 10,
    undone: false,
  };
  const { from: _from, ...first } = lowered;
  const draw = (line: LimitLowered) => {
    const element = createElement(SettingLine, { line, bot: "Ada" });
    return act(() => {
      if (tree === null) tree = create(element);
      else tree.update(element);
    });
  };

  const says = async (line: LimitLowered, ...words: string[]) => {
    await draw(line);
    expect(said()).toBe(words[0]);
    await press();
    expect(sent[0]!.command).toMatchObject({
      type: "undoRunSetting",
      botId: "ada",
      changeId: "c3",
    });
    expect(said()).toBe(words[1]);
    expect(button()).toBeUndefined();
    await act(async () => sent[0]!.answer());
    await draw({ ...line, undone: true });
    expect(said()).toBe(words[2]);
    expect(button()).toBeUndefined();
  };

  it.each([
    [
      lowered,
      "Ada lowered its daily run limit from 20 to 10.",
      "Putting back Ada's limit of 20…",
      "Ada's daily run limit is 20 again.",
    ],
    [
      first,
      "Ada set its daily run limit to 10.",
      "Turning off Ada's daily run limit…",
      "Ada's daily run limit is off again.",
    ],
  ])("#4319: says what changed, what Undo does and what it did: %#", says);

  it.each<[LimitLowered, string, string, string]>([
    [
      { ...lowered, kind: "week-limit-lowered", from: 2_000_000, to: 1_000_000 },
      "Ada lowered its weekly limit from 2,000,000 to 1,000,000 tokens.",
      "Putting back Ada's weekly limit of 2,000,000 tokens…",
      "Ada's weekly limit is 2,000,000 tokens again.",
    ],
    [
      { ...first, kind: "week-limit-lowered", to: 1_000_000_000_000 },
      "Ada set its weekly limit to 1,000,000,000,000 tokens.",
      "Removing Ada's weekly limit…",
      "Ada has no weekly limit again.",
    ],
  ])("#4659: says the same of its weekly limit, up to the largest one: %#", says);

  it("#4319: an older line's Undo, refused while a newer change stands, is back once that is undone", async () => {
    state.bots = [{ id: "ada", runsADay: 5 }];
    await draw(lowered);
    await press();
    await act(async () => sent[0]!.refuse("That setting was changed since."));
    expect(button()).toBeUndefined();
    await draw({ ...lowered });
    expect(button()).toBeUndefined();
    state.bots = [{ id: "ada", runsADay: 10 }];
    await draw({ ...lowered });
    expect(button()).toBeDefined();
    expect(said()).toBe("Ada lowered its daily run limit from 20 to 10.");
  });

  it("#4659: so is a weekly limit's, once that number is the bot's again", async () => {
    const week = (tokens: number) =>
      void (state.bots = [{ id: "ada", runsADay: 10, weekLimit: { tokens } }]);
    const line: LimitLowered = { ...lowered, kind: "week-limit-lowered", from: 3000, to: 2000 };
    week(1000);
    await draw(line);
    await press();
    await act(async () => sent[0]!.refuse("That setting was changed since."));
    await draw({ ...line });
    expect(button()).toBeUndefined();
    week(2000);
    await draw({ ...line });
    expect(button()).toBeDefined();
  });
});

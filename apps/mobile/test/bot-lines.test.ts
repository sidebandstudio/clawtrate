// A bot's own lines in a chat on iPhone on the engine: the line it wrote when it made a bot, its
// own rename, its move of a bot to another agent, subscription or model, its change to its own
// job, instructions or Ask before changes, to how hard it thinks or its fast mode, and to one of its
// routines. Their words and when each button shows are the desktop's shared ones
// (`packages/ui/src/bots/line-words.ts`); each press sends the command the desktop's does. Every
// name and text is invented.

import {
  createStore,
  initialState,
  type BridgeCommand,
  type ClawtrateState,
  type EngineLine,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MADE_SETUP_ASK,
  setSetupAskHandler,
  type SetupAsk,
} from "../../../packages/ui/src/bots/setup-ask.ts";
import { BotLine } from "../src/components/BotLine.tsx";
import { createSetupAsks } from "../src/setup-asks.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { ThreadLinksContext, type ThreadLinks } from "../src/thread-links.ts";

const native = vi.hoisted(() => ({ fontScale: 1 }));
const alerts = vi.hoisted(() =>
  vi.fn<(title: string, text: string, buttons: { text: string; onPress?: () => void }[]) => void>(),
);
vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    Alert: { alert: alerts },
    View: "View",
    Text: "Text",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    ActivityIndicator: "ActivityIndicator",
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: native.fontScale, scale: 3 }),
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("../src/host/index.ts", () => ({}));
const STAMP = { gatewayId: "engine-1", target: 1 };
const MADE: Extract<EngineLine, { kind: "bot-made" }> = {
  kind: "bot-made",
  botId: "pip",
  name: "Pip",
  makeId: "m1",
  job: "Finds flights for the trips I plan",
  jobCut: true,
  undone: false,
};
const RENAMED: Extract<EngineLine, { kind: "bot-renamed" }> = {
  kind: "bot-renamed",
  botId: "otto",
  renameId: "r1",
  from: "Disk Bot",
  to: "Otto",
  undone: false,
};
const CODEX = {
  agent: "codex",
  subscriptionId: "codex",
  subscription: null,
  modelId: null,
  model: null,
  effort: null,
} as const;
const MOVED: Extract<EngineLine, { kind: "runs-on-changed" }> = {
  kind: "runs-on-changed",
  botId: "pip",
  changeId: "c1",
  bot: "Pip",
  from: CODEX,
  to: {
    ...CODEX,
    agent: "claude",
    subscriptionId: "work",
    subscription: "Work",
    modelId: "opus",
    model: "Opus",
  },
  undone: false,
};
const SETTING = { kind: "bot-setting-changed", botId: "otto", undone: false } as const;
const JOB: Extract<EngineLine, { kind: "bot-setting-changed" }> = {
  ...SETTING,
  changeId: "s1",
  setting: "job",
  job: "Plans hikes for the weekend",
  jobCut: true,
};
const INSTRUCTIONS: Extract<EngineLine, { kind: "bot-setting-changed" }> = {
  ...SETTING,
  changeId: "s2",
  setting: "instructions",
};
const ASKING: Extract<EngineLine, { kind: "bot-setting-changed" }> = {
  ...SETTING,
  changeId: "s3",
  setting: "asking",
};
const EFFORT: Extract<EngineLine, { kind: "run-setting-changed" }> = {
  kind: "run-setting-changed",
  botId: "otto",
  changeId: "e1",
  setting: "effort",
  from: "medium",
  to: "high",
  undone: false,
};
const FAST: Extract<EngineLine, { kind: "run-setting-changed" }> = {
  kind: "run-setting-changed",
  botId: "otto",
  changeId: "e2",
  setting: "fast",
  undone: false,
};
const LOOKS: Extract<EngineLine, { kind: "mac-view-only" }> = {
  kind: "mac-view-only",
  botId: "otto",
  changeId: "v1",
  undone: false,
};
const PAUSED: Extract<EngineLine, { kind: "routine-changed" }> = {
  kind: "routine-changed",
  checkInId: "k1",
  messageId: "n1",
  name: "Morning rounds",
  change: "paused",
  undone: false,
};
/** Removed, and kept to be put back for the next hour. */
const REMOVED: Extract<EngineLine, { kind: "routine-changed" }> = {
  ...PAUSED,
  change: "removed",
  until: Date.now() + 3_600_000,
};
/** A refusal the engine marks as one that works once what is in the way is deleted. */
const blocked = (reason: string) => Object.assign(new Error(reason), { kind: "undo-blocked" });

/** The engine's state: Otto, whose last rename is `r1`, and Pip, unless `bots` says otherwise. */
function stateWith(canManage = true, bots = ["otto", "pip"]): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...STAMP,
      connectedAt: 5,
      status: "connected",
      canOperate: true,
      canManage,
      engine: true,
    },
    bots: bots.map((id) => ({
      id,
      name: id === "otto" ? "Otto" : "Pip",
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault: false,
      ...(id === "otto" ? { renameId: "r1" } : {}),
    })),
  };
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  alerts.mockClear();
});

/** A line drawn with the engine's state; `answer` is how its commands are answered. */
async function draw(
  line: EngineLine,
  state = stateWith(),
  answer: (command: BridgeCommand) => Promise<unknown> = () => new Promise(() => {}),
) {
  const store = createStore(state);
  const sent: BridgeCommand[] = [];
  const opened: string[] = [];
  const runtime = {
    client: { store },
    send: (command: BridgeCommand) => {
      sent.push(command);
      return answer(command);
    },
    redact: (text: string) => text,
  } as unknown as Runtime;
  const links = {
    open: (link: { key: string }) => opened.push(link.key),
  } as unknown as ThreadLinks;
  const tree = (now: EngineLine) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(
          ThreadLinksContext.Provider,
          { value: links },
          createElement(BotLine, { line: now as never, maker: "Otto", makerId: "otto" }),
        ),
      ),
    );
  await act(async () => {
    view = create(tree(line));
  });
  const find = (id: string) =>
    view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    sent,
    opened,
    /** The line as the engine says it now. */
    now: (next: EngineLine) => act(async () => view!.update(tree(next))),
    words: () => find("bot-line-words")[0]!.props.children as string,
    style: (id: string) => find(id)[0]!.props.style,
    job: () => (find("made-line-job")[0]?.props.children as string | undefined) ?? null,
    /** The buttons drawn, by their words. */
    buttons: () =>
      view!.root
        .findAll(
          (node) =>
            (node.type as unknown) === "Pressable" && node.props.accessibilityRole === "button",
        )
        .map((node) => node.props.accessibilityLabel as string),
    press: (id: string) =>
      act(async () => {
        find(id)[0]!.props.onPress({ nativeEvent: {} });
      }),
  };
}

it("#8743: at the largest text sizes Undo stands under the line about a skill", async () => {
  const learned = {
    ...{ kind: "skill-learned", botId: "pip", changeId: "c1", name: "packing", change: "made" },
    undone: false,
  } as const;
  const line = await draw(learned as never);
  expect(line.buttons()).toHaveLength(1);
  expect(line.style("skill-line").flexDirection).toBe("row");
  native.fontScale = 3.12;
  try {
    expect((await draw(learned as never)).style("skill-line").flexDirection).toBe("column");
  } finally {
    native.fontScale = 1;
  }
});

describe("the made line on iPhone", () => {
  it("says who made which bot, its job cut as the line has it, with Open and Undo", async () => {
    const line = await draw(MADE);
    expect(line.words()).toBe("Otto made Pip.");
    expect(line.job()).toBe("Finds flights for the trips I plan…");
    expect(line.buttons()).toEqual(["Open", "Undo"]);
  });

  it("Undo sends the engine's undo for that making, says it is removing Pip and offers nothing while it goes", async () => {
    const line = await draw(MADE);
    await line.press("made-line-undo");
    expect(line.sent).toEqual([{ type: "undoNewBot", run: "m1", stamp: STAMP }]);
    expect(line.words()).toBe("Removing Pip…");
    expect(line.job()).toBeNull();
    expect(line.buttons()).toEqual([]);
  });

  it("a refused Undo says why after the line, and keeps Open and the job without Undo", async () => {
    const line = await draw(MADE, stateWith(), async () => {
      throw new Error("Someone has written to Pip.");
    });
    await line.press("made-line-undo");
    expect(line.words()).toBe("Otto made Pip. Undo didn't go through: Someone has written to Pip.");
    expect(line.job()).not.toBeNull();
    expect(line.buttons()).toEqual(["Open"]);
  });

  it("#8954: VoiceOver hears what Undo came to: that it is done, or why it didn't go through", async () => {
    const said = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    said.mockClear();
    const line = await draw(MADE, stateWith(), async () => {});
    await line.press("made-line-undo");
    // The command also ends when the bot failed or the connection went.
    expect(said).not.toHaveBeenCalled();
    await line.now({ ...MADE, undone: true });
    expect(said.mock.calls).toEqual([["Undone", { queue: true }]]);
    said.mockClear();
    const elsewhere = await draw(MADE);
    await elsewhere.now({ ...MADE, undone: true });
    expect(said).not.toHaveBeenCalled();
    said.mockClear();
    const refused = await draw(MADE, stateWith(), async () => {
      throw new Error("Someone has written to Pip.");
    });
    expect(said).not.toHaveBeenCalled();
    await refused.press("made-line-undo");
    expect(said.mock.calls).toEqual([
      ["Undo didn't go through: Someone has written to Pip.", { queue: true }],
    ]);
  });

  it("once undone, says Pip was removed and offers nothing", async () => {
    const line = await draw({ ...MADE, undone: true });
    expect(line.words()).toBe("Pip was removed.");
    expect(line.job()).toBeNull();
    expect(line.buttons()).toEqual([]);
  });

  it("to someone who may not change bots, offers Open only; with Pip not listed, Undo only", async () => {
    expect((await draw(MADE, stateWith(false))).buttons()).toEqual(["Open"]);
    expect((await draw(MADE, stateWith(true, ["otto"]))).buttons()).toEqual(["Undo"]);
  });

  it("Open reads Pip's whole job and hands its conversation the set-up ask, with no job written in", async () => {
    const asked: SetupAsk[] = [];
    const forget = setSetupAskHandler((ask) => asked.push(ask));
    try {
      const whole = "Finds flights for the trips I plan, and says which to book.";
      const line = await draw(MADE, stateWith(), async (command) =>
        command.type === "readBotJob" ? { job: whole, stamp: STAMP } : undefined,
      );
      await line.press("made-line-open");
      expect(line.sent).toEqual([{ type: "readBotJob", botId: "pip" }]);
      expect(asked).toEqual([
        { botId: "pip", text: MADE_SETUP_ASK, stamp: STAMP, state: "unasked", job: whole },
      ]);
    } finally {
      forget();
    }
  });

  it("Open with no job read opens Pip's main conversation, asking nothing", async () => {
    const asked: SetupAsk[] = [];
    const forget = setSetupAskHandler((ask) => asked.push(ask));
    try {
      const line = await draw(MADE, stateWith(), async () => {
        throw new Error("unreadable");
      });
      await line.press("made-line-open");
      expect(asked).toEqual([]);
      expect(line.opened).toEqual(["agent:pip:main"]);
    } finally {
      forget();
    }
  });
});

describe("the rename line on iPhone", () => {
  it("says the bot renamed itself, with Undo: back to its old name", async () => {
    const line = await draw(RENAMED);
    expect(line.words()).toBe("Disk Bot renamed itself to Otto.");
    expect(line.buttons()).toEqual(["Undo: back to Disk Bot"]);
  });

  it("Undo sends the engine's undo for that rename and says it is putting the name back", async () => {
    const line = await draw(RENAMED);
    await line.press("rename-line-undo");
    expect(line.sent).toEqual([
      { type: "undoBotName", botId: "otto", run: "r1", from: "Disk Bot", stamp: STAMP },
    ]);
    expect(line.words()).toBe("Putting back Disk Bot…");
    expect(line.buttons()).toEqual([]);
  });

  it("a refused Undo says why, without Undo", async () => {
    const line = await draw(RENAMED, stateWith(), async () => {
      throw new Error("Otto was renamed again.");
    });
    await line.press("rename-line-undo");
    expect(line.words()).toBe(
      "Disk Bot renamed itself to Otto. Undo didn't go through: Otto was renamed again.",
    );
    expect(line.buttons()).toEqual([]);
  });

  it("once undone, says it is back to the old name", async () => {
    expect((await draw({ ...RENAMED, undone: true })).words()).toBe("Back to Disk Bot.");
  });

  it("offers no Undo to someone who may not change bots, or for a rename that isn't the bot's latest", async () => {
    expect((await draw(RENAMED, stateWith(false))).buttons()).toEqual([]);
    expect((await draw({ ...RENAMED, renameId: "r0" })).buttons()).toEqual([]);
  });
});

describe("a bot's move to another model on iPhone", () => {
  it("#4125: says who moved which bot to what, in the Mac's words, with Undo: back to what it ran on", async () => {
    const line = await draw(MOVED);
    expect(line.words()).toBe("Otto moved Pip to Opus on your Claude plan\u00a0·\u00a0Work.");
    expect(line.buttons()).toEqual(["Undo: back to your ChatGPT plan"]);
    const itself = await draw({ ...MOVED, botId: "otto", bot: "Otto" });
    expect(itself.words()).toBe("Otto moved itself to Opus on your Claude plan\u00a0·\u00a0Work.");
  });

  it("#4125: Undo sends the engine's undo for that move and says what it puts back; a refused one says why, without Undo", async () => {
    const line = await draw(MOVED);
    await line.press("runs-on-line-undo");
    expect(line.sent).toEqual([{ type: "undoRunsOn", botId: "pip", changeId: "c1", stamp: STAMP }]);
    expect(line.words()).toBe("Putting back your ChatGPT plan…");
    expect(line.buttons()).toEqual([]);
    const refused = await draw(MOVED, stateWith(), async () => {
      throw new Error("That bot's model changed again after this, so it was left as it is.");
    });
    await refused.press("runs-on-line-undo");
    expect(refused.words()).toBe(
      "Otto moved Pip to Opus on your Claude plan\u00a0·\u00a0Work. Undo didn't go through: That bot's model changed again after this, so it was left as it is.",
    );
    expect(refused.buttons()).toEqual([]);
  });

  it("#4125: offers Undo only where the connection has manage, and none once undone", async () => {
    // `canManage` is the connection's `manage` scope, as the engine's client folds it.
    expect((await draw(MOVED, stateWith(true))).buttons()).toEqual([
      "Undo: back to your ChatGPT plan",
    ]);
    expect((await draw(MOVED, stateWith(false))).buttons()).toEqual([]);
    const undone = await draw({ ...MOVED, undone: true });
    expect(undone.words()).toBe("Otto moved Pip back to your ChatGPT plan.");
    expect(undone.buttons()).toEqual([]);
  });
});

describe("#5616: Undo of a bot's move back to an agent that decides by itself when it asks", () => {
  const BACK_TO_KIRO = { ...MOVED, from: { ...CODEX, agent: "kiro", subscriptionId: "kiro" } };
  /** Pip on Claude Code, beside Kiro, which decides by itself when it asks. */
  const onClaude = (permissions: "ask" | "full") => {
    const state = stateWith();
    return {
      ...state,
      bots: state.bots.map((each) => (each.id === "pip" ? { ...each, permissions } : each)),
      engineAgents: [
        { agent: "claude", canAskFirst: true },
        { agent: "kiro", canAskFirst: false },
      ],
      accounts: { ...state.accounts, bindings: [{ botId: "pip", provider: "claude" }] },
    } as unknown as ClawtrateState;
  };

  it("#5616: a bot that asks first is asked about in the Mac's words; Cancel sends nothing, and Change to Kiro sends the yes to Kiro", async () => {
    const line = await draw(BACK_TO_KIRO, onClaude("ask"));
    await line.press("runs-on-line-undo");
    expect(line.sent).toEqual([]);
    const [title, text, buttons] = alerts.mock.lastCall!;
    expect(title).toBe("Pip won't be held to asking first on Kiro.");
    expect(text).toBe("Kiro decides by itself when it asks.");
    expect(buttons.map((each) => each.text)).toEqual(["Cancel", "Change to Kiro"]);
    expect(buttons[0]!.onPress).toBeUndefined();
    await act(async () => buttons[1]!.onPress!());
    expect(line.sent).toEqual([
      { type: "undoRunsOn", botId: "pip", changeId: "c1", withoutAsking: "kiro", stamp: STAMP },
    ]);
  });

  it("#5616: a bot that works without asking goes back on the first press, with no question", async () => {
    const line = await draw(BACK_TO_KIRO, onClaude("full"));
    await line.press("runs-on-line-undo");
    expect(alerts).not.toHaveBeenCalled();
    expect(line.sent).toEqual([{ type: "undoRunsOn", botId: "pip", changeId: "c1", stamp: STAMP }]);
  });
});

describe("a bot's change to its own settings on iPhone", () => {
  it("#4142: says the bot changed its job or instructions or turned on Ask before changes, in the Mac's words, the new job in grey under its line, each with Undo", async () => {
    const job = await draw(JOB);
    expect(job.words()).toBe("Otto changed its job.");
    expect(job.job()).toBe("“Plans hikes for the weekend…”");
    expect(job.buttons()).toEqual(["Undo: Otto changed its job."]);
    const instructions = await draw(INSTRUCTIONS);
    expect(instructions.words()).toBe("Otto changed its instructions.");
    expect(instructions.job()).toBeNull();
    expect(instructions.buttons()).toEqual(["Undo: Otto changed its instructions."]);
    const asking = await draw(ASKING);
    expect(asking.words()).toBe("Otto turned on Ask before changes.");
    expect(asking.buttons()).toEqual(["Undo: Otto turned on Ask before changes."]);
  });

  it("#4142: Undo sends the engine's undo for that change and says what it puts back; a refused one says why, without Undo", async () => {
    const job = await draw(JOB);
    await job.press("setting-line-undo");
    expect(job.sent).toEqual([
      { type: "undoBotSetting", botId: "otto", changeId: "s1", stamp: STAMP },
    ]);
    expect(job.words()).toBe("Putting back Otto's earlier job…");
    expect(job.job()).toBeNull();
    expect(job.buttons()).toEqual([]);
    const asking = await draw(ASKING);
    await asking.press("setting-line-undo");
    expect(asking.sent).toEqual([
      { type: "undoBotSetting", botId: "otto", changeId: "s3", stamp: STAMP },
    ]);
    expect(asking.words()).toBe("Turning Ask before changes off…");
    const refused = await draw(INSTRUCTIONS, stateWith(), async () => {
      throw new Error(
        "Otto's instructions changed again after this, so they were left as they are.",
      );
    });
    await refused.press("setting-line-undo");
    expect(refused.words()).toBe(
      "Otto changed its instructions. Undo didn't go through: Otto's instructions changed again after this, so they were left as they are.",
    );
    expect(refused.buttons()).toEqual([]);
  });

  it("#4142: offers Undo only where the connection has manage, and none once undone, when the line says what is back", async () => {
    // `canManage` is the connection's `manage` scope, which `bot.setting.undo` asks for.
    expect((await draw(ASKING, stateWith(true))).buttons()).toEqual([
      "Undo: Otto turned on Ask before changes.",
    ]);
    for (const line of [JOB, INSTRUCTIONS, ASKING])
      expect((await draw(line, stateWith(false))).buttons()).toEqual([]);
    const job = await draw({ ...JOB, undone: true });
    expect(job.words()).toBe("Otto's earlier job is back.");
    expect(job.job()).toBeNull();
    expect(job.buttons()).toEqual([]);
    expect((await draw({ ...INSTRUCTIONS, undone: true })).words()).toBe(
      "Otto's earlier instructions are back.",
    );
    expect((await draw({ ...ASKING, undone: true })).words()).toBe(
      "Ask before changes is off again.",
    );
  });
});

describe("#4657: a bot's change of itself to View only on iPhone", () => {
  /** The phone may use the engine's Mac, unless `macComputer` is false. */
  const phone = (macComputer = true, canManage = true): ClawtrateState => {
    const state = stateWith(canManage);
    const scopes = ["read", "operate", ...(canManage ? ["manage"] : [])];
    return { ...state, connection: { ...state.connection, scopes, macComputer } };
  };
  const SAYS = "Otto changed itself to View only in Computer use.";

  it("#4657: says so in the Mac's words with Undo, which sends its own call and says what it puts back", async () => {
    const line = await draw(LOOKS, phone());
    expect(line.words()).toBe(SAYS);
    expect(line.job()).toBeNull();
    expect(line.buttons()).toEqual([`Undo: ${SAYS}`]);
    await line.press("setting-line-undo");
    expect(line.sent).toEqual([
      { type: "undoMacLevel", botId: "otto", changeId: "v1", stamp: STAMP },
    ]);
    expect(line.words()).toBe("Putting back View and control for Otto…");
    expect(line.buttons()).toEqual([]);
  });

  it("#4657: a refused Undo says why, without Undo", async () => {
    const line = await draw(LOOKS, phone(), async () => {
      throw new Error("It was changed again.");
    });
    await line.press("setting-line-undo");
    expect(line.words()).toBe(`${SAYS} Undo didn't go through: It was changed again.`);
    expect(line.buttons()).toEqual([]);
  });

  it("#4657: no Undo on a phone that may not change Mac access, and none once undone", async () => {
    expect((await draw(LOOKS, phone(false))).buttons()).toEqual([]);
    expect((await draw(LOOKS, phone(true, false))).buttons()).toEqual([]);
    const undone = await draw({ ...LOOKS, undone: true }, phone());
    expect(undone.words()).toBe("Otto is back to View and control in Computer use.");
    expect(undone.buttons()).toEqual([]);
  });
});

describe("a bot's change to its effort or fast mode on iPhone", () => {
  it("#4277: says the bot changed how hard it thinks or turned off fast mode, in the Mac's words, each with Undo", async () => {
    const effort = await draw(EFFORT);
    expect(effort.words()).toBe("Otto changed how hard it thinks from Medium to High.");
    expect(effort.buttons()).toEqual([
      "Undo: Otto changed how hard it thinks from Medium to High.",
    ]);
    const fast = await draw(FAST);
    expect(fast.words()).toBe("Otto turned off fast mode.");
    expect(fast.buttons()).toEqual(["Undo: Otto turned off fast mode."]);
  });

  it("#4277: Undo sends the engine's undo for that change and says what it puts back; a refused one says why, without Undo, unless pressing it again may work", async () => {
    const effort = await draw(EFFORT);
    await effort.press("setting-line-undo");
    expect(effort.sent).toEqual([
      { type: "undoRunSetting", botId: "otto", changeId: "e1", stamp: STAMP },
    ]);
    expect(effort.words()).toBe("Putting back how hard Otto thinks…");
    expect(effort.buttons()).toEqual([]);
    const fast = await draw(FAST);
    await fast.press("setting-line-undo");
    expect(fast.words()).toBe("Turning fast mode back on…");
    const refused = await draw(FAST, stateWith(), async () => {
      throw new Error("Otto's fast mode changed again after this, so it was left as it is.");
    });
    await refused.press("setting-line-undo");
    expect(refused.words()).toBe(
      "Otto turned off fast mode. Undo didn't go through: Otto's fast mode changed again after this, so it was left as it is.",
    );
    expect(refused.buttons()).toEqual([]);
    const unfinished = await draw(EFFORT, stateWith(), async () => {
      throw Object.assign(new Error("Otto's effort could not be saved."), {
        kind: "undo-unfinished",
      });
    });
    await unfinished.press("setting-line-undo");
    expect(unfinished.words()).toBe(
      "Otto changed how hard it thinks from Medium to High. Undo didn't go through: Otto's effort could not be saved.",
    );
    expect(unfinished.buttons()).toEqual([
      "Undo: Otto changed how hard it thinks from Medium to High.",
    ]);
    await unfinished.press("setting-line-undo");
    expect(unfinished.sent).toHaveLength(2);
  });

  it("#4277: offers Undo only where the connection has manage, and none once undone, when the line says what is back", async () => {
    // `canManage` is the connection's `manage` scope, which `bot.run-setting.undo` asks for.
    for (const line of [EFFORT, FAST])
      expect((await draw(line, stateWith(false))).buttons()).toEqual([]);
    const effort = await draw({ ...EFFORT, undone: true });
    expect(effort.words()).toBe("Otto thinks at Medium again.");
    expect(effort.buttons()).toEqual([]);
    // Its model offers no level to name now.
    const { from: _, ...unnamed } = EFFORT;
    expect((await draw({ ...unnamed, undone: true })).words()).toBe(
      "How hard Otto thinks is back as it was.",
    );
    expect((await draw({ ...FAST, undone: true })).words()).toBe("Fast mode is on again.");
  });
});

describe("a bot's change to one of its routines on iPhone", () => {
  it("#4277: says what the bot did to its routine, in the Mac's words, a new kind of schedule named with the old, each with Undo", async () => {
    const said = {
      paused: "Otto paused the routine “Morning rounds”.",
      resumed: "Otto resumed the routine “Morning rounds”.",
      schedule: "Otto changed when the routine “Morning rounds” runs.",
      message: "Otto changed the message of the routine “Morning rounds”.",
      removed: "Otto removed the routine “Morning rounds”.",
    } as const;
    for (const [change, words] of Object.entries(said)) {
      const line = await draw({ ...REMOVED, change: change as keyof typeof said });
      expect(line.words()).toBe(words);
      expect(line.buttons()).toEqual([`Undo: ${words}`]);
    }
    const kind = await draw({
      ...PAUSED,
      change: "schedule",
      kinds: { from: "every", to: "days" },
    });
    expect(kind.words()).toBe(
      "Otto changed when the routine “Morning rounds” runs: now on set days each week, instead of at a set interval.",
    );
  });

  it("#4277: Undo sends the engine's undo for that line's message and says it is putting the routine back until the line says so", async () => {
    const line = await draw(PAUSED, stateWith(), async () => undefined);
    await line.press("routine-line-undo");
    expect(line.sent).toEqual([{ type: "undoRoutineChange", messageId: "n1", stamp: STAMP }]);
    expect(line.words()).toBe("Putting back “Morning rounds”…");
    expect(line.buttons()).toEqual([]);
    const undone = {
      paused: "“Morning rounds” is on again.",
      resumed: "“Morning rounds” is paused again.",
      schedule: "“Morning rounds” runs as it did before.",
      message: "“Morning rounds” has its earlier message again.",
      removed: "“Morning rounds” is back.",
    } as const;
    for (const [change, words] of Object.entries(undone)) {
      const back = await draw({ ...REMOVED, change: change as keyof typeof undone, undone: true });
      expect(back.words()).toBe(words);
      expect(back.buttons()).toEqual([]);
    }
  });

  it("#4277: a refusal that says what to delete first keeps Undo beside it, to press again; another says why, without Undo", async () => {
    const reason =
      "Otto has already set up 20 routines, the most it can. Delete one of them, and Undo works again. A removed routine can be put back for an hour.";
    let answers = 0;
    const line = await draw(REMOVED, stateWith(), async () => {
      answers += 1;
      if (answers === 1) throw blocked(reason);
    });
    await line.press("routine-line-undo");
    expect(line.words()).toBe(
      `Otto removed the routine “Morning rounds”. Undo didn't go through: ${reason}`,
    );
    expect(line.buttons()).toEqual(["Undo: Otto removed the routine “Morning rounds”."]);
    await line.press("routine-line-undo");
    expect(line.sent).toEqual([
      { type: "undoRoutineChange", messageId: "n1", stamp: STAMP },
      { type: "undoRoutineChange", messageId: "n1", stamp: STAMP },
    ]);
    expect(line.words()).toBe("Putting back “Morning rounds”…");
    const refused = await draw(PAUSED, stateWith(), async () => {
      throw new Error("The routine has changed since, so there is nothing to undo.");
    });
    await refused.press("routine-line-undo");
    expect(refused.words()).toBe(
      "Otto paused the routine “Morning rounds”. Undo didn't go through: The routine has changed since, so there is nothing to undo.",
    );
    expect(refused.buttons()).toEqual([]);
  });

  it("#4277: offers Undo only where the connection has manage, on the routine's last line in the chat, and on a removed one only while it is kept", async () => {
    expect((await draw(PAUSED, stateWith(false))).buttons()).toEqual([]);
    const resumed = { ...PAUSED, messageId: "n2", change: "resumed" as const };
    const chat = {
      ...stateWith(),
      transcripts: {
        "agent:otto:main": { items: [{ engineLine: PAUSED }, { engineLine: resumed }] },
      } as unknown as ClawtrateState["transcripts"],
    };
    expect((await draw(PAUSED, chat)).buttons()).toEqual([]);
    expect((await draw(resumed, chat)).buttons()).toEqual([
      "Undo: Otto resumed the routine “Morning rounds”.",
    ]);
    const gone = await draw({ ...REMOVED, until: Date.now() - 1 });
    expect(gone.words()).toBe("Otto removed the routine “Morning rounds”.");
    expect(gone.buttons()).toEqual([]);
  });
});

describe("a made bot's set-up ask", () => {
  it("keeps its whole job for its conversation to show before the ask is pressed", () => {
    const state = {
      ...stateWith(),
      discovery: { ...initialState.discovery, botsRead: { ...STAMP, connectedAt: 5 } },
    };
    const asks = createSetupAsks(
      () => state,
      vi.fn() as unknown as Runtime["send"],
      () => {},
    );
    asks.created("pip", {
      botId: "pip",
      text: MADE_SETUP_ASK,
      stamp: STAMP,
      state: "unasked",
      job: "Finds flights.",
    });
    const main = { key: "agent:pip:main", botId: "pip", isMain: true, sessionId: null } as Task;
    expect(asks.forTask(main, state)).toMatchObject({ state: "unasked", job: "Finds flights." });
  });
});

it("#9379: a bot's pause of a routine offers no Undo once Routines has a newer change", async () => {
  const state = stateWith();
  const changed: ClawtrateState = {
    ...state,
    routines: {
      ...state.routines,
      status: "loaded",
      listedOn: state.connection.hello,
      routines: [{ id: "k1", change: "newer", enabled: true }] as never,
    },
  };
  const line = await draw({ ...PAUSED, changeId: "older" } as EngineLine, changed);
  expect(line.buttons()).toEqual([]);
});

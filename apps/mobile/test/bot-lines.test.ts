// A bot's own lines in a chat on iPhone on the engine: the line it wrote when it made a bot, its
// own rename, its move of a bot to another agent, subscription or model, and its change to its own
// job, instructions or Ask before changes. Their words and when each button shows are the
// desktop's shared ones (`packages/ui/src/bots/line-words.ts`); each press sends the command the
// desktop's does. Every name and text is invented.

import {
  createStore,
  initialState,
  type BridgeCommand,
  type ClawtrateState,
  type EngineLine,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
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

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    ActivityIndicator: "ActivityIndicator",
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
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
  await act(async () => {
    view = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(
            ThreadLinksContext.Provider,
            { value: links },
            createElement(BotLine, { line: line as never, maker: "Otto", makerId: "otto" }),
          ),
        ),
      ),
    );
  });
  const find = (id: string) =>
    view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    sent,
    opened,
    words: () => find("bot-line-words")[0]!.props.children as string,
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
    expect(line.words()).toBe("Otto moved Pip to Opus on Claude Code (Work).");
    expect(line.buttons()).toEqual(["Undo: back to Codex"]);
    const itself = await draw({ ...MOVED, botId: "otto", bot: "Otto" });
    expect(itself.words()).toBe("Otto moved itself to Opus on Claude Code (Work).");
  });

  it("#4125: Undo sends the engine's undo for that move and says what it puts back; a refused one says why, without Undo", async () => {
    const line = await draw(MOVED);
    await line.press("runs-on-line-undo");
    expect(line.sent).toEqual([{ type: "undoRunsOn", botId: "pip", changeId: "c1", stamp: STAMP }]);
    expect(line.words()).toBe("Putting back Codex…");
    expect(line.buttons()).toEqual([]);
    const refused = await draw(MOVED, stateWith(), async () => {
      throw new Error("That bot's model changed again after this, so it was left as it is.");
    });
    await refused.press("runs-on-line-undo");
    expect(refused.words()).toBe(
      "Otto moved Pip to Opus on Claude Code (Work). Undo didn't go through: That bot's model changed again after this, so it was left as it is.",
    );
    expect(refused.buttons()).toEqual([]);
  });

  it("#4125: offers Undo only where the connection has manage, and none once undone", async () => {
    // `canManage` is the connection's `manage` scope, as the engine's client folds it.
    expect((await draw(MOVED, stateWith(true))).buttons()).toEqual(["Undo: back to Codex"]);
    expect((await draw(MOVED, stateWith(false))).buttons()).toEqual([]);
    const undone = await draw({ ...MOVED, undone: true });
    expect(undone.words()).toBe("Otto moved Pip back to Codex.");
    expect(undone.buttons()).toEqual([]);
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

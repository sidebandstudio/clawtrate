// The card of a new bot a bot suggested, in a chat on iPhone on the engine: its words and who may set
// it up are the desktop's (`packages/ui/src/bots/bot-proposal-words.ts`), Set it up hands New bot
// the name, the job and the card, and once a bot was made from it the card opens that bot. Every
// name is invented.

import { createStore, initialState, type ClawtrateState, type EngineLine } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotProposal, type SetUpBot } from "../src/components/BotProposal.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { ThreadLinksContext, type ThreadLinks } from "../src/thread-links.ts";

const native = vi.hoisted(() => ({ fontScale: 1 }));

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
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: native.fontScale, scale: 3 }),
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("../src/components/QuestionCard.tsx", async () => {
  const { createElement } = await import("react");
  return {
    RequestFrame: ({ testID, children }: { testID: string; children: ReactNode }) =>
      createElement("View", { testID }, children),
  };
});
vi.mock("../src/components/icons.tsx", () => ({ CheckIcon: () => null }));
vi.mock("../src/host/index.ts", () => ({}));

type Proposed = Extract<EngineLine, { kind: "bot-proposed" }>;
const JOB = "Plans the week around what is on it.";
const MAPLE: Proposed = {
  ...{ kind: "bot-proposed", botId: "otto", proposalId: "p1", name: "Maple", job: JOB },
  receipt: null,
};

/** The engine's state: Otto, and the bots `bots` names; `connection` changes its connection. */
function stateWith(
  bots: string[] = ["otto"],
  connection: Partial<ClawtrateState["connection"]> = {},
): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      gatewayId: "engine-1",
      target: 1,
      status: "connected",
      canOperate: true,
      canManage: true,
      engine: true,
      computer: "Garden Mac",
      ...connection,
    },
    bots: bots.map((id) => ({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault: false,
    })),
  };
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

/** The card of `line`; `setUp` is what the chat gives it, none where this person can't write. */
async function draw(line: Proposed, state = stateWith(), setUp?: SetUpBot) {
  const opened: string[] = [];
  const runtime = {
    client: { store: createStore(state) },
    redact: (text: string) => text,
  } as unknown as Runtime;
  const links = {
    open: (link: { key: string }) => opened.push(link.key),
  } as unknown as ThreadLinks;
  const row = { kind: "bot-proposal", id: "m1", line, messageId: "m1" } as const;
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
            createElement(BotProposal, { row, setUp }),
          ),
        ),
      ),
    );
  });
  const texts = () =>
    view!.root
      .findAll((node) => (node.type as unknown) === "Text")
      .map((node) => [node.props.children].flat().join(""));
  const buttons = () =>
    view!.root.findAll(
      (node) => (node.type as unknown) === "Pressable" && node.props.accessibilityRole === "button",
    );
  return {
    opened,
    texts,
    buttons: () => buttons().map((node) => node.props.accessibilityLabel as string),
    press: (label: string) =>
      act(async () => {
        buttons()
          .find((node) => node.props.accessibilityLabel === label)!
          .props.onPress({ nativeEvent: {} });
      }),
    disabled: (label: string) =>
      buttons().find((node) => node.props.accessibilityLabel === label)!.props.accessibilityState
        .disabled as boolean,
  };
}

describe("a bot's suggestion of a new bot on iPhone", () => {
  it("#5777: says New bot: Maple with its job, and Set it up hands New bot the name, the job and the card, making nothing", async () => {
    const setUp = vi.fn<SetUpBot>();
    const card = await draw(MAPLE, stateWith(), setUp);
    expect(card.texts()).toEqual(["New bot: Maple", JOB, "Set it up"]);
    await card.press("Set it up");
    expect(setUp).toHaveBeenCalledExactlyOnceWith({
      name: "Maple",
      job: JOB,
      proposal: { messageId: "m1", proposalId: "p1" },
    });
    const offline = await draw(MAPLE, stateWith(["otto"], { status: "reconnecting" }), setUp);
    expect(offline.disabled("Set it up")).toBe(true);
  });

  it("#5777: once a bot was made from it, says it is ready with Open, which opens its main chat; a bot not listed is said in words", async () => {
    const made = { ...MAPLE, receipt: { botId: "willow", name: "Willow" } };
    const card = await draw(made, stateWith(["otto", "willow"]));
    expect(card.texts()).toEqual(["Willow is ready", "Open"]);
    expect(card.buttons()).toEqual(["Open Willow"]);
    await card.press("Open Willow");
    expect(card.opened).toEqual(["agent:willow:main"]);
    const gone = await draw(made);
    expect(gone.texts()).toEqual(["Created Willow."]);
    expect(gone.buttons()).toEqual([]);
  });

  it("#8743: at the largest text sizes Open stands under the line that says the bot is ready", async () => {
    const direction = () =>
      view!.root.findAll(
        (node) => (node.type as unknown) === "View" && node.props.style?.flexDirection,
      )[0]!.props.style.flexDirection;
    const made = { ...MAPLE, receipt: { botId: "willow", name: "Willow" } };
    await draw(made, stateWith(["otto", "willow"]));
    expect(direction()).toBe("row");
    native.fontScale = 3.12;
    try {
      await draw(made, stateWith(["otto", "willow"]));
      expect(direction()).toBe("column");
    } finally {
      native.fontScale = 1;
    }
  });

  it("#5777: who may not make a bot is told why, and a chat this person can't write in has no Set it up", async () => {
    expect((await draw(MAPLE, stateWith(["otto"], { canManage: false }))).texts()).toEqual([
      "New bot: Maple",
      JOB,
      "Only an Owner or a Manager can make a bot.",
    ]);
    const unmarked = await draw(MAPLE, stateWith(["otto"], { canManage: false, onlyReads: true }));
    expect(unmarked.texts()[2]).toBe(
      "This device isn't marked as yours, so it can't change this. Mark it in Settings › Computers on Garden Mac.",
    );
    const others = await draw(MAPLE);
    expect(others.texts()).toEqual(["New bot: Maple", JOB]);
  });
});

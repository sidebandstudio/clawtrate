import { AVATAR_MOTIONS, type Bot, type Task, type TranscriptItem } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { newRun } from "../../../packages/core/src/runs.ts";
import { chatBarActions } from "../src/presentation/vertical-bar.ts";
import { ChatHeader } from "../src/components/ChatHeader.tsx";
import { chatFaceEnding, chatFaceState, chatReplyIdentity } from "../src/transcript.ts";
import { said, transcript } from "./fixtures/run-model.ts";

const native = vi.hoisted(() => ({
  listeners: new Set<(reduce: boolean) => void>(),
  timing: vi.fn((to: number) => to),
  cancel: vi.fn(),
  accessibility: vi.fn(),
  runtime: { redact: (text: string) => text } as object,
}));

vi.mock("react-native", async () => {
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    Pressable: "Pressable",
    useWindowDimensions: () => ({ fontScale: 1 }),
    AccessibilityInfo: {
      sendAccessibilityEvent: native.accessibility,
      isReduceMotionEnabled: async () => false,
      addEventListener: (_event: string, listener: (reduce: boolean) => void) => {
        native.listeners.add(listener);
        return { remove: () => native.listeners.delete(listener) };
      },
    },
  };
});
vi.mock("react-native-reanimated", async (load) => ({
  ...(await load()),
  withTiming: native.timing,
  cancelAnimation: native.cancel,
}));
vi.mock("../src/runtime.ts", () => ({ useRuntime: () => native.runtime }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "CreatureAvatar" }));
vi.mock("../src/components/Top.tsx", () => ({
  BackButton: "BackButton",
  HEADER_FONT_SCALE_LIMIT: 2,
}));
const bot: Bot = {
  id: "pip",
  name: "Pip",
  isDefault: false,
  avatarUrl: null,
  theme: null,
  emoji: null,
  model: null,
};
const props: ComponentProps<typeof ChatHeader> = {
  bot,
  pose: "working",
  reply: null,
  ending: undefined,
  current: true,
  visible: true,
  vertical: false,
  back: "Back to bots",
  onBack: () => {},
};
let renderer: ReactTestRenderer | undefined;

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  native.timing.mockClear();
  native.cancel.mockClear();
});

it("#4280: beside the bot, until when its engine runs takes a second line rather than being cut", async () => {
  const alone = native.runtime;
  const engineOf = (withApp: boolean) => ({
    ...alone,
    client: { state: { connection: { computer: "Forge" } } },
    engineSession: { computer: "Forge", named: true, withApp },
  });
  const all = [engineOf(false), engineOf(true)].map((each) =>
    Object.assign(each, { machines: { get: () => all } }),
  ) as object[];
  const title = async (runtime: object, compact = false) => {
    native.runtime = runtime;
    await act(async () => {
      renderer = create(createElement(ChatHeader, { ...props, compact }));
    });
    const pill = renderer!.root.find((node) => node.props.testID === "title-pill");
    const [name] = pill.findAll((node) => String(node.type) === "Text");
    const words = [name!.props.children].flat(3).map((each) => each?.props?.children ?? each);
    const { numberOfLines } = name!.props;
    const label = pill.props.accessibilityLabel;
    await act(async () => renderer?.unmount());
    return [label, words.filter(Boolean).join(""), numberOfLines];
  };
  try {
    const open = "Forge, while Clawtrate is open";
    expect(await title(all[0]!)).toEqual(["Pip, Forge", "Pip · Forge", 1]);
    expect(await title(all[1]!)).toEqual([`Pip, ${open}`, `Pip · ${open}`, 2]);
    // Beside the wide window's compact title there is room on its one line.
    expect((await title(all[1]!, true))[2]).toBe(1);
  } finally {
    native.runtime = alone;
  }
});

it("F-646: enabling Reduce Motion stops a reply reaction and does not replay it", async () => {
  await act(async () => {
    renderer = create(createElement(ChatHeader, props));
  });
  const replied = { ...props, reply: "live:run-1" };
  await act(async () => renderer!.update(createElement(ChatHeader, replied)));
  expect(native.timing).toHaveBeenCalledExactlyOnceWith(
    1,
    expect.objectContaining({ duration: AVATAR_MOTIONS.bob.duration }),
    expect.any(Function),
  );
  expect(native.cancel).not.toHaveBeenCalled();
  const face = () => renderer!.root.find((node) => String(node.type) === "CreatureAvatar").props;
  expect(face()).toMatchObject({ state: "working", animate: true });
  await act(async () => native.listeners.forEach((listen) => listen(true)));
  expect(native.cancel).toHaveBeenCalledOnce();
  expect(face()).toMatchObject({ state: "working", animate: false });
  await act(async () => native.listeners.forEach((listen) => listen(false)));
  expect(native.timing).toHaveBeenCalledOnce();
  expect(face().animate).toBe(true);
});

it("a stopped reply reaction leaves the face an empty transform list", async () => {
  await act(async () => {
    renderer = create(createElement(ChatHeader, props));
  });
  await act(async () =>
    renderer!.update(createElement(ChatHeader, { ...props, reply: "live:run-1" })),
  );
  const transform = () =>
    renderer!.root.find((node) => String(node.type) === "AnimatedView").props.style.transform;
  expect(transform()).toHaveLength(5);
  await act(async () => native.listeners.forEach((listen) => listen(true)));
  expect(transform()).toEqual([]);
});

it("the header tile draws its creature large on the centre line", async () => {
  await act(async () => {
    renderer = create(createElement(ChatHeader, props));
  });
  const face = renderer!.root.find((node) => String(node.type) === "CreatureAvatar").props;
  expect(face).toMatchObject({ size: 76, centred: true });
});

const run = newRun(
  "run-1",
  {
    state: "running",
    origin: "local",
    anchorKeyed: true,
    anchorItemId: "ask",
    text: "Here is the reply",
  },
  1,
);
const ask: TranscriptItem = { id: "ask", role: "user", model: null, timestamp: 1, blocks: [] };
// The reply as the task's record keeps it once the run ends: its message, keyed to its run.
const saved = said("assistant", "saved:0", [{ kind: "text", text: run.text, messageId: "saved" }], {
  runId: run.id,
  messageId: "saved",
});

it("F-646: history replacing a streamed reply keeps its reaction identity", async () => {
  const live = chatReplyIdentity([{ kind: "bot", id: "live:run-1" }], {
    items: [ask],
    runs: [run],
  });
  const history = chatReplyIdentity([{ kind: "bot", id: "saved:0:t0" }], {
    items: [ask, saved],
    runs: [{ ...run, state: "completed" }],
  });
  expect(live).toBe("live:run-1");
  expect(history).toBe(live);
  await act(async () => {
    renderer = create(createElement(ChatHeader, props));
  });
  await act(async () => renderer!.update(createElement(ChatHeader, { ...props, reply: live })));
  await act(async () => renderer!.update(createElement(ChatHeader, { ...props, reply: history })));
  expect(native.timing).toHaveBeenCalledOnce();
});

it("#1810: a saved reply that ends with files keeps the live reply's identity, so the face reacts once", async () => {
  const live = chatReplyIdentity([{ kind: "bot", id: "live:run-1" }], {
    items: [ask],
    runs: [run],
  });
  const file = { artifactId: null, name: "notes.txt", mimeType: "text/plain", sizeBytes: 12 };
  const rows = [
    { kind: "bot", id: "saved:0:t0" },
    { kind: "files", id: "files:saved:0:1" },
  ];
  const ended = { ...run, state: "completed" as const, textAfter: { call: null } };
  const history = chatReplyIdentity(rows, {
    items: [ask, { ...saved, files: [file] }],
    runs: [ended],
  });
  // The same, where the saved message doesn't name its run: the run's reply row does.
  const { runId: _runId, ...unkeyed } = saved;
  const placed = chatReplyIdentity(rows, {
    items: [ask, { ...unkeyed, files: [file] }],
    runs: [ended],
  });
  expect([history, placed]).toEqual([live, live]);
  await act(async () => {
    renderer = create(createElement(ChatHeader, props));
  });
  await act(async () => renderer!.update(createElement(ChatHeader, { ...props, reply: live })));
  await act(async () => renderer!.update(createElement(ChatHeader, { ...props, reply: history })));
  expect(native.timing).toHaveBeenCalledOnce();
});

it("#1810: a pending question or approval shows the waiting face though an earlier run ended after the task's last update", () => {
  for (const waitingFor of ["question", "approval"] as const) {
    const task: Task = {
      key: "agent:pip:notes",
      botId: "pip",
      sessionId: "session",
      title: "Notes",
      preview: null,
      status: "waiting",
      waitingFor,
      updatedAt: 1,
      unread: false,
    };
    const ended = { ...run, state: "completed" as const, outcomeKnown: true, endedAt: 5 };
    expect(chatFaceState(task, transcript(task.key, [ask], { runs: [ended] }), null)).toBe(
      "waiting",
    );
  }
});

it("F-646: a question on the gateway's task row shows waiting before the run loads", () => {
  const task: Task = {
    key: "agent:pip:notes",
    botId: "pip",
    sessionId: "session",
    title: "Notes",
    preview: null,
    status: "waiting",
    waitingFor: "question",
    updatedAt: 1,
    unread: false,
  };
  expect(chatFaceState(task, undefined, null)).toBe("waiting");
});

it("F-646: a vanished run with an unknown outcome does not play a completion reaction", () => {
  expect(chatFaceEnding([{ ...run, state: "completed", outcomeKnown: false }])).toBeUndefined();
  expect(chatFaceEnding([{ ...run, state: "completed", outcomeKnown: true }])).toEqual({
    id: run.id,
    state: "completed",
  });
});

it("F-666: the conversation toggle reports its state and restores focus after moving", async () => {
  const toggle = vi.fn<(after: () => void) => void>();
  const button = {};
  const render = (hidden: boolean) =>
    createElement(ChatHeader, { ...props, sidebar: { hidden, toggle } });
  await act(async () => {
    renderer = create(render(false), { createNodeMock: () => button });
  });
  const control = () =>
    renderer!.root
      .findAllByType("Pressable" as never)
      .find((node) => node.props.testID === "conversation-list-toggle")!;
  expect(renderer!.root.findAllByProps({ testID: "back" })).toHaveLength(0);
  expect(control().props.accessibilityLabel).toBe("Hide list");
  expect(control().props.accessibilityState).toEqual({ expanded: true });
  control().props.onPress({ nativeEvent: {} });
  expect(native.accessibility).not.toHaveBeenCalled();
  await act(async () => renderer!.update(render(true)));
  toggle.mock.calls[0]![0]();
  expect(control().props.accessibilityLabel).toBe("Show list");
  expect(control().props.accessibilityState).toEqual({ expanded: false });
  expect(native.accessibility).toHaveBeenCalledWith(button, "focus");
});

it("F-668: the vertical split chat puts Hide list and More in the rail without Back", () => {
  const toggle = vi.fn();
  const back = vi.fn();
  const items = chatBarActions("Back", back, "More", { offer: 1, rows: [] }, vi.fn(), undefined, {
    hidden: false,
    toggle,
  });
  expect(items.map((item) => item.title)).toEqual(["Hide list", "More"]);
  items[0].press();
  expect(toggle).toHaveBeenCalledOnce();
  expect(back).not.toHaveBeenCalled();
});

it("F-728: the chat's Back and More are round buttons, as Back is on every other screen", async () => {
  const onBack = vi.fn();
  await act(async () => {
    renderer = create(createElement(ChatHeader, { ...props, onBack }));
  });
  const button = renderer!.root.findByType("BackButton" as never);
  expect(button.props.label).toBe("Back to bots");
  button.props.onPress({ nativeEvent: {} });
  expect(onBack).toHaveBeenCalledOnce();

  const menu = { offer: 1, rows: [] };
  const choose = vi.fn();
  await act(async () =>
    renderer!.update(
      createElement(ChatHeader, {
        ...props,
        backMenu: { menu, choose },
        more: { menu, focus: false, buttonLabel: "More", onChoose: vi.fn() },
      }),
    ),
  );
  expect(renderer!.root.findAllByType("BackButton" as never)).toHaveLength(0);
  // A native menu draws its own press: the round circle sits behind it, inside its touch area.
  for (const id of ["back", "chat-more"]) {
    const control = renderer!.root.find(
      (node) => node.props.testID === id && (node.type as unknown) === "View",
    );
    const fills = control.parent!.children.filter(
      (node) => typeof node !== "string" && node.props.testID === "round-fill",
    );
    expect(fills).toHaveLength(1);
    expect(control.props.style).toMatchObject({ position: "absolute", top: 0, left: 0 });
  }
});
